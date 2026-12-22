import test from "node:test";
import assert from "node:assert/strict";
import { CoverPvFrames } from "../renderer/cover-pv.mjs";
import { IntroAudition } from "../renderer/intro-audition.mjs";
import { ExportPreview } from "../renderer/export-preview.mjs";

function withMockBrowser(run) {
  const prevDoc = globalThis.document;
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;
  const revoked = [];
  globalThis.document = {
    createElement(tag) {
      if (tag === "canvas") return { width: 0, height: 0, getContext: () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8Array(4) }) }) };
      if (tag === "video") return { muted: true, playsInline: true, style: {}, pause() {}, removeAttribute() {}, load() {}, duration: 5, currentTime: 0, src: "" };
      return {};
    },
  };
  URL.createObjectURL = () => `blob:mock-${Math.random()}`;
  URL.revokeObjectURL = url => { revoked.push(url); };
  return Promise.resolve().then(() => run({ revoked })).finally(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    URL.createObjectURL = prevCreateUrl;
    URL.revokeObjectURL = prevRevokeUrl;
  });
}

test("CoverPvFrames initializes urls and stale setSource failure does not clear newer source", () =>
  withMockBrowser(async ({ revoked }) => {
    let loadCalls = 0;
    let rejectFirst;
    const cover = new CoverPvFrames({
      load: () => {
        loadCalls++;
        if (loadCalls === 1) return new Promise((_, reject) => { rejectFirst = reject; });
        return Promise.resolve(`blob:ok-${loadCalls}`);
      },
      upload: () => true,
      failed: () => {},
    });
    assert.deepEqual(cover.urls, []);

    const first = cover.setSource(new Blob(["old"]));
    const second = cover.setSource(new Blob(["new"]));
    await second;
    assert.equal(cover.available, true);
    const activeUrls = [...cover.urls];
    rejectFirst(new Error("stale load failed"));
    await assert.rejects(first, /stale load failed/);
    assert.equal(cover.available, true, "stale failure must not clear the new active source");
    assert.deepEqual(cover.urls, activeUrls);
    cover.clear();
    assert.ok(revoked.includes(activeUrls[0]));
  }));

test("CoverPvFrames.configure serializes old decoder close before opening new decoders", () =>
  withMockBrowser(async () => {
    const events = [];
    let closeResolve;
    const cover = new CoverPvFrames({ load: () => Promise.resolve("blob:1"), upload: () => true, failed: () => {} });
    cover.blob = new Blob(["pv"]);
    cover.software = true;
    cover.decoders = [{
      close() {
        events.push("close:start");
        return new Promise(resolve => { closeResolve = () => { events.push("close:done"); resolve(); }; });
      },
    }];
    cover.openDecoders = async () => {
      events.push("open");
      return [{ close() { events.push("close:new"); } }];
    };

    const toBrowser = cover.configure({ videoDecodePrefersSoftware: false, stageMediaFrameRateMode: 1 });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, ["close:start"]);

    const toSoftware = cover.configure({ videoDecodePrefersSoftware: true, stageMediaFrameRateMode: 1 });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, ["close:start"]);

    closeResolve();
    await Promise.all([toBrowser, toSoftware]);
    assert.deepEqual(events, ["close:start", "close:done", "open"]);
    assert.equal(cover.software, true);

    // clear() must also serialize decoder closing before a subsequent configure() opens new decoders.
    const clearEvents = [];
    let clearCloseResolve;
    cover.software = false;
    cover.decoders = [{
      close() {
        clearEvents.push("clear-close:start");
        return new Promise(resolve => { clearCloseResolve = () => { clearEvents.push("clear-close:done"); resolve(); }; });
      },
    }];
    cover.openDecoders = async () => {
      clearEvents.push("reopen");
      return [{ close() {} }];
    };
    cover.clear();
    cover.blob = new Blob(["pv2"]);
    const reopen = cover.configure({ videoDecodePrefersSoftware: true, stageMediaFrameRateMode: 1 });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(clearEvents, ["clear-close:start"]);
    clearCloseResolve();
    await reopen;
    assert.deepEqual(clearEvents, ["clear-close:start", "clear-close:done", "reopen"]);
  }));

test("IntroAudition and ExportPreview tolerate source.stop errors and ExportPreview disconnects onended", () => {
  let disconnected = 0;
  let gainDisconnected = 0;
  const created = [];
  const context = {
    currentTime: 0,
    destination: {},
    createGain: () => ({ gain: { value: 1 }, connect() { return this; }, disconnect() { gainDisconnected++; } }),
    createBufferSource: () => {
      const source = {
        buffer: null,
        playbackRate: { value: 1 },
        onended: null,
        connect() { return this; },
        disconnect() { disconnected++; },
        start() {},
        stop() { throw new DOMException("Already stopped", "InvalidStateError"); },
      };
      created.push(source);
      return source;
    },
  };
  const track = { duration: 10 };
  const video = { src: "", style: {}, pause() {} };

  const intro = new IntroAudition({
    context, track, video, hidePv: () => true,
    frame: () => ({ mediaSecond: 0, mediaOpacity: 1 }), still() {}, changed() {}, failed() {},
  });
  intro.plan = { introAuditionSeconds: 5, introPreviewTrack: { enabled: true, sourceStartSecond: 0, durationSeconds: 5, fadeInSeconds: 0, fadeOutSeconds: 0, gain: 1 } };
  intro.settings = {};
  intro.startSources();
  assert.doesNotThrow(() => intro.stopSources());

  const audio = { context, track, rate: 1, duration: 10, pause() {}, seek() {}, start() {}, currentSecond: () => 0, mixBuses: new Map(), buffers: new Map() };
  const exportPreview = new ExportPreview({
    audio, video, frame: () => ({ mediaSecond: 0, mediaOpacity: 1 }), changed() {}, still() {},
    presentVideo() {}, positionVideo() {}, softwareVideo: () => true, hidePv: () => true, ended() {}, failed() {},
  });
  exportPreview.plan = { introLeadSeconds: 5, introAuditionSeconds: 5, introPreviewTrack: { enabled: true, sourceStartSecond: 0, durationSeconds: 5, fadeInSeconds: 0, fadeOutSeconds: 0, gain: 1 } };
  exportPreview.settings = { introPvPreview: true, fps: 60 };
  exportPreview.minimum = -5;
  exportPreview.second = -5;
  exportPreview.startSources();
  assert.equal(typeof created.at(-1).onended, "function");
  created.at(-1).onended();
  assert.equal(exportPreview.source, null);
  assert.equal(exportPreview.gain, null);
  assert.ok(disconnected >= 2 && gainDisconnected >= 2);
});
