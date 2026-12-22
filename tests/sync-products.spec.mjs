import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function runSyncProducts(args) {
  return spawnSync(process.execPath, [resolve(root, "scripts/sync-products.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

test("sync-products validates empty CLI paths and requires --preview-runtime or --allow-editor-runtime", () => {
  const work = mkdtempSync(join(tmpdir(), "miaview-sync-products-"));
  try {
    const emptyPreviewRuntime = runSyncProducts(["--preview-runtime="]);
    assert.notEqual(emptyPreviewRuntime.status, 0);
    assert.match(emptyPreviewRuntime.stderr, /--preview-runtime requires a non-empty directory path/);

    const emptyOutput = runSyncProducts(["--output="]);
    assert.notEqual(emptyOutput.status, 0);
    assert.match(emptyOutput.stderr, /--output requires a non-empty directory path/);

    const missingPreviewRuntime = runSyncProducts(["--runtime", `--output=${join(work, "out-missing-arg")}`]);
    assert.notEqual(missingPreviewRuntime.status, 0);
    assert.match(missingPreviewRuntime.stderr, /requires --preview-runtime=<dir> \(or explicit --allow-editor-runtime\)/);

    const nonexistentRuntime = runSyncProducts([
      "--runtime",
      `--preview-runtime=${join(work, "does-not-exist")}`,
      `--output=${join(work, "out-missing-dir")}`,
    ]);
    assert.notEqual(nonexistentRuntime.status, 0);
    assert.match(nonexistentRuntime.stderr, /Missing --preview-runtime directory/);

    const badProfileDir = join(work, "bad-profile");
    mkdirSync(badProfileDir, { recursive: true });
    writeFileSync(join(badProfileDir, "build-identity.json"), JSON.stringify({ nativeBuildProfile: "editor" }));
    const badProfile = runSyncProducts([
      "--runtime",
      `--preview-runtime=${badProfileDir}`,
      `--output=${join(work, "out-bad-profile")}`,
    ]);
    assert.notEqual(badProfile.status, 0);
    assert.match(badProfile.stderr, /Expected preview-only --preview-runtime profile/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
