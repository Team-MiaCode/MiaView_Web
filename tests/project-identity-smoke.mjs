import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { staticServer } from "../dev/server.mjs";
import { listenForBrowser } from "./helpers/browser-server.mjs";
import { launchPreviewBrowser } from "./preview-browser.mjs";

const browsers = await import(process.env.MIACODE_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.MIACODE_PLAYWRIGHT_MODULE).href : "playwright");
const browser = await launchPreviewBrowser(browsers, "chromium");
const server = staticServer(process.cwd(), { performanceTerminal: false });
await listenForBrowser(server);
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    window.showDirectoryPicker = async () => {
      if (window.fallbackTitle) throw new DOMException("use directory input", "SecurityError");
      return window.openTarget;
    };
    const click = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () {
      if (!this.webkitdirectory || !window.fallbackTitle) return click.call(this);
      const file = new File([makeSource(window.fallbackTitle)], "maidata.txt");
      Object.defineProperty(file, "webkitRelativePath", { value: "LongFallbackDirectoryNameToExerciseEllipsisTruncationOnWelcomeRecentRow/maidata.txt" });
      const data = new DataTransfer();
      data.items.add(file);
      this.files = data.files;
      this.dispatchEvent(new Event("change"));
    };
    window.showSaveFilePicker = async () => {
      if (!window.saveTarget) throw new DOMException("cancel", "AbortError");
      return window.saveTarget;
    };
    const createWritable = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = async function (...args) {
      if (window.failWrite && await this.isSameEntry(window.saveTarget)) throw new DOMException("test write failure", "NotAllowedError");
      return createWritable.apply(this, args);
    };
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  // Seed the actual v2 schema before the editor opens its database on this origin.
  await page.route(`${origin}/migration-fixture`, route => route.fulfill({ contentType: "text/html", body: "<title>Migration fixture</title>" }));
  await page.goto(`${origin}/migration-fixture`);
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const a = await (await root.getDirectoryHandle("Legacy A", { create: true })).getFileHandle("maidata.txt", { create: true });
    const b = await (await root.getDirectoryHandle("Legacy B", { create: true })).getFileHandle("maidata.txt", { create: true });
    const filePath = "Legacy/maidata.txt";
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("miacode.web.projects", 2);
      request.onupgradeneeded = () => {
        const projects = request.result.createObjectStore("projects", { keyPath: "id" });
        const summaries = request.result.createObjectStore("summaries", { keyPath: "id" });
        summaries.createIndex("recent", ["recentFlag", "updatedAt"]);
        for (const [id, title, fileHandle, updatedAt] of [
          ["older-draft", "Legacy A draft", a, 1], ["latest-a", "Legacy A", a, 2],
          ["legacy-b", "Legacy B", b, 3], ["malformed", "Legacy malformed", { name: "maidata.txt" }, 4],
        ]) {
          const dirty = id === "older-draft";
          projects.put({ id, filePath, binding: { filePath, fileHandle }, sourceText: title, dirty });
          summaries.put({ id, title, filePath, boundToPath: true, updatedAt, recent: true, recentFlag: 1, dirty });
        }
      };
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    });
  });
  await page.goto(`${origin}/index.html`);
  await page.waitForFunction(() => Boolean(document.getElementById("workbench")?.editor));
  await page.evaluate(async () => {
    window.editor = document.getElementById("workbench").editor;
    await editor.ready;
    const root = await navigator.storage.getDirectory();
    window.makeSource = title => `&title=${title}\n&lv_5=10\n&inote_5=(120){4}1,2,E\n`;
    window.fixture = async (...parts) => {
      const title = parts.pop();
      let directory = root;
      for (const part of parts) directory = await directory.getDirectoryHandle(part, { create: true });
      const file = await directory.getFileHandle("maidata.txt", { create: true });
      const stream = await file.createWritable();
      await stream.write(makeSource(title));
      await stream.close();
      return { directory, file };
    };
    window.a = await fixture("A", "MyChart", "Folder A");
    window.b = await fixture("B", "MyChart", "Folder B");
  });
  const command = (id, args) => page.evaluate(({ id, args }) => editor.command(id, args), { id, args });
  const recent = () => page.evaluate(() => editor.workbench.documentSession.recentDocuments);
  const record = async title => {
    const item = (await recent()).find(item => item.label === title);
    assert.ok(item, `Missing recent record for ${title}`);
    return item;
  };
  const title = () => page.evaluate(async () => (await editor.getDocument()).title);
  const open = async key => {
    await page.evaluate(key => { window.openTarget = window[key].directory; }, key);
    await command("file.open");
  };
  const load = title => page.evaluate(title => editor.load({ maidata: makeSource(title) }), title);
  const saveTo = (key, fail = false) => page.evaluate(({ key, fail }) => {
    window.saveTarget = window[key]?.file;
    window.failWrite = fail;
  }, { key, fail });
  const disk = key => page.evaluate(async key => (await window[key].file.getFile()).text(), key);
  const storeRecord = id => page.evaluate(async id => {
    const { ProjectStore } = await import("./services/project-store.mjs");
    const store = new ProjectStore();
    try {
      const value = await store.get(id);
      return { sourceText: value.sourceText, dirty: value.dirty, chartText: value.chartText };
    } finally { await store.close(); }
  }, id);
  assert.deepEqual((await recent()).map(item => item.id), ["malformed", "legacy-b", "latest-a"]);
  assert.equal(await page.evaluate(async () => {
    const { ProjectStore } = await import("./services/project-store.mjs");
    const store = new ProjectStore();
    try {
      const root = await navigator.storage.getDirectory();
      const fileHandle = await (await root.getDirectoryHandle("Legacy A")).getFileHandle("maidata.txt");
      store.get = () => { throw new Error("Identity lookup read the full project"); };
      const match = await store.findProject({ filePath: "Legacy/maidata.txt", fileHandle });
      return match.id;
    } finally { await store.close(); }
  }), "latest-a");
  await command("file.removeRecent", { id: "latest-a" });
  assert.deepEqual((await recent()).map(item => item.id), ["malformed", "legacy-b"]);
  assert.equal((await storeRecord("older-draft")).dirty, true);
  await command("file.removeRecent", { id: "legacy-b" });
  await command("file.removeRecent", { id: "malformed" });

  await open("a");
  const a = await record("Folder A");
  await open("b");
  const b = await record("Folder B");
  assert.equal(a.path, b.path);
  assert.notEqual(a.id, b.id);
  for (const item of [a, b]) {
    await command("file.openRecent", { id: item.id });
    assert.equal(await title(), item.label);
  }

  await open("a");
  assert.equal((await record("Folder A")).id, a.id);
  assert.equal((await record("Folder B")).id, b.id);

  await page.locator(".source-input").fill("(120){4}8,7,E");
  await command("file.flushRecovery");
  await load("Temporary project");
  await open("a");
  assert.equal((await recent()).filter(item => item.label === "Folder A").length, 1);
  assert.equal((await storeRecord(a.id)).dirty, true);
  await command("file.restore", { id: a.id });
  assert.equal(await page.evaluate(async () => (await editor.getDocument()).chartText), "(120){4}8,7,E");
  await load("Another project");
  for (const title of ["Unbound draft", "Other unbound draft"]) {
    await page.evaluate(title => { window.fallbackTitle = title; }, title);
    await command("file.open");
  }
  await page.evaluate(() => { window.fallbackTitle = null; });
  const unbound = await record("Unbound draft");
  const otherUnbound = await record("Other unbound draft");
  assert.equal(unbound.path, otherUnbound.path);
  await page.setViewportSize({ width: 390, height: 844 });
  await command("page.open", { key: "welcome" });
  for (const item of [unbound, otherUnbound]) {
    const row = page.locator(".recent-document").filter({ has: page.getByRole("button", { name: item.label, exact: true }) });
    const time = row.locator(".recent-path time");
    assert.equal(await time.getAttribute("datetime"), new Date(item.updatedAt).toISOString());
    const layout = await row.evaluate(node => {
      const path = node.querySelector(".recent-path").getBoundingClientRect();
      const text = node.querySelector(".recent-path-text");
      const timestamp = node.querySelector(".recent-path time").getBoundingClientRect();
      return {
        clipped: text.scrollWidth > text.clientWidth,
        timestampVisible: timestamp.width > 0 && timestamp.right <= path.right + 1,
      };
    });
    assert.equal(layout.clipped, true);
    assert.equal(layout.timestampVisible, true);
  }
  await page.setViewportSize({ width: 1366, height: 900 });
  await command("file.removeRecent", { id: unbound.id });
  await command("file.openRecent", { id: otherUnbound.id });
  assert.equal(await title(), "Other unbound draft");
  await command("file.removeRecent", { id: (await record("Folder A")).id });
  assert.equal((await recent()).some(item => item.label === "Folder A"), false);
  assert.equal((await record("Folder B")).id, b.id);
  assert.match((await storeRecord(a.id)).sourceText, /Folder A/);
  await command("file.openRecent", { id: b.id });
  assert.equal(await title(), "Folder B");

  await page.evaluate(async () => {
    await fixture("Collection", "First", "First chart");
    await fixture("Collection", "Second", "Second chart");
    const root = await navigator.storage.getDirectory();
    window.openTarget = await root.getDirectoryHandle("Collection");
  });
  for (const [label, expected] of [["Collection/First", "First chart"], ["Collection/Second", "Second chart"]]) {
    const opening = command("file.openFolder");
    const dialog = page.getByRole("dialog", { name: "选择谱面文件夹" });
    await dialog.getByRole("combobox").selectOption({ label });
    await dialog.getByRole("button", { name: "打开", exact: true }).click();
    await opening;
    assert.equal(await title(), expected);
    await record(expected);
  }
  await command("file.removeRecent", { id: (await record("First chart")).id });
  await command("file.openRecent", { id: (await record("Second chart")).id });
  assert.equal(await title(), "Second chart");

  await page.evaluate(async () => {
    window.singleA = await fixture("Single A", "empty A");
    window.singleB = await fixture("Single B", "empty B");
    window.destination = await fixture("Destination", "empty target");
  });
  await load("Single A"); await saveTo("singleA"); await command("file.save");
  const singleA = await record("Single A");
  await load("Single B"); await saveTo("singleB"); await command("file.save");
  const singleB = await record("Single B");
  assert.equal(singleA.path, singleB.path);
  assert.notEqual(singleA.id, singleB.id);
  assert.match(await disk("singleA"), /&title=Single A/);
  assert.match(await disk("singleB"), /&title=Single B/);
  await command("file.removeRecent", { id: singleB.id });
  await saveTo(); await command("file.saveAs");
  await saveTo("destination", true);
  await assert.rejects(command("file.saveAs"), /test write failure/);
  await saveTo("destination");
  await command("document.metadataTitle", { value: "Single B updated" });
  await command("file.saveAll");
  assert.equal((await recent()).some(item => item.id === singleB.id), false);
  assert.match(await disk("singleB"), /&title=Single B updated/);
  assert.match(await disk("destination"), /empty target/);
  await command("file.saveAs");
  assert.equal((await record("Single B updated")).id, singleB.id);
  await command("document.metadataTitle", { value: "Single B relocated" });
  await command("file.saveAll");
  assert.match(await disk("destination"), /&title=Single B relocated/);
  assert.match(await disk("singleB"), /&title=Single B updated/);
  await command("file.openRecent", { id: singleA.id });
  assert.equal(await title(), "Single A");
  assert.deepEqual(errors, []);
  console.log("Project identity: same-name folders and files, legacy summaries, recovery, removal and save-as passed");
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
