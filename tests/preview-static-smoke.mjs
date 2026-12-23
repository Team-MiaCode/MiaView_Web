import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { staticServer } from "../dev/server.mjs";
import { compressedSounds } from "../scripts/preview-product.mjs";
import { launchPreviewBrowser } from "./preview-browser.mjs";

const playwright = await import(process.env.MIACODE_PLAYWRIGHT_MODULE
  ? pathToFileURL(resolve(process.env.MIACODE_PLAYWRIGHT_MODULE)).href : "playwright");
const name = process.env.MIACODE_BROWSER ?? "chromium";
const directory = resolve(process.env.MIAVIEW_PREVIEW_STATIC ?? "build-devtools/preview-static");
const demoDirectory = resolve(process.env.MIAVIEW_SDK_DEMO ?? "build-devtools/sdk-preview-demo");
const output = resolve(process.env.MIAVIEW_VALIDATION_DIR ?? "build-devtools/preview-validation");
const chart = "&title=Static player validation\n&lv_5=12\n&inote_5=(120){4}1,2,3,4,5,6,7,8,E\n&lv_6=13\n&inote_6=(120){4}1b,2h[4:1],3,4,A1,B2,C,Ch[4:1],E";
const video = readFileSync("tests/fixtures/bg-pattern.webm").toString("base64");
const cover = readFileSync("ui/components/icons/app.png").toString("base64");
const music = (() => {
  const pcm = new Uint8Array(44 + 8000 * 12 * 2);
  const header = new DataView(pcm.buffer);
  const text = (offset, value) => [...value].forEach((char, index) => { pcm[offset + index] = char.charCodeAt(0); });
  text(0, "RIFF"); header.setUint32(4, pcm.length - 8, true); text(8, "WAVEfmt ");
  header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true);
  header.setUint32(24, 8000, true); header.setUint32(28, 16000, true);
  header.setUint16(32, 2, true); header.setUint16(34, 16, true);
  text(36, "data"); header.setUint32(40, pcm.length - 44, true);
  return Buffer.from(pcm);
})();
const servers = [];
const report = { browser: name, sdk: [], audio: [] };
let browser;

async function serve(root) {
  const server = staticServer(root, { performanceTerminal: false });
  servers.push(server);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}

function watch(page) {
  const responses = [], errors = [];
  page.on("response", response => responses.push(response));
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  return {
    responses,
    assertClean() {
      assert.deepEqual(responses.filter(response => response.status() >= 400).map(response => response.url()), []);
      assert.deepEqual(errors, []);
    },
  };
}

async function mount(page, origin, controls, hud, withMedia) {
  await page.route("**/__preview-check.html", route => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><link rel="icon" href="/ui/components/icons/chart.svg"><button id="play" style="position:relative;z-index:1">Play</button><div id="host" style="width:650px;height:650px"></div>',
  }));
  await page.goto(origin + "/__preview-check.html");
  await page.evaluate(async ({ controls, hud, chart, video, cover, music }) => {
    const { createPreview } = await import("/sdk/index.mjs");
    const preview = window.preview = createPreview(document.querySelector("#host"), {
      controls, diagnostics: false, resolution: { width: 600, height: 600 },
    });
    document.querySelector("#play").onclick = () => { window.playing = preview.play(); };
    await preview.ready;
    if (hud !== "default") {
      const enabled = hud === "on";
      await preview.setSettings({
        showTimestamp: enabled, showChartInfoHud: enabled, showObjectStatsHud: enabled, showDebugInfo: false,
        centerDisplay: hud === "center" ? 1 : 0,
      });
    }
    const files = { maidata: chart, difficulty: 5 };
    if (video) {
      const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
      Object.assign(files, {
        audio: new Blob([decode(music)], { type: "audio/wav" }),
        cover: new Blob([decode(cover)], { type: "image/png" }),
        video: new Blob([decode(video)], { type: "video/webm" }),
      });
    }
    window.chartFiles = files;
    const info = await preview.load(files);
    if (info.noteCount !== 8) throw new Error("Unexpected note count: " + info.noteCount);
  }, { controls, hud, chart, video: withMedia ? video : null, cover: withMedia ? cover : null, music: withMedia ? music.toString("base64") : null });
}

async function traffic(page, responses, origin) {
  const timing = (await Promise.all(page.frames().map(frame => frame.evaluate(() =>
    [...performance.getEntriesByType("navigation"), ...performance.getEntriesByType("resource")]
      .filter(item => item.name.startsWith(location.origin) && !item.name.endsWith("/__preview-check.html"))
      .map(item => ({ url: item.name, transfer: item.transferSize, encoded: item.encodedBodySize })))))).flat();
  const entries = new Map();
  for (const response of responses) {
    if (response.url().startsWith(origin) && !response.url().endsWith("/__preview-check.html"))
      entries.set(response.url(), response.headers()["content-encoding"] ?? "identity");
  }
  const encodings = {};
  for (const item of timing) {
    const encoding = entries.get(item.url) ?? "identity";
    encodings[encoding] = (encodings[encoding] ?? 0) + item.encoded;
  }
  const transferBytes = timing.reduce((total, item) => total + item.transfer, 0);
  const encodedBytes = timing.reduce((total, item) => total + item.encoded, 0);
  assert.ok(encodedBytes > 1024 * 1024, "Resource Timing did not report the renderer transfer");
  return { transferBytes, encodedBytes, encodings,
    wasmEncoding: [...entries].find(([url]) => new URL(url).pathname.endsWith(".wasm"))?.[1],
    skinsEncoding: [...entries].find(([url]) => new URL(url).pathname.endsWith("/miacode-skins.rcc"))?.[1],
    hudRequested: [...entries.keys()].some(url => new URL(url).pathname.endsWith("/miacode-hud.rcc")) };
}

async function exerciseSdk(origin, controls, hud) {
  const page = await browser.newPage({ viewport: { width: 960, height: 760 } });
  page.setDefaultTimeout(45000);
  const network = watch(page);
  try {
    await mount(page, origin, controls, hud, true);
    const frame = page.locator("iframe").contentFrame();
    await frame.locator("#stage-video").evaluate(video => {
      if (video.readyState < 2 || video.videoWidth < 1) throw new Error("PV unavailable");
    });
    await page.locator("#play").click();
    await page.evaluate(() => window.playing);
    const deadline = Date.now() + 15000;
    let current = 0;
    while (Date.now() < deadline) {
      current = (await page.evaluate(() => preview.getState())).currentTime;
      if (current > 0.3) break;
      await page.waitForTimeout(50);
    }
    assert.ok(current > 0.3, "Playback did not advance past 0.3s: " + current);
    await page.evaluate(() => preview.pause());
    assert.ok((await page.evaluate(() => preview.getState())).currentTime > 0.3, "Paused time did not retain > 0.3s");
    if (hud !== "off") await page.waitForFunction(() => Array.from(frames).some(frame =>
      frame.performance.getEntriesByType("resource").some(entry => new URL(entry.name).pathname.endsWith("miacode-hud.rcc"))));
    const metrics = await traffic(page, network.responses, origin);
    assert.equal(metrics.hudRequested, hud !== "off");
    if (!process.env.MIAVIEW_PREVIEW_STATIC) {
      if (name === "webkit" && metrics.wasmEncoding === "gzip") {
        assert.ok(["identity", "br"].includes(metrics.skinsEncoding), "Unexpected skin RCC encoding");
      } else {
        assert.equal(metrics.wasmEncoding, "br");
        assert.equal(metrics.skinsEncoding, "br");
      }
    } else if (metrics.wasmEncoding === "br") {
      assert.equal(metrics.skinsEncoding, "br");
    }
    if (controls) {
      for (const label of ["预览设置", "音频设置"]) {
        await frame.getByRole("button", { name: label, exact: true }).click();
        await frame.locator("#preview-settings-overlay").waitFor();
        await frame.getByRole("button", { name: "关闭设置", exact: true }).click();
      }
    }
    await page.evaluate(async ({ skinIcon, musicBase64 }) => {
      const blob = new Blob([Uint8Array.from(atob(skinIcon), char => char.charCodeAt(0))], { type: "image/png" });
      const skin = await preview.importSkin([{ path: "tap.png", image: blob }]);
      const applied = await preview.setSettings({ skinDirectoryName: skin.skinDirectoryName });
      if (applied.skinDirectoryName !== skin.skinDirectoryName) throw new Error("SDK skin application failed");
      const switched = await preview.selectDifficulty(6);
      if (switched.difficultyId !== 6) throw new Error("Difficulty switch failed");
      const audioBlob = new Blob([Uint8Array.from(atob(musicBase64), char => char.charCodeAt(0))], { type: "audio/wav" });
      const rejectedCalls = [
        ["getAnalysis", () => preview.getAnalysis()],
        ["getExportCapabilities", () => preview.getExportCapabilities()],
        ["getCoverComposition", () => preview.getCoverComposition()],
        ["readAudioInfo", () => preview.readAudioInfo(audioBlob)],
        ["normalizeShortcuts", () => preview.normalizeShortcuts({})],
        ["setInputShortcuts", () => preview.setInputShortcuts({})],
        ["normalizeBackground", () => preview.normalizeBackground({})],
        ["setLatency", () => preview.setLatency({})],
        ["detectLatency", () => preview.detectLatency("bpm")],
      ];
      for (const [method, invoke] of rejectedCalls) {
        try { await invoke(); } catch (error) {
          if (/当前独立播放器包不支持此编辑功能/.test(error.message)) continue;
          throw error;
        }
        throw new Error("Unexpectedly supported: " + method);
      }
      await preview.load(chartFiles);
    }, { skinIcon: readFileSync("ui/components/notes/DX/tap.png").toString("base64"), musicBase64: music.toString("base64") });
    const software = await frame.locator("#stage-video").evaluate(async () =>
      typeof VideoDecoder !== "undefined" && (await VideoDecoder.isConfigSupported({ codec: "vp8" })).supported);
    if (software) {
      await page.evaluate(() => preview.setPerformance({ videoDecodePrefersSoftware: true }));
      assert.equal(await page.evaluate(async () => (await preview.getState()).videoPresentation.decoder), "software");
    }
    await page.evaluate(() => preview.destroy());
    await page.locator("iframe").waitFor({ state: "detached" });
    network.assertClean();
    return { hud, controls, software, ...metrics };
  } finally { await page.close(); }
}

async function exerciseEntry(origin, path, selector, { demo = false, viewport } = {}) {
  const page = await browser.newPage(viewport ? { viewport } : undefined);
  const network = watch(page);
  try {
    await page.goto(origin + path);
    await page.locator("iframe").contentFrame().locator("#qt-screen canvas").waitFor({ timeout: 45000 });
    await page.waitForFunction(selector => document.querySelector(selector)?.matches(":enabled"), selector);
    if (demo) await exerciseDemo(page);
    network.assertClean();
  } catch (error) {
    console.error("Entry state", path, await page.locator("#status").textContent({ timeout: 2000 }).catch(() => ""));
    throw error;
  } finally { await page.close(); }
}

async function exerciseDemo(page) {
  assert.equal(
    await page.locator("#properties-table thead th").allTextContents().then(items => items.join(",")),
    "属性名称,类型与默认值,作用",
  );
  assert.equal(await page.locator("#properties-table tbody tr:not(.property-group)").count(), 35);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth),
    true,
    "SDK demo page must not overflow horizontally",
  );
  await page.getByRole("link", { name: "查看 SDK 属性" }).click();
  assert.equal(new URL(page.url()).hash, "#properties");
  await page.locator("#settings-reference summary").click();
  assert.equal(await page.locator("#settings-reference").evaluate(el => el.open), true);
  assert.ok(await page.locator("#settings-reference tbody tr").count() >= 20);
  await page.locator(".example summary").click();
  assert.equal(await page.locator(".example").evaluate(el => el.open), true);
  const demoResponses = new Map();
  const onDemoResponse = response => {
    const pathname = new URL(response.url()).pathname;
    for (const name of ["maidata.txt", "track.mp3", "cover.png"]) {
      if (pathname.endsWith(`/demo/${name}`)) {
        demoResponses.set(name, { status: response.status(), url: response.url() });
      }
    }
  };
  page.on("response", onDemoResponse);
  try {
    await page.locator("#example-chart").click();
    await page.waitForFunction(() => document.querySelector("#status").textContent === "MiaCode Example");
    for (const name of ["maidata.txt", "track.mp3", "cover.png"]) {
      assert.equal(demoResponses.get(name)?.status, 200, `Expected HTTP 200 for demo/${name}`);
    }
  } finally {
    page.off("response", onDemoResponse);
  }
  const panelOpen = await page.locator("#remote-url-panel").evaluate(el => el.open);
  if (!panelOpen) {
    await page.locator("#remote-url-panel summary").click();
    assert.equal(await page.locator("#remote-url-panel").evaluate(el => el.open), true);
  }
  await page.locator("#remote-maidata").fill("ftp://example.com/maidata.txt");
  await page.locator("#remote-load").click();
  await page.waitForFunction(() => document.querySelector("#status").textContent.includes("http:") ||
    document.querySelector("#status").textContent.includes("格式无效"));
  await page.locator("#remote-maidata").fill(demoResponses.get("maidata.txt").url);
  await page.locator("#remote-audio").fill(demoResponses.get("track.mp3").url);
  await page.locator("#remote-cover").fill(demoResponses.get("cover.png").url);
  await page.locator("#remote-video").fill("");
  await page.locator("#remote-load").click();
  await page.waitForFunction(() => document.querySelector("#status").textContent === "MiaCode Example" &&
    document.querySelector("#sources").matches(":enabled"));
  const frame = page.frameLocator("#preview iframe");
  await frame.locator('button[title="播放"]').click();
  await frame.locator('button[title="暂停"]').waitFor();
  const rendererFrame = page.frames().find(item => item.url().includes("/renderer/index.html"));
  await rendererFrame.waitForFunction(() => Number(document.querySelector('input[aria-label="播放位置"]')?.value) > 0.3);
  await frame.locator('button[title="暂停"]').click();
  await page.locator("#maidata").setInputFiles({ name: "maidata.txt", mimeType: "text/plain", buffer: Buffer.from(chart) });
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Static player validation" &&
    document.querySelector("#difficulty").matches(":enabled"));
  await page.locator("#difficulty").selectOption("5");
  await page.waitForFunction(() => document.querySelector("#sources").matches(":enabled") &&
    document.querySelector("#difficulty").value === "5");
  await page.locator("#difficulty").selectOption("6");
  await page.waitForFunction(() => document.querySelector("#sources").matches(":enabled") &&
    document.querySelector("#difficulty").value === "6");
  for (const file of [
    { id: "audio", name: "track.wav", mimeType: "audio/wav", buffer: music },
    { id: "cover", name: "cover.png", mimeType: "image/png", buffer: Buffer.from(cover, "base64") },
    { id: "video", name: "pv.webm", mimeType: "video/webm", buffer: Buffer.from(video, "base64") },
  ]) {
    const { id, ...upload } = file;
    await page.locator("#" + id).setInputFiles(upload);
    await page.waitForFunction(name => document.querySelector("#status").textContent === name, file.name);
  }
  await page.locator("#canvas-aspect").selectOption("1440");
  await page.waitForFunction(() => document.querySelector("#sources").matches(":enabled") &&
    document.querySelector("#canvas-aspect").value === "1440");
  const canvas = frame.locator("#qt-screen canvas");
  await canvas.evaluate(node => {
    if (node.width !== 1440 || node.height !== 1080) throw new Error("SDK canvas resizing failed");
  });
}

async function measureAudio(page, origin) {
  await page.goto(origin + "/ui/components/theme.json");
  const audio = compressedSounds.map(name => ({ name,
    baseline: readFileSync(join("renderer/sfx", name + ".wav")).toString("base64"),
  }));
  return page.evaluate(async inputs => {
    const Offline = window.OfflineAudioContext ?? window.webkitOfflineAudioContext;
    const context = new Offline(2, 48000, 48000);
    const { decodeSoundEffect } = await import("/renderer/sfx-decode.mjs");
    const timings = await fetch("/renderer/sfx/timing.json").then(response => response.json());
    const onset = buffer => {
      const samples = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
      const step = buffer.sampleRate / 1000;
      const energy = [];
      for (let i = 0; i + step <= buffer.length; i += step) {
        let sum = 0;
        for (const channel of samples) for (let j = i; j < i + step; j++) sum += channel[j] ** 2;
        energy.push(Math.sqrt(sum / step / samples.length));
      }
      const threshold = Math.max(...energy) * .05;
      return energy.findIndex(value => value >= threshold);
    };
    return Promise.all(inputs.map(async ({ name, baseline }) => {
      const response = await fetch("/renderer/sfx/" + name + ".mp3");
      if (!response.ok) throw new Error("Missing transcode: " + name);
      const [wav, mp3] = await Promise.all([
        context.decodeAudioData(Uint8Array.from(atob(baseline), char => char.charCodeAt(0)).buffer),
        decodeSoundEffect(context, await response.arrayBuffer(), timings[name + ".mp3"]),
      ]);
      return { name, onsetMs: onset(mp3) - onset(wav), durationMs: (mp3.length - wav.length) * 1000 / wav.sampleRate };
    }));
  }, audio);
}

try {
  const origin = await serve(directory), demoOrigin = await serve(demoDirectory);
  browser = await launchPreviewBrowser(playwright, name);
  const probe = await browser.newPage();
  try {
    report.features = await probe.evaluate(() => ({
      audioContext: typeof (window.AudioContext ?? window.webkitAudioContext),
      offlineAudioContext: typeof (window.OfflineAudioContext ?? window.webkitOfflineAudioContext),
    }));
  } finally { await probe.close(); }
  await exerciseEntry(origin, "/index.html", "#maidata");
  report.entry = "pass";
  for (const [controls, hud] of [[true, "default"], [false, "off"], [false, "center"], [false, "on"]]) {
    report.sdk.push(await exerciseSdk(origin, controls, hud));
    console.log(name, JSON.stringify(report.sdk.at(-1)));
  }
  const page = await browser.newPage();
  try { report.audio = await measureAudio(page, origin); }
  finally { await page.close(); }
  await exerciseEntry(demoOrigin, "/index.html", "#maidata", { demo: true, viewport: { width: 1366, height: 850 } });
  await exerciseEntry(demoOrigin, "/examples/sdk-preview/index.html", "#maidata", { demo: true, viewport: { width: 390, height: 850 } });
  report.demo = "pass";
  console.log(name, "audio", JSON.stringify(report.audio));
  for (const row of report.audio) {
    assert.ok(Math.abs(row.onsetMs) < 5, "Unexpected onset shift: " + JSON.stringify(row));
    assert.ok(Math.abs(row.durationMs) < 10, "Unexpected decoded duration: " + JSON.stringify(row));
  }
} finally {
  await browser?.close();
  for (const server of servers) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, name + ".json"), JSON.stringify(report, null, 2) + "\n");
}
