import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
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
