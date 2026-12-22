import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const previewRuntimeDirectories = ["sdk", "renderer", "ui", "services"];
export const previewEntries = ["index.html", "app.mjs", "page.css"];

const editorFiles = new Set([
  "sdk/editor.mjs", "sdk/editor.d.mts", "renderer/editor.html", "renderer/editor.mjs",
  "renderer/miacode-export.rcc", "renderer/vendor/mediabunny",
  "renderer/video-export.mjs", "renderer/export-audio.mjs", "renderer/export-preview.mjs",
  "renderer/export-wav.mjs", "renderer/cover-pv.mjs", "renderer/intro-audition.mjs",
  "renderer/analysis-client.mjs", "renderer/analysis-worker.mjs", "renderer/sfx/track_start.wav",
  "ui/components/fonts", "ui/components/fonts.css", "ui/components/icons/app.png",
  "ui/components/icons/app-titlebar.png", "ui/components/icons/app-titlebar@2x.png",
]);
const previewWorkbench = new Set([
  "audio-settings.mjs", "note-statistics.mjs", "preview-panel.mjs", "preview-settings.mjs", "preview-transport.mjs",
]);
const previewServices = new Set([
  "appearance-assets.mjs", "chart-folder.mjs", "chart-resources.mjs", "database.mjs",
  "demo-chart.mjs", "preference-assets.mjs", "preview-appearance.mjs", "user-appearance.mjs", "user-fonts.mjs",
]);

export const compressedSounds = [
  "break", "break_slide", "slide", "slide_break_slide", "slide_break_start", "touch_hanabi", "touch_Hold_riser",
];
export const rawPreviewSounds = ["answer", "break_tap", "clock", "tap_ex", "tap_perfect", "touch"];
export const previewSoundTiming = "sfx/timing.json";
export const previewSounds = [
  previewSoundTiming,
  ...compressedSounds.map(name => "sfx/" + name + ".mp3"),
  ...rawPreviewSounds.map(name => "sfx/" + name + ".wav"),
];

export function isEditorRuntimePath(path) {
  return editorFiles.has(path) || /^renderer\/miacode-analysis\./.test(path)
    || path.startsWith("renderer/vendor/mediabunny/") || path.startsWith("ui/components/fonts/")
    || path.startsWith("ui/workbench/") && !previewWorkbench.has(path.slice("ui/workbench/".length))
    || path.startsWith("services/") && !previewServices.has(path.slice("services/".length));
}

export async function bundlePreviewVideo(sourceRenderer, targetRenderer) {
  const { build } = await import("esbuild");
  await build({
    entryPoints: [join(sourceRenderer, "video-demux.mjs")],
    outfile: join(targetRenderer, "video-demux.mjs"),
    bundle: true, minify: true, format: "esm", platform: "browser", target: "es2022",
    legalComments: "inline",
  });
  copyFileSync(join(sourceRenderer, "vendor/mediabunny/LICENSE"), join(targetRenderer, "video-demux-license.md"));
  appendFileSync(join(targetRenderer, "THIRD_PARTY_NOTICES.md"),
    "\n## Mediabunny PV decoding\nThe preview decoding bundle uses Mediabunny 1.61.4 under the MPL-2.0. " +
    "See video-demux-license.md. Corresponding source: https://github.com/Vanilagy/mediabunny/tree/v1.61.4\n");
}

function readWaveTiming(path) {
  const wave = readFileSync(path);
  if (wave.toString("ascii", 0, 4) !== "RIFF" || wave.toString("ascii", 8, 12) !== "WAVE")
    throw new Error("Invalid WAV: " + path);
  let format;
  for (let offset = 12; offset + 8 <= wave.length;) {
    const chunk = wave.toString("ascii", offset, offset + 4);
    const length = wave.readUInt32LE(offset + 4), start = offset + 8;
    if (start + length > wave.length) break;
    if (chunk === "fmt " && length >= 16)
      format = {
        audioFormat: wave.readUInt16LE(start),
        channels: wave.readUInt16LE(start + 2),
        sampleRate: wave.readUInt32LE(start + 4),
        blockAlign: wave.readUInt16LE(start + 12),
        bitsPerSample: wave.readUInt16LE(start + 14),
      };
    if (chunk === "data" && format?.blockAlign && format.sampleRate && format.channels && length % format.blockAlign === 0) {
      const frames = length / format.blockAlign;
      const bytesPerSample = format.bitsPerSample / 8;
      const readSample = pos => {
        if (format.audioFormat === 1) {
          if (format.bitsPerSample === 8) return (wave.readUInt8(pos) - 128) / 128;
          if (format.bitsPerSample === 16) return wave.readInt16LE(pos) / 32768;
          if (format.bitsPerSample === 24) {
            const value = wave.readUIntLE(pos, 3);
            return (value >= 0x800000 ? value - 0x1000000 : value) / 8388608;
          }
          if (format.bitsPerSample === 32) return wave.readInt32LE(pos) / 2147483648;
        } else if (format.audioFormat === 3) {
          if (format.bitsPerSample === 32) return wave.readFloatLE(pos);
          if (format.bitsPerSample === 64) return wave.readDoubleLE(pos);
        }
        throw new Error(`Unsupported WAV format (${format.audioFormat}/${format.bitsPerSample}): ${path}`);
      };
      let peak = 0;
      for (let i = 0; i < frames; i++) {
        const frameOffset = start + i * format.blockAlign;
        for (let ch = 0; ch < format.channels; ch++) {
          const magnitude = Math.abs(readSample(frameOffset + ch * bytesPerSample));
          if (magnitude > peak) peak = magnitude;
        }
      }
      let onsetFrame = 0;
      if (peak > 0) {
        const threshold = Math.max(peak * 0.01, 1e-3);
        for (let i = 0; i < frames; i++) {
          const frameOffset = start + i * format.blockAlign;
          let hit = false;
          for (let ch = 0; ch < format.channels; ch++) {
            if (Math.abs(readSample(frameOffset + ch * bytesPerSample)) >= threshold) {
              hit = true;
              break;
            }
          }
          if (hit) {
            onsetFrame = i;
            break;
          }
        }
      }
      return { frames, sampleRate: format.sampleRate, onsetFrame };
    }
    offset = start + length + (length % 2);
  }
  throw new Error("Invalid WAV sample layout: " + path);
}

export async function compressPreviewSounds(renderer) {
  const { default: ffmpeg } = await import("@ffmpeg-installer/ffmpeg");
  const timings = {};
  for (const name of compressedSounds) {
    const wav = join(renderer, "sfx", name + ".wav");
    const mp3 = join(renderer, "sfx", name + ".mp3");
    const result = spawnSync(ffmpeg.path, [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-i", wav,
      "-map_metadata", "-1", "-codec:a", "libmp3lame", "-b:a", "112k", mp3,
    ], { encoding: "utf8" });
    if (result.error || result.status !== 0)
      throw new Error("音效转码失败 " + name + ": " + (result.error?.message ?? result.stderr.trim()));
    // Pinned libmp3lame emits 576 encoder samples plus 529 decoder samples of lead-in.
    timings[name + ".mp3"] = { ...readWaveTiming(wav), leadingFrames: 1105 };
    unlinkSync(wav);
  }
  writeFileSync(join(renderer, previewSoundTiming), JSON.stringify(timings) + "\n");
}
