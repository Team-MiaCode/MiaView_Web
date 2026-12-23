import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const MAX_ASSET_BYTES = 5 * 1024 * 1024;
const DEMO_FILES = ["maidata.txt", "track.mp3", "cover.png"];
const FORBIDDEN_PREFIXES = ["services/", "ui/", "renderer/", "dev/"];

function collectImportSpecifiers(source) {
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
  const specifiers = [];
  const patterns = [
    /\b(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of withoutComments.matchAll(pattern)) {
      specifiers.push(match[1]);
    }
  }
  const dynamicImportCount = [...withoutComments.matchAll(/\bimport\s*\(/g)].length;
  return { specifiers, dynamicImportCount };
}

test("sdk-preview app.mjs imports only public ../../sdk/index.mjs", () => {
  const appPath = resolve("examples/sdk-preview/app.mjs");
  const source = readFileSync(appPath, "utf8");
  const { specifiers, dynamicImportCount } = collectImportSpecifiers(source);

  assert.deepEqual(specifiers, ["../../sdk/index.mjs"]);
  assert.equal(dynamicImportCount, 0, "app.mjs must not use dynamic import()");
  for (const prefix of FORBIDDEN_PREFIXES) {
    assert.equal(
      specifiers.some(spec => spec.includes(prefix)),
      false,
      `app.mjs must not import from ${prefix}`,
    );
  }
});

test("sdk-preview demo assets exist, are bounded, and maidata has two difficulties", () => {
  for (const name of DEMO_FILES) {
    const filePath = resolve("examples/sdk-preview/demo", name);
    const stat = statSync(filePath);
    assert.equal(stat.isFile(), true, `${name} must be a regular file`);
    assert.ok(stat.size > 0, `${name} must be non-empty`);
    assert.ok(stat.size < MAX_ASSET_BYTES, `${name} must be smaller than 5 MiB (got ${stat.size})`);
  }

  const maidata = readFileSync(resolve("examples/sdk-preview/demo/maidata.txt"), "utf8");
  assert.match(maidata, /^&title=MiaCode Example\r?$/m);
  assert.match(maidata, /^&lv_5=/m);
  assert.match(maidata, /^&lv_6=/m);
});
