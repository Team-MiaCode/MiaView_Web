import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const runtime = process.env.MIACODE_PLAYWRIGHT_MODULE;
const { chromium } = await import(runtime ? pathToFileURL(runtime).href : "playwright");
const isolated = mkdtempSync(join(tmpdir(), "miacode-editor-isolated-"));
cpSync(resolve(process.env.MIACODE_PRODUCTS_ROOT || "build-devtools/products", "editor"), isolated, { recursive: true });
const { sourcePin } = await import(pathToFileURL(join(isolated, "scripts/source-pin.mjs")));
assert.deepEqual(sourcePin(isolated), JSON.parse(readFileSync(join(isolated, "source-config.json"), "utf8")));
const { staticServer } = await import(pathToFileURL(join(isolated, "dev/server.mjs")));
const server = staticServer(isolated, { performanceTerminal: false });
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless: true, executablePath: process.env.MIACODE_CHROMIUM });
async function loadedEditorFonts(target) {
  return target.evaluate(async () => {
    const faces = await Promise.all([
      document.fonts.load('16px "Maple Mono Normal NL CN"', "谱面"),
      document.fonts.load('700 16px "Resource Han Rounded CN Bold"', "媒体"),
      document.fonts.load('16px "Xiaolai Mono"', "123"),
    ]);
    return faces.map(group => group.length > 0 && group.every(face => face.status === "loaded"));
  });
}
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const missing = [], errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => { if (response.status() >= 400) missing.push(response.url()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  await page.locator(".welcome-title").waitFor();
  await page.evaluate(() => document.getElementById("workbench").editor.ready);
  const info = await page.evaluate(() => document.getElementById("workbench").editor.command("file.demo"));
  assert.equal(info.title, "MiaCode Example");
  assert.equal(info.noteCount, 17);
  await page.locator(".source-input").waitFor();
  const viewportHeight = await page.locator(".source-viewport").evaluate(node => node.clientHeight);
  assert.ok(viewportHeight >= 30, `Isolated editor viewport height: ${viewportHeight}`);
  mkdirSync(resolve("artifacts/workbench-ui"), { recursive: true });
  await page.screenshot({ path: resolve("artifacts/workbench-ui/editor-isolated.png") });
  assert.deepEqual(await loadedEditorFonts(page), [true, true, true], "Editor page font faces");
  await page.route("**/__editor-sdk-test.html", route => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><link rel="icon" href="/ui/components/icons/chart.svg"><div id="editor" style="height:750px"></div>',
  }));
  await page.goto(`http://127.0.0.1:${server.address().port}/__editor-sdk-test.html`);
  await page.evaluate(async () => {
    const { createEditor } = await import("/sdk/editor.mjs");
    window.editorSdk = createEditor(document.querySelector("#editor"));
    await window.editorSdk.ready;
  });
  const frame = page.frames().find(frame => new URL(frame.url()).pathname.endsWith("/renderer/editor.html"));
  assert.ok(frame, "SDK editor iframe");
  assert.deepEqual(await loadedEditorFonts(frame), [true, true, true], "Editor SDK iframe font faces");
  await page.evaluate(() => window.editorSdk.destroy());
  assert.deepEqual(missing, []);
  assert.deepEqual(errors, []);
  console.log("Copied editor entry and native preview run from an external folder with their own source configuration");
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  assert.ok(isolated.startsWith(join(tmpdir(), "miacode-editor-isolated-")));
  rmSync(isolated, { recursive: true, force: true });
}
