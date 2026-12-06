import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";

const [directory, site] = process.argv.slice(2);
assert.ok(directory && site, "Usage: node scripts/verify-edgeone-pages.mjs DIRECTORY URL");

const readJson = async path => JSON.parse(await readFile(join(directory, path), "utf8"));
const deployment = await readJson("deployment.json");
const config = await readJson("edgeone.json").catch(error => {
  if (error.code === "ENOENT") return {};
  throw error;
});
const compressedPaths = (config.headers ?? [])
  .filter(rule => rule.source.endsWith(".wasm") && rule.headers.some(header =>
    header.key.toLowerCase() === "content-encoding" && header.value === "br"))
  .map(rule => rule.source.slice(1));

async function request(path, encoding) {
  const url = new URL(path, site);
  url.searchParams.set("revision", deployment.feature.commit);
  const response = await fetch(url, {
    headers: { "accept-encoding": encoding, "cache-control": "no-cache" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${url.pathname} returned HTTP ${response.status}`);
  }
  return response;
}

async function verify() {
  for (const file of ["deployment.json", "feature/app.mjs", "feature/preview/renderer/build-identity.json",
    "standalone-preview/examples/sdk-preview/index.html"]) {
    const response = await request(file, "gzip, br");
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.equals(await readFile(join(directory, file))), `Published file differs: /${file}`);
  }

  for (const path of compressedPaths) {
    const manifest = await request(`${dirname(path)}/artifact-manifest.json`, "gzip, br");
    const { files } = await manifest.json();
    const asset = files.find(file => file.path === path.split("/").at(-1));
    assert.ok(asset, `WASM missing from the artifact manifest: /${path}`);
    const localManifest = await readJson(join(dirname(path), "artifact-manifest.json"));
    assert.deepEqual(files, localManifest.files, `Published WASM manifest differs for /${path}`);
    const response = await request(path, "br");
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of response.body) {
      hash.update(chunk);
      size += chunk.length;
    }
    assert.equal(response.headers.get("content-encoding"), "br", `Unexpected encoding for /${path}`);
    assert.match(response.headers.get("content-type") ?? "", /^application\/wasm(?:;|$)/i);
    assert.equal(size, asset.byteSize, `Decoded WASM bytes for /${path}`);
    assert.equal(hash.digest("hex"), asset.sha256, `Decoded WASM SHA-256 for /${path}`);
    console.log(`Verified /${path}: Brotli decodes to ${size} bytes with SHA-256 ${asset.sha256}`);
  }
}

for (let attempt = 1; ; attempt++) {
  try {
    await verify();
    console.log(`Verified EdgeOne deployment for ${deployment.feature.branch} ${deployment.feature.commit}`);
    break;
  } catch (error) {
    if (attempt === 3) throw error;
    console.warn(error.message);
    await setTimeout(15_000);
  }
}
