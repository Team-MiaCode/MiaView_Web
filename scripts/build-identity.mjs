import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const runtimeResourceFiles = ["miacode-slides.rcc", "miacode-skins.rcc", "miacode-hud.rcc", "miacode-export.rcc"];

const editorNativeInputs = [
  "browser-host.cpp", "analysis-host.cpp", "runtime-resources.cpp", "CMakeLists.txt", "browser-assets.qrc.in",
  "firework-layer.cpp", "firework-layer.h", "cover-scene.cpp", "cover-scene.h",
  "timeline-bridge.cpp", "timeline-bridge.h", "document-bridge.cpp", "document-bridge.h",
  "editor-bridge.cpp", "editor-bridge.h", "touch-bridge.cpp", "touch-bridge.h",
  "latency-bridge.cpp", "latency-bridge.h", "preferences-bridge.cpp", "preferences-bridge.h",
  "appearance-bridge.cpp", "appearance-bridge.h", "export-bridge.cpp", "export-bridge.h",
];

const previewNativeInputs = [
  "browser-host.cpp", "runtime-resources.cpp", "CMakeLists.txt", "browser-assets.qrc.in",
  "firework-layer.cpp", "firework-layer.h",
  "document-bridge.cpp", "document-bridge.h", "preferences-bridge.cpp", "preferences-bridge.h",
  "appearance-bridge.cpp", "appearance-bridge.h",
];

function hashNativeInputs(hash, native, profile = "editor") {
  if (profile !== "editor" && profile !== "preview-only")
    throw new Error(`Invalid native build profile: ${profile}`);
  if (profile !== "editor") hash.update(`profile:${profile}`);
  const inputs = profile === "preview-only" ? previewNativeInputs : editorNativeInputs;
  for (const name of inputs)
    hash.update(name).update(readFileSync(join(native, name), "utf8").replace(/\r\n/g, "\n"));
  return hash;
}

export function rendererVersion(sourceRevision, toolchain, native, renderer, profile = "editor") {
  const hash = createHash("sha256").update(sourceRevision).update(JSON.stringify(toolchain));
  hashNativeInputs(hash, native, profile);
  for (const name of readdirSync(renderer).filter(name => /\.(wasm|rcc|js|mjs|css|html)$/.test(name)).sort()) {
    const content = /\.(wasm|rcc)$/.test(name) ? readFileSync(join(renderer, name)) : readFileSync(join(renderer, name), "utf8").replace(/\r\n/g, "\n");
    hash.update(name).update(content);
  }
  const media = "vendor/mediabunny/index.mjs";
  if (existsSync(join(renderer, media)))
    hash.update(media).update(readFileSync(join(renderer, media), "utf8").replace(/\r\n/g, "\n"));
  const sounds = join(renderer, "sfx");
  if (existsSync(sounds))
    for (const name of readdirSync(sounds).sort())
      hash.update("sfx/" + name).update(readFileSync(join(sounds, name)));
  return `miaview-web-2-${hash.digest("hex").slice(0, 12)}`;
}

// Inputs compiled into JS/WASM, independently of UI edits.
export function nativeInputsFingerprint(sourceRevision, toolchain, native, profile = "editor") {
  const hash = createHash("sha256").update(sourceRevision).update(JSON.stringify(toolchain));
  return hashNativeInputs(hash, native, profile).digest("hex");
}
