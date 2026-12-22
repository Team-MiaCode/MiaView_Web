import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { previewEntries, previewRuntimeDirectories } from "./preview-product.mjs";
import { writeRendererInventory } from "./update-artifacts.mjs";
import { compressionProfiles } from "./verify-renderer.mjs";
import { verifyPreviewStatic } from "./verify-preview-static.mjs";

const [sourcePath = "build-devtools/products/preview", outputPath = "build-devtools/preview-static", profile = "dual"] = process.argv.slice(2);
const source = resolve(sourcePath), output = resolve(outputPath), build = resolve("build-devtools");
const outputRelative = relative(build, output);
assert.ok(outputRelative && !outputRelative.startsWith(".."), "Use a child output of build-devtools");
assert.ok(!existsSync(output), "Use an empty preview output directory: " + output);
const encodings = compressionProfiles[profile];
assert.ok(encodings, "Unknown precompression profile: " + profile);
const check = spawnSync(process.execPath, ["scripts/verify.mjs"], { cwd: source, stdio: "inherit" });
if (check.error || check.status !== 0) throw check.error ?? new Error("Invalid SDK input package");
mkdirSync(output, { recursive: true });
for (const name of [...previewEntries, ...previewRuntimeDirectories])
  cpSync(join(source, name), join(output, name), { recursive: true, filter: path => {
    const sidecar = /\.(br|gz)$/.exec(basename(path));
    return !sidecar || encodings.some(([extension]) => sidecar[1] === extension);
  } });
writeRendererInventory(join(output, "renderer"));
verifyPreviewStatic(output, profile);
