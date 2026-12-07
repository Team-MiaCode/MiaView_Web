import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { prepareEdgeOnePages } from "../scripts/prepare-edgeone-pages.mjs";

const limit = 1024;
const moduleHeader = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
const largeWasm = Buffer.concat([moduleHeader, Buffer.from([0, 0x82, 0x20, 0]), Buffer.alloc(4097)]);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "miaview-edgeone-"));
  t.after(() => rmSync(root, { recursive: true }));
  const put = (path, bytes) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  };
  return { root, put };
}

test("EdgeOne receives an under-limit WASM that compiles transparently at the original URL", async t => {
  const { root, put } = fixture(t);
  put("wasm/large.wasm", largeWasm);
  put("wasm/large.wasm.br", brotliCompressSync(largeWasm));
  put("wasm/large.wasm.gz", gzipSync(largeWasm, { level: 0 }));
  put("feature/preview/renderer/small.wasm", moduleHeader);
  const wasmEntry = { path: "large.wasm", url: "../wasm/large.wasm", byteSize: largeWasm.length };
  put("renderer/artifact-manifest.json", JSON.stringify({ files: [wasmEntry,
    { path: "large.wasm.gz", url: "../wasm/large.wasm.gz" }] }));
  put("edgeone.json", JSON.stringify({ headers: [{ source: "/wasm/large.wasm",
    headers: [{ key: "Cache-Control", value: "public" }] }] }));

  prepareEdgeOnePages(root, limit);
  const bytes = readFileSync(join(root, "wasm/large.wasm"));
  assert.ok(bytes.length <= limit);
  assert.throws(() => readFileSync(join(root, "wasm/large.wasm.gz")), { code: "ENOENT" });
  assert.deepEqual(readFileSync(join(root, "feature/preview/renderer/small.wasm")), moduleHeader);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "renderer/artifact-manifest.json"))).files, [wasmEntry]);
  const [rule] = JSON.parse(readFileSync(join(root, "edgeone.json"))).headers;
  assert.equal(rule.source, "/wasm/large.wasm");
  const headers = Object.fromEntries(rule.headers.map(({ key, value }) => [key, value]));
  assert.equal(headers["Cache-Control"], "public");
  const server = createServer((request, response) => response.writeHead(200, headers).end(bytes));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}${rule.source}`;
  const response = await fetch(url);
  assert.deepEqual(Buffer.from(await response.clone().arrayBuffer()), largeWasm);
  assert.ok(await WebAssembly.compileStreaming(response) instanceof WebAssembly.Module);
});

test("EdgeOne packaging rejects missing or incorrect Brotli data before replacing the WASM", t => {
  const { root, put } = fixture(t);
  put("renderer/large.wasm", largeWasm);
  assert.throws(() => prepareEdgeOnePages(root, limit), /requires a Brotli file/);
  put("renderer/large.wasm.br", brotliCompressSync(moduleHeader));
  assert.throws(() => prepareEdgeOnePages(root, limit), /Brotli bytes do not match WASM/);
  assert.deepEqual(readFileSync(join(root, "renderer/large.wasm")), largeWasm);
});

test("EdgeOne verification follows a signed access redirect and checks the published bytes", async t => {
  const { root, put } = fixture(t);
  const files = new Map([
    ["/deployment.json", JSON.stringify({ feature: { branch: "WebEditorDev", commit: "test-revision" } })],
    ["/feature/app.mjs", "export {};"],
    ["/feature/preview/renderer/build-identity.json", "{}"],
    ["/standalone-preview/examples/sdk-preview/index.html", "<!doctype html>"],
    ["/renderer/artifact-manifest.json", JSON.stringify({ files: [{
      path: "large.wasm", byteSize: largeWasm.length,
      sha256: createHash("sha256").update(largeWasm).digest("hex"),
    }] })],
  ]);
  for (const [path, bytes] of files) put(path.slice(1), bytes);
  put("renderer/large.wasm", largeWasm);
  put("renderer/large.wasm.br", brotliCompressSync(largeWasm));
  prepareEdgeOnePages(root, limit);

  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://localhost");
    if (searchParams.get("eo_token") === "test-token" && searchParams.get("eo_time") === "123" &&
        searchParams.get("revision") === "test-revision") {
      return response.writeHead(302, {
        Location: pathname,
        "Set-Cookie": ["eo_session=verified; Path=/; HttpOnly", "eo_time=123; Path=/"],
      }).end();
    }
    if (request.headers.cookie !== "eo_session=verified; eo_time=123") return response.writeHead(401).end();
    if (pathname === "/renderer/large.wasm") {
      return response.writeHead(200, { "Content-Encoding": "br", "Content-Type": "application/wasm" })
        .end(readFileSync(join(root, "renderer/large.wasm")));
    }
    const bytes = files.get(pathname.endsWith("/") ? pathname + "index.html" : pathname);
    return response.writeHead(bytes === undefined ? 404 : 200).end(bytes);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const mockSigning = `
    import assert from "node:assert/strict";
    const fetchFile = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      if (url !== "https://pages-api.edgeone.ai/v1") return fetchFile(url, options);
      assert.equal(options.method, "POST");
      assert.equal(options.headers.authorization, "Bearer test-signing-key");
      assert.deepEqual(JSON.parse(options.body), {
        Action: "DescribePagesEncipherToken", Text: "127.0.0.1",
      });
      return Response.json({ Code: 0, Data: { Response: { Token: "test-token", Timestamp: 123 } } });
    };
  `;
  const verifier = fileURLToPath(new URL("../scripts/verify-edgeone-pages.mjs", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--import", "data:text/javascript," + encodeURIComponent(mockSigning),
    verifier, root, `http://127.0.0.1:${server.address().port}/`,
  ], { env: { ...process.env, EDGEONE_API_TOKEN: "test-signing-key" } });
  assert.match(stdout, /Verified EdgeOne deployment for WebEditorDev test-revision/);
});

test("EdgeOne verification reports directory mismatch details and still verifies WASM without leaking secrets", async t => {
  const { root, put } = fixture(t);
  const files = new Map([
    ["/deployment.json", JSON.stringify({ feature: { branch: "WebEditorDev", commit: "test-revision" } })],
    ["/feature/app.mjs", "export {};"],
    ["/feature/preview/renderer/build-identity.json", "{}"],
    ["/standalone-preview/examples/sdk-preview/index.html", "<!doctype html><title>sdk</title>"],
    ["/renderer/artifact-manifest.json", JSON.stringify({ files: [{
      path: "large.wasm", byteSize: largeWasm.length,
      sha256: createHash("sha256").update(largeWasm).digest("hex"),
    }] })],
  ]);
  for (const [path, bytes] of files) put(path.slice(1), bytes);
  put("renderer/large.wasm", largeWasm);
  put("renderer/large.wasm.br", brotliCompressSync(largeWasm));
  prepareEdgeOnePages(root, limit);

  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://localhost");
    if (searchParams.get("eo_token") === "test-token" && searchParams.get("eo_time") === "123" &&
        searchParams.get("revision") === "test-revision") {
      return response.writeHead(302, {
        Location: pathname,
        "Set-Cookie": ["eo_session=verified; Path=/; HttpOnly", "eo_time=123; Path=/"],
      }).end();
    }
    if (request.headers.cookie !== "eo_session=verified; eo_time=123") return response.writeHead(401).end();
    if (pathname === "/renderer/large.wasm") {
      return response.writeHead(200, { "Content-Encoding": "br", "Content-Type": "application/wasm" })
        .end(readFileSync(join(root, "renderer/large.wasm")));
    }
    if (pathname === "/standalone-preview/examples/sdk-preview/") {
      return response.writeHead(200, { "Content-Type": "text/html" }).end("<html>wrong</html>");
    }
    const bytes = files.get(pathname);
    return response.writeHead(bytes === undefined ? 404 : 200).end(bytes);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const mockSigning = `
    const fetchFile = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      if (url !== "https://pages-api.edgeone.ai/v1") return fetchFile(url, options);
      return Response.json({ Code: 0, Data: { Response: { Token: "test-token", Timestamp: 123 } } });
    };
  `;
  const verifier = fileURLToPath(new URL("../scripts/verify-edgeone-pages.mjs", import.meta.url));
  let failure;
  try {
    await promisify(execFile)(process.execPath, [
      "--import", "data:text/javascript," + encodeURIComponent(mockSigning),
      verifier, root, `http://127.0.0.1:${server.address().port}/`,
    ], {
      env: {
        ...process.env,
        EDGEONE_API_TOKEN: "test-signing-key",
        EDGEONE_VERIFY_ATTEMPTS: "1",
      },
    });
  } catch (error) {
    failure = error;
  }
  assert.ok(failure, "Expected verification to fail when directory response differs");
  const combined = `${failure.stdout}\n${failure.stderr}`;
  assert.match(combined, /Published file differs: \/standalone-preview\/examples\/sdk-preview\/index\.html/);
  assert.match(combined, /Probe \/standalone-preview\/examples\/sdk-preview\/index\.html: status=200 .* matches=true/);
  assert.match(combined, /Verified \/renderer\/large\.wasm: Brotli decodes to/);
  for (const secret of ["test-token", "test-signing-key", "eo_session=verified"])
    assert.equal(combined.includes(secret), false, `Output leaked secret ${secret}`);
});
