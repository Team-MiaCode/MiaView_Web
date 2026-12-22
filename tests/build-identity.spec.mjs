import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeInputsFingerprint, rendererVersion } from "../scripts/build-identity.mjs";

test("Web firework implementation and header invalidate native provenance and renderer version", () => {
  const root = mkdtempSync(join(tmpdir(), "miaview-build-identity-"));
  try {
    const native = join(root, "native"), renderer = join(root, "renderer");
    mkdirSync(native);
    mkdirSync(renderer);
    mkdirSync(join(renderer,"vendor/mediabunny"),{recursive:true});
    writeFileSync(join(renderer,"vendor/mediabunny/index.mjs"),"export const version = 'test';\n");
    for (const name of ["browser-host.cpp", "analysis-host.cpp", "runtime-resources.cpp", "CMakeLists.txt", "browser-assets.qrc.in",
      "firework-layer.cpp", "firework-layer.h", "cover-scene.cpp", "cover-scene.h", "timeline-bridge.cpp", "timeline-bridge.h", "document-bridge.cpp", "document-bridge.h", "editor-bridge.cpp", "editor-bridge.h", "touch-bridge.cpp", "touch-bridge.h", "latency-bridge.cpp", "latency-bridge.h", "preferences-bridge.cpp", "preferences-bridge.h", "appearance-bridge.cpp", "appearance-bridge.h", "export-bridge.cpp", "export-bridge.h"])
      writeFileSync(join(native, name), name);
    const revision = "a".repeat(64), toolchain = { qtVersion: "test" };
    const fingerprint = () => nativeInputsFingerprint(revision, toolchain, native);
    const version = () => rendererVersion(revision, toolchain, native, renderer);
    const originalFingerprint = fingerprint(), originalVersion = version();
    for (const name of ["runtime-resources.cpp", "firework-layer.cpp", "firework-layer.h", "cover-scene.cpp", "cover-scene.h", "timeline-bridge.cpp", "timeline-bridge.h", "document-bridge.cpp", "document-bridge.h", "editor-bridge.cpp", "editor-bridge.h", "touch-bridge.cpp", "touch-bridge.h", "latency-bridge.cpp", "latency-bridge.h", "preferences-bridge.cpp", "preferences-bridge.h", "appearance-bridge.cpp", "appearance-bridge.h", "export-bridge.cpp", "export-bridge.h"]) {
      const path = join(native, name), original = readFileSync(path);
      writeFileSync(path, `${original.toString()}\nchanged`);
      assert.notEqual(fingerprint(), originalFingerprint, name);
      assert.notEqual(version(), originalVersion, name);
      writeFileSync(path, original);
      assert.equal(fingerprint(), originalFingerprint);
      assert.equal(version(), originalVersion);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Text checkout line endings preserve build identity while binary WASM changes invalidate it", () => {
  const root = mkdtempSync(join(tmpdir(), "miaview-build-identity-"));
  try {
    const native = join(root, "native"), renderer = join(root, "renderer");
    mkdirSync(native); mkdirSync(renderer);
    mkdirSync(join(renderer,"vendor/mediabunny"),{recursive:true});
    writeFileSync(join(renderer,"vendor/mediabunny/index.mjs"),"export const version = 'test';\n");
    const names = ["browser-host.cpp", "analysis-host.cpp", "runtime-resources.cpp", "CMakeLists.txt", "browser-assets.qrc.in", "firework-layer.cpp", "firework-layer.h", "cover-scene.cpp", "cover-scene.h", "timeline-bridge.cpp", "timeline-bridge.h", "document-bridge.cpp", "document-bridge.h", "editor-bridge.cpp", "editor-bridge.h", "touch-bridge.cpp", "touch-bridge.h", "latency-bridge.cpp", "latency-bridge.h", "preferences-bridge.cpp", "preferences-bridge.h", "appearance-bridge.cpp", "appearance-bridge.h", "export-bridge.cpp", "export-bridge.h"];
    for (const name of names) writeFileSync(join(native, name), `${name}\nsource\n`);
    writeFileSync(join(renderer, "player.mjs"), "export const label = '谱面';\n");
    const binary = Buffer.from([0, 97, 115, 109, 13, 10]);
    writeFileSync(join(renderer, "preview.wasm"), binary);
    const fingerprint = nativeInputsFingerprint("revision", {}, native);
    const version = rendererVersion("revision", {}, native, renderer);
    for (const name of names) writeFileSync(join(native, name), `${name}\r\nsource\r\n`);
    writeFileSync(join(renderer, "player.mjs"), "export const label = '谱面';\r\n");
    writeFileSync(join(renderer,"vendor/mediabunny/index.mjs"),"export const version = 'test';\r\n");
    assert.equal(nativeInputsFingerprint("revision", {}, native), fingerprint);
    assert.equal(rendererVersion("revision", {}, native, renderer), version);
    const pack = join(renderer, "miacode-slides.rcc");
    writeFileSync(pack, Buffer.from([0, 13, 10]));
    const packVersion = rendererVersion("revision", {}, native, renderer);
    writeFileSync(pack, Buffer.from([0, 10]));
    assert.notEqual(rendererVersion("revision", {}, native, renderer), packVersion);
    rmSync(pack);
    writeFileSync(join(renderer,"vendor/mediabunny/index.mjs"),"export const version = 'changed';\n");
    assert.notEqual(rendererVersion("revision", {}, native, renderer),version);
    writeFileSync(join(renderer,"vendor/mediabunny/index.mjs"),"export const version = 'test';\n");
    writeFileSync(join(renderer, "preview.wasm"), Buffer.from([0, 97, 115, 109, 10]));
    assert.notEqual(rendererVersion("revision", {}, native, renderer), version);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Preview-only profile ignores editor-only native files while tracking preview inputs", () => {
  const root = mkdtempSync(join(tmpdir(), "miaview-build-identity-"));
  try {
    const native = join(root, "native");
    mkdirSync(native);
    const names = ["browser-host.cpp", "analysis-host.cpp", "runtime-resources.cpp", "CMakeLists.txt", "browser-assets.qrc.in",
      "firework-layer.cpp", "firework-layer.h", "cover-scene.cpp", "cover-scene.h",
      "timeline-bridge.cpp", "timeline-bridge.h", "document-bridge.cpp", "document-bridge.h",
      "editor-bridge.cpp", "editor-bridge.h", "touch-bridge.cpp", "touch-bridge.h",
      "latency-bridge.cpp", "latency-bridge.h", "preferences-bridge.cpp", "preferences-bridge.h",
      "appearance-bridge.cpp", "appearance-bridge.h", "export-bridge.cpp", "export-bridge.h"];
    for (const name of names) writeFileSync(join(native, name), `${name}\n`);
    const revision = "b".repeat(64), toolchain = { qtVersion: "6.11.1" };
    const editorFingerprint = nativeInputsFingerprint(revision, toolchain, native, "editor");
    const previewFingerprint = nativeInputsFingerprint(revision, toolchain, native, "preview-only");
    assert.notEqual(previewFingerprint, editorFingerprint);
    for (const editorOnly of ["analysis-host.cpp", "timeline-bridge.cpp", "export-bridge.cpp", "cover-scene.cpp"]) {
      const path = join(native, editorOnly), original = readFileSync(path);
      writeFileSync(path, `${original.toString()}changed\n`);
      assert.equal(nativeInputsFingerprint(revision, toolchain, native, "preview-only"), previewFingerprint, editorOnly);
      assert.notEqual(nativeInputsFingerprint(revision, toolchain, native, "editor"), editorFingerprint, editorOnly);
      writeFileSync(path, original);
    }
    for (const previewInput of ["browser-host.cpp", "document-bridge.cpp", "preferences-bridge.cpp", "CMakeLists.txt"]) {
      const path = join(native, previewInput), original = readFileSync(path);
      writeFileSync(path, `${original.toString()}changed\n`);
      assert.notEqual(nativeInputsFingerprint(revision, toolchain, native, "preview-only"), previewFingerprint, previewInput);
      writeFileSync(path, original);
    }
    assert.throws(() => nativeInputsFingerprint(revision, toolchain, native, "invalid-profile"), /Invalid native build profile/);
    assert.throws(() => rendererVersion(revision, toolchain, native, native, "invalid-profile"), /Invalid native build profile/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
