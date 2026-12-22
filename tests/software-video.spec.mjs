import test from "node:test";
import assert from "node:assert/strict";
import { SoftwareVideoFrames } from "../renderer/software-video.mjs";

function withMockDocument(run) {
  const previous = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({}),
    }),
  };
  return Promise.resolve().then(run).finally(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function createFrame(timestamp, events, label = `frame@${timestamp}`, extra = {}) {
  let closed = false;
  return {
    timestamp,
    displayWidth: 2,
    displayHeight: 2,
    colorSpace: {},
    format: "RGBA",
    draw() { events.push(`draw:${label}`); },
    close() {
      if (closed) return;
      closed = true;
      events.push(`close:${label}`);
    },
    ...extra,
  };
}

function createReader(events, sink) {
  const input = { dispose() { events.push("input.dispose"); } };
  const reader = new SoftwareVideoFrames(input);
  reader.firstTimestamp = 0;
  reader.lastTimestamp = 10;
  reader.colorSpace = {};
  reader.sink = sink;
  return reader;
}

test("close waits for active cursor.next and cursor.return before closing frames and disposing input", () =>
  withMockDocument(async () => {
    const events = [];
    const nextGate = deferred();
    const returnGate = deferred();
    let returnCalls = 0;

    const cursor = {
      next() {
        events.push("cursor.next:start");
        return nextGate.promise;
      },
      return() {
        returnCalls++;
        events.push("cursor.return:start");
        return returnGate.promise.then(() => {
          events.push("cursor.return:done");
          return { value: undefined, done: true };
        });
      },
    };

    const reader = createReader(events, {
      async getSample(target) {
        events.push(`getSample:${target}`);
        return createFrame(0, events);
      },
      samples() {
        events.push("samples");
        return cursor;
      },
    });

    const readPromise = reader.at(0.5);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(events.includes("cursor.next:start"));

    const closePromise = reader.close();
    const closeAgain = reader.close();
    assert.equal(closePromise, closeAgain);
    assert.equal(returnCalls, 1);
    assert.equal(events.includes("input.dispose"), false, "dispose must wait for read and cursor.return");
    assert.equal(events.includes("close:frame@0"), false, "current frame must wait for active read to settle");

    nextGate.resolve({ value: createFrame(0.5, events), done: false });
    await assert.rejects(readPromise, error => error.name === "AbortError");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(events.includes("input.dispose"), false, "dispose must wait for cursor.return to finish");

    returnGate.resolve();
    await closePromise;

    assert.equal(events.filter(event => event === "input.dispose").length, 1);
    assert.equal(events.at(-1), "input.dispose");
    assert.equal(reader.canvas.width, 0);
    assert.equal(reader.canvas.height, 0);
    assert.ok(events.indexOf("close:frame@0.5") < events.indexOf("input.dispose"));
    assert.ok(events.indexOf("close:frame@0") < events.indexOf("input.dispose"));
    assert.ok(events.indexOf("cursor.return:done") < events.indexOf("input.dispose"));

    await assert.rejects(reader.at(1), error => error.name === "AbortError");
  }));

test("close waits for in-flight getSample and releases late frame before dispose", () =>
  withMockDocument(async () => {
    const events = [];
    const sampleGate = deferred();
    let samplesCalled = false;

    const reader = createReader(events, {
      getSample() {
        events.push("getSample:start");
        return sampleGate.promise;
      },
      samples() {
        samplesCalled = true;
        throw new Error("samples() must not be called after close");
      },
    });

    const readPromise = reader.at(2);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(events.includes("getSample:start"));

    const closePromise = reader.close();
    assert.equal(events.includes("input.dispose"), false);

    sampleGate.resolve(createFrame(2, events));
    await assert.rejects(readPromise, error => error.name === "AbortError");
    await closePromise;

    assert.equal(samplesCalled, false);
    assert.ok(events.indexOf("close:frame@2") < events.indexOf("input.dispose"));
    assert.equal(events.at(-1), "input.dispose");
  }));

test("close waits for in-flight copyTo before clearing colorPixels or disposing input", () =>
  withMockDocument(async () => {
    const events = [];
    const copyGate = deferred();
    const frame = createFrame(0, events, "yuv@0", {
      format: "I420",
      colorSpace: { matrix: "bt601" },
      allocationSize: () => 4,
      copyTo(target) {
        events.push("copyTo:start");
        return copyGate.promise.then(() => {
          assert.ok(reader.colorPixels === target, "colorPixels must remain alive during copyTo");
          events.push("copyTo:done");
          return [];
        });
      },
    });

    const reader = createReader(events, {
      async getSample() { return frame; },
      samples() { return { next: async () => ({ value: undefined, done: true }), return: async () => ({ value: undefined, done: true }) }; },
    });
    reader.colorSpace = { matrix: "bt709" };
    reader.ended = true;
    reader.current = frame;

    const readPromise = reader.at(0);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(events.includes("copyTo:start"));

    const closePromise = reader.close();
    assert.equal(events.includes("input.dispose"), false);
    assert.ok(reader.colorPixels instanceof Uint8Array);

    copyGate.resolve();
    await assert.rejects(readPromise, error => error.name === "AbortError");
    await closePromise;

    assert.equal(reader.colorPixels, null);
    assert.ok(events.indexOf("copyTo:done") < events.indexOf("close:yuv@0"));
    assert.ok(events.indexOf("close:yuv@0") < events.indexOf("input.dispose"));
  }));

test("idle close releases frames immediately and waits for cursor.return before dispose even if return rejects", () =>
  withMockDocument(async () => {
    const events = [];
    const returnGate = deferred();
    let returnCalls = 0;

    const reader = createReader(events, {});
    reader.current = createFrame(1, events);
    reader.next = createFrame(2, events);
    reader.cursor = {
      return() {
        returnCalls++;
        events.push("cursor.return:start");
        return returnGate.promise;
      },
    };

    const closePromise = reader.close();
    assert.ok(events.includes("close:frame@1"));
    assert.ok(events.includes("close:frame@2"));
    assert.equal(events.includes("input.dispose"), false);

    returnGate.reject(new Error("cursor teardown failed"));
    await closePromise;
    await reader.close();

    assert.equal(returnCalls, 1);
    assert.equal(events.filter(event => event === "input.dispose").length, 1);
    assert.equal(events.at(-1), "input.dispose");
    assert.equal(reader.canvas.width, 0);
    assert.equal(reader.canvas.height, 0);
  }));
