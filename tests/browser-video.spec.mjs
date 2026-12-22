import test from "node:test";
import assert from "node:assert/strict";
import { BrowserVideoFrames } from "../renderer/browser-video.mjs";

test("browser PV keeps three immutable timestamps and releases images, waits and callbacks", async t => {
  const callbacks = new Map(), images = [], previous = globalThis.VideoFrame;
  let presenting = false, decoded = false;
  globalThis.VideoFrame = class {
    constructor(video) {
      if (!presenting && !decoded) throw new DOMException("Decoded image pending", "InvalidStateError");
      this.index = video.currentFrame; this.timestamp = video.timestampScale === 1 ? Math.trunc(video.currentTime) : video.currentTime * 1e6; images.push(this);
    }
    close() { assert.ok(!this.closed); this.closed = true; }
  };
  t.after(() => { if (previous) globalThis.VideoFrame = previous; else delete globalThis.VideoFrame; });
  const video = new EventTarget(), document = new EventTarget(); document.hidden = false;
  let frameVisible = true;
  document.defaultView = { frameElement: { checkVisibility: () => frameVisible } };
  Object.assign(video, { ownerDocument: document, readyState: 2, currentTime: 0, currentFrame: 0, seeking: false,
    requestVideoFrameCallback(callback) { const id = ++this.serial; callbacks.set(id, callback); return id; },
    cancelVideoFrameCallback(id) { callbacks.delete(id); }, serial: 0 });
  const present = (index, timestamp) => {
    video.currentFrame = index; video.currentTime = timestamp;
    const [id, callback] = callbacks.entries().next().value; callbacks.delete(id);
    presenting = true;
    try { callback(0, { mediaTime: timestamp }); }
    finally { presenting = false; }
  };
  let changes = 0; const errors = [];
  const frames = new BrowserVideoFrames(video, () => ++changes, error => errors.push(error));
  const initial = frames.ready(new AbortController().signal);
  assert.equal(frames.frames.length, 0);
  present(0, 0); await initial;
  present(1, 1 / 60); present(3, 3 / 60);
  assert.equal(frames.at(1.5 / 60).image.index, 1); assert.equal(frames.at(1.5 / 60).timestamp, 1 / 60);
  assert.equal(frames.at(2.75 / 60).image.index, 3);
  assert.equal(frames.at(2.6 / 60, .25).image.index, 1);
  assert.equal(frames.at(2.8 / 60, .25).image.index, 3);
  assert.equal(frames.at(3 / 60).image.index, 3); assert.equal(frames.at(3 / 60).timestamp, 3 / 60);
  present(4, 4 / 60); assert.equal(frames.frames.length, 3); assert.equal(images[0].closed, true);
  video.seeking = true; video.dispatchEvent(new Event("seeking"));
  const ready = frames.ready(new AbortController().signal);
  assert.equal(frames.at(2), null);
  video.seeking = false; video.currentFrame = 120; video.currentTime = 2; video.dispatchEvent(new Event("seeked"));
  assert.equal(frames.at(2), null); assert.deepEqual(errors, []); present(120, 2); await ready;
  assert.equal(frames.at(2).image.index, 120); assert.equal(frames.waiters.size, 0);
  video.seeking = true; frames.beginSeek();
  const earlyFrame = frames.ready(new AbortController().signal);
  present(60, 1); assert.equal(frames.at(1), null); assert.equal(frames.pendingSeek, true);
  video.seeking = false; video.dispatchEvent(new Event("seeked")); await earlyFrame;
  assert.equal(frames.at(1).image.index, 60); assert.equal(frames.waiters.size, 0);
  frames.beginSeek();
  const hidden = frames.ready(new AbortController().signal);
  document.hidden = true; document.dispatchEvent(new Event("visibilitychange")); await hidden;
  assert.equal(frames.waiters.size, 0); assert.equal(frames.at(2), null);
  await frames.ready(new AbortController().signal);
  document.hidden = false; present(120, 2); assert.equal(frames.at(2).image.index, 120);
  frames.beginSeek(); frameVisible = false;
  await frames.ready(new AbortController().signal);
  assert.equal(frames.waiters.size, 0);
  frameVisible = true; present(120, 2);
  frames.beginSeek();
  const sameFrame = frames.ready(new AbortController().signal);
  video.currentTime = 2.02; decoded = true;
  video.dispatchEvent(new Event("seeked"));
  await sameFrame;
  assert.equal(frames.at(2.02).timestamp, 2.02); assert.equal(frames.at(2.02).image.index, 120); assert.equal(frames.pendingSeek, false);
  video.timestampScale = 1; video.currentTime = 2.5; frames.beginSeek();
  const secondBased = frames.ready(new AbortController().signal);
  video.dispatchEvent(new Event("seeked")); await secondBased;
  assert.equal(frames.at(2.5).timestamp, 2.5);
  decoded = false;
  video.seeking = true; video.dispatchEvent(new Event("seeking"));
  const controller = new AbortController(), aborted = assert.rejects(frames.ready(controller.signal), /cancelled/);
  controller.abort(new Error("cancelled")); await aborted; assert.equal(frames.waiters.size, 0);
  const failed = assert.rejects(frames.ready(new AbortController().signal), /PV/);
  video.dispatchEvent(new Event("error")); await failed;
  assert.equal(errors.length, 1); assert.equal(frames.waiters.size, 0);
  frames.close(); assert.equal(callbacks.size, 0); assert.equal(frames.frames.length, 0);
  assert.ok(images.every(image => image.closed));
  const before = changes; video.dispatchEvent(new Event("seeking")); video.dispatchEvent(new Event("seeked"));
  assert.equal(changes, before);
  await assert.rejects(frames.ready(new AbortController().signal), /关闭/);
});

test("browser PV scales frame buffer with nominal rate and trims immediately on slowdown", async t => {
  const callbacks = new Map(), images = [], previous = globalThis.VideoFrame;
  globalThis.VideoFrame = class {
    constructor(video) {
      this.index = video.currentFrame; this.timestamp = video.currentTime * 1e6; images.push(this);
    }
    close() { assert.ok(!this.closed); this.closed = true; }
  };
  t.after(() => { if (previous) globalThis.VideoFrame = previous; else delete globalThis.VideoFrame; });
  const video = new EventTarget(), document = new EventTarget(); document.hidden = false;
  document.defaultView = { frameElement: { checkVisibility: () => true } };
  Object.assign(video, { ownerDocument: document, readyState: 2, duration: 10, currentTime: 0, currentFrame: 0, seeking: false,
    playbackRate: 2.1,
    requestVideoFrameCallback(callback) { const id = ++this.serial; callbacks.set(id, callback); return id; },
    cancelVideoFrameCallback(id) { callbacks.delete(id); }, serial: 0 });
  const present = (index, timestamp) => {
    video.currentFrame = index; video.currentTime = timestamp;
    const [id, callback] = callbacks.entries().next().value; callbacks.delete(id);
    callback(0, { mediaTime: timestamp });
  };
  const frames = new BrowserVideoFrames(video, () => {}, () => { throw new Error("unexpected"); });
  t.after(() => frames.close());
  assert.equal(frames.maxFrames, 3);
  frames.setRate(0.25); assert.equal(frames.maxFrames, 3);
  frames.setRate(2); assert.equal(frames.maxFrames, 8);
  for (let index = 1; index <= 8; ++index) present(index, index / 60);
  assert.equal(frames.frames.length, 8);
  present(9, 9 / 60);
  assert.equal(frames.frames.length, 8);
  assert.equal(frames.frames[0].image.index, 2);
  frames.setRate(1.25);
  assert.equal(frames.maxFrames, 5);
  assert.equal(frames.frames.length, 5);
  assert.equal(frames.frames[0].image.index, 5);
  frames.setRate(1);
  assert.equal(frames.maxFrames, 3);
  assert.equal(frames.frames.length, 3);
  assert.equal(frames.frames[0].image.index, 7);
  assert.ok(images.slice(0, 7).every(image => image.closed));
  assert.ok(images.slice(7).every(image => !image.closed));
  frames.setRate(0);
  assert.equal(frames.maxFrames, 3);
  assert.equal(frames.frames.length, 3);
});

test("browser PV defers stale seeked frame until rVFC or bounded 150ms fallback and guards at() staleness", async t => {
  const callbacks = new Map(), previous = globalThis.VideoFrame;
  let frameTimestamp = 0.5;
  globalThis.VideoFrame = class {
    constructor(video) {
      this.index = video.currentFrame; this.timestamp = frameTimestamp * 1e6;
    }
    close() { this.closed = true; }
  };
  t.after(() => { if (previous) globalThis.VideoFrame = previous; else delete globalThis.VideoFrame; });
  const video = new EventTarget(), document = new EventTarget(); document.hidden = false;
  document.defaultView = { frameElement: { checkVisibility: () => true } };
  Object.assign(video, { ownerDocument: document, readyState: 2, duration: 10, currentTime: 0.5, currentFrame: 30, seeking: false,
    requestVideoFrameCallback(callback) { const id = ++this.serial; callbacks.set(id, callback); return id; },
    cancelVideoFrameCallback(id) { callbacks.delete(id); }, serial: 0 });
  const present = (index, mediaTime, decodedTime = mediaTime) => {
    video.currentFrame = index; video.currentTime = mediaTime; frameTimestamp = decodedTime;
    const [id, callback] = callbacks.entries().next().value; callbacks.delete(id);
    callback(0, { mediaTime });
  };
  const frames = new BrowserVideoFrames(video, () => {}, () => { throw new Error("unexpected"); });
  t.after(() => frames.close());

  // Seeked returns stale frame (0.5s vs 2.0s): wait for rVFC, ignore another stale frame, finish on fresh frame.
  frames.beginSeek();
  const waitRvfc = frames.ready(new AbortController().signal);
  video.currentTime = 2.0; frameTimestamp = 0.5;
  video.dispatchEvent(new Event("seeked"));
  assert.equal(frames.pendingSeek, true);
  assert.notEqual(frames.seekTimer, undefined);
  present(33, 2.0, 0.55);
  assert.equal(frames.pendingSeek, true);
  present(121, 2.02, 2.02);
  await waitRvfc;
  assert.equal(frames.pendingSeek, false);
  assert.equal(frames.seekTimer, undefined);
  assert.equal(frames.at(2.02).image.index, 121);

  // Seeked in paused state with no subsequent rVFC finishes via bounded 150ms fallback timer.
  frames.beginSeek();
  const waitFallback = frames.ready(new AbortController().signal);
  const start = performance.now();
  video.currentTime = 4.0; frameTimestamp = 0.5;
  video.dispatchEvent(new Event("seeked"));
  assert.equal(frames.pendingSeek, true);
  assert.notEqual(frames.seekTimer, undefined);
  // Simulate decoder making target frame ready before timer retry.
  frameTimestamp = 4.0; video.currentFrame = 240;
  await waitFallback;
  const elapsed = performance.now() - start;
  assert.ok(elapsed >= 90 && elapsed < 500, `unexpected fallback elapsed: ${elapsed}ms`);
  assert.equal(frames.pendingSeek, false);
  assert.equal(frames.seekTimer, undefined);
  assert.equal(frames.at(4.0).image.index, 240);

  // onFrame arriving before seeked while video.seeking is false must still defer stale frames.
  frames.beginSeek();
  const waitEarlyStale = frames.ready(new AbortController().signal);
  present(31, 4.0, 0.5);
  assert.equal(frames.pendingSeek, true);
  assert.notEqual(frames.seekTimer, undefined);
  present(241, 4.01, 4.01);
  await waitEarlyStale;
  assert.equal(frames.pendingSeek, false);
  assert.equal(frames.seekTimer, undefined);
  assert.equal(frames.at(4.01).image.index, 241);

  // beginSeek clears active fallback timer without resolving stale seek.
  frames.beginSeek();
  video.currentTime = 5.0; frameTimestamp = 0.5;
  video.dispatchEvent(new Event("seeked"));
  assert.notEqual(frames.seekTimer, undefined);
  frames.beginSeek();
  assert.equal(frames.seekTimer, undefined);

  // Clamped seeked target beyond duration accepts frame near duration.
  const waitClamped = frames.ready(new AbortController().signal);
  video.currentTime = 12.0; frameTimestamp = 9.95; video.currentFrame = 597;
  video.dispatchEvent(new Event("seeked"));
  await waitClamped;
  assert.equal(frames.pendingSeek, false);

  // at() rejects stale buffer > 0.25s away before tail, while preserving tail freeze and clamping.
  assert.equal(frames.at(9.5), null);
  assert.equal(frames.at(9.75).image.index, 597);
  assert.equal(frames.at(9.95).image.index, 597);
  assert.equal(frames.at(15).image.index, 597);
  frames.beginSeek();
  const tailReady = frames.ready(new AbortController().signal);
  video.currentTime = 9.4; frameTimestamp = 9.4; video.currentFrame = 564;
  video.dispatchEvent(new Event("seeked"));
  await tailReady;
  assert.equal(frames.at(9.8), null);
  assert.equal(frames.at(9.95).image.index, 564);
  assert.equal(frames.at(12).image.index, 564);
  frames.beginSeek();
  const startReady = frames.ready(new AbortController().signal);
  video.currentTime = 0.1; frameTimestamp = 0.1; video.currentFrame = 6;
  video.dispatchEvent(new Event("seeked"));
  await startReady;
  assert.equal(frames.at(-1).image.index, 6);
  assert.equal(frames.at(0.5), null);

  // Deducts WebM 0.5ms timestamp quantization margin when picking future frames at high rate.
  frames.setRate(1.75);
  frames.beginSeek();
  const quantReady = frames.ready(new AbortController().signal);
  video.currentTime = 1.6; frameTimestamp = 1.6; video.currentFrame = 96;
  video.dispatchEvent(new Event("seeked"));
  await quantReady;
  present(101, 1.683, 1.683);
  assert.equal(frames.at(1.653917, 1.75).image.index, 96);
  assert.equal(frames.at(1.6545, 1.75).image.index, 101);
});
