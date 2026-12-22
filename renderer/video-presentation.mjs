import { SoftwareVideoFrames } from "./software-video.mjs";
import { PreviewFrameLimiter } from "./frame-rate.mjs";
import { frameRateForMode } from "./performance-settings.mjs";
import { drawStageVideo } from "./video-geometry.mjs";
import { BrowserVideoFrames } from "./browser-video.mjs";

export class VideoPresentation {
  constructor(canvas, geometry, failed, frameReady) {
    this.canvas = canvas; this.context = canvas.getContext("2d", { alpha: false }); this.geometry = geometry; this.failed = failed;
    this.limiter = new PreviewFrameLimiter(60); this.frames = 0; this.frameRateMode = 1; this.generation = 0; this.software = false;
    this.configGeneration = 0; this.closing = Promise.resolve(); this.configuring = Promise.resolve(); this.rate = 1;
    this.frameReady = frameReady;
  }
  async prepare(blob, software = this.software) { return blob && software ? SoftwareVideoFrames.open(blob) : null; }
  closeDecoder(decoder) {
    if (!decoder) return this.closing;
    let task;
    try { task = Promise.resolve(decoder.close()); }
    catch { task = Promise.resolve(); }
    const settled = task.then(() => {}, () => {});
    this.closing = this.closing.then(() => settled, () => settled);
    return this.closing;
  }
  setRate(rate) {
    this.rate = Number.isFinite(rate) && rate > 0 ? rate : 1;
    this.browserFrames?.setRate(this.rate);
  }
  commit(video, blob, decoder) {
    ++this.generation; this.closeDecoder(this.decoder); this.browserFrames?.close();
    this.decoder = decoder; this.video = video; this.blob = blob;
    this.browserFrames = decoder || !blob ? null : new BrowserVideoFrames(video, () => {
      this.stamp = null; queueMicrotask(() => this.frameReady?.());
    }, this.failed);
    this.browserFrames?.setRate(this.rate);
    this.stamp = null; this.frames = 0; this.timestamp = undefined;
    if (decoder) video.pause();
  }
  async configure(settings) {
    const token = ++this.configGeneration;
    const generation = this.generation;
    const blob = this.blob;
    const wantSoftware = settings.videoDecodePrefersSoftware;
    const run = async () => {
      await this.closing;
      if (token !== this.configGeneration || generation !== this.generation || blob !== this.blob) return;
      if (wantSoftware !== this.software) {
        const decoder = wantSoftware && blob ? await this.prepare(blob, true) : null;
        if (token !== this.configGeneration || generation !== this.generation || blob !== this.blob) {
          await this.closeDecoder(decoder);
          return;
        }
        if (decoder !== this.decoder) this.commit(this.video, this.blob, decoder);
      }
      this.software = wantSoftware; this.frameRateMode = settings.stageMediaFrameRateMode;
      this.limiter = new PreviewFrameLimiter(frameRateForMode(this.frameRateMode)); this.stamp = null;
    };
    const task = this.configuring.then(run, run);
    this.configuring = task.then(() => {}, () => {});
    return task;
  }
  async ready(second, signal) {
    signal.throwIfAborted();
    await this.pending;
    signal.throwIfAborted();
    if (this.decoder) await this.decoder.at(second);
    else if (this.browserFrames) await this.browserFrames.ready(signal);
    signal.throwIfAborted();
  }
  beginSeek() { this.browserFrames?.beginSeek(); }
  drawFrame(source, timestamp, width, height) {
    if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
    this.context.fillStyle = "black"; this.context.fillRect(0, 0, width, height);
    drawStageVideo(this.context, source, this.geometry(this.video)); ++this.frames;
    this.timestamp = timestamp;
  }
  tick(now, second, visible, width, height, force = false, rate = 1, skipLimiter = false) {
    this.canvas.hidden = !visible;
    document.body.classList.toggle("pv-surface-active", visible);
    if (!visible) return;
    if (this.busy) return this.pending;
    if (!force && !skipLimiter && !this.limiter.accept(now)) return;
    this.canvas.style.opacity = this.video.style.opacity;
    const frame = this.decoder ? null : this.browserFrames?.at(second, rate);
    if (!this.decoder && !frame) return;
    const stamp = `${this.decoder ? second : frame.timestamp}:${width}:${height}:${this.placementRevision}`;
    if (this.stamp === stamp || !this.decoder && (this.video.readyState < 2 || this.video.seeking)) return;
    if (!this.decoder) {
      try {
        this.drawFrame(frame.image, frame.timestamp, width, height);
        this.stamp = stamp;
      } catch (error) {
        if (error.name !== "AbortError") this.failed(error);
      }
      return;
    }
    const generation = this.generation;
    this.busy = true;
    this.pending = this.present(second, width, height).then(source => { if (source && generation === this.generation) this.stamp = stamp; }, error => {
      if (generation === this.generation && error.name !== "AbortError") this.failed(error);
    }).finally(() => { this.busy = false; });
    return this.pending;
  }
  async present(second, width, height) {
    const generation = this.generation;
    const source = await this.decoder.at(second);
    if (!source) return null;
    if (generation !== this.generation) return this.canvas;
    this.drawFrame(source, this.decoder.timestamp, width, height);
    return this.canvas;
  }
  invalidatePlacement() { this.placementRevision = (this.placementRevision || 0) + 1; }
  clear() {
    ++this.generation; this.closeDecoder(this.decoder); this.browserFrames?.close(); this.browserFrames = null;
    this.decoder = null; this.blob = null; this.stamp = null; this.frames = 0; this.timestamp = undefined;
    this.canvas.hidden = true; document.body.classList.remove("pv-surface-active");
    this.canvas.width = this.canvas.height = 0;
  }
}
