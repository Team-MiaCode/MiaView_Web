import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function createSiteInput(directory, withDemo = false) {
  for (const [relative, content] of [
    ["index.html", "<!doctype html><head></head><body>ok</body>"],
    ["sdk/index.mjs", "export {};\n"],
    ["renderer/index.html", "<!doctype html>"],
    ["renderer/artifact-manifest.json", "{}\n"],
  ]) {
    const target = join(directory, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  if (!withDemo) return;
  for (const [relative, content] of [
    ["examples/sdk-preview/index.html", '<!doctype html><head><title>SDK</title></head><body></body>'],
    ["examples/sdk-preview/app.mjs", "export {};\n"],
    ["examples/sdk-preview/page.css", "body {}\n"],
    ["preview/index.html", "<!doctype html><title>Lightweight player</title>"],
    ["preview/renderer/build-identity.json", '{"product":"preview","nativeBuildProfile":"preview-only"}\n'],
    ["preview/renderer/sfx/break.mp3", "lightweight sound"],
  ]) {
    const target = join(directory, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

test("compose-pages publishes the lightweight player and preserves both SDK demo URLs", () => {
  const work = mkdtempSync(join(tmpdir(), "miaview-compose-pages-"));
  const main = join(work, "main");
  const feature = join(work, "feature");
  const output = join(work, "deploy");
  const mainSha = "1".repeat(40);
  const featureSha = "2".repeat(40);
  try {
    createSiteInput(main, false);
    createSiteInput(feature, true);
    const result = spawnSync(process.execPath, [resolve(root, "scripts/compose-pages.mjs"), main, feature, output], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, MAIN_SHA: mainSha, FEATURE_SHA: featureSha },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(readFileSync(join(output, "feature/preview/renderer/sfx/break.mp3"), "utf8"), "lightweight sound");
    assert.equal(existsSync(join(output, "feature/preview/renderer/sfx/break.wav")), false);
    assert.equal(existsSync(join(output, "feature/examples/sdk-preview/index.html")), true);
    const legacyHtml = readFileSync(join(output, "standalone-preview/examples/sdk-preview/index.html"), "utf8");
    assert.ok(legacyHtml.includes('<base href="../../../feature/examples/sdk-preview/">'));
    const manifest = JSON.parse(readFileSync(join(output, "deployment.json"), "utf8"));
    assert.deepEqual(manifest.sdkPreview, {
      branch: "WebEditorDev",
      commit: featureSha,
      runtimeCommit: featureSha,
      path: "/feature/examples/sdk-preview/",
      legacyPath: "/standalone-preview/examples/sdk-preview/",
    });
    writeFileSync(join(feature, "preview/renderer/build-identity.json"), '{"product":"editor"}\n');
    const rejected = spawnSync(process.execPath, [resolve(root, "scripts/compose-pages.mjs"), main, feature, join(work, "invalid")], {
      cwd: root, encoding: "utf8",
    });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /must include the lightweight preview-only runtime/);
    for (const identity of ['{"product":"preview"}\n', '{"product":"preview","nativeBuildProfile":"editor"}\n']) {
      writeFileSync(join(feature, "preview/renderer/build-identity.json"), identity);
      const invalidProfile = spawnSync(process.execPath, [resolve(root, "scripts/compose-pages.mjs"), main, feature, join(work, "invalid-profile")], {
        cwd: root, encoding: "utf8",
      });
      assert.notEqual(invalidProfile.status, 0);
      assert.match(invalidProfile.stderr, /must include the lightweight preview-only runtime/);
    }
    writeFileSync(join(feature, "preview/renderer/build-identity.json"), '{"product":"preview"}\n');
    const legacyAccepted = spawnSync(process.execPath, [resolve(root, "scripts/compose-pages.mjs"), main, feature, join(work, "legacy")], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, MAIN_SHA: mainSha, FEATURE_SHA: featureSha, ALLOW_LEGACY_FEATURE_PREVIEW: "1" },
    });
    assert.equal(legacyAccepted.status, 0, legacyAccepted.stderr || legacyAccepted.stdout);
    writeFileSync(join(feature, "preview/renderer/build-identity.json"), '{"product":"preview","nativeBuildProfile":"editor"}\n');
    const legacyRejected = spawnSync(process.execPath, [resolve(root, "scripts/compose-pages.mjs"), main, feature, join(work, "legacy-invalid")], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, MAIN_SHA: mainSha, FEATURE_SHA: featureSha, ALLOW_LEGACY_FEATURE_PREVIEW: "1" },
    });
    assert.notEqual(legacyRejected.status, 0);
    assert.match(legacyRejected.stderr, /must include the lightweight preview-only runtime/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
