import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, statSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve, sep, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const { chromium } = await import(process.env.MIACODE_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.MIACODE_PLAYWRIGHT_MODULE).href : "playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(join(root, "build-devtools"), { recursive: true });
const output = mkdtempSync(join(root, "build-devtools", "pages-test-"));
const previewStatic = process.env.MIACODE_PAGES_PREVIEW_STATIC;
const build = spawnSync(process.execPath, ["scripts/build-pages.mjs", join(output, "site"), ...(previewStatic ? [previewStatic] : [])],
  { cwd: root, encoding: "utf8" });
assert.equal(build.status, 0, build.stderr);
const siteRoot = join(output, "site");
const prefix = process.env.MIACODE_PAGES_PREFIX || "/MiaView_Web/";
const mime = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript",
  ".wasm": "application/wasm", ".css": "text/css", ".json": "application/json", ".txt": "text/plain; charset=utf-8",
  ".wav": "audio/wav", ".mp3": "audio/mpeg", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer((request, response) => {
  // Deliberately omit dev upload/log routes: this must run on static hosting.
  if (!["GET", "HEAD"].includes(request.method)) { response.writeHead(405).end(); return; }
  if (!request.url.startsWith(prefix)) { response.writeHead(404).end(); return; }
  try {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const path = resolve(siteRoot, "." + pathname.slice(prefix.length - 1));
    if (!path.startsWith(siteRoot + sep) || !statSync(path).isFile()) { response.writeHead(404).end(); return; }
    const bytes = readFileSync(path);
    response.writeHead(200, { "Content-Type": mime[extname(path)] ?? "application/octet-stream", "Content-Length": bytes.length });
    response.end(request.method === "HEAD" ? undefined : bytes);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}${prefix}`;
const browser = await chromium.launch({ executablePath: process.env.MIACODE_CHROMIUM,
  headless: true, args: ["--mute-audio", "--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1080 } });
  const errors = [], methods = [], missing = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => methods.push(request.method()));
  page.on("response", response => { if (response.status() >= 400) missing.push(response.url()); });
  await page.goto(pathToFileURL(join(siteRoot, "index.html")).href);
  await page.locator(".local-server-help").waitFor();
  assert.equal(await page.locator(".local-server-help code").textContent(), "npm run dev");
  assert.equal(await page.locator(".local-server-help a").getAttribute("href"), "http://127.0.0.1:3030/index.html");
  assert.equal(await page.locator("iframe").count(), 0);
  assert.deepEqual(errors, [], "File entry displays the local HTTP startup instructions");
  await page.goto(base + "index.html");
  await page.locator(".welcome-title").waitFor();
  await page.evaluate(() => document.getElementById("workbench").editor.ready);
  await page.evaluate(() => document.getElementById("workbench").editor.command("file.demo"));
  const opening = page.waitForEvent("popup");
  await page.evaluate(() => document.getElementById("workbench").editor.command("preview.detach"));
  const detached = await opening;
  detached.on("pageerror", error => errors.push(error.message));
  assert.equal(new URL(detached.url()).pathname, `${prefix}preview-window.html`);
  const detachedRenderer = new URL(await detached.locator("iframe").getAttribute("src"));
  assert.equal(detachedRenderer.pathname, `${prefix}renderer/index.html`);
  await page.evaluate(() => document.getElementById("workbench").editor.command("preview.detach"));
  assert.equal(detached.isClosed(), true);
  await page.goto(base + "examples/index.html");
  assert.equal(await page.locator("#local-pv").isDisabled(), true);
  const folder = join(output, "chart");
  mkdirSync(folder);
  writeFileSync(join(folder, "maidata.txt"), readFileSync(join(root, "tests/fixtures/maidata.txt")));
  await page.locator("#files").setInputFiles(folder);
  await page.locator("#play:not([disabled])").waitFor({ timeout: 90000 });
  const frame = page.frameLocator("#preview iframe");
  const iframeUrl = new URL(await page.locator("#preview iframe").getAttribute("src"));
  assert.equal(iframeUrl.pathname, `${prefix}renderer/index.html`);
  await page.locator("#difficulty").selectOption("3");
  await page.waitForFunction(() => document.getElementById("status").textContent === "");
  await page.locator("#local-pv").setInputFiles({ name: "unsupported.webm", mimeType: "video/webm", buffer: Buffer.from("invalid video") });
  await page.waitForFunction(() => document.getElementById("status").textContent.includes("无法解码"));
  assert.equal(await page.locator("#local-pv").isEnabled(), true, "A failed PV must remain replaceable");
  await page.locator("#local-pv").setInputFiles(join(root, "tests/fixtures/bg-pattern.webm"));
  await page.locator("#local-pv:not([disabled])").waitFor();
  assert.equal(await page.locator("#difficulty").inputValue(), "3");
  assert.ok((await page.locator("#media-status").textContent()).includes("bg-pattern.webm"));
  const wave = Buffer.alloc(44 + 24000 * 12 * 2);
  wave.write("RIFF"); wave.writeUInt32LE(wave.length - 8, 4); wave.write("WAVEfmt ", 8);
  wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(24000, 24); wave.writeUInt32LE(48000, 28); wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34); wave.write("data", 36); wave.writeUInt32LE(wave.length - 44, 40);
  for (let i = 0; i < 24000 * 12; i++) wave.writeInt16LE(Math.round(Math.sin(i / 24000 * 2 * Math.PI * 440) * 800), 44 + i * 2);
  const audio = join(output, "local-track.wav");
  writeFileSync(audio, wave);
  await page.locator("#local-audio").setInputFiles(audio);
  await page.locator("#local-audio:not([disabled])").waitFor();
  assert.ok((await page.locator("#media-status").textContent()).includes("local-track.wav"));
  await page.locator("#play").click();
  await frame.getByRole("button", { name: "暂停", exact: true }).waitFor();
  await page.locator("#pause").click();
  await frame.getByRole("button", { name: "播放", exact: true }).waitFor();
  mkdirSync(join(root, "artifacts/ui"), { recursive: true });
  await page.screenshot({ path: join(root, "artifacts/ui/pages-local-files.png"), fullPage: true });
  await page.locator("#remove-pv").click();
  await page.locator("#local-pv:not([disabled])").waitFor();
  assert.ok((await page.locator("#media-status").textContent()).includes("PV：未选择"));
  assert.equal(await page.locator("#remove-pv").isDisabled(), true);
  assert.ok(methods.every(method => ["GET", "HEAD"].includes(method)), "Local media must not be uploaded");
  if (existsSync(join(siteRoot, "editor/index.html"))) {
    for (const product of ["editor", "preview"])
      for (const directory of ["sdk", "renderer", "ui", "services"])
        assert.equal(existsSync(join(siteRoot, product, directory)), Boolean(previewStatic && product === "preview"), `${product} ${directory}`);
    if (previewStatic) {
      const identity = JSON.parse(readFileSync(join(siteRoot, "preview/renderer/build-identity.json"), "utf8"));
      assert.equal(identity.product, "preview");
      assert.equal(identity.nativeBuildProfile, "preview-only");
      assert.equal(existsSync(join(siteRoot, "preview/renderer/sfx/break.mp3")), true);
      assert.equal(existsSync(join(siteRoot, "preview/renderer/sfx/break.wav")), false);
    }
    if (existsSync(join(siteRoot, "examples/sdk-preview/index.html"))) {
      const demoStatuses = new Map();
      const onDemoResponse = response => {
        const pathname = new URL(response.url()).pathname;
        for (const name of ["maidata.txt", "track.mp3", "cover.png"]) {
          if (pathname.endsWith(`examples/sdk-preview/demo/${name}`)) {
            demoStatuses.set(name, response.status());
          }
        }
      };
      page.on("response", onDemoResponse);
      try {
        await page.goto(base + "examples/sdk-preview/index.html");
        await page.locator("#sources:not([disabled])").waitFor({ timeout: 90000 });
        assert.equal(new URL(await page.locator("#preview iframe").getAttribute("src")).pathname, `${prefix}${previewStatic ? "preview/" : ""}renderer/index.html`);
        await page.locator("#example-chart").click();
        await page.waitForFunction(() => document.getElementById("status").textContent === "MiaCode Example", undefined, { timeout: 90000 });
        for (const name of ["maidata.txt", "track.mp3", "cover.png"]) {
          assert.equal(demoStatuses.get(name), 200, `Expected HTTP 200 for examples/sdk-preview/demo/${name}`);
        }
      } finally {
        page.off("response", onDemoResponse);
      }
    }
    await page.goto(base + "editor/index.html");
    await page.locator(".welcome-title").waitFor();
    await page.evaluate(async () => { const editor = document.getElementById("workbench").editor; await editor.ready; await editor.command("file.demo"); });
    assert.equal(new URL(await page.locator(".preview-container iframe").getAttribute("src")).pathname, `${prefix}renderer/index.html`);
    let releasePreviewModule;
    const moduleGate = new Promise(resolve => { releasePreviewModule = resolve; });
    const moduleUrl = base + "preview/app.mjs";
    await page.route(moduleUrl, async route => { await moduleGate; await route.continue(); });
    try {
      await page.goto(base + "preview/index.html");
      assert.equal(await page.locator("#files").isDisabled(), true, "folder input waits for its application module");
      releasePreviewModule();
      await page.waitForFunction(() => !document.getElementById("files").disabled, undefined, { timeout: 90000 });
    } finally { releasePreviewModule(); await page.unrouteAll({ behavior: "wait" }); }
    await page.locator("#files").setInputFiles(folder);
    await page.locator("#difficulty:not([disabled])").waitFor({ timeout: 90000 });
    assert.equal(new URL(await page.locator("#preview iframe").getAttribute("src")).pathname, `${prefix}${previewStatic ? "preview/" : ""}renderer/index.html`);
    await page.goto(base + "editor/examples/editor.html");
    await page.getByRole("status").filter({ hasText: "编辑器就绪" }).waitFor({ timeout: 90000 });
    await page.getByRole("button", { name: "加载示例", exact: true }).click();
    await page.locator("#editor > div > iframe").contentFrame().locator(".source-input").waitFor();
    assert.equal(new URL(await page.locator("#editor > div > iframe").getAttribute("src")).pathname, `${prefix}renderer/editor.html`);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(missing, [], "Static Pages resources must load without missing/backend routes");
  console.log("Project Pages paths, local PV/music, difficulty preservation and upload-free playback passed");
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  rmSync(output, { recursive: true, force: true });
}
