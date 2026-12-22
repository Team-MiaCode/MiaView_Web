// Keep immutable decoded images across Qt's deferred render and composition.
const SEEK_STALE_TOLERANCE_SECONDS = 0.15;
const SEEK_FALLBACK_TIMEOUT_MS = 150;
const FRAME_STALE_TOLERANCE_SECONDS = 0.25;
const TAIL_FREEZE_MARGIN_SECONDS = 0.1;
// WebM timestamps are quantized to milliseconds (±0.5ms); deduct half a ms so a
// rounded-down future frame never crosses the one-display-frame lead boundary.
const TIMESTAMP_QUANTIZATION_SECONDS = 0.0005;

function frameLimitForRate(rate) {
  if (!Number.isFinite(rate) || rate <= 0) return 3;
  return rate <= 1 ? 3 : Math.ceil(rate * 4);
}

export class BrowserVideoFrames {
  constructor(video, changed, failed) {
    this.video = video; this.changed = changed; this.frames = []; this.waiters = new Set();
    this.rate = 1; this.maxFrames = frameLimitForRate(this.rate);
    this.pendingSeek = video.seeking;
    this.seekTimer = undefined;
    this.fail = error => {
      this.failure = error; this.clearSeekTimer();
      video.cancelVideoFrameCallback(this.callback); this.releaseFrames();
      for (const waiter of this.waiters) waiter.finish(error);
      failed(error);
    };
    this.error = () => this.fail(new Error(video.error?.message || "PV 视频帧读取失败"));
    this.onFrame = (_now, metadata) => {
      if (this.failure) return;
      try {
        if (this.capture(metadata.mediaTime)) {
          if (video.seeking) this.frameDuringSeek = true;
          else if (this.pendingSeek && this.isSeekStale(this.video.currentTime)) this.scheduleSeekFallback();
          else this.finishSeek();
        }
      } catch (error) { this.fail(error); return; }
      this.callback = video.requestVideoFrameCallback(this.onFrame);
    };
    this.seeking = () => { if (video.seeking && !this.pendingSeek) this.beginSeek(); };
    this.seeked = () => {
      try {
        const captured = this.capture();
        // The first frame callback can precede the seek-completed event.
        if (!video.seeking && (captured || this.frameDuringSeek)) {
          if (this.isSeekStale(this.video.currentTime)) this.scheduleSeekFallback();
          else this.finishSeek();
        }
      }
      catch (error) { this.fail(error); }
    };
    video.addEventListener("seeking", this.seeking); video.addEventListener("seeked", this.seeked);
    video.addEventListener("error", this.error);
    this.capture(); this.callback = video.requestVideoFrameCallback(this.onFrame);
  }
  clampTime(second) {
    const clamped = Math.max(0, second);
    const duration = this.video.duration;
    return Number.isFinite(duration) ? Math.min(clamped, duration) : clamped;
  }
  isSeekStale(second) {
    const latest = this.frames.at(-1);
    return Boolean(latest && Math.abs(latest.timestamp - this.clampTime(second)) > SEEK_STALE_TOLERANCE_SECONDS);
  }
  clearSeekTimer() {
    if (this.seekTimer === undefined) return;
    clearTimeout(this.seekTimer);
    this.seekTimer = undefined;
  }
  scheduleSeekFallback() {
    if (this.seekTimer !== undefined || this.failure) return;
    this.seekTimer = setTimeout(() => {
      this.seekTimer = undefined;
      if (this.failure || !this.pendingSeek) return;
      try { this.capture(); }
      catch (error) { this.fail(error); return; }
      this.finishSeek();
    }, SEEK_FALLBACK_TIMEOUT_MS);
  }
  setRate(rate) {
    const normalized = Number.isFinite(rate) && rate > 0 ? rate : 1;
    this.rate = normalized;
    this.maxFrames = frameLimitForRate(normalized);
    this.trimFrames();
  }
  trimFrames() {
    while (this.frames.length > this.maxFrames) this.frames.shift().image.close();
  }
  beginSeek() {
    if (this.failure) return;
    this.clearSeekTimer();
    this.video.cancelVideoFrameCallback(this.callback); this.releaseFrames(); this.pendingSeek = true; this.frameDuringSeek = false;
    this.changed(); this.callback = this.video.requestVideoFrameCallback(this.onFrame);
  }
  finishSeek() {
    this.clearSeekTimer();
    this.pendingSeek = false; this.frameDuringSeek = false;
    for (const waiter of this.waiters) waiter.finish();
  }
  capture(mediaTime = this.video.currentTime) {
    if (this.video.readyState < 2) return false;
    let image;
    try { image = new VideoFrame(this.video); }
    catch (error) {
      // Loaded data and seek completion can precede a decoded image's availability.
      if (error.name === "InvalidStateError") return false;
      throw error;
    }
    // Use the decoded timestamp when its unit is microseconds; browser snapshots can expose seconds.
    const seconds = image.timestamp / 1e6;
    const timestamp = Math.abs(seconds - mediaTime) < Math.abs(image.timestamp - mediaTime) ? seconds : mediaTime;
    if (this.frames.at(-1)?.timestamp === timestamp) { image.close(); return true; }
    this.frames.push({ image, timestamp });
    this.trimFrames();
    this.changed();
    return true;
  }
  at(second, rate = this.rate) {
    if (this.video.seeking || this.pendingSeek || !this.frames.length) return null;
    const target = this.clampTime(second);
    const maxLead = Math.max(0, rate / 60 - TIMESTAMP_QUANTIZATION_SECONDS);
    let selected;
    for (const frame of this.frames) {
      if (frame.timestamp - target > maxLead) continue;
      if (!selected || Math.abs(frame.timestamp - target) < Math.abs(selected.timestamp - target)) selected = frame;
    }
    const chosen = selected || this.frames.reduce((first, frame) => frame.timestamp < first.timestamp ? frame : first);
    const duration = this.video.duration;
    const atTail = Number.isFinite(duration) && target >= duration - TAIL_FREEZE_MARGIN_SECONDS;
    if (!atTail && Math.abs(chosen.timestamp - target) > FRAME_STALE_TOLERANCE_SECONDS) return null;
    return chosen;
  }
  async ready(signal) {
    signal.throwIfAborted();
    if (this.failure) throw this.failure;
    if (!this.pendingSeek && !this.video.seeking && this.frames.length) return;
    const document = this.video.ownerDocument;
    const frame = document?.defaultView?.frameElement;
    if (document?.hidden || frame?.checkVisibility({ visibilityProperty: true }) === false) return;
    await new Promise((resolve, reject) => {
      const waiter = { finish: error => {
        this.waiters.delete(waiter); signal.removeEventListener("abort", abort);
        document?.removeEventListener("visibilitychange", visibility);
        error ? reject(error) : resolve();
      } };
      const abort = () => waiter.finish(signal.reason);
      // Hidden documents suspend video presentation callbacks until visible.
      const visibility = () => { if (document.hidden) waiter.finish(); };
      this.waiters.add(waiter); signal.addEventListener("abort", abort, { once: true });
      document?.addEventListener("visibilitychange", visibility);
    });
  }
  releaseFrames() { for (const { image } of this.frames) image.close(); this.frames.length = 0; }
  close() {
    this.clearSeekTimer();
    this.video.cancelVideoFrameCallback(this.callback);
    this.video.removeEventListener("seeking", this.seeking); this.video.removeEventListener("seeked", this.seeked);
    this.video.removeEventListener("error", this.error);
    this.releaseFrames();
    this.failure = new DOMException("视频帧缓存关闭", "AbortError");
    for (const waiter of this.waiters) waiter.finish(this.failure);
  }
}
