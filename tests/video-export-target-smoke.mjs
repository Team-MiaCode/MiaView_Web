import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { staticServer } from "../dev/server.mjs";
import { listenForBrowser } from "./helpers/browser-server.mjs";
import { launchPreviewBrowser } from "./preview-browser.mjs";

const browsers = await import(process.env.MIACODE_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.MIACODE_PLAYWRIGHT_MODULE).href : "playwright");
const format = process.env.MIACODE_EXPORT_FORMAT || "auto";
const browser = await launchPreviewBrowser(browsers, "chromium");
const server = staticServer(process.cwd(), { performanceTerminal: false });
await listenForBrowser(server);
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    window.showSaveFilePicker = async options => {
      ++window.pickerCalls;
      window.pickerDescription = options.types[0].description;
      if (window.denyPicker) throw new DOMException("picker requires activation", "SecurityError");
      if (window.holdPicker) return new Promise((resolve, reject) => {
        window.releasePicker = resolve;
        window.cancelPicker = () => reject(new DOMException("cancel", "AbortError"));
      });
      return window.exportTarget;
    };
    const createWritable = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = async function (...args) {
      if (top.holdExport && this.name.startsWith("B.")) {
        await new Promise(resolve => { top.releaseExport = resolve; });
      }
      return createWritable.apply(this, args);
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  await page.waitForFunction(() => Boolean(document.getElementById("workbench")?.editor));
  const options = { resolutionIndex: 0, fps: 30, format, exportStartSeconds: .5, exportEndSeconds: .7 };
  const capabilities = await page.evaluate(async opts => {
    window.editor = document.getElementById("workbench").editor;
    await editor.ready;
    return editor.preview.getExportCapabilities(opts);
  }, options);
  await page.evaluate(async extension => {
    const root = await navigator.storage.getDirectory();
    window.videoExtension = extension;
    window.target = key => root.getFileHandle(`${key}${window.videoExtension}`, { create: true });
    window.pickerCalls = 0;
    window.selectTarget = async key => { window.exportTarget = await target(key); };
  }, capabilities.extension);
  const command = (id, args) => page.evaluate(({ id, args }) => editor.command(id, args), { id, args });
  const select = key => page.evaluate(key => selectTarget(key), key);
  const calls = () => page.evaluate(() => pickerCalls);
  const inspect = key => page.evaluate(async key => {
    const file = await (await target(key)).getFile();
    const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    const container = String.fromCharCode(...head.subarray(4, 8)) === "ftyp" ? "mp4"
      : head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3 ? "webm" : "unknown";
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return { size: file.size, container, digest: Array.from(new Uint8Array(digest)) };
  }, key);
  const setup = async () => {
    await command("page.export");
    await command("export.settings", options);
  };
  const cancelChange = async id => {
    const changing = command(id);
    await page.getByRole("dialog", { name: "保存谱面修改" }).getByRole("button", { name: "取消", exact: true }).click();
    await changing;
  };
  await command("file.demo");
  await setup();
  await select("A");
  await command("export.video");
  const original = await inspect("A");
  assert.equal(original.container, capabilities.format);
  assert.ok(original.size > 1000);
  assert.equal(await calls(), 1);
  await command("export.video");
  assert.equal(await calls(), 1, "Same project should reuse the selected output");

  await command("document.metadataTitle", { value: "Dirty project A" });
  await cancelChange("file.new");
  await cancelChange("file.close");
  await command("export.video");
  assert.equal(await calls(), 1, "Cancelling a project change should preserve its output");
  const finalA = await inspect("A");
  await command("export.settings", { outputPath: `unused${capabilities.extension}` });
  await select("Settings");
  await command("export.video");
  assert.equal(await calls(), 2, "Changing the output path should clear the handle");
  assert.equal((await inspect("Settings")).container, capabilities.format);
  await command("export.settings", { outputMode: "wav" });
  await page.evaluate(() => { window.holdPicker = true; });
  const afterMode = command("export.video");
  await page.waitForFunction(() => window.releasePicker);
  assert.equal(await calls(), 3, "Selecting the output mode should clear the handle");
  assert.equal(await page.evaluate(() => pickerDescription), "WAV");
  await page.evaluate(() => {
    window.cancelPicker();
    window.releasePicker = null;
    window.holdPicker = false;
  });
  await afterMode;
  await command("export.settings", { outputMode: "mp4" });

  const beforeSwitch = (await page.evaluate(() => editor.workbench.documentSession.recentDocuments))[0].id;
  await page.evaluate(() => editor.load({ maidata: "&title=Project B\n&lv_5=10\n&inote_5=(120){4}1,2,E\n" }));
  await setup();
  await select("B");
  await page.evaluate(() => { window.holdExport = true; });
  const exportB = command("export.video");
  await page.waitForFunction(() => window.releaseExport);
  assert.equal(await calls(), 4, "First export of B should always select its own target");
  await command("file.demo");
  await page.evaluate(() => { window.holdExport = false; window.releaseExport(); });
  await exportB;
  const videoB = await inspect("B");
  assert.equal(videoB.container, capabilities.format);
  assert.ok(videoB.size > 1000);
  assert.deepEqual(await inspect("A"), finalA);

  await setup();
  await page.evaluate(() => { window.holdPicker = true; });
  const delayed = command("export.video");
  await page.waitForFunction(() => window.releasePicker);
  await command("file.close");
  await command("file.new");
  await page.evaluate(async () => {
    window.releasePicker(await target("Abandoned"));
    window.releasePicker = null;
    window.holdPicker = false;
  });
  await delayed;
  assert.equal((await inspect("Abandoned")).size, 0);

  await command("file.close");
  await command("file.restore", { id: beforeSwitch });
  await setup();
  await select("Restored");
  await command("export.video");
  assert.equal(await calls(), 6);
  assert.equal((await inspect("Restored")).container, capabilities.format);
  assert.deepEqual(await inspect("A"), finalA);
  assert.deepEqual(await inspect("B"), videoB);

  await command("export.settings", { outputMode: "wav", outputPath: "fallback.wav" });
  await page.evaluate(() => { window.denyPicker = true; });
  const [download] = await Promise.all([page.waitForEvent("download"), command("export.video")]);
  assert.equal(download.suggestedFilename(), "fallback.wav");
  assert.equal((await readFile(await download.path())).subarray(0, 4).toString(), "RIFF");
  await page.evaluate(() => { window.denyPicker = false; });

  await page.evaluate(() => editor.load({ maidata: "&title=Cover A\n&lv_5=10\n&inote_5=(120){4}1,2,E\n" }));
  await command("page.cover");
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    window.coverA = await (await root.getDirectoryHandle("Cover A", { create: true })).getFileHandle("card.jpg", { create: true });
    window.coverB = await (await root.getDirectoryHandle("Cover B", { create: true })).getFileHandle("card.jpg", { create: true });
    window.exportTarget = coverA;
  });
  assert.equal(await command("cover.browseOutputFile"), "card.jpg");
  await page.evaluate(() => { window.holdPicker = true; });
  const delayedCover = command("cover.browseOutputFile");
  await page.waitForFunction(() => window.releasePicker);
  await command("file.close");
  await command("file.demo");
  await command("page.cover");
  await page.evaluate(() => {
    window.holdPicker = false;
    window.releasePicker(coverA);
    window.releasePicker = null;
    window.exportTarget = coverB;
  });
  assert.equal(await delayedCover, undefined);
  const beforeCover = await calls();
  await command("cover.export");
  assert.equal(await calls(), beforeCover + 1);
  assert.equal(await page.evaluate(() => pickerDescription), "JPEG");
  const covers = await page.evaluate(async () => [(await coverA.getFile()).size, (await coverB.getFile()).size]);
  assert.equal(covers[0], 0);
  assert.ok(covers[1] > 0);
  await page.evaluate(() => { window.denyPicker = true; });
  await page.locator('.cover-page .settings-tabs [data-page="canvas"]').click();
  const outputInput = page.locator(".cover-page .settings-tab-content .form-row input").first();
  await outputInput.fill("fallback.jpg");
  await outputInput.dispatchEvent("change");
  const [coverDownload] = await Promise.all([page.waitForEvent("download"), command("cover.export")]);
  assert.equal(coverDownload.suggestedFilename(), "fallback.jpg");
  assert.deepEqual((await readFile(await coverDownload.path())).subarray(0, 2), Buffer.from([0xff, 0xd8]));
  await page.evaluate(() => { window.denyPicker = false; });
  assert.deepEqual(errors, []);
  console.log("Export targets: MP4 isolation, WAV download fallback and cover project switch passed");
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
