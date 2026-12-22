import test from "node:test";
import assert from "node:assert/strict";
import { VideoPresentation } from "../renderer/video-presentation.mjs";

function installDomMocks() {
  const previousDocument = globalThis.document;
  const previousVideoFrame = globalThis.VideoFrame;
  const classes = new Set();
  globalThis.document = {
    body: {
      classList: {
        toggle(name, enabled) {
          if (enabled) classes.add(name);
          else classes.delete(name);
        },
        remove(name) { classes.delete(name); },
        has(name) { return classes.has(name); },
      },
    },
  };
  globalThis.VideoFrame = class {
    constructor(video) {
      this.index = video.currentFrame;
      this.timestamp = video.currentTime * 1e6;
      this.closed = false;
    }
    close() {
      assert.equal(this.closed, false);
      this.closed = true;
    }
  };
  const restore = () => {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousVideoFrame === undefined) delete globalThis.VideoFrame;
    else globalThis.VideoFrame = previousVideoFrame;
  };
  return { classes, restore };
}

function createCanvas() {
  const drawn = [];
  const context = {
    fillStyle: "",
    fillRect() {},
    drawImage(source) {
      if (source.closed) throw new DOMException("Source frame closed", "InvalidStateError");
      drawn.push(source.index ?? source.id);
    },
    save() {}, beginPath() {}, lineTo() {}, moveTo() {}, closePath() {}, clip() {}, restore() {},
  };
  return {
    drawn,
    hidden: true,
    width: 0,
    height: 0,
    style: { opacity: "1" },
    getContext() { return context; },
  };
}

function createVideo() {
  const callbacks = new Map();
  const video = new EventTarget();
  const ownerDocument = new EventTarget();
  ownerDocument.hidden = false;
  ownerDocument.defaultView = { frameElement: { checkVisibility: () => true } };
  Object.assign(video, {
    ownerDocument,
    readyState: 2,
    duration: 10,
    currentTime: 0,
    currentFrame: 0,
    seeking: false,
    style: { opacity: "1" },
    serial: 0,
    pause() {},
    requestVideoFrameCallback(callback) { const id = ++this.serial; callbacks.set(id, callback); return id; },
    cancelVideoFrameCallback(id) { callbacks.delete(id); },
    present(index, timestamp) {
      this.currentFrame = index;
      this.currentTime = timestamp;
      const [id, callback] = callbacks.entries().next().value;
      callbacks.delete(id);
      callback(0, { mediaTime: timestamp });
    },
  });
  return video;
}

const geometry = () => ({ outer: [0, 0, 320, 180] });

test("browser path draws synchronously, honors skipLimiter, and propagates nominal rate", () => {
  const { classes, restore } = installDomMocks();
  const canvas = createCanvas();
  const video = createVideo();
  const errors = [];
  const vp = new VideoPresentation(canvas, geometry, error => errors.push(error));
  try {
    vp.setRate(2);
    vp.commit(video, new Blob(["v"]), null);
    assert.equal(vp.browserFrames.maxFrames, 8);

    // Synchronous draw happens inside tick() without awaiting a microtask.
    const result = vp.tick(0, 0, true, 320, 180, false, 2, false);
    assert.equal(result, undefined);
    assert.equal(vp.busy, undefined);
    assert.equal(vp.frames, 1);
    assert.deepEqual(canvas.drawn, [0]);
    assert.equal(classes.has("pv-surface-active"), true);
    assert.deepEqual(errors, []);

    // Even if the previously drawn frame is immediately evicted/closed, no InvalidStateError occurs.
    for (let i = 1; i <= 9; ++i) video.present(i, i / 60);
    // skipLimiter = false respects the 60fps limiter interval (~16.67ms).
    vp.tick(5, 9 / 60, true, 320, 180, false, 2, false);
    assert.equal(vp.frames, 1);
    // skipLimiter = true bypasses the limiter (used when canvasRate <= videoRate).
    vp.tick(5, 9 / 60, true, 320, 180, false, 2, true);
    assert.equal(vp.frames, 2);
    assert.deepEqual(canvas.drawn, [0, 9]);

    // Uniform rafNow advances past limiter interval and draws when skipLimiter = false.
    video.present(10, 10 / 60);
    vp.tick(17, 10 / 60, true, 320, 180, false, 2, false);
    assert.equal(vp.frames, 3);
    assert.deepEqual(canvas.drawn, [0, 9, 10]);

    vp.clear();
    assert.equal(canvas.width, 0);
    assert.equal(canvas.height, 0);
    assert.equal(classes.has("pv-surface-active"), false);
  } finally {
    vp.clear();
    restore();
  }
});

test("configure() discards stale software decoders on commit/clear and concurrent override", async () => {
  const { restore } = installDomMocks();
  const canvas = createCanvas();
  const video = createVideo();
  const vp = new VideoPresentation(canvas, geometry, error => { throw error; });
  try {
    vp.commit(video, new Blob(["one"]), null);

    let resolveFirst, notifyStarted;
    const prepareStarted = new Promise(resolve => { notifyStarted = resolve; });
    const created = [];
    vp.prepare = async (_blob, software) => {
      if (!software) return null;
      const decoder = {
        id: created.length + 1,
        closed: 0,
        close() { ++this.closed; return Promise.resolve(); },
        at: async () => null,
      };
      created.push(decoder);
      notifyStarted();
      await new Promise(resolve => { resolveFirst = resolve; });
      return decoder;
    };

    // Generation/blob changes while prepare() is in flight.
    const firstConfig = vp.configure({ videoDecodePrefersSoftware: true, stageMediaFrameRateMode: 1 });
    await prepareStarted;
    vp.commit(video, new Blob(["two"]), null);
    resolveFirst();
    await firstConfig;
    assert.equal(created.length, 1);
    assert.equal(created[0].closed, 1);
    assert.equal(vp.decoder, null);
    assert.equal(vp.software, false);

    // Concurrent configure() overrides pending software configure().
    const staleConfig = vp.configure({ videoDecodePrefersSoftware: true, stageMediaFrameRateMode: 1 });
    const latestConfig = vp.configure({ videoDecodePrefersSoftware: false, stageMediaFrameRateMode: 2 });
    await Promise.all([staleConfig, latestConfig]);
    assert.equal(created.length, 1);
    assert.equal(vp.decoder, null);
    assert.equal(vp.software, false);
    assert.equal(vp.frameRateMode, 2);
  } finally {
    vp.clear();
    restore();
  }
});

test("configure() serializes opening a new decoder until previous decoder close() settles", async () => {
  const { restore } = installDomMocks();
  const canvas = createCanvas();
  const video = createVideo();
  const vp = new VideoPresentation(canvas, geometry, error => { throw error; });
  try {
    const events = [];
    let finishClose;
    const oldDecoder = {
      close() {
        events.push("close-start");
        return new Promise(resolve => {
          finishClose = () => { events.push("close-end"); resolve(); };
        });
      },
      at: async () => null,
    };
    vp.software = true;
    vp.commit(video, new Blob(["same"]), oldDecoder);
    vp.prepare = async () => {
      events.push("open-start");
      return {
        close() { events.push("new-close"); return Promise.resolve(); },
        at: async () => null,
      };
    };

    await vp.configure({ videoDecodePrefersSoftware: false, stageMediaFrameRateMode: 1 });
    assert.deepEqual(events, ["close-start"]);
    const toSoftware = vp.configure({ videoDecodePrefersSoftware: true, stageMediaFrameRateMode: 1 });
    await Promise.resolve();
    // close-end has not resolved yet, so open-start must not have started.
    assert.deepEqual(events, ["close-start"]);
    finishClose();
    await toSoftware;
    assert.deepEqual(events, ["close-start", "close-end", "open-start"]);
    assert.ok(vp.decoder);
  } finally {
    vp.clear();
    restore();
  }
});
