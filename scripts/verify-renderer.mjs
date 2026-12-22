import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { runtimeResourceFiles } from "./build-identity.mjs";
import { previewSounds } from "./preview-product.mjs";
import { rendererInventory } from "./update-artifacts.mjs";

export const compressionProfiles = {
  none: [],
  br: [["br", brotliDecompressSync]],
  dual: [["br", brotliDecompressSync], ["gz", gunzipSync]],
};

export function verifyRenderer(directory, profile = "dual") {
  const identity = JSON.parse(readFileSync(join(directory, "build-identity.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(directory, "artifact-manifest.json"), "utf8"));
  assert.deepEqual(manifest.files, rendererInventory(directory), "Renderer inventory differs from files");
  const paths = new Map(manifest.files.map(file => [file.path, file]));
  const preview = identity.product === "preview";
  const binaries = ["miacode-preview.js", "miacode-preview.wasm"];
  if (!preview) binaries.push("miacode-analysis.js", "miacode-analysis.wasm");
  const required = [
    "build-identity.json", "qtloader.js", "theme.css", "player.css", "player.mjs", "player-engine.mjs",
    "player-controller.mjs", "player-controls.mjs", "player-features.mjs", "index.html",
    "LICENSE", "THIRD_PARTY_NOTICES.md", "video-demux.mjs", ...binaries,
    ...runtimeResourceFiles.filter(name => !preview || name !== "miacode-export.rcc"),
    ...(preview ? [...previewSounds, "video-demux-license.md"] : ["vendor/mediabunny/index.mjs", "sfx/track_start.wav"]),
  ];
  for (const path of required) assert.ok(paths.has(path), "Missing artifact: " + path);
  const encodings = compressionProfiles[profile];
  assert.ok(encodings, "Unknown precompression profile: " + profile);
  const brotliOnly = ["miacode-skins.rcc"];
  for (const name of binaries) {
    const bytes = readFileSync(join(directory, name));
    for (const [extension, decompress] of encodings) {
      const path = name + "." + extension;
      assert.ok(paths.has(path), "Missing artifact: " + path);
      assert.deepEqual(decompress(readFileSync(join(directory, path))), bytes, path);
    }
  }
  const hasBrotli = encodings.find(([extension]) => extension === "br");
  if (hasBrotli) {
    const [, decompress] = hasBrotli;
    for (const name of brotliOnly) {
      const path = name + ".br";
      assert.ok(paths.has(path), "Missing artifact: " + path);
      assert.deepEqual(decompress(readFileSync(join(directory, path))), readFileSync(join(directory, name)), path);
    }
  }
  for (const path of paths.keys()) {
    const sidecar = /^(.*)\.(br|gz)$/.exec(path);
    if (sidecar) assert.ok(encodings.some(([extension]) => extension === sidecar[2])
      && (binaries.includes(sidecar[1]) || sidecar[2] === "br" && brotliOnly.includes(sidecar[1])),
      "Unexpected precompressed file: " + path);
  }
  assert.ok(paths.get("miacode-preview.wasm").byteSize <= (preview ? 22 : 80) * 1024 * 1024,
    "Preview WASM exceeds product size limit");
  return identity;
}
