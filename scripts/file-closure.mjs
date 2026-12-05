import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, relative, resolve, sep } from "node:path";

export function checkFileReferences(root, file, product) {
  const local = relative(root, file).replaceAll("\\", "/");
  if (![".mjs", ".mts", ".css", ".html", ".ts"].includes(extname(file)) || local.startsWith("renderer/vendor/") || local.startsWith("tests/")) return 0;
  const source = readFileSync(file, "utf8");
  const references = [];
  if (/\.(?:mjs|mts|ts)$/.test(file)) {
    for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)["'](\.[^"']+)["']/g)) references.push(match[1]);
    for (const match of source.matchAll(/\bnew\s+URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g)) references.push(match[1]);
  } else if (extname(file) === ".css") {
    for (const match of source.matchAll(/url\(\s*["']?([^)'"\s]+)["']?\s*\)/g)) references.push(match[1]);
  } else {
    for (const match of source.matchAll(/(?:src|href)=["']([^"']+)["']/g)) references.push(match[1]);
    for (const match of source.matchAll(/\bimport\(\s*["'](\.[^"']+)["']\s*\)/g)) references.push(match[1]);
  }
  let checked = 0;
  for (const reference of references) {
    if (/^(?:[a-z]+:|#|\/)/i.test(reference) || reference.includes("${")) continue;
    const target = resolve(dirname(file), reference.split(/[?#]/)[0]);
    assert.ok(target === root || target.startsWith(root + sep), `${product}/${local}: parent dependency ${reference}`);
    // TS resolves .mjs declarations through their same-name .d.mts files.
    assert.ok(!extname(target) || existsSync(target) || /\.mjs$/.test(target) && existsSync(target.replace(/\.mjs$/, ".d.mts")), `${product}/${local}: missing ${reference}`);
    ++checked;
  }
  return checked;
}
