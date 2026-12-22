import { previewPvTimeout, scheduleTimeout } from "./pv-timeout.mjs";
import { sha256Digest } from "./browser-crypto.mjs";
export const PLAYER_SOURCE = "MiaCodeWebGL";
export const PROTOCOL_VERSION = 1;

const sha256 = async (bytes) =>
  [...new Uint8Array(await sha256Digest(bytes))]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");

// Disk only: don't retain a second in-memory copy of videos or engine bytes.
// Cache failures (private browsing/quota) must never prevent playback.
const CACHE_ORIGIN = "https://miacode-cache.invalid/";
const CACHE_META_ORIGIN = "https://miacode-cache-meta.invalid/";

export class PreviewByteCache {
  constructor(name, maxBytes, maxEntries = 64, storage = globalThis.caches, locks = globalThis.navigator?.locks) {
    this.name = name;
    this.maxBytes = maxBytes;
    this.maxEntries = maxEntries;
    this.storage = storage;
    this.locks = locks;
    this.writeQueue = Promise.resolve();
  }
  key(hash, size, scope = "engine") {
    return `${CACHE_ORIGIN}${encodeURIComponent(scope)}/${hash}/${size}`;
  }
  metaKey(key) {
    return `${CACHE_META_ORIGIN}${key.slice(CACHE_ORIGIN.length)}`;
  }
  runSerialized(action) {
    if (this.locks?.request)
      return this.locks.request(`miacode-cache:${this.name}`, action).catch(() => {});
    const task = this.writeQueue.then(action);
    this.writeQueue = task.catch(() => {});
    return task.catch(() => {});
  }
  async readMeta(cache, key, response) {
    try {
      const metaResponse = await cache.match(this.metaKey(key));
      if (metaResponse) {
        const meta = await metaResponse.json();
        const size = Number(meta?.size);
        const lastAccess = Number(meta?.lastAccess);
        if (Number.isFinite(size) && size >= 0 && Number.isFinite(lastAccess))
          return { size, lastAccess };
      }
    } catch {}
    const fallbackSize = Number((response ?? (await cache.match(key)))?.headers.get("x-miacode-size")) || this.maxBytes;
    return { size: fallbackSize, lastAccess: 0 };
  }
  async writeMeta(cache, key, size, lastAccess = Date.now()) {
    await cache.put(
      this.metaKey(key),
      new Response(JSON.stringify({ size, lastAccess }), {
        headers: { "content-type": "application/json" },
      }),
    );
  }
  async read(hash, size, scope) {
    try {
      const cache = await this.storage?.open(this.name);
      if (!cache) return null;
      const key = this.key(hash, size, scope);
      const response = await cache.match(key);
      if (!response) return null;
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength !== size || (await sha256(bytes)) !== hash) {
        await cache.delete(key);
        await cache.delete(this.metaKey(key));
        return null;
      }
      void this.runSerialized(async () => {
        const activeCache = await this.storage.open(this.name);
        if (await activeCache.match(key)) await this.writeMeta(activeCache, key, size);
      });
      return bytes;
    } catch {
      return null;
    }
  }
  async write(hash, bytes, scope) {
    // Each renderer has its own JavaScript realm, but CacheStorage is shared.
    if (!this.storage || bytes.byteLength > this.maxBytes) return;
    await this.runSerialized(async () => {
      const cache = await this.storage.open(this.name);
      const key = this.key(hash, bytes.byteLength, scope);
      await cache.delete(key);
      await cache.delete(this.metaKey(key));
      const allKeys = await cache.keys();
      const entries = allKeys.filter((entry) => !entry.url.startsWith(CACHE_META_ORIGIN));
      const items = await Promise.all(
        entries.map(async (entry) => ({
          entry,
          ...(await this.readMeta(cache, entry.url)),
        })),
      );
      items.sort((a, b) => a.lastAccess - b.lastAccess);
      let total = bytes.byteLength + items.reduce((sum, item) => sum + item.size, 0);
      while (items.length && (total > this.maxBytes || items.length >= this.maxEntries)) {
        const victim = items.shift();
        total -= victim.size;
        await cache.delete(victim.entry);
        await cache.delete(this.metaKey(victim.entry.url));
      }
      const now = Date.now();
      await cache.put(
        key,
        new Response(bytes, {
          headers: { "x-miacode-size": String(bytes.byteLength) },
        }),
      );
      await this.writeMeta(cache, key, bytes.byteLength, now);
    });
  }
}

const engineCache = new PreviewByteCache(
  "miacode-engine-v1",
  160 * 1024 * 1024,
  4,
);
const assetCache = new PreviewByteCache("miacode-assets-v1", 128 * 1024 * 1024);

export function rendererAssetUrl(baseUrl, file, version) {
  if (file.url !== undefined) {
    const suffix = `wasm/${file.sha256}.wasm`;
    if (!file.path.endsWith(".wasm") || ![`../${suffix}`, `../../${suffix}`].includes(file.url))
      throw new Error("播放器资源地址无效");
    return new URL(file.url, baseUrl);
  }
  const url = new URL(file.path, baseUrl);
  url.searchParams.set("build", version);
  return url;
}

// Bind glue and WASM to one inventory. Mixed cached builds can have different
// minified export/import indices and trap even before the Qt window starts.
export async function loadPreviewRuntime(
  baseUrl,
  fetcher = fetch,
  document = globalThis.document,
  compiler = WebAssembly,
  cache = engineCache,
  signal,
) {
  signal?.throwIfAborted();
  const read = async (name) => {
    const response = await fetcher(new URL(name, baseUrl), {
      cache: "no-store",
      signal,
    });
    if (!response.ok) throw new Error("播放器文件加载失败，请刷新页面");
    return response;
  };
  const [identityBytes, manifest] = await Promise.all([
    read("build-identity.json").then((response) => response.arrayBuffer()),
    read("artifact-manifest.json").then((response) => response.json()),
  ]);
  const identity = JSON.parse(new TextDecoder().decode(identityBytes));
  signal?.throwIfAborted();
  const mismatch = () => new Error("播放器文件版本不一致，请刷新页面");
  if (
    identity.upstream !== PLAYER_SOURCE ||
    identity.protocolVersion !== PROTOCOL_VERSION ||
    typeof identity.version !== "string" ||
    !identity.version ||
    !Array.isArray(manifest.files)
  )
    throw mismatch();
  const asset = (path) => {
    const entries = manifest.files.filter((file) => file?.path === path);
    if (entries.length !== 1 || !/^[a-f0-9]{64}$/.test(entries[0].sha256))
      throw mismatch();
    const url = rendererAssetUrl(baseUrl, entries[0], identity.version);
    const integrity =
      "sha256-" +
      btoa(
        String.fromCharCode(
          ...entries[0].sha256.match(/../g).map((byte) => parseInt(byte, 16)),
        ),
      );
    return {
      url,
      integrity,
      sha256: entries[0].sha256,
      byteSize: entries[0].byteSize,
    };
  };
  const identityHash = [
    ...new Uint8Array(await sha256Digest(identityBytes)),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  if (identityHash !== asset("build-identity.json").sha256) throw mismatch();
  const glue = asset("miacode-preview.js"),
    wasm = asset("miacode-preview.wasm");
  // Download glue alongside WASM, but execute it only after WASM validation.
  // The subsequent script request reuses the matching integrity-bearing preload.
  const preload = document.createElement("link");
  preload.rel = "preload";
  preload.as = "script";
  preload.href = glue.url.href;
  preload.integrity = glue.integrity;
  preload.crossOrigin = "anonymous";
  document.head.append(preload);
  // Compile during transfer; verify the complete binary before execution.
  let wasmModule;
  try {
    const cached = Number.isSafeInteger(wasm.byteSize)
      ? await cache.read(wasm.sha256, wasm.byteSize)
      : null;
    signal?.throwIfAborted();
    const response = cached
      ? new Response(cached, {
          headers: { "content-type": "application/wasm" },
        })
      : await fetcher(wasm.url, {
          cache: "force-cache",
          credentials: "omit",
          signal,
        });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const mime = response.headers.get("content-type")?.split(";")[0].trim();
    // Keep only the bounded disk copy; don't persist compiled/native instances.
    const saved =
      !cached && Number.isSafeInteger(wasm.byteSize) ? response.clone() : null;
    const verified = saved
      ? saved.arrayBuffer().then(async (bytes) => {
          if (
            bytes.byteLength !== wasm.byteSize ||
            (await sha256(bytes)) !== wasm.sha256
          )
            throw mismatch();
          // Disk persistence is best effort and outside the startup critical path.
          void Promise.resolve()
            .then(() => cache.write(wasm.sha256, bytes))
            .catch(() => {});
        })
      : Promise.resolve();
    if (!cached && !saved) throw mismatch();
    const compiled =
      typeof compiler.compileStreaming === "function" &&
      mime === "application/wasm"
        ? compiler.compileStreaming(response)
        : response.arrayBuffer().then((bytes) => compiler.compile(bytes));
    [wasmModule] = await Promise.all([compiled, verified]);
    signal?.throwIfAborted();
  } catch (cause) {
    preload.remove();
    signal?.throwIfAborted();
    throw new Error("播放器文件加载或校验失败，请刷新页面", { cause });
  }
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const cancel = () => {
      preload.remove(); script.remove(); reject(signal.reason);
    };
    script.src = glue.url.href;
    script.integrity = glue.integrity;
    script.crossOrigin = "anonymous";
    script.onload = () => {
      signal?.removeEventListener("abort", cancel);
      preload.remove();
      resolve();
    };
    script.onerror = () => {
      signal?.removeEventListener("abort", cancel);
      preload.remove();
      script.remove();
      reject(mismatch());
    };
    signal?.addEventListener("abort", cancel, { once: true });
    document.head.append(script);
  });
  signal?.throwIfAborted();
  const entryFunction = document.defaultView.miacode_preview_entry;
  if (typeof entryFunction !== "function") throw mismatch();
  return { identity, manifest, wasmModule, entryFunction };
}

export function decodeMaidata(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030", { fatal: true }).decode(bytes);
  }
}

export async function fetchVerified(
  resource,
  signal,
  fetcher = fetch,
  cache = assetCache,
) {
  const url = new URL(resource.url);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    !Number.isSafeInteger(resource.byteSize) ||
    resource.byteSize <= 0 ||
    !/^[a-f0-9]{64}$/.test(resource.sha256)
  )
    throw new Error("资源描述无效");
  signal?.throwIfAborted();
  // Only a current, authorized manifest can opt website assets into disk reuse.
  // No signed URL, token, manifest or account information is stored on disk.
  const cacheable =
    typeof resource.cacheScope === "string" &&
    resource.cacheScope &&
    Number.isFinite(Date.parse(resource.expiresAt)) &&
    Date.parse(resource.expiresAt) > Date.now();
  if (cacheable) {
    const cached = await cache.read(
      resource.sha256,
      resource.byteSize,
      resource.cacheScope,
    );
    signal?.throwIfAborted();
    if (cached) return cached;
  }
  const response = await fetcher(url, { signal, credentials: "omit" });
  if (!response.ok) throw new Error("资源读取失败，请重新加载谱面");
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== resource.byteSize)
    throw new Error("资源大小不匹配，请重新加载谱面");
  const sha = await sha256(bytes);
  if (sha !== resource.sha256) throw new Error("资源校验失败，请重新加载谱面");
  signal?.throwIfAborted();
  if (cacheable)
    void Promise.resolve()
      .then(() => cache.write(resource.sha256, bytes, resource.cacheScope))
      .catch(() => {});
  return bytes;
}

export function runtimeAsset(identity, manifest, path, baseUrl = import.meta.url) {
  const file = manifest.files.find(file => file.path === path);
  if (!file) throw new Error(`运行时资源缺失：${path}`);
  const url = rendererAssetUrl(baseUrl, file, identity.version);
  return { url: url.href, sha256: file.sha256, byteSize: file.byteSize };
}

export function fetchRuntimeAsset(resource, signal, priority = "auto") {
  return fetchVerified(resource, signal, (url, options) =>
    fetch(url, { ...options, cache: "force-cache", priority }));
}

export function registerRuntimeResource(module, bytes) {
  const pointer = module._malloc(bytes.byteLength);
  if (!pointer) throw new Error("运行时资源内存分配失败");
  let registered = false;
  try {
    module.HEAPU8.set(new Uint8Array(bytes), pointer);
    registered = Boolean(module.ccall("miacode_register_resource", "number", ["number"], [pointer]));
    if (!registered) throw new Error("运行时资源注册失败");
  } finally {
    // A registered QResource keeps using the allocation until the module exits.
    if (!registered) module._free(pointer);
  }
}

// Exactly one chart's prepared media. Difficulty changes reuse decoded music
// and verified PV bytes; switching charts/destroying drops the old reference.
export class PreviewMediaCache {
  constructor({ videoTimeoutMs = 30000, onVideoTimeout = () => {} } = {}) {
    this.videoTimeoutMs = previewPvTimeout(videoTimeoutMs);
    this.onVideoTimeout = onVideoTimeout;
    this.resetVideoTimeout();
  }
  videoKey(resource) {
    return JSON.stringify([resource.url, resource.sha256, resource.byteSize]);
  }
  async loadVideo(resource, signal, getBlob, prepare) {
    if (!resource) return null;
    signal?.throwIfAborted();
    const local = resource instanceof Blob;
    const key = local ? resource : this.videoKey(resource);
    const scope = this.videoTimeoutScope;
    const skipped = local ? scope.blobs : scope.urls;
    if (skipped.has(key)) return null;
    const controller = new AbortController();
    const cancelled = () => controller.abort(signal.reason);
    signal?.addEventListener("abort", cancelled, { once: true });
    let timedOut = false;
    const stopped = new Promise((_, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => reject(controller.signal.reason),
        { once: true },
      );
    });
    const cancelTimer = this.videoTimeoutMs === "unlimited" ? () => {} : scheduleTimeout(() => {
      timedOut = true;
      controller.abort(
        new DOMException(`PV loading exceeded ${this.videoTimeoutMs / 1000} seconds`, "TimeoutError"),
      );
    }, this.videoTimeoutMs);
    try {
      return await Promise.race([
        Promise.resolve()
          .then(() => getBlob(controller.signal))
          .then(async (blob) => {
            controller.signal.throwIfAborted();
            if (blob && prepare) await prepare(blob, controller.signal);
            controller.signal.throwIfAborted();
            return blob;
          }),
        stopped,
      ]);
    } catch (error) {
      if (!timedOut) throw error;
      if (scope === this.videoTimeoutScope) {
        this.resetVideoTimeout();
        (local ? this.videoTimeoutScope.blobs : this.videoTimeoutScope.urls).add(key);
      }
      this.onVideoTimeout();
      return null;
    } finally {
      cancelTimer();
      signal?.removeEventListener("abort", cancelled);
    }
  }
  clear() {
    this.entry = null;
    this.resetVideoTimeout();
  }
  resetVideoTimeout() {
    this.videoTimeoutScope = { urls: new Set(), blobs: new WeakSet() };
  }
  get skippedVideoUrls() { return this.videoTimeoutScope.urls; }
  load(
    resources,
    context,
    readBytes,
    signal,
    measure = async (_name, action) => action(),
    prepareVideo = null,
  ) {
    const kinds = ["maidata", "audio", "cover", "video"];
    const same = (a, b) =>
      a === b ||
      (a &&
        b &&
        typeof a.url === "string" &&
        a.url === b.url &&
        a.sha256 === b.sha256 &&
        a.byteSize === b.byteSize &&
        a.cacheScope === b.cacheScope);
    if (
      this.entry &&
      (!this.entry.videoTimedOut || signal === this.entry.signal) &&
      (this.entry.complete || !this.entry.signal?.aborted) &&
      kinds.every((kind) => same(resources[kind], this.entry.resources[kind]))
    ) {
      const cached = this.entry;
      if (!prepareVideo) return cached;
      return {
        ...cached,
        video: this.loadVideo(
          resources.video,
          signal,
          () => cached.video,
          prepareVideo,
        ),
      };
    }
    if (!same(resources.video, this.entry?.resources.video)) this.resetVideoTimeout();
    const resourceNames = {
      maidata: "谱面",
      audio: "音乐",
      cover: "封面",
      video: "PV",
    };
    const read = (kind, readSignal = signal) =>
      resources[kind]
        ? measure(kind === "video" ? "videoAssetRead" : `${kind}Read`, () =>
            readBytes(resources[kind], readSignal),
          ).catch((error) => {
            if (
              readSignal?.aborted ||
              ["AbortError", "TimeoutError"].includes(error.name)
            )
              throw error;
            const message =
              error instanceof TypeError
                ? "网络请求失败，请检查服务器是否运行、资源地址、浏览器离线/限速设置和跨域 CORS"
                : error.message;
            throw new Error(`${resourceNames[kind]}读取失败：${message}`, {
              cause: error,
            });
          })
        : Promise.resolve(null);
    let entry;
    const text = read("maidata").then((bytes) => {
      const decoded = decodeMaidata(bytes);
      entry.textReady = true;
      entry.complete = !!entry.mediaReady;
      return decoded;
    });
    const music = Promise.all([
      read("audio").then((bytes) =>
        bytes
          ? measure("audioDecode", () => context.decodeAudioData(bytes))
          : null,
      ),
      read("cover"),
    ]).then(([track, coverBytes]) => ({ track, coverBytes }));
    const resource = resources.video;
    // Download the entire PV before decoding/display. Only this branch has a
    // deadline, so a slow PV cannot cancel chart, music or cover preparation.
    const video = this.loadVideo(
      resource,
      signal,
      async (videoSignal) => {
        if (resource instanceof Blob)
          return measure("videoAssetRead", async () => resource);
        const videoBytes = await read("video", videoSignal);
        return new Blob([videoBytes], {
          type: resource.contentType ?? resource.type ?? "",
        });
      },
      prepareVideo,
    );
    const media = Promise.all([music, video]).then(
      ([{ track, coverBytes }, videoBlob]) => {
        entry.videoTimedOut = Boolean(resource && !videoBlob);
        entry.mediaReady = true;
        entry.complete = !!entry.textReady;
        return { track, coverBytes, videoBlob };
      },
    );
    entry = {
      resources: { ...resources },
      text,
      music,
      video,
      media,
      signal,
      complete: false,
    };
    this.entry = entry;
    // Handle both branches even if parsing fails before the media is awaited.
    for (const promise of [text, media])
      void promise.catch(() => {
        if (this.entry === entry) this.clear();
      });
    return entry;
  }
}

export function lowerBound(events, second, field = "second") {
  let start = 0,
    end = events.length;
  while (start < end) {
    const mid = (start + end) >>> 1;
    if (events[mid][field] < second) start = mid + 1;
    else end = mid;
  }
  return start;
}

// AudioContext is the clock authority, so display, song, and scheduled judgments
// remain aligned even if a render frame is delayed. Pausing stops all sources.
export class PreviewAudio {
  constructor(context) {
    this.context = context;
    this.buffers = new Map();
    this.voices = new Set();
    this.events = [];
    this.segments = [];
    this.offset = 0;
    this.duration = 0;
    this.playing = false;
    this.rate = 1;
    this.mixBuses = new Map();
  }
  setMix(gains) {
    for (const [kind, gain] of Object.entries(gains)) {
      let bus = this.mixBuses.get(kind);
      if (!bus) {
        bus = this.context.createGain();
        bus.connect(this.context.destination);
        this.mixBuses.set(kind, bus);
      }
      bus.gain.value = gain;
    }
  }
  currentSecond() {
    return this.playing
      ? Math.max(
          this.offset,
          Math.min(
            this.duration,
            this.offset + (this.context.currentTime - this.startedAt) * this.rate,
          ),
        )
      : this.offset;
  }
  stopSources() {
    for (const source of this.voices) {
      try {
        source.stop();
      } catch {}
      source.disconnect();
    }
    this.voices.clear();
  }
  pause() {
    this.offset = this.currentSecond();
    this.playing = false;
    this.stopSources();
  }
  seek(second) {
    const resume = this.playing;
    this.pause();
    this.offset = Math.max(0, Math.min(this.duration, second));
    if (resume) this.start();
  }
  setRate(rate) {
    const resume = this.playing;
    this.pause();
    this.rate = rate;
    if (resume) this.start();
  }
  replaceTimeline(events, segments) {
    for (const source of this.voices) if (source.kind !== "track") {
      try { source.stop(); } catch {}
      source.disconnect(); this.voices.delete(source);
    }
    this.events = events; this.segments = segments;
    this.eventIndex = lowerBound(events, this.currentSecond());
    this.segmentIndex = lowerBound(segments, this.currentSecond(), "endSecond");
    this.schedule();
  }
  start(startedAt = this.context.currentTime + 0.03) {
    if (this.playing) return;
    if (this.offset >= this.duration) this.offset = 0;
    this.startedAt = startedAt;
    this.playing = true;
    this.eventIndex = lowerBound(this.events, this.offset);
    this.segmentIndex = lowerBound(this.segments, this.offset, "endSecond");
    if (this.track && this.offset < this.track.duration)
      this.voice(
        this.track,
        this.offset,
        this.track.duration,
        this.offset,
        1,
        false,
        this.rate,
        "track",
      );
    this.schedule();
  }
  voice(buffer, start, end, sourceOffset, gain, loop = false, sourceRate = 1, kind = "judge") {
    if (
      !buffer ||
      end <= this.offset ||
      (!loop && sourceOffset >= buffer.duration)
    )
      return;
    const actualStart = Math.max(start, this.offset, this.currentSecond());
    const when = this.startedAt + (actualStart - this.offset) / this.rate;
    const offset = sourceOffset + (actualStart - start) / this.rate * sourceRate;
    if (actualStart >= end || (!loop && offset >= buffer.duration)) return;
    const source = this.context.createBufferSource();
    const volume = this.context.createGain();
    source.buffer = buffer;
    source.kind = kind;
    source.loop = loop;
    source.playbackRate.value = sourceRate;
    volume.gain.value = gain;
    source.connect(volume).connect(this.mixBuses.get(kind) ?? this.context.destination);
    this.voices.add(source);
    source.onended = () => {
      this.voices.delete(source);
      source.disconnect();
      volume.disconnect();
    };
    source.start(
      Math.max(this.context.currentTime, when),
      loop ? offset % buffer.duration : offset,
    );
    if (Number.isFinite(end))
      source.stop(
        Math.max(this.context.currentTime, this.startedAt + (end - this.offset) / this.rate),
      );
  }
  schedule() {
    if (!this.playing) return;
    const until = this.currentSecond() + 0.12 * this.rate;
    while (
      this.eventIndex < this.events.length &&
      this.events[this.eventIndex].second <= until
    ) {
      const event = this.events[this.eventIndex++];
      this.onSchedule?.(
        Math.max(0, this.currentSecond() - event.second) / this.rate * 1000,
      );
      const end =
        event.nextSameKindSecond > event.second
          ? event.nextSameKindSecond
          : Infinity;
      this.voice(
        this.buffers.get(event.file),
        event.second,
        end,
        0,
        event.gain,
        false,
        1,
        event.kind,
      );
    }
    while (
      this.segmentIndex < this.segments.length &&
      this.segments[this.segmentIndex].startSecond <= until
    ) {
      const span = this.segments[this.segmentIndex++];
      this.onSchedule?.(
        Math.max(0, this.currentSecond() - span.startSecond) / this.rate * 1000,
      );
      this.voice(
        this.buffers.get("touch_Hold_riser.wav") ??
          this.buffers.get("touchHold_riser.wav"),
        span.startSecond,
        span.endSecond,
        span.sourceOffsetSecond,
        1,
        true,
        1,
        "touchhold",
      );
    }
  }
  reset() {
    this.pause();
    this.track = null;
    this.events = [];
    this.segments = [];
    this.offset = 0;
    this.duration = 0;
  }
}
