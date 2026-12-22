import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeInputsFingerprint } from "../scripts/build-identity.mjs";
import { sourcePin } from "../scripts/source-pin.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function runFetchRuntime(scriptPath, cwd, args) {
  return new Promise(done => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("close", status => done({ status, stdout, stderr }));
  });
}

function buildMockFiles(profile = "preview-only", product = "preview") {
  const toolchain = JSON.parse(readFileSync(join(root, "native/toolchain.json"), "utf8"));
  const pin = sourcePin(root);
  const tree = "a".repeat(40);
  const sourceRevision = createHash("sha256").update(tree).digest("hex");
  const identity = {
    upstream: "MiaCodeWebGL",
    sourceRevision,
    upstreamGitCommit: pin.upstreamGitCommit,
    upstreamTree: tree,
    upstreamDirty: false,
    nativeInputsFingerprint: nativeInputsFingerprint(sourceRevision, toolchain, join(root, "native"), profile),
    protocolVersion: 1,
    ...toolchain,
    product,
    nativeBuildProfile: profile,
    version: "miaview-web-2-mock00000000",
  };
  const files = new Map([
    ["miacode-preview.wasm", Buffer.from("mock-wasm-bytes")],
    ["miacode-preview.js", Buffer.from("export const mock = true;\n")],
    ["qtloader.js", Buffer.from("export const loader = true;\n")],
    ["theme.css", Buffer.from(":root { --remote-theme: #123456; }\n")],
    ["miacode-slides.rcc", Buffer.from("slides")],
    ["miacode-skins.rcc", Buffer.from("skins")],
    ["miacode-hud.rcc", Buffer.from("hud")],
    ["LICENSE", Buffer.from("MIT\n")],
    ["THIRD_PARTY_NOTICES.md", Buffer.from("Notices\n")],
    ["video-demux.mjs", Buffer.from("export {};\n")],
    ["video-demux-license.md", Buffer.from("MPL\n")],
    ["sfx/timing.json", Buffer.from("{}\n")],
  ]);
  const identityBytes = Buffer.from(JSON.stringify(identity, null, 2) + "\n");
  files.set("build-identity.json", identityBytes);
  const manifest = {
    files: [...files.entries()].map(([path, data]) => ({
      path,
      byteSize: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    })),
  };
  files.set("artifact-manifest.json", Buffer.from(JSON.stringify(manifest, null, 2) + "\n"));
  return { files, identity };
}

function createStandalonePreviewPackage(dir) {
  for (const name of ["scripts", "native", "sdk", "renderer"]) {
    mkdirSync(join(dir, name), { recursive: true });
  }
  cpSync(join(root, "scripts"), join(dir, "scripts"), { recursive: true });
  cpSync(join(root, "sdk"), join(dir, "sdk"), { recursive: true });
  cpSync(join(root, "renderer"), join(dir, "renderer"), {
    recursive: true,
    filter: p => p === join(root, "renderer") || p.endsWith(".mjs"),
  });
  const nativeSrc = join(root, "native");
  cpSync(nativeSrc, join(dir, "native"), {
    recursive: true,
    filter: p => {
      const rel = p.slice(nativeSrc.length).replace(/^[\\/]+/, "");
      return !rel || !rel.startsWith("build");
    },
  });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "miacode-web-preview", type: "module" }, null, 2) + "\n");
  writeFileSync(join(dir, "source-config.json"), JSON.stringify(sourcePin(root), null, 2) + "\n");
}

async function serveFiles(files) {
  const server = createServer((req, res) => {
    const key = new URL(req.url, "http://127.0.0.1").pathname.replace(/^\/+/, "");
    const data = files.get(key);
    if (!data) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Length": data.length }).end(data);
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

test("fetch-runtime guards main repository renderer/, supports --output, and preserves remote theme.css without submodule", async () => {
  const work = mkdtempSync(join(tmpdir(), "miaview-fetch-runtime-"));
  const { files } = buildMockFiles("preview-only", "preview");
  const { server, url } = await serveFiles(files);
  const mainScript = resolve(root, "scripts/fetch-runtime.mjs");
  try {
    const emptyOut = await runFetchRuntime(mainScript, root, [url, "--output="]);
    assert.notEqual(emptyOut.status, 0);
    assert.match(emptyOut.stderr, /--output requires a non-empty directory path/);

    // Main repository must refuse overwriting default renderer/ with a preview runtime.
    const refused = await runFetchRuntime(mainScript, root, [url]);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /Refusing to overwrite repository renderer\/ with a preview runtime/);

    // Main repository with --output writes into the requested directory (and runs syncTheme when submodule exists).
    const outDir = join(work, "custom-runtime");
    const okMain = await runFetchRuntime(mainScript, root, [url, `--output=${outDir}`]);
    assert.equal(okMain.status, 0, okMain.stderr || okMain.stdout);
    assert.equal(existsSync(join(outDir, "miacode-preview.wasm.br")), true);
    assert.equal(existsSync(join(outDir, "miacode-skins.rcc.br")), true);
    const writtenIdentity = JSON.parse(readFileSync(join(outDir, "build-identity.json"), "utf8"));
    assert.equal(writtenIdentity.product, "preview");
    assert.equal(writtenIdentity.nativeBuildProfile, "preview-only");
    assert.equal(existsSync(join(outDir, "artifact-manifest.json")), true);

    // Standalone preview package without vendor/MiaCode accepts default renderer/ and preserves remote theme.css.
    const standalone = join(work, "standalone-preview");
    createStandalonePreviewPackage(standalone);
    const okStandalone = await runFetchRuntime(join(standalone, "scripts/fetch-runtime.mjs"), standalone, [url]);
    assert.equal(okStandalone.status, 0, okStandalone.stderr || okStandalone.stdout);
    assert.equal(readFileSync(join(standalone, "renderer/theme.css"), "utf8"), ":root { --remote-theme: #123456; }\n");
    assert.equal(existsSync(join(standalone, "renderer/miacode-preview.wasm.br")), true);
    assert.equal(existsSync(join(standalone, "renderer/artifact-manifest.json")), true);

    // Checksum mismatch must fail.
    const corrupted = new Map(files);
    corrupted.set("theme.css", Buffer.from("corrupted"));
    const badServer = await serveFiles(corrupted);
    try {
      const bad = await runFetchRuntime(mainScript, root, [badServer.url, `--output=${join(work, "bad-out")}`]);
      assert.notEqual(bad.status, 0);
      assert.match(bad.stderr, /Runtime checksum mismatch: theme\.css/);
    } finally {
      badServer.server.closeAllConnections?.();
      await new Promise(done => badServer.server.close(done));
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise(done => server.close(done));
    rmSync(work, { recursive: true, force: true });
  }
});
