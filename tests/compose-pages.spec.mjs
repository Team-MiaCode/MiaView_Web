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
  ]) {
    const target = join(directory, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

test("compose-pages uses feature examples/sdk-preview and retains legacy compatibility redirect", () => {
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
    assert.equal(existsSync(join(output, "feature/examples/sdk-preview/index.html")), true);
    const legacyHtml = readFileSync(join(output, "standalone-preview/examples/sdk-preview/index.html"), "utf8");
    assert.ok(legacyHtml.includes('<base href="../../../feature/examples/sdk-preview/">'));
    const manifest = JSON.parse(readFileSync(join(output, "deployment.json"), "utf8"));
    assert.deepEqual(manifest.sdkPreview, {
      branch: "feature/web-editor-migration",
      commit: featureSha,
      runtimeCommit: featureSha,
      path: "/feature/examples/sdk-preview/",
      legacyPath: "/standalone-preview/examples/sdk-preview/",
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
