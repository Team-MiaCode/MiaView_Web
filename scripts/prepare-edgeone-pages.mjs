import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { brotliDecompressSync } from "node:zlib";

const fileLimit = 25 * 1024 * 1024;

export function prepareEdgeOnePages(directory, limit = fileLimit) {
  const root = resolve(directory);
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort();
  const oversized = files.filter(file => statSync(file).size > limit);
  const wasm = new Set(oversized.filter(file => file.endsWith(".wasm")));
  const omit = new Set(oversized.filter(file => file.endsWith(".wasm.gz") && wasm.has(file.slice(0, -3))));
  const relativePath = file => relative(root, file).replaceAll("\\", "/");

  for (const file of oversized)
    assert.ok(wasm.has(file) || omit.has(file), `EdgeOne file exceeds the size limit: ${relativePath(file)}`);
  if (!wasm.size) return;
  for (const file of wasm) {
    const compressed = file + ".br";
    assert.ok(existsSync(compressed) && statSync(compressed).size <= limit,
      `WASM requires a Brotli file within the EdgeOne limit: ${relativePath(file)}`);
    assert.ok(brotliDecompressSync(readFileSync(compressed)).equals(readFileSync(file)),
      `Brotli bytes do not match WASM: ${relativePath(file)}`);
  }

  const configPath = join(root, "edgeone.json");
  const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : {};
  config.headers ??= [];
  for (const file of wasm) {
    const source = "/" + relativePath(file);
    const headers = [{ key: "Content-Type", value: "application/wasm" }, { key: "Content-Encoding", value: "br" }];
    const existing = config.headers.find(rule => rule.source === source);
    if (existing) {
      const encodingHeaders = new Set(headers.map(header => header.key.toLowerCase()));
      existing.headers = [...existing.headers.filter(header => !encodingHeaders.has(header.key.toLowerCase())), ...headers];
    } else config.headers.push({ source, headers });
    copyFileSync(file + ".br", file);
    console.log(`EdgeOne WASM uses Brotli: ${source} (${statSync(file).size} bytes)`);
  }
  for (const file of omit) unlinkSync(file);
  for (const file of files.filter(path => basename(path) === "artifact-manifest.json")) {
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    const entries = manifest.files.filter(entry => !omit.has(resolve(dirname(file), entry.url ?? entry.path)));
    if (entries.length !== manifest.files.length)
      writeFileSync(file, JSON.stringify({ ...manifest, files: entries }, null, 2) + "\n");
  }
  writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
  assert.ok(statSync(configPath).size <= limit, "EdgeOne configuration exceeds the file size limit");
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  assert.ok(process.argv[2], "Usage: node scripts/prepare-edgeone-pages.mjs DIRECTORY");
  prepareEdgeOnePages(process.argv[2]);
}
