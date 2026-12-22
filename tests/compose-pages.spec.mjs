import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function createSiteInput(directory, { withDemo = false, withPreview = false } = {}) {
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
  if (withPreview) {
    for (const [relative, content] of [
      ["preview/index.html", "<!doctype html><title>Lightweight player</title>"],
      ["preview/renderer/build-identity.json", '{"product":"preview","nativeBuildProfile":"preview-only"}\n'],
      ["preview/renderer/sfx/break.mp3", "lightweight sound"],
    ]) {
      const target = join(directory, relative);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
  }
  if (!withDemo) return;
  for (const [relative, content] of [
    ["examples/sdk-preview/index.html", '<!doctype html><head><title>SDK</title></head><body></body>'],
    ["examples/sdk-preview/app.mjs", "export {};\n"],
    ["examples/sdk-preview/page.css", "body {}\n"],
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
  const runCompose = (target, extraEnv = {}) => spawnSync(
    process.execPath,
    [resolve(root, "scripts/compose-pages.mjs"), main, feature, join(work, target)],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, MAIN_SHA: mainSha, FEATURE_SHA: featureSha, ...extraEnv },
    },
  );
  try {
    createSiteInput(main, { withPreview: true, withDemo: true });
    createSiteInput(feature, { withPreview: true, withDemo: true });
    const result = spawnSync(process.execPath, [resolve(root, "scripts/compose-pages.mjs"), main, feature, output], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, MAIN_SHA: mainSha, FEATURE_SHA: featureSha },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(readFileSync(join(output, "preview/renderer/sfx/break.mp3"), "utf8"), "lightweight sound");
    assert.equal(readFileSync(join(output, "feature/preview/renderer/sfx/break.mp3"), "utf8"), "lightweight sound");
    assert.equal(existsSync(join(output, "feature/preview/renderer/sfx/break.wav")), false);
    assert.equal(existsSync(join(output, "examples/sdk-preview/index.html")), true);
    assert.equal(existsSync(join(output, "feature/examples/sdk-preview/index.html")), true);
    const legacyHtml = readFileSync(join(output, "standalone-preview/examples/sdk-preview/index.html"), "utf8");
    assert.ok(legacyHtml.includes('<base href="../../../feature/examples/sdk-preview/">'));
    const manifest = JSON.parse(readFileSync(join(output, "deployment.json"), "utf8"));
    assert.deepEqual(manifest.main, {
      branch: "main",
      commit: mainSha,
      path: "/",
      previewPath: "/preview/",
      sdkPreviewPath: "/examples/sdk-preview/",
    });
    assert.deepEqual(manifest.sdkPreview, {
      branch: "WebEditorDev",
      commit: featureSha,
      runtimeCommit: featureSha,
      path: "/feature/examples/sdk-preview/",
      legacyPath: "/standalone-preview/examples/sdk-preview/",
    });

    // Feature side strict validation + legacy opt-in
    for (const identity of ['{"product":"editor"}\n', '{"product":"preview"}\n', '{"product":"preview","nativeBuildProfile":"editor"}\n']) {
      writeFileSync(join(feature, "preview/renderer/build-identity.json"), identity);
      const invalid = runCompose("invalid-feature-" + Math.random().toString(36).slice(2));
      assert.notEqual(invalid.status, 0);
      assert.match(invalid.stderr, /Feature Pages must include the lightweight preview-only runtime/);
    }
    writeFileSync(join(feature, "preview/renderer/build-identity.json"), '{"product":"preview"}\n');
    const legacyFeatureOk = runCompose("legacy-feature-ok", { ALLOW_LEGACY_FEATURE_PREVIEW: "1" });
    assert.equal(legacyFeatureOk.status, 0, legacyFeatureOk.stderr || legacyFeatureOk.stdout);
    writeFileSync(join(feature, "preview/renderer/build-identity.json"), '{"product":"preview","nativeBuildProfile":"editor"}\n');
    const legacyFeatureBad = runCompose("legacy-feature-bad", { ALLOW_LEGACY_FEATURE_PREVIEW: "1" });
    assert.notEqual(legacyFeatureBad.status, 0);
    assert.match(legacyFeatureBad.stderr, /Feature Pages must include the lightweight preview-only runtime/);

    // Restore feature side and verify main side strict validation + legacy opt-in
    writeFileSync(join(feature, "preview/renderer/build-identity.json"), '{"product":"preview","nativeBuildProfile":"preview-only"}\n');
    for (const identity of ['{"product":"editor"}\n', '{"product":"preview"}\n', '{"product":"preview","nativeBuildProfile":"editor"}\n']) {
      writeFileSync(join(main, "preview/renderer/build-identity.json"), identity);
      const invalid = runCompose("invalid-main-" + Math.random().toString(36).slice(2));
      assert.notEqual(invalid.status, 0);
      assert.match(invalid.stderr, /Main Pages must include the lightweight preview-only runtime/);
    }
    writeFileSync(join(main, "preview/renderer/build-identity.json"), '{"product":"preview"}\n');
    const legacyMainOk = runCompose("legacy-main-ok", { ALLOW_LEGACY_MAIN_PREVIEW: "1" });
    assert.equal(legacyMainOk.status, 0, legacyMainOk.stderr || legacyMainOk.stdout);
    writeFileSync(join(main, "preview/renderer/build-identity.json"), '{"product":"preview","nativeBuildProfile":"editor"}\n');
    const legacyMainBad = runCompose("legacy-main-bad", { ALLOW_LEGACY_MAIN_PREVIEW: "1" });
    assert.notEqual(legacyMainBad.status, 0);
    assert.match(legacyMainBad.stderr, /Main Pages must include the lightweight preview-only runtime/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
