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
const maxAttempts = Number(process.env.EDGEONE_VERIFY_ATTEMPTS || 3);
const retryDelayMs = Number(process.env.EDGEONE_VERIFY_DELAY_MS || 15_000);

function sanitizeUrl(url) {
  return `${url.origin}${url.pathname}`;
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function summarizeDiff(actual, expected) {
  const limit = Math.min(actual.length, expected.length);
  let offset = limit;
  for (let i = 0; i < limit; i++) {
    if (actual[i] !== expected[i]) {
      offset = i;
      break;
    }
  }
  const actualHead = JSON.stringify(actual.toString("utf8", 0, Math.min(actual.length, 240)));
  const actualAtDiff = JSON.stringify(actual.toString("utf8", Math.max(0, offset - 40), Math.min(actual.length, offset + 120)));
  const expectedAtDiff = JSON.stringify(expected.toString("utf8", Math.max(0, offset - 40), Math.min(expected.length, offset + 120)));
  return [
    `actualBytes=${actual.length}`,
    `expectedBytes=${expected.length}`,
    `actualSha256=${sha256Hex(actual).slice(0, 16)}`,
    `expectedSha256=${sha256Hex(expected).slice(0, 16)}`,
    `firstDiffOffset=${offset}`,
    `actualHead=${actualHead}`,
    `actualAtDiff=${actualAtDiff}`,
    `expectedAtDiff=${expectedAtDiff}`,
  ].join(" ");
}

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
    const redirects = [];
    let target = url;
    for (let count = 0; ; count++) {
      const response = await fetch(target, { headers, redirect: "manual", signal });
      if (!redirectStatuses.has(response.status)) return { response, finalUrl: target, redirects };

      const location = response.headers.get("location");
      await response.body?.cancel();
      assert.ok(count < 5, `Too many redirects for ${url.pathname}`);
      assert.ok(location && URL.canParse(location, target), `Invalid redirect for ${url.pathname}`);
      const nextTarget = new URL(location, target);
      assert.ok(nextTarget.origin === baseUrl.origin,
        `Cross-origin redirect for ${url.pathname} (${sanitizeUrl(nextTarget)})`);
      redirects.push(`${response.status}->${sanitizeUrl(nextTarget)}`);
      target = nextTarget;

      // The signed URL can exchange its query parameters for cookies on a redirect.
      for (const header of response.headers.getSetCookie()) {
        const [cookie] = header.split(";", 1);
        const separator = cookie.indexOf("=");
        if (separator > 0) cookies.set(cookie.slice(0, separator).trim(), cookie.trim());
      }
      if (cookies.size) headers.set("cookie", [...cookies.values()].join("; "));
    }
  };
  let result = await fetchFile();
  if (result.response.status === 401 && !previewParameters) {
    await result.response.body?.cancel();
    previewParameters = await signPreview();
    result = await fetchFile();
  }
  if (!result.response.ok) {
    const eoMessage = result.response.headers.get("x-eop-msg");
    await result.response.body?.cancel();
    throw new Error(`${url.pathname} returned HTTP ${result.response.status}${eoMessage ? ` (${eoMessage})` : ""}`);
  }
  return result;
}

async function verify() {
  const failures = [];

  for (const file of ["deployment.json", "feature/app.mjs", "feature/preview/renderer/build-identity.json",
    "standalone-preview/examples/sdk-preview/index.html"]) {
    const requestPath = file.replace(/\/index\.html$/, "/");
    try {
      const { response, finalUrl, redirects } = await request(requestPath, "gzip, br");
      const bytes = Buffer.from(await response.arrayBuffer());
      const expected = await readFile(join(directory, file));
      if (bytes.equals(expected)) {
        console.log(`Verified /${file} (${bytes.length} bytes via ${sanitizeUrl(finalUrl)})`);
        continue;
      }
      console.error([
        `Mismatch /${file}:`,
        `requested=/${requestPath}`,
        `final=${sanitizeUrl(finalUrl)}`,
        `redirects=[${redirects.join(", ")}]`,
        `status=${response.status}`,
        `content-type=${response.headers.get("content-type")}`,
        `content-encoding=${response.headers.get("content-encoding")}`,
        `x-eop-msg=${response.headers.get("x-eop-msg")}`,
        summarizeDiff(bytes, expected),
      ].join(" "));
      if (requestPath !== file) {
        try {
          const probe = await request(file, "gzip, br");
          const probeBytes = Buffer.from(await probe.response.arrayBuffer());
          const matches = probeBytes.equals(expected);
          const headNote = matches
            ? ""
            : ` actualHead=${JSON.stringify(probeBytes.toString("utf8", 0, Math.min(probeBytes.length, 160)))}`;
          console.error(`Probe /${file}: status=${probe.response.status} final=${sanitizeUrl(probe.finalUrl)} bytes=${probeBytes.length} matches=${matches}${headNote}`);
        } catch (probeError) {
          console.error(`Probe /${file} failed: ${probeError.message}`);
        }
      }
      failures.push(`Published file differs: /${file}`);
    } catch (error) {
      console.error(`Check failed /${file}: ${error.message}`);
      failures.push(error.message);
    }
  }

  for (const path of compressedPaths) {
    try {
      const { response: manifest } = await request(`${dirname(path)}/artifact-manifest.json`, "gzip, br");
      const { files } = await manifest.json();
      const asset = files.find(file => file.path === path.split("/").at(-1));
      assert.ok(asset, `WASM missing from the artifact manifest: /${path}`);
      const localManifest = await readJson(join(dirname(path), "artifact-manifest.json"));
      assert.deepEqual(files, localManifest.files, `Published WASM manifest differs for /${path}`);
      const { response, finalUrl, redirects } = await request(path, "br");
      const hash = createHash("sha256");
      let size = 0;
      for await (const chunk of response.body) {
        hash.update(chunk);
        size += chunk.length;
      }
      const actualSha256 = hash.digest("hex");
      console.log([
        `Fetched /${path}:`,
        `status=${response.status}`,
        `final=${sanitizeUrl(finalUrl)}`,
        `redirects=[${redirects.join(", ")}]`,
        `content-encoding=${response.headers.get("content-encoding")}`,
        `content-type=${response.headers.get("content-type")}`,
        `decodedBytes=${size}`,
        `expectedBytes=${asset.byteSize}`,
        `sha256=${actualSha256}`,
      ].join(" "));
      assert.equal(response.headers.get("content-encoding"), "br", `Unexpected encoding for /${path}`);
      assert.match(response.headers.get("content-type") ?? "", /^application\/wasm(?:;|$)/i);
      assert.equal(size, asset.byteSize, `Decoded WASM bytes for /${path}`);
      assert.equal(actualSha256, asset.sha256, `Decoded WASM SHA-256 for /${path}`);
      console.log(`Verified /${path}: Brotli decodes to ${size} bytes with SHA-256 ${asset.sha256}`);
    } catch (error) {
      console.error(`WASM check failed /${path}: ${error.message}`);
      failures.push(error.message);
    }
  }

  assert.equal(failures.length, 0, failures.join("; "));
}

for (let attempt = 1; ; attempt++) {
  try {
    await verify();
    console.log(`Verified EdgeOne deployment for ${deployment.feature.branch} ${deployment.feature.commit}`);
    break;
  } catch (error) {
    if (attempt >= maxAttempts) throw error;
    console.warn(error.cause?.message ? `${error.message}: ${error.cause.message}` : error.message);
    await setTimeout(retryDelayMs);
  }
}
