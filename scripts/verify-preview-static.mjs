import assert from "node:assert/strict";
import { lstatSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkFileReferences } from "./file-closure.mjs";
import { isEditorRuntimePath, previewEntries, previewRuntimeDirectories, previewSounds } from "./preview-product.mjs";
import { verifyRenderer } from "./verify-renderer.mjs";

const MiB = 1024 * 1024;
const sizeLimits = { none: 38, br: 46, dual: 54 };

export function verifyPreviewStatic(directory, profile) {
  const root = resolve(directory);
  const entries = [...previewEntries, ...previewRuntimeDirectories];
  assert.deepEqual(readdirSync(root).sort(), entries.sort(), "Unexpected static package root files");
  const renderer = join(root, "renderer");
  assert.equal(verifyRenderer(renderer, profile).product, "preview");
  assert.deepEqual(readdirSync(join(renderer, "sfx")).sort(),
    previewSounds.map(path => path.slice("sfx/".length)).sort(), "Unexpected static sound files");
  let bytes = 0, references = 0;
  for (const item of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const file = join(item.parentPath, item.name);
    const path = relative(root, file).replaceAll("\\", "/");
    assert.ok(!isEditorRuntimePath(path), "Editor path in static output: " + path);
    const stat = lstatSync(file);
    assert.ok(!stat.isSymbolicLink(), "Unexpected symlink: " + path);
    if (!stat.isFile()) continue;
    bytes += stat.size;
    references += checkFileReferences(root, file, "preview-static");
  }
  assert.ok(bytes <= sizeLimits[profile] * MiB, "Static deployment exceeds size limit: " + bytes);
  console.log("preview-static (" + profile + "): " + bytes + " bytes, " + references + " local references verified");
  return bytes;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  verifyPreviewStatic(process.argv[2] ?? "build-devtools/preview-static", process.argv[3] ?? "dual");
