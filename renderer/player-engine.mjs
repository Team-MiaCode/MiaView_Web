import { randomUuid, sha256Digest } from "./browser-crypto.mjs";
import {
  PreviewAudio,
  PreviewMediaCache,
  loadPreviewRuntime,
  fetchVerified,
  runtimeAsset,
  fetchRuntimeAsset,
  registerRuntimeResource,
} from "./runtime.mjs";
import { decodeSoundEffect } from "./sfx-decode.mjs";
import { pvTimeoutFromSearch } from "./pv-timeout.mjs";
import { httpUrl } from "./protocol.mjs";
import { DEFAULT_RESOLUTION, resolutionFromSearch, canvasResolution } from "./resolution.mjs";
import { DEFAULT_MAX_FPS, PreviewFrameLimiter, maxFpsFromSearch } from "./frame-rate.mjs";
import { PreviewDiagnostics } from "./diagnostics.mjs";
import { PerformanceTransport } from "./performance-transport.mjs";
import { DEFAULT_PLAYBACK, playbackSettings } from "./playback.mjs";
import { DEFAULT_LATENCY, latencySettings } from "./latency.mjs";
import { shortcutInput, matchesShortcut } from "./input-shortcut.mjs";
import { editorFeatures } from "./player-features.mjs";
import { seekVideo } from "./video-seek.mjs";
import { DEFAULT_PERFORMANCE, frameRateForMode, performanceSettings } from "./performance-settings.mjs";
import { VideoPresentation } from "./video-presentation.mjs";
import { nextAnimationFrame } from "./animation-frame.mjs";
import { synchronizeVideoClock } from "./video-clock.mjs";

// Each renderer document owns one engine; UI and SDK share its controller.
export function createPlayerEngine(view) {
  const lifetime = new AbortController();
  const resourcePacks = new Map();
  let disposed = false, frameRequest;
  let playbackRequest = 0;
  let playStartAbort;
  let seekPresentationAbort;
  let WIDTH = DEFAULT_RESOLUTION.width,
    HEIGHT = DEFAULT_RESOLUTION.height;

  const $ = (id) => document.getElementById(id);
  const fpsBadge = $("fps");
  const embedded = window.parent !== window;
  document.body.classList.toggle("embedded", embedded);
  document.body.classList.toggle("external-controls", new URLSearchParams(location.search).get("controls") === "0");
  let playback = { ...DEFAULT_PLAYBACK };
  let hidePv = false, loadedCover;
  let identity,
    module,
    chart,
    generation = 0,
    abort,
    videoUrl;
  let audio, defaultSettings, appearance, audioSettings, analysis, runtimeManifest;
  let previewDeferred = false;
  let loadedAudioResource, waveformTrack, exportJob;
  let waveformBuilds = 0, waveformBytes = 0, waveformScratchPeakBytes = 0;
  let introAudition,introOptions,introSaved;
  let introWasPlaying=false;
  let exportPreview, exportPreviewOptions, exportPreviewSaved;
  const exportSoundBytes = new Map();
  const importedAppearance = { skin: new Map(), outline: new Map(), font: new Map() };
  function rememberAppearance(kind, name, owner) {
    const assets = importedAppearance[kind];
    const owners = assets.get(name) ?? new Set();
    owners.add(owner ?? null);
    assets.set(name, owners);
  }
  let latency = { ...DEFAULT_LATENCY }, analyzedTrack;
  let video = $("stage-video");
  let performanceOptions = { ...DEFAULT_PERFORMANCE };
  let videoGeometry;
  const mediaGeometry = source => {
    const width = source.videoWidth || source.width, height = source.videoHeight || source.height;
    const key = `${width}:${height}:${WIDTH}:${HEIGHT}:${appearance.scaleMode}:${appearance.layoutSquareScale}`;
    if (videoGeometry?.key !== key) videoGeometry = { key,
      value: JSON.parse(call("miacode_media_geometry", "string", ["number", "number"], [width, height])) };
    return videoGeometry.value;
  };
  const videoPresentation = new VideoPresentation($("stage-pv"), mediaGeometry, error => fail(error), videoFrameReady);
  let renderedSecond = 0;
  let introVideoSecond = 0;
  let rafNow = 0;
  let pendingVideoSync = false;
  let coverState, coverPixelPointer = 0, coverPixelCapacity = 0;
  let coverPv, coverPvLoading;
  function createCoverPv(CoverPvFrames) {
    return new CoverPvFrames({ load: prepareVideo,
      upload: (key, image, seconds) => {
        if (!module) return false;
        if (!image) return Boolean(call("miacode_cover_pv_frame", "number", ["string", "number", "number", "number", "number", "number"], ["", 0, 0, 0, 0, 0]));
        if (image.data.byteLength > coverPixelCapacity) {
          if (coverPixelPointer) module._free(coverPixelPointer);
          coverPixelCapacity = image.data.byteLength; coverPixelPointer = module._malloc(coverPixelCapacity);
        }
        module.HEAPU8.set(image.data, coverPixelPointer);
        return Boolean(call("miacode_cover_pv_frame", "number", ["string", "number", "number", "number", "number", "number"],
          [key, coverPixelPointer, image.data.byteLength, image.width, image.height, seconds]));
      }, failed: coverMediaError });
  }
  async function getCoverPv() {
    if (coverPv) return coverPv;
    coverPvLoading ??= editorFeatures.coverPv().then(async ({ CoverPvFrames }) => {
      lifetime.signal.throwIfAborted();
      const frames = createCoverPv(CoverPvFrames);
      await frames.configure(performanceOptions);
      lifetime.signal.throwIfAborted();
      return coverPv = frames;
    }).finally(() => { coverPvLoading = null; });
    return coverPvLoading;
  }
  function coverMediaError(error) { if (error.name !== "AbortError") fail(error); }
  function updateCoverMedia(value) {
    coverState = value;
    void coverPv?.update(value).catch(coverMediaError);
  }
  const pvTimeoutMs = pvTimeoutFromSearch(location.search);
  const mediaCache = new PreviewMediaCache({
    videoTimeoutMs: pvTimeoutMs,
    onVideoTimeout: () => {
      diagnostics.count("videoLoadTimeouts");
      diagnostics.flush();
      emit("progress", {
        stage: `PV 加载超过 ${pvTimeoutMs / 1000} 秒，已停止加载并跳过`,
        progress: 0.65,
      });
    },
  });
  let frameLimiter,
    fpsSampleTime = 0,
    fpsSampleFrames = 0,
    ready = false,
    phase = "engine-load";
  const status = (text) => {
    $("status").textContent = text;
    $("status").hidden = !text;
  };
  let sdkEvents;
  let inputShortcuts = {}, heldShortcut;
  const emit = (type, payload) => {
    sdkEvents?.(type, payload);
  };
  const releaseShortcut = () => {
    if (!heldShortcut) return;
    emit("shortcutInput", { id: heldShortcut.id, phase: "keyup" }); heldShortcut = null;
  };
  let coverSeeking = false;
  const coverKeyCommand = (id, args = {}) => {
    const result = exportCall("miacode_cover_command", ["string"], [JSON.stringify({ id, args })]);
    updateCoverMedia(result);
    emit("coverChanged", result);
  };
  window.addEventListener("keydown", event => {
    if (!ready || !hasNative("miacode_cover_state") || !hasNative("miacode_cover_command") || !document.body.classList.contains("cover-view") || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    const state = exportCall("miacode_cover_state");
    if (state.layout.layers.find(layer => layer.key === state.activeLayerKey)?.kind !== "chartFrame") return;
    if (event.code === "Space") { if (!event.repeat) coverKeyCommand("cover.toggleActiveLayerPlayback"); }
    else if (["ArrowLeft", "ArrowRight"].includes(event.key)) { if (!event.repeat) { coverSeeking = true; coverKeyCommand("cover.beginActiveLayerKeySeek", { direction: event.key === "ArrowLeft" ? -1 : 1 }); } }
    else return;
    event.preventDefault(); event.stopImmediatePropagation();
  }, { capture: true, signal: lifetime.signal });
  window.addEventListener("keyup", event => {
    if (coverSeeking && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
      coverSeeking = false;
      if (hasNative("miacode_cover_command")) coverKeyCommand("cover.endActiveLayerKeySeek");
    }
  }, { capture: true, signal: lifetime.signal });
  window.addEventListener("blur", () => {
    if (coverSeeking) {
      coverSeeking = false;
      if (hasNative("miacode_cover_command")) coverKeyCommand("cover.endActiveLayerKeySeek");
    }
  }, { signal: lifetime.signal });
  window.addEventListener("keydown", event => {
    if (!chart || event.isComposing) return;
    const input = shortcutInput(event);
    const candidates = Object.entries(inputShortcuts).filter(([,binding]) => matchesShortcut(binding,input));
    if (!candidates.length) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (candidates.length !== 1) return;
    const id = candidates[0][0];
    if (id === "preview.play_pause_global" && event.repeat) return;
    if (id === "preview.pause_display_hold") {
      if (heldShortcut) return;
      heldShortcut = { id, key: input.key };
    }
    emit("shortcutInput", { id, phase: "keydown" });
  }, { capture: true, signal: lifetime.signal });
  window.addEventListener("keyup", event => {
    if (heldShortcut?.key === shortcutInput(event).key) releaseShortcut();
  }, { capture: true, signal: lifetime.signal });
  window.addEventListener("blur", releaseShortcut, { signal: lifetime.signal });
  const performanceTransport = new PerformanceTransport({
    publish: (report) => emit("performance", report),
  });
  const diagnosticContext = () => ({
    ready,
    loaded: Boolean(chart),
    phase,
    playing: Boolean(introAudition?.playing || audio?.playing),
    visible: !document.hidden,
    currentTime: audio?.currentSecond() ?? 0,
    difficultyId: chart?.difficultyId ?? null,
    noteCount: chart?.noteCount ?? 0,
    resolution: { width: WIDTH, height: HEIGHT },
    maxFps: frameLimiter?.maxFps ?? DEFAULT_MAX_FPS,
    pvTimeoutMs,
    hasVideo: Boolean(video.src),
    videoPipeline: video.src ? videoPresentation.decoder ? "software-canvas" : "browser-canvas" : "none",
    videoPresentedFrames: videoPresentation.frames,
    videoWidth: video.videoWidth,
    videoHeight: video.videoHeight,
    videoDecodedFrames:
      videoPresentation.decoder ? null : video.getVideoPlaybackQuality?.().totalVideoFrames ?? null,
    videoDroppedFrames:
      videoPresentation.decoder ? null : video.getVideoPlaybackQuality?.().droppedVideoFrames ?? null,
    wasmHeapBytes: module?.HEAPU8?.byteLength ?? 0,
    presentedFrames: ready
      ? module.ccall("miacode_frame_count", "number", [], [])
      : 0,
    playerVersion: identity?.version ?? null,
    sourceRevision: identity?.sourceRevision ?? null,
    settings: ready
      ? JSON.parse(module.ccall("miacode_settings", "string", [], []))
      : null,
  });
  let reportSequence = 0;
  const publishDiagnostic = (report) => {
    report.sequence = ++reportSequence;
    void performanceTransport.send(report);
  };
  const diagnostics = new PreviewDiagnostics({
    initializationOnly: true,
    context: diagnosticContext,
    publish: publishDiagnostic,
  });
  const playbackDiagnostics = new PreviewDiagnostics({
    playbackOnly: true,
    playbackActive: () => Boolean(chart && audio?.playing),
    context: diagnosticContext,
    publish: publishDiagnostic,
  });
  function diagnosticSnapshot() {
    diagnostics.flush();
    const snapshot = diagnostics.snapshot();
    return {
      ...snapshot,
      wasmAllocatedBytes: ready ? call("miacode_allocated_bytes", "number", [], []) : 0,
      hudFontCacheEntries: ready ? call("miacode_hud_font_cache_entries", "number", [], []) : 0,
      waveform: { builds: waveformBuilds, retainedBytes: waveformBytes, scratchPeakBytes: waveformScratchPeakBytes },
      appearance: Object.fromEntries(Object.entries(importedAppearance).map(([kind, assets]) => [kind, assets.size])),
      reports: [...snapshot.reports, ...playbackDiagnostics.snapshot().reports]
        .sort((a, b) => a.sequence - b.sequence).slice(-snapshot.historyLimit),
    };
  }
  function setDiagnostics(enabled) {
    diagnostics.setEnabled(enabled);
    playbackDiagnostics.setEnabled(enabled && Boolean(chart) && Boolean(introAudition?.playing||audio?.playing));
    return diagnosticSnapshot();
  }
  diagnostics.setEnabled(
    new URLSearchParams(location.search).get("diagnostics") !== "0",
  );
  const elapsed = () =>
    Math.max(0, Math.round((audio?.currentSecond() ?? 0) * 1000));
  let lastTimeUpdate = -Infinity;
  const statistics = () => ready && chart ? JSON.parse(call("miacode_statistics", "string", [], []))
    : { statistics: [], statisticsAvailable: false };
  const updateTransport = (force = true) => {
    const currentTime = exportPreview?.position() ?? audio?.currentSecond() ?? 0;
    const duration = audio?.duration ?? 0;
    const now = performance.now();
    if (force || now - lastTimeUpdate >= 100) {
      lastTimeUpdate = now;
      emit("timeupdate", { currentTime, duration, minimum: exportPreview?.minimum ?? 0, auditionPlaying: Boolean(exportPreview?.audition && exportPreview.playing), playing: exportPreview?.playing ?? audio?.playing ?? false, rate: playback.rate, ...statistics() });
    }
  };
  const fail = (error) => {
    playbackDiagnostics.setEnabled(false);
    diagnostics.error(phase, error);
    phase = "error";
    diagnostics.flush();
    audio?.pause();
    video.pause();
    status(
      error instanceof Error ? error.message : "播放器加载失败，请刷新后重试",
    );
    emit("error", {
      code: "MIACODE_PREVIEW_FAILED",
      message: $("status").textContent,
      elapsedMs: elapsed(),
    });
  };
  function resize() {
    const scale = Math.min(
      $("stage").clientWidth / WIDTH,
      $("stage").clientHeight / HEIGHT,
    );
    $("viewport").style.transform = `scale(${scale})`;
    $("viewport").style.left =
      `${($("stage").clientWidth - WIDTH * scale) / 2}px`;
    $("viewport").style.top =
      `${($("stage").clientHeight - HEIGHT * scale) / 2}px`;
  }
  function setSurfaceSize(width, height) {
    WIDTH = width;
    HEIGHT = height;
    document.documentElement.style.setProperty("--preview-width", `${width}px`);
    document.documentElement.style.setProperty("--preview-height", `${height}px`);
    document.documentElement.style.setProperty("--preview-aspect", `${width} / ${height}`);
    module?.qtResizeContainerElement($("qt-screen"));
    resize();
  }
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe($("stage"));
  resize();
  // Qt measures its screen through getBoundingClientRect. Keep that measurement
  // in the fixed export coordinate system; the outer viewport alone scales the
  // finished canvas. Otherwise Qt would resize to the already-scaled rectangle
  // and the browser would apply the scale a second time, clipping the scene.
  const screen = $("qt-screen");
  screen.tabIndex = 0;
  screen.addEventListener("pointerdown", () => {
    screen.focus({ preventScroll: true });
  }, true);
  // This isolated renderer document represents a caller-sized export surface,
  // not a native HiDPI desktop. Qt's WASM platform reads window.devicePixelRatio
  // directly; pin it here so Retina/browser zoom cannot multiply the framebuffer.
  Object.defineProperty(window, "devicePixelRatio", {
    configurable: true,
    get: () => 1,
  });
  const actualScreenRect = screen.getBoundingClientRect.bind(screen);
  screen.getBoundingClientRect = () => {
    const position = actualScreenRect();
    return new DOMRect(position.x, position.y, WIDTH, HEIGHT);
  };
  let lastTouchPoint;
  const hasNative = name => typeof module?.[`_${name}`] === "function";

  function touchPointer(event, phase) {
    if (!ready || !hasNative("miacode_touch_pointer") || !appearance?.touchPadAuthoringShortcut || !appearance.touchPadAuthoringContext) return;
    const rect = actualScreenRect();
    const point = { phase, x: (event.clientX - rect.x) * WIDTH / rect.width,
      y: (event.clientY - rect.y) * HEIGHT / rect.height,
      ctrl: event.ctrlKey, shift: event.shiftKey, button: event.button };
    lastTouchPoint = point;
    const result = JSON.parse(call("miacode_touch_pointer", "string", ["string"], [JSON.stringify(point)]));
    if (result.action) emit("touchPadAuthoring", result);
    if (event.ctrlKey && [0, 2].includes(event.button)) event.preventDefault();
  }
  for (const [name, phase] of [["pointermove", "move"], ["pointerdown", "press"], ["pointerup", "release"], ["pointerleave", "leave"], ["pointercancel", "leave"]])
    screen.addEventListener(name, event => touchPointer(event, phase), { capture: true });
  screen.addEventListener("contextmenu", event => {
    if (appearance?.touchPadAuthoringShortcut && appearance.touchPadAuthoringContext && event.ctrlKey) event.preventDefault();
  });
  document.addEventListener("keyup", event => {
    if (event.key === "Control" && ready && lastTouchPoint && hasNative("miacode_touch_pointer"))
      call("miacode_touch_pointer", "string", ["string"], [JSON.stringify({ ...lastTouchPoint, phase: "leave", ctrl: false })]);
  }, { signal: lifetime.signal });
  window.addEventListener("blur", () => {
    if (ready && lastTouchPoint && hasNative("miacode_touch_pointer"))
      call("miacode_touch_pointer", "string", ["string"], [JSON.stringify({ ...lastTouchPoint, phase: "leave", ctrl: false })]);
  }, { signal: lifetime.signal });

  const boot = (async () => {
    const resolution = resolutionFromSearch(location.search);
    frameLimiter = new PreviewFrameLimiter(maxFpsFromSearch(location.search));
    const frameRateMode = [30, 60, 120, "unlimited"].indexOf(frameLimiter.maxFps);
    performanceOptions.canvasFrameRateMode = frameRateMode < 0 ? null : frameRateMode;
    setSurfaceSize(resolution.width, resolution.height);
    const runtime = await diagnostics.measureAsync("engineLoad", () =>
      loadPreviewRuntime(import.meta.url, undefined, undefined, undefined, undefined, lifetime.signal),
    );
    lifetime.signal.throwIfAborted();
    identity = runtime.identity;
    runtimeManifest = runtime.manifest;
    phase = "engine-init";
    diagnostics.flush();
    module = await diagnostics.measureAsync("engineInit", () =>
      window.qtLoad({
        qt: {
          entryFunction: runtime.entryFunction,
          module: Promise.resolve(runtime.wasmModule),
          containerElements: [$("qt-screen")],
          fontDpi: 96,
          onExit: () => fail(new Error("播放器已退出，请刷新页面")),
        },
      }),
    );
    lifetime.signal.throwIfAborted();
    const configured = JSON.parse(
      call(
        "miacode_set_resolution",
        "string",
        ["number", "number"],
        [WIDTH, HEIGHT],
      ),
    );
    if (configured.error) throw new Error(configured.error);
    defaultSettings = JSON.parse(call("miacode_settings", "string", [], []));
    audioSettings = JSON.parse(call("miacode_audio_command", "string", ["string"], [JSON.stringify({ id: "audio.getSettings" })]));
    appearance = defaultSettings;
    fpsBadge.hidden = !appearance.showDebugInfo;
    // Qt's queued window geometry can outlive a caller resize. The renderer
    // owns this single frameless surface; keep its DOM and framebuffer at the
    // caller's logical size while the outer viewport handles browser scaling.
    const qtStyle = document.createElement("style");
    qtStyle.textContent = `.qt-decorated-window.frameless, .qt-window, .qt-window-canvas {
      width: var(--preview-width) !important; height: var(--preview-height) !important;
    } .qt-decorated-window.frameless { left: 0 !important; top: 0 !important; }`;
    screen.querySelector("#qt-shadow-container").shadowRoot.append(qtStyle);
    module.onCoverChanged = value => { const state = JSON.parse(value); updateCoverMedia(state); emit("coverChanged", state); };
    module.onCoverPlaybackChanged = value => {
      const state = JSON.parse(value);
      if (coverState) {
        Object.assign(coverState, state);
        const layer = coverState.layout.layers.find(layer => layer.key === state.activeLayerKey);
        if (layer) layer.frameSeconds = state.frameSeconds;
        void coverPv?.update(coverState).catch(coverMediaError);
      }
      emit("coverPlaybackChanged", state);
    };
    let lastPresentation;
    module.onPreviewFrame = (now, renderStarted, second) => {
      renderedSecond = introAudition ? introVideoSecond : second;
      // Paused updates have no subsequent frame to retry a rate-limited draw.
      const targetSecond = exportPreview ? exportPreview.mediaSecond ?? 0 : introAudition ? introVideoSecond : audio?.currentSecond() ?? second;
      const forceDraw = !(exportPreview?.playing || introAudition?.playing || audio?.playing) || pendingVideoSync;
      presentVideo(now, forceDraw);
      if (pendingVideoSync && Math.abs(second - targetSecond) <= 0.05) pendingVideoSync = false;
      if (!playbackDiagnostics.enabled || !(exportPreview?.playing || introAudition?.playing || audio?.playing)) {
        lastPresentation = undefined;
        return;
      }
      if (lastPresentation !== undefined) playbackDiagnostics.record("presentInterval", now - lastPresentation);
      playbackDiagnostics.record("renderWork", now - renderStarted);
      lastPresentation = now;
    };
    phase = "engine-warmup";
    await diagnostics.measureAsync("engineWarmup", async () => {
      // Qt renders asynchronously. Ready requires a submitted transparent draw.
      while (!call("miacode_firework_ready", "number", [], [])) {
        await nextAnimationFrame(lifetime.signal);
      }
    });
    fpsSampleTime = performance.now();
    fpsSampleFrames = call("miacode_frame_count", "number", [], []);
    ready = true;
    phase = "ready";
    diagnostics.flush();
    status("");
  })().catch((error) => {
    if (!disposed) fail(error);
    throw error;
  });
  // Keep startup rejection handled before the first host/file message arrives.
  void boot.catch(() => {});

  let hudFontsSignaled = false;
  function ensureResourcePack(name, signal = lifetime.signal) {
    signal.throwIfAborted();
    let pending = resourcePacks.get(name);
    if (!pending) {
      pending = (async () => {
        const asset = runtimeAsset(identity, runtimeManifest, `miacode-${name}.rcc`);
        const bytes = await fetchRuntimeAsset(asset, lifetime.signal, name === "hud" ? "low" : "auto");
        registerRuntimeResource(module, bytes);
        if (name === "hud") {
          hudFontsSignaled = true;
          call("miacode_hud_fonts_ready", null, [], []);
        }
        if (name === "skins") call("miacode_builtin_skins_ready", null, [], []);
      })().catch(error => {
        resourcePacks.delete(name);
        throw error;
      });
      resourcePacks.set(name, pending);
    }
    if (signal === lifetime.signal) return pending;
    return new Promise((resolve, reject) => {
      const cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      void pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
    });
  }

  const HUD_AREA_FLAGS = [
    ["timestamp", s => Boolean(s.showTimestamp)],
    ["chart_info", s => Boolean(s.showChartInfoHud)],
    ["object_stats", s => Boolean(s.showObjectStatsHud)],
    ["debug_info", s => Boolean(s.showDebugInfo)],
    ["center_display", s => Number(s.centerDisplay ?? 0) !== 0],
  ];
  function activeHudAreas(settings = {}) {
    const merged = { ...appearance, ...settings };
    return HUD_AREA_FLAGS.filter(([, enabled]) => enabled(merged)).map(([area]) => area);
  }
  function usesHud(settings = {}) {
    return activeHudAreas(settings).length > 0;
  }

  function loadHudFonts() {
    const areas = activeHudAreas();
    if (!areas.length) return;
    const fontPaths = appearance?.hudFontPaths ?? {};
    if (areas.every(area => typeof fontPaths[area] === "string" && fontPaths[area].trim().length > 0)) {
      if (!hudFontsSignaled && ready) {
        hudFontsSignaled = true;
        call("miacode_hud_fonts_ready", null, [], []);
      }
      return;
    }
    void ensureResourcePack("hud").catch(error => {
      if (!disposed) emit("error", { code: "HUD_RESOURCE_FAILED", message: error.message });
    });
  }

  function loadChartResources(signal) {
    return Promise.all([ensureResourcePack("slides", signal), ensureResourcePack("skins", signal)]);
  }

  const callMetrics = {
    miacode_load: "chartParse",
    miacode_background: "backgroundDecode",
  };

  function call(name, result, args, values) {
    if (!diagnostics.enabled || phase !== "chart-load")
      return module.ccall(name, result, args, values);
    const metric = callMetrics[name];
    const action = () => module.ccall(name, result, args, values);
    return metric ? diagnostics.measure(metric, action) : action();
  }
  function pause() {
    ++playbackRequest;
    playStartAbort?.abort();
    seekPresentationAbort?.abort();
    if (exportPreview) { exportPreview.audition = null; exportPreview.pause(); updateTransport(); return; }
    if(introAudition){introAudition.pause();return;}
    if (!audio) return;
    diagnostics.flush();
    playbackDiagnostics.setEnabled(false);
    audio.pause();
    if (ready) call("miacode_set_playing", null, ["number"], [0]);
    video.pause();
    if (ready && chart) {
      call("miacode_seek", null, ["number"], [audio.offset]);
    }
    updateTransport();
    emit("paused", { elapsedMs: elapsed() });
  }
  async function play() {
    if (exportPreview) { await exportPreview.play(); updateTransport(); return; }
    if(introAudition)return introAudition.play();
    if (!chart || audio.playing) return;
    const request = ++playbackRequest;
    const controller = playStartAbort = new AbortController();
    const signal = AbortSignal.any([abort.signal, controller.signal]);
    let cancel;
    const cancelled = new Promise(resolve => { cancel = () => resolve(false); });
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const resumed = await Promise.race([audio.context.resume().then(() => true), cancelled]);
      if (!resumed || request !== playbackRequest || disposed) return;
      if (playback.rangePlaybackEnabled && (audio.offset < playback.exportStartSeconds || audio.offset >= playback.exportEndSeconds))
        seek(playback.exportStartSeconds);
      diagnostics.flush();
      if (video.src && !hidePv && !performanceOptions.videoDecodePrefersSoftware) {
        await seekVideo(video, audio.offset, signal);
        video.playbackRate = playback.rate;
        video.pause();
      }
      if (video.src && !hidePv) {
        pendingVideoSync = true;
        await videoPresentation.ready(audio.offset, signal);
        if (pendingVideoSync) {
          await presentVideo(rafNow || performance.now(), true);
          pendingVideoSync = false;
        }
      }
      if (request !== playbackRequest || disposed) return;
      const immediateVideo = Boolean(video.src && !hidePv && !performanceOptions.videoDecodePrefersSoftware && !video.ended);
      audio.start(immediateVideo ? audio.context.currentTime + 0.005 : undefined);
      if (immediateVideo) {
        video.playbackRate = playback.rate;
        void video.play().catch(() => {});
      }
      call("miacode_set_playing", null, ["number"], [1]);
      playbackDiagnostics.setEnabled(diagnostics.enabled);
      status("");
      emit("playing", { elapsedMs: elapsed() });
      updateTransport();
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
      if (playStartAbort === controller) playStartAbort = null;
    }
  }
  function positionVideo(second) {
    const target = Math.min(Math.max(0, second), Math.max(0, video.duration - .000001));
    if (video.seeking || Math.abs(video.currentTime - target) >= .000001) {
      videoPresentation.beginSeek(); video.currentTime = target;
    }
  }
  function seek(second) {
    if (!chart) return;
    if (exportPreview) { exportPreview.seek(second); updateTransport(); return; }
    audio.seek(second);
    call("miacode_seek", null, ["number"], [audio.offset]);
    if (video.src) pendingVideoSync = true;
    if (video.src && !performanceOptions.videoDecodePrefersSoftware) positionVideo(audio.offset);
    updateTransport();
  }
  function clearInput() {
    videoPresentation.clear();
    pendingVideoSync = false;
    releaseShortcut();
    latency.onPage = false; analyzedTrack = null;
    playbackDiagnostics.setEnabled(false);
    audio?.reset();
    if (ready) call("miacode_set_playing", null, ["number"], [0]);
    playback = { ...DEFAULT_PLAYBACK, rate: playback.rate };
    video.hidden = true;
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    videoUrl = null;
    chart = null;
    loadedCover = undefined;
    loadedAudioResource = undefined;
    view.chart?.(null);
    if (!disposed) updateTransport();
    if (module) {
      clearWaveform();
      if (hasNative("miacode_latency_samples"))
        call("miacode_latency_samples", null, ["number", "number", "number"], [0, 0, 0]);
      call("miacode_background", "number", ["number", "number"], [0, 0]);
    }
  }
  async function bytes(resource, signal) {
    signal?.throwIfAborted();
    if (resource instanceof Blob) return resource.arrayBuffer();
    if (typeof resource.text === "string")
      return new TextEncoder().encode(resource.text).buffer;
    if (resource.sha256 !== undefined || resource.byteSize !== undefined)
      return fetchVerified(resource, signal);
    const response = await fetch(httpUrl(resource.url), {
      signal,
      credentials: "omit",
    });
    if (!response.ok) throw new Error(`资源读取失败（HTTP ${response.status}）`);
    return response.arrayBuffer();
  }
  async function prepareVideo(resource, signal, target = video) {
    if (!resource) return;
    signal.throwIfAborted();
    const url = URL.createObjectURL(resource);
    target.crossOrigin = "anonymous";
    target.preload = "auto";
    try {
      await new Promise((resolve, reject) => {
        const loaded = () => finish();
        const failed = () =>
          finish(new Error("背景视频无法解码，请换用浏览器支持的视频或图片"));
        const cancelled = () => {
          finish(signal.reason ?? new DOMException("Aborted", "AbortError"));
          target.pause(); target.removeAttribute("src"); target.load();
        };
        function finish(error) {
          target.removeEventListener("loadeddata", loaded);
          target.removeEventListener("error", failed);
          signal.removeEventListener("abort", cancelled);
          if (error) reject(error);
          else resolve();
        }
        target.addEventListener("loadeddata", loaded, { once: true });
        target.addEventListener("error", failed, { once: true });
        signal.addEventListener("abort", cancelled, { once: true });
        target.src = url;
        target.load();
      });
      return url;
    } catch (error) {
      target.pause(); target.removeAttribute("src"); target.load(); URL.revokeObjectURL(url);
      throw error;
    }
  }
  function clearWaveform() {
    if (!waveformTrack || !hasNative("miacode_waveform_begin")) return;
    call("miacode_waveform_begin", null, ["number", "number"], [0, 0]);
    waveformTrack = null;
    waveformBytes = 0;
  }
  async function ensureWaveform() {
    const track = audio?.track;
    if (!track || track === waveformTrack || !hasNative("miacode_waveform_begin")) return;
    const channels = Array.from({ length: track.numberOfChannels }, (_, index) => track.getChannelData(index));
    const blockSize = Math.min(track.length, 16384);
    const scratchBytes = blockSize * Float32Array.BYTES_PER_ELEMENT;
    const revision = generation;
    call("miacode_waveform_begin", null, ["number", "number"], [track.length, track.duration]);
    const pointer = module._malloc(scratchBytes);
    if (!pointer) {
      call("miacode_waveform_begin", null, ["number", "number"], [0, 0]);
      throw new Error("时间轴波形缓冲分配失败");
    }
    try {
      let buffer = new Float32Array(module.HEAPU8.buffer, pointer, blockSize);
      for (let first = 0; first < track.length; first += blockSize) {
        if (first && first % (blockSize * 32) === 0 && !document.hidden) {
          await new Promise(resolve => setTimeout(resolve, 0));
          lifetime.signal.throwIfAborted();
          if (revision !== generation) throw new DOMException("波形构建取消", "AbortError");
          if (buffer.buffer !== module.HEAPU8.buffer) buffer = new Float32Array(module.HEAPU8.buffer, pointer, blockSize);
        }
        const count = Math.min(blockSize, track.length - first);
        for (let index = 0; index < count; index++) {
          let sample = 0;
          for (const channel of channels) sample = Math.fround(sample + channel[first + index] / channels.length);
          buffer[index] = sample;
        }
        call("miacode_waveform_add", null, ["number", "number"], [pointer, count]);
      }
      waveformBytes = call("miacode_waveform_finish", "number", [], []);
      waveformScratchPeakBytes = Math.max(waveformScratchPeakBytes, scratchBytes);
      waveformBuilds++;
      waveformTrack = track;
    } catch (error) {
      call("miacode_waveform_begin", null, ["number", "number"], [0, 0]);
      throw error;
    } finally { module._free(pointer); }
  }
  async function setBackground(data) {
    if (!data) { call("miacode_background", "number", ["number", "number"], [0, 0]); return; }
    const pointer = module._malloc(data.byteLength);
    try {
      module.HEAPU8.set(new Uint8Array(data), pointer);
      if (
        !call(
          "miacode_background",
          "number",
          ["number", "number"],
          [pointer, data.byteLength],
        )
      )
        throw new Error("背景图片无法解码");
    } finally {
      module._free(pointer);
    }
  }
  async function load(resources, difficultyId) {
    if (exportPreview) await setExportPreview({ enabled: false });
    const pending = diagnostics.measureAsync("chartLoad", () =>
      loadChart(resources, difficultyId),
    );
    const token = generation;
    try {
      const result = await pending;
      if (token !== generation) throw new DOMException("谱面加载已取消", "AbortError");
      diagnostics.flush();
      return result;
    } catch (error) {
      if (token === generation) abort?.abort();
      throw error;
    }
  }
  function cancelLoad() {
    if (phase !== "chart-load") return;
    ++generation;
    abort?.abort(new DOMException("谱面加载已取消", "AbortError"));
    phase = "ready";
  }
  async function loadChart(resources, difficultyId) {
    previewDeferred = false;
    if (coverState) {
      if (coverState.chartFramePlaying) exportCall("miacode_cover_command", ["string"], [JSON.stringify({ id: "cover.toggleActiveLayerPlayback", args: {} })]);
      coverPv?.clear(); coverState = null;
    }
    const token = ++generation;
    const loadStart = performance.now();
    abort?.abort();
    abort = new AbortController();
    const signal = abort.signal;
    clearInput();
    phase = "chart-load";
    status("正在加载谱面…");
    emit("progress", { stage: "正在加载谱面", progress: 0.05 });
    await boot;
    if (token !== generation) return;
    // A detached window uses the initiating document's audio permission. The
    // context still belongs to this engine and is closed with its resources.
    const audioWindow = new URLSearchParams(location.search).get("audioContextOwner") === "opener" ? window.parent.opener : window;
    if (!audioWindow || audioWindow.location.origin !== location.origin) throw new Error("音频所属窗口需要与预览同源");
    const AudioContextClass = audioWindow.AudioContext ?? audioWindow.webkitAudioContext;
    if (!AudioContextClass) throw new Error("当前浏览器需要启用 WebAudio 才能播放谱面");
    audio ??= new PreviewAudio(new AudioContextClass());
    audio.setMix(audioSettings.gains);
    audio.onSchedule = (lateMs) => {
      playbackDiagnostics.record("audioScheduleLate", lateMs);
      if (lateMs > 5) playbackDiagnostics.count("audioLateEvents");
    };
    const resourceSteps = new Set([
      "maidataRead",
      "audioRead",
      "audioDecode",
      "coverRead",
      "videoAssetRead",
      "videoReady",
    ]);
    const step = (kind, resource, action) =>
      diagnostics.measureLoadingStep(kind, resource, token, loadStart, action);
    const measure = (name, action) =>
      diagnostics.measureAsync(name, () =>
        resourceSteps.has(name) ? step(name, "", action) : action(),
      );
    const prepared = mediaCache.load(
      resources,
      audio.context,
      bytes,
      signal,
      measure,
      (blob, videoSignal) =>
        measure("videoReady", async () => {
          const preparedUrl = await prepareVideo(blob, videoSignal);
          if (token !== generation || disposed) {
            if (preparedUrl) URL.revokeObjectURL(preparedUrl);
            return;
          }
          videoUrl = preparedUrl;
        }),
    );
    const videoReady = prepared.video;
    // Parsing can fail before the concurrently buffered video is awaited.
    void videoReady.catch(() => {});
    const [text] = await Promise.all([prepared.text, loadChartResources(signal)]);
    if (token !== generation) return;
    status("正在解析谱面…");
    emit("progress", { stage: "正在解析谱面", progress: 0.15 });
    const parsed = JSON.parse(
      call(
        "miacode_load",
        "string",
        ["string", "number", "string"],
        [text, difficultyId ?? 0, resources.filePath || ""],
      ),
    );
    if (parsed.error) throw new Error(parsed.error);
    if (document.body.classList.contains("cover-view")) {
      document.body.classList.remove("cover-view");
      const resolution = resolutionFromSearch(location.search);
      setSurfaceSize(resolution.width, resolution.height);
    }
    status("正在加载音乐、音效和背景…");
    emit("progress", { stage: "正在加载音乐、音效和背景", progress: 0.3 });
    const [{ track, coverBytes }] = await measure("musicAndSfxReady", () =>
      Promise.all([prepared.music, prepareEffects(parsed, signal, step)]),
    );
    if (token !== generation) return;
    if (resources.video) {
      status("正在准备背景视频…");
      emit("progress", { stage: "正在准备背景视频", progress: 0.65 });
    }
    const [, videoBlob] = await Promise.all([
      setBackground(coverBytes),
      videoReady,
    ]);
    if (token !== generation) return;
    const decoder = await videoPresentation.prepare(videoBlob);
    if (token !== generation) { decoder?.close(); return; }
    videoPresentation.commit(video, videoBlob, decoder);
    videoPresentation.setRate(introAudition ? 1 : playback.rate);
    if (videoBlob) {
      call("miacode_external_video", null, ["number"], [Number(!hidePv)]);
      video.hidden = hidePv;
      if (hidePv) await setBackground(coverBytes);
    }
    if (token !== generation) return;
    loadedCover = coverBytes;
    loadedAudioResource = resources.audio;
    chart = parsed;
    audio.track = track;
    audio.events = audioSettings.breakSlideTailCheerMuted ? parsed.sfxMutedTail : parsed.sfx;
    audio.segments = parsed.touchholdSegments;
    audio.duration = Math.max(parsed.duration, track?.duration ?? 0);
    audio.rate = playback.rate;
    playback.exportEndSeconds = audio.duration;
    emit("playbackChanged", { ...playback });
    updateTransport();
    phase = "ready";
    view.chart?.(parsed);
    emit("progress", { stage: "资源已就绪", progress: 1 });
    status("");
    emit("paused", { elapsedMs: 0 });
    loadHudFonts();
  }

  let previewSoundTiming;
  async function prepareEffects(parsed, signal = abort?.signal ?? lifetime.signal, step = (_kind, _file, operation) => operation()) {
    const files = new Set(parsed.sfx.map(event => event.file).filter(Boolean));
    if (parsed.touchholdSegments.length) files.add("touch_Hold_riser.wav");
    const indexed = new Map(runtimeManifest.files.filter(({ path }) => path.startsWith("sfx/"))
      .map(file => [file.path, file]));
    const sounds = [...files].filter(file => !audio.buffers.has(file)).map(file => {
      const logicalPath = `sfx/${file}`;
      const compressedPath = logicalPath.replace(/\.wav$/, ".mp3");
      const compressed = indexed.has(compressedPath);
      return { file, compressed, path: compressed ? compressedPath : logicalPath };
    });
    if (sounds.some(sound => sound.compressed) && !previewSoundTiming)
      previewSoundTiming = await fetchRuntimeAsset(runtimeAsset(identity, runtimeManifest, "sfx/timing.json"), signal)
        .then(bytes => JSON.parse(new TextDecoder().decode(bytes)));
    await Promise.all(sounds.map(async ({ file, path, compressed }) => {
      const data = await step("sfxRead", file, () =>
        fetchRuntimeAsset(runtimeAsset(identity, runtimeManifest, path), signal));
      const timing = compressed ? previewSoundTiming[path.slice("sfx/".length)] : undefined;
      if (compressed && !timing) throw new Error(`音效时序缺失：${file}`);
      const decoded = await step("sfxDecode", file, () => decodeSoundEffect(audio.context, data, timing));
      signal.throwIfAborted();
      audio.buffers.set(file, decoded);
    }));
  }
  function latencyScene(settings) {
    return JSON.parse(call("miacode_latency_scene", "string", ["string"], [JSON.stringify({ ...settings, duration: audio?.track?.duration ?? 0 })]));
  }
  function activeAudioGains() {
    return latency.onPage ? JSON.parse(call("miacode_latency_mix", "string", ["number"], [latency.sfxVolumePercent])) : audioSettings.gains;
  }
  async function setLatency(changes) {
    const next = latencySettings(latency, changes);
    if (next.onPage && !JSON.parse(call("miacode_document", "string", [], [])).hasDocument) throw new Error("请打开谱面");
    if (!next.onPage && !latency.onPage) { latency = next; return previewState(); }
    if (Object.keys(changes).every(key => key === "sfxVolumePercent") && Object.keys(changes).length) {
      latency = next; audio?.setMix(activeAudioGains()); return previewState();
    }
    const changedPage = next.onPage !== latency.onPage;
    if (changedPage) pause();
    const second = audio?.currentSecond() ?? 0;
    const parsed = latencyScene(next);
    if (parsed.error && next.onPage) throw new Error(parsed.error);
    latency = next;
    if (audio) audio.setMix(activeAudioGains());
    if (parsed.error) { chart = null; view.chart?.(null); audio.replaceTimeline([], []); }
    else {
      await prepareEffects(parsed); chart = parsed; view.chart?.(parsed);
      audio.duration = next.onPage ? parsed.duration : Math.max(parsed.duration, audio.track?.duration ?? 0);
      audio.replaceTimeline(audioSettings.breakSlideTailCheerMuted ? parsed.sfxMutedTail : parsed.sfx, parsed.touchholdSegments);
      if (changedPage) seek(Math.min(second, audio.duration));
    }
    updateTransport(); return previewState();
  }
  async function detectLatency(request) {
    if (!request || !["bpm", "offset"].includes(request.kind)) throw new Error("Detection kind must be bpm or offset");
    if (request.kind === "offset" && (!Number.isFinite(request.bpm) || request.bpm <= 0 || !Number.isFinite(request.offsetSeconds)))
      throw new Error("BPM and offset must be finite");
    const track = audio?.track;
    if (!track) throw new Error("请导入可解码的音乐");
    if (analyzedTrack !== track) {
      const rate = 24000, mono = new Float32Array(track.length);
      for (let channel = 0; channel < track.numberOfChannels; channel++) {
        const samples = track.getChannelData(channel);
        for (let index = 0; index < mono.length; index++) mono[index] += samples[index] / track.numberOfChannels;
      }
      let samples = mono;
      if (track.sampleRate !== rate) {
        const Context = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext;
        const context = new Context(1, Math.round(track.duration * rate), rate);
        const buffer = context.createBuffer(1, track.length, track.sampleRate); buffer.copyToChannel(mono, 0);
        const source = context.createBufferSource(); source.buffer = buffer; source.connect(context.destination); source.start();
        samples = (await context.startRendering()).getChannelData(0);
      }
      const pointer = module._malloc(samples.byteLength);
      try {
        module.HEAPU8.set(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), pointer);
        call("miacode_latency_samples", null, ["number", "number", "number"], [pointer, samples.length, rate]);
      } finally { module._free(pointer); }
      analyzedTrack = track;
    }
    const result = JSON.parse(call("miacode_latency_detect", "string", ["string"], [JSON.stringify(request)]));
    if (result.error) throw new Error(result.error);
    return result;
  }
  async function documentCommand(request) {
    if (request.id === "document.replaceSource" || request.id === "document.addDifficulty")
      await loadChartResources();
    if (exportPreview) {
      const options = { ...exportPreviewOptions };
      await setExportPreview({ enabled: false });
      const result = await documentCommand(request);
      if (result.document.hasDocument && chart) await setExportPreview(options);
      return result;
    }
    if (request.id === "document.selectDifficulty") pause();
    const wasPlaying = audio?.playing ?? false;
    const second = audio?.currentSecond() ?? 0;
    const result = JSON.parse(call("miacode_document_command", "string", ["string"], [JSON.stringify(request)]));
    if (result.error) throw new Error(result.error);
    previewDeferred = Boolean(result.previewDeferred);
    delete result.previewDeferred;
    if (previewDeferred) { emit("documentChanged", result.document); return result; }
    return applyDocumentPreview(result, wasPlaying, wasPlaying ? audio.currentSecond() : second);
  }
  async function flushPreview() {
    if (!previewDeferred) return;
    previewDeferred = false;
    const wasPlaying = audio?.playing ?? false;
    const result = JSON.parse(call("miacode_document_refresh", "string", [], []));
    await applyDocumentPreview(result, wasPlaying, audio?.currentSecond() ?? 0, false);
  }
  async function applyDocumentPreview(result, wasPlaying, second, notify = true) {
    if (!result.document.hasDocument) {
      mediaCache.clear(); clearInput(); delete result.preview;
      emit("documentChanged", result.document); return result;
    }
    if (!latency.onPage) pause();
    const request = playbackRequest;
    if (latency.onPage) latency = { ...latency, bpm: result.document.bpm, offsetSeconds: result.document.offsetSeconds };
    const parsed = latency.onPage ? latencyScene(latency) : result.preview;
    if (parsed.error) {
      chart = undefined;
      view.chart?.(null);
      if (audio) { audio.events = []; audio.segments = []; }
      result.previewError = parsed.error;
      updateTransport();
    } else {
      await prepareEffects(parsed);
      chart = parsed;
      view.chart?.(parsed);
      audio.replaceTimeline(audioSettings.breakSlideTailCheerMuted ? parsed.sfxMutedTail : parsed.sfx, parsed.touchholdSegments);
      audio.duration = latency.onPage ? parsed.duration : Math.max(parsed.duration, audio.track?.duration ?? 0);
      playback.exportStartSeconds = Math.min(playback.exportStartSeconds, audio.duration);
      playback.exportEndSeconds = Math.max(playback.exportStartSeconds, Math.min(playback.exportEndSeconds, audio.duration));
      if (playback.exportEndSeconds <= playback.exportStartSeconds) playback.rangePlaybackEnabled = false;
      if (!latency.onPage) {
        seek(Math.min(request === playbackRequest ? second : audio.currentSecond(), audio.duration));
        if (wasPlaying && request === playbackRequest) await play();
      }
    }
    delete result.preview;
    if (notify) emit("documentChanged", result.document);
    return result;
  }
  function previewState() {
    return {
      ...statistics(),
      playback: { ...playback },
      media: { hidePv, audioAvailable: Boolean(audio?.track), coverAvailable: Boolean(loadedCover), videoAvailable: Boolean(video.src) },
      maxFps: frameLimiter.maxFps,
      performance: { ...performanceOptions },
      videoPresentation: coverState && coverPv ? coverPv.snapshot() : { decoder: videoPresentation.decoder ? "software" : "browser", frames: videoPresentation.frames, timestamp: videoPresentation.timestamp ?? video.currentTime },
      pvTimeoutMs,
      loaded: Boolean(chart),
      playing: Boolean(exportPreview?.playing || introAudition?.playing || audio?.playing),
      introAudition:introAudition?.state()??null,
      exportPreview: exportPreview?.state() ?? null,
      minimum: exportPreview?.minimum ?? 0,
      currentTime: exportPreview?.position() ?? audio?.currentSecond() ?? 0,
      duration: audio?.duration ?? 0,
      difficultyId: chart?.difficultyId ?? null,
      settings: JSON.parse(call("miacode_settings", "string", [], [])),
      audio: audioSettings,
      latency: { ...latency },
      resolution: JSON.parse(call("miacode_resolution", "string", [], [])),
    };
  }
  async function setResources(changes) {
    if (!JSON.parse(call("miacode_document", "string", [], [])).hasDocument) throw new Error("Open a document before replacing media");
    const controller = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, controller.signal]);
    if ("video" in changes) mediaCache.resetVideoTimeout();
    let nextTrack = audio.track, nextCover = loadedCover, nextVideo, nextVideoUrl, nextVideoBlob, nextDecoder;
    const releaseStagedVideo = () => {
      nextDecoder?.close();
      nextDecoder = null;
      if (nextVideoUrl) {
        nextVideo?.pause(); nextVideo?.removeAttribute("src"); nextVideo?.load();
        URL.revokeObjectURL(nextVideoUrl);
        nextVideoUrl = null;
      }
    };
    const tasks = Object.entries(changes).map(async ([kind, resource]) => {
      try {
        if (kind === "audio") nextTrack = resource ? await audio.context.decodeAudioData(await bytes(resource, signal)) : null;
        else if (kind === "cover") {
          nextCover = resource ? await bytes(resource, signal) : null;
          if (nextCover) {
            const image = await createImageBitmap(new Blob([nextCover])); image.close();
          }
        } else if (resource) {
          nextVideo = video.cloneNode(false);
          nextVideo.muted = true;
          const prepared = await mediaCache.loadVideo(resource, signal,
            async readSignal => resource instanceof Blob ? resource : new Blob([await bytes(resource, readSignal)], { type: resource.contentType || "" }),
            async (blob, videoSignal) => { nextVideoUrl = await prepareVideo(blob, videoSignal, nextVideo); });
          if (!prepared) throw new Error("PV 加载超时");
          nextVideoBlob = prepared;
          nextDecoder = await videoPresentation.prepare(prepared);
        }
        signal.throwIfAborted();
      } catch (error) { controller.abort(error); throw error; }
    });
    try { await Promise.all(tasks); }
    catch (error) {
      await Promise.allSettled(tasks);
      releaseStagedVideo();
      throw error;
    }
    if (disposed || lifetime.signal.aborted) { releaseStagedVideo(); throw lifetime.signal.reason ?? new DOMException("播放器关闭", "AbortError"); }
    try { if ("cover" in changes) await setBackground(nextCover); }
    catch (error) {
      releaseStagedVideo();
      throw error;
    }
    if (disposed || lifetime.signal.aborted) { releaseStagedVideo(); throw lifetime.signal.reason ?? new DOMException("播放器关闭", "AbortError"); }
    const playing = audio.playing, second = audio.currentSecond();
    pause();
    const request = playbackRequest;
    audio.track = nextTrack;
    if ("audio" in changes) loadedAudioResource = changes.audio;
    loadedCover = nextCover;
    if ("audio" in changes) clearWaveform();
    if ("video" in changes) {
      video.pause(); video.removeAttribute("src"); video.load();
      if (videoUrl) URL.revokeObjectURL(videoUrl);
      videoUrl = nextVideoUrl;
      if (nextVideo) { video.replaceWith(nextVideo); video = nextVideo; }
      videoPresentation.commit(video, nextVideoBlob, nextDecoder);
      videoPresentation.setRate(introAudition ? 1 : playback.rate);
    }
    video.hidden = hidePv || !video.src;
    if (video.src && !hidePv) call("miacode_external_video", null, ["number"], [1]);
    else await setBackground(loadedCover);
    if (disposed || lifetime.signal.aborted) throw lifetime.signal.reason ?? new DOMException("播放器关闭", "AbortError");
    audio.duration = Math.max(chart?.duration ?? 0, nextTrack?.duration ?? 0);
    playback.exportStartSeconds = Math.min(playback.exportStartSeconds, audio.duration);
    playback.exportEndSeconds = Math.max(playback.exportStartSeconds, Math.min(playback.exportEndSeconds, audio.duration));
    audio.seek(Math.min(second, audio.duration));
    if (chart) seek(audio.offset);
    video.playbackRate = playback.rate;
    if (video.src && !performanceOptions.videoDecodePrefersSoftware) positionVideo(audio.offset);
    mediaCache.clear();
    emit("playbackChanged", { ...playback }); updateTransport();
    if (latency.onPage) await setLatency({});
    if (disposed || lifetime.signal.aborted) throw lifetime.signal.reason ?? new DOMException("播放器关闭", "AbortError");
    if (!chart) {
      const doc = JSON.parse(call("miacode_document", "string", [], []));
      if (doc.activeDifficultyId > 0) await documentCommand({ id: "document.selectDifficulty", args: { difficulty: doc.activeDifficultyId } });
    }
    if (disposed || lifetime.signal.aborted) throw lifetime.signal.reason ?? new DOMException("播放器关闭", "AbortError");
    if (playing && chart && request === playbackRequest) await play();
    return previewState();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
  }, { signal: lifetime.signal });
  function render(now) {
    if (ready && now - fpsSampleTime >= 1000) {
      const frames = call("miacode_frame_count", "number", [], []);
      fpsBadge.textContent =
        `FPS: ${Math.round(((frames - fpsSampleFrames) * 1000) / (now - fpsSampleTime))}`;
      fpsSampleFrames = frames;
      fpsSampleTime = now;
    }
    if (ready && exportPreview) {
      if (frameLimiter.accept(now)) { exportPreview.tick(); updateTransport(false); }
      return;
    }
    if(ready&&introAudition){
      if(frameLimiter.accept(now)){
        playbackDiagnostics.hostFrame(now,introAudition.playing);
        playbackDiagnostics.measure("hostWork",()=>introAudition.tick());
      }
      return;
    }
    if (!ready || !chart || exportJob?.running || !frameLimiter.accept(now)) return;
    playbackDiagnostics.hostFrame(now, audio.playing);
    playbackDiagnostics.measure("hostWork", () => {
      if (audio.playing) {
        const second = audio.currentSecond();
        playbackDiagnostics.measure("audioSchedule", () => audio.schedule());
        playbackDiagnostics.measure("wasmTick", () =>
          call("miacode_tick", null, ["number"], [second]));
        updateTransport(false);
        const end = playback.rangePlaybackEnabled ? playback.exportEndSeconds : audio.duration;
        if (second >= end) {
          pause();
          seek(end);
          emit("ended", { elapsedMs: elapsed() });
        }
      }
    });
  }
  function videoRates() {
    const canvasRate = frameLimiter.maxFps === "unlimited" ? Infinity : frameLimiter.maxFps;
    const videoRate = videoPresentation.limiter.maxFps === "unlimited" ? Infinity : videoPresentation.limiter.maxFps;
    return { canvasRate, videoRate };
  }
  function videoFollowsScene() {
    const { canvasRate, videoRate } = videoRates();
    return canvasRate >= videoRate;
  }
  function presentVideo(now, force = false) {
    if (!ready || disposed || exportJob?.running) return;
    const { canvasRate, videoRate } = videoRates();
    const skipLimiter = canvasRate <= videoRate;
    const timestamp = skipLimiter || !rafNow ? now : rafNow;
    const second = exportPreview ? exportPreview.mediaSecond ?? 0 : introAudition ? introVideoSecond : (pendingVideoSync || !videoFollowsScene()) ? audio?.currentSecond() ?? 0 : renderedSecond;
    return videoPresentation.tick(timestamp, second,
      Boolean(video.src && !video.hidden && !document.body.classList.contains("cover-view")), WIDTH, HEIGHT, force,
      introAudition ? 1 : playback.rate, skipLimiter);
  }
  function videoFrameReady() {
    if (!ready || disposed) return;
    const playing = exportPreview?.playing || introAudition?.playing || audio?.playing;
    const second = exportPreview ? exportPreview.mediaSecond ?? 0 : introAudition ? introVideoSecond : audio?.currentSecond() ?? 0;
    if (!videoFollowsScene() || !playing && (exportPreview || !pendingVideoSync && renderedSecond === second))
      presentVideo(rafNow || performance.now(), !playing);
  }
  function frame(now) {
    rafNow = now;
    try {
      if (ready && chart && video.src && !performanceOptions.videoDecodePrefersSoftware && !introAudition && !exportPreview) {
        const preStart = audio.playing && audio.context.currentTime < audio.startedAt && !hidePv && !video.ended;
        const playing = audio.playing && audio.context.currentTime >= audio.startedAt && !hidePv && !video.ended;
        if (playing && video.paused && !video.seeking) void video.play().catch(() => {});
        else if ((!audio.playing || hidePv || video.ended) && !video.paused) video.pause();
        // Cancel rVFC's ~1-frame lookahead at <=1x so the 3-frame buffer stays centered on the rendered frame.
        const lead = playing ? (playback.rate <= 1 ? (1 - playback.rate) / 120 : playback.rate / 120) : 0;
        const decodeSecond = audio.currentSecond() + lead;
        if (!preStart && !hidePv && synchronizeVideoClock(video, decodeSecond, playback.rate, playing)) {
          playbackDiagnostics.count("videoResyncs");
        }
      }
      if (ready && !videoFollowsScene()) presentVideo(now);
      render(now);
    } finally {
      // Qt's update() queues its own RAF. Register the next host tick AFTER that
      // request so Qt draws before the next tick, rather than merging two ticks.
      // Keep scheduling after early returns and errors, as the old loop did.
      if (!disposed) frameRequest = requestAnimationFrame(frame);
    }
  }
  frameRequest = requestAnimationFrame(frame);

  function clear() {
    if (disposed) return;
    disposed = true;
    view.destroy?.();
    previewDeferred = false;
    lifetime.abort(new DOMException("播放器关闭", "AbortError"));
    cancelAnimationFrame(frameRequest);
    resizeObserver.disconnect();
    exportJob?.controller.abort(lifetime.signal.reason);
    ++generation;
    abort?.abort();
    introAudition?.destroy(); introAudition = null;
    exportPreview?.destroy(); exportPreview = null;
    exportSoundBytes.clear();
    mediaCache.clear(); coverPv?.clear();
    if (coverPixelPointer) module._free(coverPixelPointer);
    coverPixelPointer = 0; coverPixelCapacity = 0;
    clearInput();
    diagnostics.dispose(); playbackDiagnostics.dispose();
    analysis?.close();
    ready = false;
    if (module) {
      module.onCoverChanged = module.onCoverPlaybackChanged = module.onPreviewFrame = null;
    }
    if (audio && audio.context.state !== "closed") void audio.context.close().catch(() => {});
    status("");
  }

  function normalizeShortcuts(sequences) {
    const result = JSON.parse(call("miacode_shortcuts", "string", ["string"], [JSON.stringify(sequences)]));
    if (result.error) throw new Error(result.error);
    return result;
  }

  function exportCall(name, types = [], values = []) {
    const result = JSON.parse(call(name,"string",types,values));
    if(result.error)throw new Error(result.error);
    return result;
  }
  function importAppearanceImage(request, data) {
    const pointer = module._malloc(data.length);
    try {
      module.HEAPU8.set(data, pointer);
      return exportCall("miacode_appearance_image", ["string", "number", "number"], [JSON.stringify(request), pointer, data.length]);
    } finally { module._free(pointer); }
  }
  function storeExportAsset(kind,name,data) {
    const bytes = new Uint8Array(data),pointer=module._malloc(bytes.length);
    try {
      module.HEAPU8.set(bytes,pointer);
      return exportCall("miacode_export_asset",["string","string","number","number"],[kind,name,pointer,bytes.length]);
    } finally {module._free(pointer);}
  }
  let introSoundResource;
  let introSoundHash;
  async function prepareIntroSound(settings, signal) {
    if (introSoundResource === settings.introSound) return;
    const resource = settings.introSound;
    const data = resource ? await bytes(resource, signal) : await (await fetch("./sfx/track_start.wav", { signal })).arrayBuffer();
    const hash = [...new Uint8Array(await sha256Digest(data))].join(",");
    if (hash === introSoundHash) { introSoundResource = resource; return; }
    const decoded = await audio.context.decodeAudioData(data.slice(0));
    exportSoundBytes.set("track_start.wav", data);
    audio.buffers.set("track_start.wav", decoded);
    storeExportAsset("sfx", "track_start.wav", data);
    introSoundResource = resource;
    introSoundHash = hash;
  }
  async function prepareExportAssets(settings,signal,introOnly=false) {
    await Promise.all([
      usesHud(settings) ? ensureResourcePack("hud", signal) : null,
      settings.introEnabled && (settings.exportStartSeconds ?? 0) <= .01
        ? ensureResourcePack("export", signal) : null,
      prepareIntroSound(settings, signal),
    ]);
    const files=new Set(introOnly?["answer.wav"]:["answer.wav","clock.wav",...chart.sfx.map(item=>item.file),...chart.sfxMutedTail.map(item=>item.file)]);
    if(!introOnly&&chart.touchholdSegments.length)files.add("touch_Hold_riser.wav");
    if(!introOnly&&settings.introEnabled&&!settings.introPvPreview)files.add("track_start.wav");
    await Promise.all([...files].map(async file=>{
      if(!exportSoundBytes.has(file)){
        const response=await fetch(`./sfx/${encodeURIComponent(file)}`,{signal});
        if(!response.ok)throw new Error(`音效缺失：${file}`);
        exportSoundBytes.set(file,await response.arrayBuffer());
      }
      signal.throwIfAborted();const data=exportSoundBytes.get(file);
      storeExportAsset("sfx",file,data);
      if(!audio.buffers.has(file))audio.buffers.set(file,await audio.context.decodeAudioData(data.slice(0)));
    }));
    signal.throwIfAborted();
    if(loadedAudioResource)storeExportAsset("track","track",await bytes(loadedAudioResource,signal));
    if(loadedCover)storeExportAsset("cover","cover",loadedCover);
    if(settings.introBackground)storeExportAsset("intro_background","background",await bytes(settings.introBackground,signal));
    signal.throwIfAborted();
    const plan=configureExportScene(settings);
    if(settings.sizePresetIndex===3 && video.src)await setBackground(loadedCover);
    return plan;
  }
  function configureExportScene(settings,reconfigure=false) {
    const duration = Math.max(audio.duration, chart.exportDuration ?? 0);
    return exportCall(reconfigure?"miacode_export_reconfigure":"miacode_export_prepare",["string"],[JSON.stringify({...settings,duration,
      exportStartSeconds:settings.exportStartSeconds??0,exportEndSeconds:settings.exportEndSeconds??duration,
      videoAvailable:Boolean(video.src)&&!hidePv&&settings.sizePresetIndex!==3,audioAvailable:Boolean(audio.track)})]);
  }
  function exportAudioTimeline(plan) {
    const clocks = plan.scheduledSfxPlaybacks.filter(item => item.kind === "clock").map(item => ({ ...item,
      second: item.mixSecond + plan.timelineOriginSecond, gain: 1, nextSameKindSecond: Infinity }));
    audio.replaceTimeline([...(audioSettings.breakSlideTailCheerMuted ? chart.sfxMutedTail : chart.sfx), ...clocks].sort((a, b) => a.second - b.second), chart.touchholdSegments);
  }
  async function stopIntroAudition() {
    if(!introSaved)return;
    introAudition?.destroy();introAudition=null;introOptions=null;
    introWasPlaying=false;playbackDiagnostics.setEnabled(false);
    const saved=introSaved;introSaved=null;
    call("miacode_export_finish",null,[],[]);
    video.playbackRate=saved.videoRate;
    videoPresentation.setRate(playback.rate);
    seek(saved.second);
    emit("introAuditionChanged",{active:false,playing:false,introAuditionLoop:false,elapsed:0,duration:0,introPvStartSeconds:0});
    if(saved.playing)await play();
  }
  async function setExportPreview(input = {}) {
    if (input.enabled === false) {
      if (!exportPreviewSaved) return previewState();
      const second = Math.max(0, exportPreview?.position() ?? audio.currentSecond());
      exportPreview?.destroy(); exportPreview = null;
      const saved = exportPreviewSaved;
      exportPreviewSaved = null; exportPreviewOptions = null;
      call("miacode_export_finish", null, [], []);
      setSurfaceSize(saved.width, saved.height);
      exportCall("miacode_set_canvas_size", ["number", "number"], [saved.width, saved.height]);
      exportCall("miacode_set_settings", ["string"], [JSON.stringify(saved.settings)]);
      frameLimiter = new PreviewFrameLimiter(frameRateForMode(performanceOptions.canvasFrameRateMode));
      const result = exportCall("miacode_document_refresh");
      await applyDocumentPreview(result, false, second, false);
      playback.rangePlaybackEnabled = false;
      video.hidden = hidePv;
      if (video.src && !hidePv) call("miacode_external_video", null, ["number"], [1]);
      updateTransport(); return previewState();
    }
    if (!chart) throw new Error("请打开含谱面的项目");
    if (input.stop && exportPreview) { exportPreview.stop(); updateTransport(); return previewState(); }
    if (exportPreview && "cardDimmed" in input) {
      call("miacode_export_card_dimmed", null, ["number"], [Number(input.cardDimmed)]);
      return previewState();
    }
    if (exportPreview && Object.keys(input).every(key => key === "introAuditionLoop")) {
      exportPreviewOptions.introAuditionLoop = input.introAuditionLoop;
      if (exportPreview.audition) exportPreview.audition.loop = input.introAuditionLoop;
      return previewState();
    }
    if (introAudition) await stopIntroAudition();
    const previous = exportPreview;
    const second = previous?.position() ?? audio.currentSecond();
    const playing = previous?.playing ?? false;
    if (!exportPreviewSaved) exportPreviewSaved = { width: WIDTH, height: HEIGHT, settings: exportCall("miacode_settings") };
    pause();
    const { exportSettings } = await editorFeatures.videoExport();
    const settings = exportSettings({ ...exportPreviewOptions, ...input,
      ...("resolutionIndex" in input ? { width: input.width, height: input.height } : {}),
      clockCountEnabled: input.clockCountEnabled ?? exportPreviewOptions?.clockCountEnabled ?? true });
    const difficulty = settings.selectedDifficultyId ?? chart.difficultyId;
    const changeChart = !previous || difficulty !== chart.difficultyId;
    if (changeChart) {
      if (previous) { previous.destroy(); exportPreview = null; call("miacode_export_finish", null, [], []); }
      const parsed = exportCall("miacode_export_preview_chart", ["number"], [difficulty]);
      await prepareEffects(parsed);
      chart = parsed; view.chart?.(parsed);
      audio.replaceTimeline(audioSettings.breakSlideTailCheerMuted ? parsed.sfxMutedTail : parsed.sfx, parsed.touchholdSegments);
      audio.duration = Math.max(parsed.exportDuration, audio.track?.duration ?? 0);
      settings.exportStartSeconds = 0; settings.exportEndSeconds = audio.duration;
    }
    settings.selectedDifficultyId = difficulty;
    setSurfaceSize(settings.width, settings.height);
    exportCall("miacode_set_canvas_size", ["number", "number"], [settings.width, settings.height]);
    exportCall("miacode_set_settings", ["string"], [JSON.stringify(exportPreviewSaved.settings)]);
    const sceneSettings = { ...settings, previewMode: true, exportStartSeconds: 0, exportEndSeconds: audio.duration,
      introEnabled: Boolean(settings.introEnabled && (settings.exportStartSeconds ?? 0) <= .01) };
    if (sceneSettings.introEnabled) await ensureResourcePack("export");
    let plan;
    if (changeChart) plan = await prepareExportAssets(sceneSettings, lifetime.signal);
    else {
      await prepareIntroSound(sceneSettings, lifetime.signal);
      if (input.introBackground) storeExportAsset("intro_background", "background", await bytes(input.introBackground, lifetime.signal));
      plan = configureExportScene(sceneSettings, true);
    }
    settings.introPvStartSeconds = plan.introPvStartSeconds;
    exportPreviewOptions = settings;
    video.hidden = hidePv || settings.sizePresetIndex === 3;
    if (video.hidden) await setBackground(loadedCover);
    else if (video.src) call("miacode_external_video", null, ["number"], [1]);
    exportAudioTimeline(plan);
    const { ExportPreview } = await editorFeatures.exportPreview();
    if (!exportPreview) exportPreview = new ExportPreview({ audio, video,
      frame: second => exportCall("miacode_export_preview_frame", ["number"], [second]),
      still: value => call("miacode_export_still", null, ["number"], [Number(value)]),
      changed: state => emit("exportPreviewChanged", state),
      presentVideo: second => { introVideoSecond = second; },
      positionVideo,
      softwareVideo: () => performanceOptions.videoDecodePrefersSoftware, hidePv: () => hidePv || exportPreviewOptions.sizePresetIndex === 3,
      ended: () => emit("ended", { elapsedMs: elapsed() }), failed: fail });
    frameLimiter = new PreviewFrameLimiter(settings.fps);
    exportPreview.configure(plan, settings, Math.min(second, audio.duration));
    exportPreview.setRange(playback.rangePlaybackEnabled, settings.exportStartSeconds ?? 0, settings.exportEndSeconds ?? audio.duration);
    playback.exportStartSeconds = settings.exportStartSeconds ?? 0;
    playback.exportEndSeconds = settings.exportEndSeconds ?? audio.duration;
    if (playing) await exportPreview.play();
    updateTransport(); return previewState();
  }
  async function setIntroAudition(input={}) {
    if (exportPreview) {
      if (input.enabled === false) { if (exportPreview.audition) await exportPreview.auditionIntro(); return null; }
      if ("elapsed" in input) exportPreview.seek(exportPreview.minimum + input.elapsed);
      if (input.playing === true) {
        if (exportPreview.audition) await exportPreview.play();
        else await exportPreview.auditionIntro(input.introAuditionLoop ?? exportPreviewOptions.introAuditionLoop);
      } else if (input.playing === false && exportPreview.audition) await exportPreview.auditionIntro();
      return exportPreview.auditionState();
    }
    if(input.enabled===false){await stopIntroAudition();return null;}
    if(!chart)throw new Error("请打开含谱面的项目");
    if(["enabled","playing","introAuditionLoop"].some(key=>key in input&&typeof input[key]!=="boolean"))throw new Error("片头试听状态需要布尔值");
    if ("elapsed" in input && (!Number.isFinite(input.elapsed) || input.elapsed < 0)) throw new Error("片头试听时间无效");
    const controls=new Set(["enabled","playing","introAuditionLoop","elapsed"]);
    const changes=Object.fromEntries(Object.entries(input).filter(([key])=>!controls.has(key)));
    const changed=!introAudition||Object.entries(changes).some(([key,value])=>introOptions[key]!==value);
    const settings={...introOptions,...changes,introEnabled:true,introPvPreview:true,fps:60,width:WIDTH,height:HEIGHT,
      exportStartSeconds:0,exportEndSeconds:audio.duration};
    settings.introPvStartSeconds??=0;
    if(!Number.isFinite(settings.introPvStartSeconds)||settings.introPvStartSeconds<0||settings.introPvStartSeconds>audio.duration)
      throw new Error("片头试听起点超出音轨范围");
    const playing=input.playing??introAudition?.playing??false;
    try {
      if(changed){
        let plan;
        if(!introAudition){
          introSaved={second:audio.currentSecond(),playing:audio.playing,videoRate:video.playbackRate};
          pause();
          plan=await prepareExportAssets(settings,new AbortController().signal,true);
          const { IntroAudition } = await editorFeatures.introAudition();
          introAudition=new IntroAudition({context:audio.context,track:audio.track,video,hidePv:()=>hidePv,
            frame:index=>playbackDiagnostics.measure("wasmTick",()=>exportCall("miacode_export_frame",["number"],[index])),
            still:enabled=>call("miacode_export_still",null,["number"],[Number(enabled)]),
            changed:state=>{
              if(introWasPlaying!==state.playing){introWasPlaying=state.playing;playbackDiagnostics.setEnabled(diagnostics.enabled&&state.playing);}
              emit("introAuditionChanged",state);
            },
            softwareVideo:()=>performanceOptions.videoDecodePrefersSoftware,
            presentVideo:second=>{introVideoSecond=second;},
            failed:error=>{void stopIntroAudition().then(()=>fail(error));}});
        }else{
          introAudition.pause();
          if(changes.introBackground)storeExportAsset("intro_background","background",await bytes(changes.introBackground));
          plan=configureExportScene(settings,true);
        }
        introOptions=settings;introAudition.configure(plan,settings);
        videoPresentation.setRate(1);
      }
      if("introAuditionLoop" in input)introAudition.introAuditionLoop=input.introAuditionLoop;
      if("elapsed" in input)introAudition.pause(input.elapsed%introAudition.plan.introAuditionSeconds);
      if(playing&&!introAudition.playing)await introAudition.play();
      else if(!playing&&introAudition.playing)introAudition.pause();
      else if(!("elapsed" in input))introAudition.publish();
      return introAudition.state();
    }catch(error){await stopIntroAudition();throw error;}
  }
  async function startExport(input = {}) {
    if(!chart)throw new Error("请打开含谱面的项目");
    if(exportJob?.running)throw new Error("视频导出任务运行中");
    const { encodeVideoExport, exportSettings } = await editorFeatures.videoExport();
    exportSettings(input);
    const job={jobId:randomUuid(),running:true,stage:"preparing",progress:0,controller:new AbortController()};
    exportJob=job;
    const {signal}=job.controller;
    const saved={width:WIDTH,height:HEIGHT,second:audio.currentSecond(),playing:audio.playing,videoSecond:video.currentTime,
      settings:exportCall("miacode_settings")};
    pause();
    const adapter={
      track:()=>audio.track,sounds:()=>audio.buffers,video:()=>video,hidePv:()=>hidePv,mediaGeometry,
      videoFrame: async (second, signal) => {
        if (videoPresentation.decoder) return videoPresentation.decoder.at(second);
        await seekVideo(video, second, signal); return video;
      },
      prepare:async(settings,signal)=>{
        setSurfaceSize(settings.width,settings.height);
        exportCall("miacode_set_canvas_size",["number","number"],[settings.width,settings.height]);
        exportCall("miacode_set_settings",["string"],[JSON.stringify(saved.settings)]);
        return prepareExportAssets(settings,signal);
      },
      frameInfo:index=>exportCall("miacode_export_frame_info",["number"],[index]),
      capture:(index,signal,draw)=>new Promise((resolve,reject)=>{
        const finish=error=>{
          module.onExportFrame=null;signal.removeEventListener("abort",cancel);
          error?reject(error):resolve();
        };
        const cancel=()=>finish(signal.reason);
        signal.addEventListener("abort",cancel,{once:true});
        module.onExportFrame=()=>{
          try{draw($("qt-screen").querySelector("#qt-shadow-container").shadowRoot.querySelector("canvas"));finish();}
          catch(error){finish(error);}
        };
        try{signal.throwIfAborted();exportCall("miacode_export_frame",["number"],[index]);}
        catch(error){finish(error);}
      }),
      finish:async()=>{
        if (disposed) return;
        module.onExportFrame=null;call("miacode_export_finish",null,[],[]);
        setSurfaceSize(saved.width,saved.height);
        exportCall("miacode_set_canvas_size",["number","number"],[saved.width,saved.height]);
        exportCall("miacode_set_settings",["string"],[JSON.stringify(saved.settings)]);
        seek(saved.second);if(video.src)video.currentTime=saved.videoSecond;
        if(saved.playing)await play();
      },
    };
    job.promise=encodeVideoExport(adapter,input,signal,update=>{
      Object.assign(job,update);emit("exportProgress",{jobId:job.jobId,...update});
    }).then(result=>{
      job.stage="completed";job.progress=1;emit("exportCompleted",{jobId:job.jobId,...result});
    },error=>{
      job.stage=signal.aborted?"cancelled":"failed";job.message=error.message;
      emit("exportFailed",{jobId:job.jobId,cancelled:signal.aborted,message:error.message});
    }).finally(()=>{job.running=false;});
    return {jobId:job.jobId};
  }

  return {
    cancelLoad,
    boot,
    setIntroAudition,
    setPerformance: async changes => {
      const next = performanceSettings(performanceOptions, changes);
      await videoPresentation.configure(next);
      try { await coverPv?.configure(next); }
      catch (error) { await videoPresentation.configure(performanceOptions); throw error; }
      performanceOptions = next;
      if ("canvasFrameRateMode" in changes && !exportPreview) frameLimiter = new PreviewFrameLimiter(frameRateForMode(next.canvasFrameRateMode));
      if (!next.videoDecodePrefersSoftware && video.src && !video.hidden) {
        if (exportPreview?.playing) exportPreview.startVideo(exportPreview.mediaSecond);
        else {
          positionVideo(exportPreview?.mediaSecond ?? (introAudition ? introVideoSecond : audio?.currentSecond() ?? 0));
          if (audio?.playing || introAudition?.playing) void video.play().catch(() => {});
        }
      }
      return { ...performanceOptions };
    },
    stopIntroAudition,
    setExportPreview,
    exportPreviewActive: () => Boolean(exportPreview),
    introAuditionActive:()=>Boolean(introAudition),
    getExportCapabilities: async input => (await editorFeatures.videoExport()).exportCapabilities(input),
    startExport,
    exportRunning:()=>Boolean(exportJob?.running),
    cancelExport:async()=>{
      const job=exportJob;
      if(job?.running){job.controller.abort(new DOMException("视频导出取消","AbortError"));await job.promise;}
      return {jobId:job?.jobId??null};
    },
    getExportStatus:()=>exportJob?{jobId:exportJob.jobId,running:exportJob.running,stage:exportJob.stage,progress:exportJob.progress,message:exportJob.message}:null,
    identity: () => identity,
    supportsEditing: () => Boolean(editorFeatures) && identity.product !== "preview",
    events: (listener) => {
      sdkEvents = listener;
    },
    chart: () => chart,
    diagnostics: diagnosticSnapshot,
    setDiagnostics,
    resetDiagnostics: () => {
      diagnostics.reset();
      playbackDiagnostics.reset();
      reportSequence = 0;
      return diagnosticSnapshot();
    },
    load,
    play,
    pause,
    seek: async second => {
      seek(second);
      if (video.src && !video.hidden) {
        pendingVideoSync = true;
        const controller = seekPresentationAbort = new AbortController();
        const signal = AbortSignal.any([abort.signal, controller.signal]);
        try {
          await videoPresentation.ready(exportPreview?.mediaSecond ?? audio.offset, signal);
          if (pendingVideoSync) {
            await presentVideo(rafNow || performance.now(), true);
            pendingVideoSync = false;
          }
        } catch (error) {
          if (!signal.aborted) throw error;
        } finally {
          if (seekPresentationAbort === controller) seekPresentationAbort = null;
        }
      }
    },
    fail,
    reportProgress(message) { status(message); emit("progress", { stage: message }); },
    finishProgress(message, stage) {
      if ($("status").textContent !== message) return;
      status(""); emit("progress", { stage });
    },
    clear,
    state: previewState,
    normalizeBackground: values => {
      const result = JSON.parse(call("miacode_background_settings", "string", ["string"], [JSON.stringify(values)]));
      if (result.error) throw new Error(result.error);
      return result;
    },
    importCoverImage: async image => {
      if (!image) throw new Error("请选择图片文件");
      const data = new Uint8Array(await bytes(image)), pointer = module._malloc(data.length);
      try {
        module.HEAPU8.set(data, pointer);
        return exportCall("miacode_cover_image", ["number", "number"], [pointer, data.length]);
      } finally { module._free(pointer); }
    },
    exportCover: async ({ type = "image/png", quality = .95 } = {}) => {
      if (!["image/png", "image/jpeg"].includes(type) || !Number.isFinite(quality) || quality < 0 || quality > 1)
        throw new Error("封面图片格式或质量无效");
      let state = exportCall("miacode_cover_state");
      if (state.chartFramePlaying) state = exportCall("miacode_cover_command", ["string"], [JSON.stringify({ id: "cover.toggleActiveLayerPlayback", args: {} })]);
      await (await getCoverPv()).prepareExport(state);
      if (!state.outputWidth || !state.outputHeight) throw new Error("请打开封面编辑器");
      const canvas = document.createElement("canvas");
      canvas.width = state.outputWidth; canvas.height = state.outputHeight;
      const context = canvas.getContext("2d");
      try {
        await new Promise((resolve, reject) => {
          let timer;
          const finish = error => { clearTimeout(timer); module.onExportFrame = null; error ? reject(error) : resolve(); };
          timer = setTimeout(() => finish(new Error("封面画面捕获超时")), 15000);
          module.onExportFrame = () => {
            try {
              if (type === "image/jpeg") { context.fillStyle = "#000"; context.fillRect(0, 0, canvas.width, canvas.height); }
              context.drawImage($("qt-screen").querySelector("#qt-shadow-container").shadowRoot.querySelector("canvas"), 0, 0);
              finish();
            } catch (error) { finish(error); }
          };
          try { exportCall("miacode_cover_capture", ["number"], [1]); }
          catch (error) { finish(error); }
        });
        const blob = await new Promise(resolve => canvas.toBlob(resolve, type, quality));
        if (!blob) throw new Error("封面图片编码失败");
        return { blob, mimeType: blob.type, width: canvas.width, height: canvas.height };
      } finally {
        module.onExportFrame = null;
        exportCall("miacode_cover_capture", ["number"], [0]);
      }
    },
    importSkin: async (files, owner) => {
      const hex = data => Array.from(new Uint8Array(data), value => value.toString(16).padStart(2, "0")).join("");
      const prepared = [];
      for (const file of files) {
        const data = new Uint8Array(await bytes(file.image));
        const hash = hex(await sha256Digest(data));
        prepared.push({ path: file.path, data, hash });
      }
      const key = new TextEncoder().encode(JSON.stringify(prepared.map(({ path, hash }) => [path, hash])));
      const skinDirectoryName = `skin-${hex(await sha256Digest(key))}`;
      const operation = name => exportCall("miacode_appearance_skin", ["string", "string"], [name, skinDirectoryName]);
      if (!operation("begin").ready) {
        try {
          for (const file of prepared) importAppearanceImage({ kind: "skin", skinDirectoryName, path: file.path }, file.data);
          operation("commit");
        } catch (error) { operation("abort"); throw error; }
      }
      rememberAppearance("skin", skinDirectoryName, owner);
      return { skinDirectoryName, imageCount: prepared.length };
    },
    importJudgeLine: async (image, owner) => {
      const result = importAppearanceImage({ kind: "outline" }, new Uint8Array(await bytes(image)));
      rememberAppearance("outline", result.customOutlineFileName, owner);
      return { customOutlineFileName: result.customOutlineFileName, width: result.width, height: result.height };
    },
    importFont: async (font, name, owner) => {
      if (!font) throw new Error("请选择字体文件");
      const data = new Uint8Array(await bytes(font)), pointer = module._malloc(data.length);
      try {
        module.HEAPU8.set(data,pointer);
        const result = JSON.parse(call("miacode_import_font", "string", ["number", "number", "string"], [pointer,data.length,name]));
        if (result.error) throw new Error(result.error);
        rememberAppearance("font", result.path, owner);
        return result;
      } finally { module._free(pointer); }
    },
    releaseUnusedAppearance(owner, fontPaths = []) {
      if (typeof owner !== "string" || !owner) throw new Error("素材归属标识无效");
      const retainedByOwner = new Set(fontPaths);
      const retainedFonts = new Set();
      for (const options of [introOptions, exportPreviewOptions]) {
        retainedFonts.add(options?.introFontDisplayPath);
        retainedFonts.add(options?.introFontBodyPath);
      }
      for (const [kind, names] of Object.entries(importedAppearance)) for (const [name, owners] of names) {
        if (kind !== "font" || !retainedByOwner.has(name)) owners.delete(owner);
        if (owners.size) continue;
        if (kind === "font" && retainedFonts.has(name)) continue;
        if (call("miacode_release_appearance", "number", ["string", "string"], [kind, name])) names.delete(name);
      }
    },
    normalizeShortcuts,
    setInputShortcuts: sequences => {
      const bindings = normalizeShortcuts(sequences);
      if (bindings["preview.pause_display_hold"]?.wheelDirection) throw new Error("按住显示需要键盘组合键");
      inputShortcuts = bindings; return inputShortcuts;
    },
    readAudioInfo: async resource => {
      if (!resource) throw new Error("请选择音频文件");
      const data = new Uint8Array(await bytes(resource));
      const pointer = module._malloc(data.length);
      try {
        module.HEAPU8.set(data, pointer);
        const result = JSON.parse(call("miacode_audio_info", "string", ["number", "number"], [pointer, data.length]));
        if (result.error) throw new Error(result.error);
        return result;
      } finally { module._free(pointer); }
    },
    setResources,
    defaultSettings: () => defaultSettings,
    getTimeline: async options => {
      await ensureWaveform();
      return JSON.parse(call("miacode_timeline", "string", ["string"], [JSON.stringify(options)]));
    },
    navigateTimeline: point => JSON.parse(call("miacode_timeline_navigate", "string", ["number", "number"], [point.x, point.y])),
    getTimelineFollow: second => JSON.parse(call("miacode_timeline_follow", "string", ["number"], [second])),
    getDocument: () => JSON.parse(call("miacode_document", "string", [], [])),
    getAnalysis: async language => {
      const input = JSON.parse(call("miacode_analysis_input", "string", ["string"], [language || "zh"]));
      if (!input.hasDocument) return { available: false, pending: false, revision: input.revision,
        documentOpenGeneration: input.documentOpenGeneration, difficultyId: input.difficultyId,
        validationRows: [], muriRows: [], syntaxErrorCount: 0, syntaxWarningCount: 0 };
      const { PreviewAnalysis } = await editorFeatures.analysis();
      lifetime.signal.throwIfAborted();
      if (!analysis) {
        const client = new PreviewAnalysis(identity, runtimeManifest);
        analysis = client;
        void client.ready.catch(() => {
          if (analysis === client) analysis = null;
          client.close();
        });
      }
      return analysis.analyze(input);
    },
    flushPreview,
    setLatency,
    detectLatency,
    getDocumentSaveText: section => JSON.parse(call("miacode_document_save_text", "string", ["number"], [section])),
    documentCommand,
    editorCommand: request => JSON.parse(call("miacode_editor_command", "string", ["string"], [JSON.stringify(request)])),
    audioCommand: request => {
      const result = JSON.parse(call("miacode_audio_command", "string", ["string"], [JSON.stringify(request)]));
      if (result.error) throw new Error(result.error);
      const tailChanged = audioSettings?.breakSlideTailCheerMuted !== result.breakSlideTailCheerMuted;
      const clockChanged = Boolean(audioSettings?.gains.clock) !== Boolean(result.gains.clock);
      audioSettings = result;
      audio?.setMix(activeAudioGains());
      if (exportPreview) {
        if (clockChanged) {
          exportPreview.plan = configureExportScene({ ...exportPreviewOptions, previewMode: true,
            exportStartSeconds: 0, exportEndSeconds: audio.duration, introEnabled: exportPreview.minimum < 0 }, true);
          exportPreview.lastFrame = null;
        }
        exportPreview.plan.introPreviewTrack.gain = result.gains.track;
        if (exportPreview.gain && !exportPreview.settings.introPvPreview) exportPreview.gain.gain.value = result.gains.track_start;
        if (clockChanged || tailChanged) exportAudioTimeline(exportPreview.plan);
        exportPreview.tick();
      }
      if (tailChanged && chart && !latency.onPage) {
        const second = audio.currentSecond(), playing = audio.playing;
        audio.pause();
        if (!exportPreview) audio.events = result.breakSlideTailCheerMuted ? chart.sfxMutedTail : chart.sfx;
        audio.seek(second);
        if (playing) audio.start();
      }
      view.audio?.(result);
      return result;
    },
    setCanvasSize: size => {
      size=canvasResolution(size);
      setSurfaceSize(size.width,size.height);
      const result = JSON.parse(call("miacode_set_canvas_size", "string", ["number", "number"], [size.width, size.height]));
      if(introAudition){introAudition.lastFrame=-1;introAudition.tick();}
      return result;
    },
    setMediaSettings: async settings => {
      if (!settings || Object.keys(settings).length !== 1 || typeof settings.hidePv !== "boolean")
        throw new Error("Media settings require a boolean hidePv");
      hidePv = settings.hidePv;
      if (video.src) {
        video.hidden = hidePv || Boolean(exportPreview && exportPreviewOptions.sizePresetIndex === 3);
        if (video.hidden) { video.pause(); await setBackground(loadedCover); }
        else {
          call("miacode_external_video", null, ["number"], [1]);
          if (!performanceOptions.videoDecodePrefersSoftware) {
            positionVideo(exportPreview?.mediaSecond ?? audio.currentSecond());
            if (exportPreview?.playing) exportPreview.startVideo(exportPreview.mediaSecond);
            else if (audio.playing) void video.play().catch(() => {});
          }
        }
      }
      return { hidePv };
    },
    setPlayback: changes => {
      const previousRate = playback.rate;
      const result = playbackSettings(playback, changes, audio?.duration ?? 0);
      const rateChanged = Boolean(audio && result.rate !== previousRate);
      if (rateChanged) {
        if (exportPreview) void exportPreview.setRate(result.rate);
        else if (audio.playing && !introAudition && video.src && !hidePv && !performanceOptions.videoDecodePrefersSoftware && !video.ended) {
          audio.pause();
          audio.rate = result.rate;
          video.playbackRate = result.rate;
          videoPresentation.setRate(result.rate);
          let alignedSeek = false;
          if (result.rate < previousRate || Math.abs(video.currentTime - audio.offset) > .03) {
            positionVideo(audio.offset);
            pendingVideoSync = true;
            alignedSeek = true;
          }
          audio.start(audio.context.currentTime + .005);
          if (!alignedSeek) void video.play().catch(() => {});
        } else {
          audio.setRate(result.rate);
        }
      }
      playback = result;
      video.playbackRate = result.rate;
      videoPresentation.setRate(introAudition ? 1 : result.rate);
      if (exportPreview) exportPreview.setRange(result.rangePlaybackEnabled, result.exportStartSeconds, result.exportEndSeconds);
      else if (result.rangePlaybackEnabled && audio && (audio.offset < result.exportStartSeconds || audio.offset > result.exportEndSeconds))
        seek(result.exportStartSeconds);
      updateTransport();
      return { ...result };
    },
    setTheme: theme => { document.documentElement.dataset.theme = theme; view.theme?.(theme); return theme; },
    setCoverComposition: async composition => {
      const coverPv = await getCoverPv();
      await Promise.all([ensureResourcePack("export"), composition.sourceText ? ensureResourcePack("slides") : null]);
      if (coverState?.chartFramePlaying) exportCall("miacode_cover_state");
      pause();
      const result = JSON.parse(call("miacode_cover", "string", ["string"], [JSON.stringify(composition)]));
      if (!result.error) {
        coverState = result;
        await coverPv.update(result);
        document.body.classList.add("cover-view");
        setSurfaceSize(result.outputWidth, result.outputHeight);
      }
      return result;
    },
    setCoverChart: async (resources, duration) => {
      const coverPv = await getCoverPv();
      const [chartBytes] = await Promise.all([
        bytes(resources.maidata), loadChartResources(), ensureResourcePack("export"),
      ]);
      const text = new TextDecoder().decode(chartBytes);
      const chart = exportCall("miacode_load", ["string", "number", "string"], [text, resources.difficulty ?? 0, resources.filePath || ""]);
      exportCall("miacode_cover_chart", ["number"], [Math.max(chart.duration, duration ?? 0)]);
      const blob = resources.video ? resources.video instanceof Blob ? resources.video : new Blob([await bytes(resources.video)]) : null;
      await coverPv.setSource(blob);
      coverState = exportCall("miacode_cover_state");
      return coverState;
    },
    getCoverComposition: () => JSON.parse(call("miacode_cover_state", "string", [], [])),
    coverCommand: async request => {
      const coverPv = await getCoverPv();
      if (coverState?.chartFramePlaying) exportCall("miacode_cover_state");
      const result = JSON.parse(call("miacode_cover_command", "string", ["string"], [JSON.stringify(request)]));
      if (result.error) throw new Error(result.error);
      coverState = result;
      await coverPv.update(result);
      setSurfaceSize(result.outputWidth, result.outputHeight);
      return result;
    },
    setSettings: (settings) => {
      const filtered = identity?.product === "preview"
        ? Object.fromEntries(Object.entries(settings).filter(([key]) =>
          key !== "touchPadAuthoringShortcut" && key !== "touchPadAuthoringContext"))
        : settings;
      if (!Object.keys(filtered).length) return appearance;
      const result = JSON.parse(
        call(
          "miacode_set_settings",
          "string",
          ["string"], [JSON.stringify(filtered)],
        ),
      );
      if (!result.error) {
        appearance = result;
        fpsBadge.hidden = !appearance.showDebugInfo;
        if (chart || usesHud(filtered)) loadHudFonts();
        if (exportPreviewSaved) exportPreviewSaved.settings = result;
        if (exportPreview) { exportPreview.lastFrame = null; exportPreview.tick(); }
        videoPresentation.invalidatePlacement();
      }
      return result;
    },
  };
}
