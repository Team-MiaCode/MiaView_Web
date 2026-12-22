import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PreviewByteCache, PreviewAudio } from "../renderer/runtime.mjs";
import { normalizedSource } from "../renderer/protocol.mjs";

const sha256Hex = bytes => createHash("sha256").update(bytes).digest("hex");

function createMemoryCacheStorage() {
  const buckets = new Map();
  let puts = 0;
  let deletes = 0;
  const storage = {
    async open(name) {
      if (!buckets.has(name)) buckets.set(name, new Map());
      const map = buckets.get(name);
      return {
        async match(key) {
          const url = typeof key === "string" ? key : key.url;
          const entry = map.get(url);
          if (!entry) return undefined;
          return new Response(entry.body.slice(0), { headers: entry.headers });
        },
        async put(key, response) {
          puts++;
          const url = typeof key === "string" ? key : key.url;
          map.set(url, { body: new Uint8Array(await response.arrayBuffer()), headers: Object.fromEntries(response.headers) });
        },
        async delete(key) {
          deletes++;
          const url = typeof key === "string" ? key : key.url;
          return map.delete(url);
        },
        async keys() {
          return [...map.keys()].map(url => ({ url }));
        },
      };
    },
  };
  return {
    storage,
    buckets,
    stats: () => ({ puts, deletes }),
  };
}

test("PreviewByteCache supports fallback writeQueue without navigator.locks and evicts LRU via metadata only", async () => {
  const mock = createMemoryCacheStorage();
  const cache = new PreviewByteCache("test-lru", 1000, 4, mock.storage, undefined);
  const payloads = [1, 2, 3, 4, 5].map(n => {
    const bytes = new Uint8Array(10);
    bytes.fill(n);
    return { bytes, hash: sha256Hex(bytes) };
  });

  const realNow = Date.now;
  let clock = 1000;
  Date.now = () => ++clock;
  try {
    // Write 4 entries (fills maxEntries=4).
    for (let i = 0; i < 4; i++) {
      await cache.write(payloads[i].hash, payloads[i].bytes, "engine");
    }
    const putsBeforeRead = mock.stats().puts;
    // Touch entry 0 so entry 1 becomes least recently used.
    const hit = await cache.read(payloads[0].hash, payloads[0].bytes.byteLength, "engine");
    assert.deepEqual(new Uint8Array(hit), payloads[0].bytes);
    // Writing entry 4 serializes behind read's metadata touch and must evict entry 1 (not 0).
    await cache.write(payloads[4].hash, payloads[4].bytes, "engine");
    const bucket = mock.buckets.get("test-lru");
    const dataKeys = [...bucket.keys()].filter(url => url.startsWith("https://miacode-cache.invalid/"));
    assert.equal(dataKeys.length, 4);
    assert.ok(dataKeys.some(url => url.includes(payloads[0].hash)), "touched entry 0 must be retained");
    assert.ok(!dataKeys.some(url => url.includes(payloads[1].hash)), "LRU entry 1 must be evicted");
    // Only metadata (1 put) + new entry (1 data + 1 meta) should have been written after read.
    assert.equal(mock.stats().puts - putsBeforeRead, 3);
  } finally {
    Date.now = realNow;
  }
});

test("PreviewByteCache deletes corrupted entries and metadata on read mismatch", async () => {
  const mock = createMemoryCacheStorage();
  const cache = new PreviewByteCache("test-corrupt", 1000, 4, mock.storage, undefined);
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const hash = sha256Hex(bytes);
  await cache.write(hash, bytes, "assets");

  const bucket = mock.buckets.get("test-corrupt");
  const dataKey = cache.key(hash, bytes.byteLength, "assets");
  bucket.set(dataKey, { body: new Uint8Array([9, 9, 9, 9]), headers: { "x-miacode-size": "4" } });

  const result = await cache.read(hash, bytes.byteLength, "assets");
  assert.equal(result, null);
  assert.equal(bucket.has(dataKey), false);
  assert.equal(bucket.has(cache.metaKey(dataKey)), false);
});

test("PreviewAudio.voice skips scheduling when actualStart >= end or offset >= buffer.duration", () => {
  let started = 0;
  const context = {
    currentTime: 5,
    destination: {},
    createGain: () => ({ gain: { value: 1 }, connect() { return this; }, disconnect() {} }),
    createBufferSource: () => ({
      buffer: null,
      loop: false,
      playbackRate: { value: 1 },
      connect() { return this; },
      disconnect() {},
      start() { started++; },
      stop() {},
    }),
  };
  const audio = new PreviewAudio(context);
  audio.playing = true;
  audio.offset = 0;
  audio.duration = 10;
  audio.startedAt = 0;
  audio.rate = 1;
  // currentSecond() is 5, so end=4 => actualStart >= end must skip.
  audio.voice({ duration: 10 }, 0, 4, 0, 1, false, 1, "judge");
  assert.equal(started, 0);
  // offset=5 >= buffer.duration=2 (non-looping) must skip.
  audio.voice({ duration: 2 }, 0, 10, 0, 1, false, 1, "judge");
  assert.equal(started, 0);
  // Looping voice within end still schedules.
  audio.voice({ duration: 2 }, 0, 10, 0, 1, true, 1, "touchhold");
  assert.equal(started, 1);
});

test("normalizedSource validates and preserves cacheScope and expiresAt", () => {
  const source = normalizedSource({
    url: "https://cdn.example/track.mp3",
    byteSize: 123,
    sha256: "a".repeat(64),
    cacheScope: "tenant-1",
    expiresAt: "2027-01-01T00:00:00.000Z",
  });
  assert.equal(source.cacheScope, "tenant-1");
  assert.equal(source.expiresAt, "2027-01-01T00:00:00.000Z");

  assert.throws(() => normalizedSource({ url: "https://cdn.example/a", cacheScope: "" }), /cacheScope/);
  assert.throws(() => normalizedSource({ url: "https://cdn.example/a", expiresAt: "not-a-date" }), /expiresAt/);
});

test("PreviewByteCache isolates scope __meta__ from metadata entries", async () => {
  const mock = createMemoryCacheStorage();
  const cache = new PreviewByteCache("test-meta-scope", 1000, 1, mock.storage, undefined);
  const first = new Uint8Array([1, 2, 3]);
  const second = new Uint8Array([4, 5, 6]);
  await cache.write(sha256Hex(first), first, "__meta__");
  await cache.write(sha256Hex(second), second, "engine");
  const bucket = mock.buckets.get("test-meta-scope");
  const dataKeys = [...bucket.keys()].filter(url => url.startsWith("https://miacode-cache.invalid/"));
  assert.equal(dataKeys.length, 1);
  assert.ok(dataKeys[0].includes(sha256Hex(second)), "__meta__ scope entry must be evicted as data");
});
