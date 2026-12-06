import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";

const [directory, site] = process.argv.slice(2);
assert.ok(directory && site, "Usage: node scripts/verify-edgeone-pages.mjs DIRECTORY URL");
const baseUrl = new URL(site);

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

let previewParameters;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

async function signPreview() {
  const apiToken = process.env.EDGEONE_API_TOKEN;
  assert.ok(apiToken, "EdgeOne preview access requires EDGEONE_API_TOKEN");
  const response = await fetch("https://pages-api.edgeone.ai/v1", {
    method: "POST",
    headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
    body: JSON.stringify({ Action: "DescribePagesEncipherToken", Text: baseUrl.hostname }),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  assert.ok(response.ok, `EdgeOne preview signing returned HTTP ${response.status}`);
  const result = await response.json();
  const preview = result.Data?.Response;
  assert.ok(Number(result.Code) === 0 && preview?.Token && preview.Timestamp,
    "EdgeOne did not provide a signed preview");
  return { eo_token: preview.Token, eo_time: String(preview.Timestamp) };
}

async function request(path, encoding) {
  const url = new URL(path, baseUrl);
  const fetchFile = async () => {
    url.search = new URLSearchParams({ revision: deployment.feature.commit, ...previewParameters });
    const headers = new Headers({ "accept-encoding": encoding, "cache-control": "no-cache" });
    const cookies = new Map();
    const signal = AbortSignal.timeout(60_000);
    let target = url;
    for (let redirects = 0; ; redirects++) {
      const response = await fetch(target, { headers, redirect: "manual", signal });
      if (!redirectStatuses.has(response.status)) return response;

      const location = response.headers.get("location");
      await response.body?.cancel();
      assert.ok(redirects < 5, `Too many redirects for ${url.pathname}`);
      assert.ok(location && URL.canParse(location, target), `Invalid redirect for ${url.pathname}`);
      target = new URL(location, target);
      assert.ok(target.origin === baseUrl.origin, `Cross-origin redirect for ${url.pathname}`);

      // The signed URL can exchange its query parameters for cookies on a redirect.
      for (const header of response.headers.getSetCookie()) {
        const [cookie] = header.split(";", 1);
        cookies.set(cookie.slice(0, cookie.indexOf("=")), cookie);
      }
      if (cookies.size) headers.set("cookie", [...cookies.values()].join("; "));
    }
  };
  let response = await fetchFile();
  if (response.status === 401 && !previewParameters) {
    await response.body?.cancel();
    previewParameters = await signPreview();
    response = await fetchFile();
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${url.pathname} returned HTTP ${response.status}`);
  }
  return response;
}

async function verify() {
  for (const file of ["deployment.json", "feature/app.mjs", "feature/preview/renderer/build-identity.json",
    "standalone-preview/examples/sdk-preview/index.html"]) {
    const response = await request(file.replace(/\/index\.html$/, "/"), "gzip, br");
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
