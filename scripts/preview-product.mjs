import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, unlinkSync } from "node:fs";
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
export const previewSounds = [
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

export async function compressPreviewSounds(renderer) {
  const { default: ffmpeg } = await import("@ffmpeg-installer/ffmpeg");
  for (const name of compressedSounds) {
    const wav = join(renderer, "sfx", name + ".wav");
    const mp3 = join(renderer, "sfx", name + ".mp3");
    const result = spawnSync(ffmpeg.path, [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-i", wav,
      "-map_metadata", "-1", "-codec:a", "libmp3lame", "-b:a", "112k", mp3,
    ], { encoding: "utf8" });
    if (result.error || result.status !== 0)
      throw new Error("音效转码失败 " + name + ": " + (result.error?.message ?? result.stderr.trim()));
    unlinkSync(wav);
  }
}
