import { createPreview } from "../../sdk/index.mjs";

const DEMO_URLS = {
  maidata: new URL("./demo/maidata.txt", import.meta.url).href,
  audio: new URL("./demo/track.mp3", import.meta.url).href,
  cover: new URL("./demo/cover.png", import.meta.url).href,
};

const AUDIO_PREFERRED = ["track.mp3", "track.wav", "track.flac", "track.ogg", "track.m4a"];
const COVER_PREFERRED = ["bg.jpg", "bg.png", "bg.jpeg", "bg.webp", "cover.jpg", "cover.png", "cover.jpeg", "cover.webp"];
const VIDEO_PREFERRED = ["pv.mp4", "bg.mp4", "pv.webm", "bg.webm"];
const AUDIO_EXTS = [".mp3", ".wav", ".ogg", ".flac", ".m4a"];
const COVER_EXTS = [".png", ".jpg", ".jpeg", ".webp"];
const VIDEO_EXTS = [".mp4", ".webm"];

const element = id => document.getElementById(id);
const status = text => { element("status").textContent = text; };
const sources = element("sources");
const project = element("project");
const difficulty = element("difficulty");
const media = element("media");
const canvasAspect = element("canvas-aspect");
const remotePanel = element("remote-url-panel");
const remoteForm = element("remote-form");
const remoteFields = [
  { key: "maidata", label: "谱面 URL", input: element("remote-maidata"), required: true },
  { key: "audio", label: "音乐 URL", input: element("remote-audio"), required: false },
  { key: "cover", label: "封面 URL", input: element("remote-cover"), required: false },
  { key: "video", label: "PV URL", input: element("remote-video"), required: false },
];
const copyButton = element("copy-example");
const copyStatus = element("copy-status");
const exampleCode = element("example-code");
const propertiesLink = document.querySelector('a[href="#properties"]');
const canvasHeight = 1080;
let canvasWidth = 1080;
canvasAspect.value = String(canvasWidth);
const lifetime = new AbortController();
const { signal } = lifetime;
const preview = createPreview(element("preview"), {
  layout: "fit",
  diagnostics: false,
  resolution: { width: canvasWidth, height: canvasHeight },
});
let projects = [];
let loaded = false;
let currentTitle = "";
let copyTimer;

function fileExtension(name) {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

function pickDirectoryAsset(directoryFiles, preferredNames, extensions) {
  for (const name of preferredNames) {
    const match = directoryFiles.get(name);
    if (match) return match;
  }
  const sortedNames = [...directoryFiles.keys()].sort((a, b) => a.localeCompare(b));
  for (const name of sortedNames) {
    if (extensions.includes(fileExtension(name))) return directoryFiles.get(name);
  }
  return undefined;
}

function inspectChartFolder(selectedFiles) {
  const files = [...selectedFiles];
  const entries = files.map(file => {
    const rawPath = (file.webkitRelativePath || file.name).replaceAll("\\", "/");
    const slash = rawPath.lastIndexOf("/");
    const directory = slash >= 0 ? rawPath.slice(0, slash + 1) : "";
    const fileName = slash >= 0 ? rawPath.slice(slash + 1) : rawPath;
    return { path: rawPath, directory, fileName, file };
  });
  const directories = new Map();
  for (const { directory, fileName, file } of entries) {
    if (!directories.has(directory)) directories.set(directory, new Map());
    directories.get(directory).set(fileName.toLowerCase(), file);
  }
  const pathMap = new Map(entries.map(({ path, file }) => [path, file]));
  const result = [];
  for (const { path, directory, fileName, file } of entries) {
    if (fileName.toLowerCase() !== "maidata.txt") continue;
    const directoryFiles = directories.get(directory);
    const chart = { maidata: file };
    const audio = pickDirectoryAsset(directoryFiles, AUDIO_PREFERRED, AUDIO_EXTS);
    const cover = pickDirectoryAsset(directoryFiles, COVER_PREFERRED, COVER_EXTS);
    const video = pickDirectoryAsset(directoryFiles, VIDEO_PREFERRED, VIDEO_EXTS);
    if (audio) chart.audio = audio;
    if (cover) chart.cover = cover;
    if (video) chart.video = video;
    result.push({
      path,
      directory,
      directoryFiles,
      label: directory.replace(/\/$/, "") || file.name,
      chart,
      files: pathMap,
    });
  }
  if (!result.length) throw new Error("请选择包含 maidata.txt 的谱面文件夹");
  const firstRelative = files[0]?.webkitRelativePath?.replaceAll("\\", "/") ?? "";
  const rootDirectory = firstRelative.includes("/") ? `${firstRelative.split("/")[0]}/` : "";
  const preferred = result.find(item => item.directory === rootDirectory || item.directory === "") ?? result[0];
  return { projects: result, preferred };
}

function resolveMetadataMedia(selected, metadataVideoPath) {
  const value = metadataVideoPath?.trim().replaceAll("\\", "/");
  let matched;
  if (value && !value.startsWith("/") && !/^[a-z]+:/i.test(value)) {
    const baseParts = selected.directory.split("/").filter(Boolean);
    const parts = [...baseParts];
    let valid = true;
    for (const part of value.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (parts.length <= 1) {
          valid = false;
          break;
        }
        parts.pop();
      } else {
        parts.push(part);
      }
    }
    if (valid) {
      const target = parts.join("/").toLowerCase();
      matched = [...selected.files].find(([key]) => key.toLowerCase() === target)?.[1];
    }
    if (!matched) {
      const baseName = value.split("/").at(-1)?.toLowerCase();
      if (baseName) matched = selected.directoryFiles.get(baseName);
    }
  }
  if (matched) {
    const ext = fileExtension(matched.name);
    if (VIDEO_EXTS.includes(ext)) return { video: matched };
    if (COVER_EXTS.includes(ext)) return { video: null, cover: matched };
  }
  if (selected.chart.video) return { video: selected.chart.video };
  return {};
}

function linkFieldError(input, shown) {
  const errorId = input.dataset.error;
  if (!errorId) return;
  const ids = (input.getAttribute("aria-describedby") || "")
    .split(/\s+/)
    .filter(id => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
  else input.removeAttribute("aria-describedby");
}

function setFieldError(input, message) {
  const errorNode = input.dataset.error ? element(input.dataset.error) : null;
  if (message) {
    input.setAttribute("aria-invalid", "true");
    if (errorNode) {
      errorNode.textContent = `错误：${message}`;
      errorNode.hidden = false;
    }
    linkFieldError(input, true);
  } else {
    input.setAttribute("aria-invalid", "false");
    if (errorNode) {
      errorNode.textContent = "";
      errorNode.hidden = true;
    }
    linkFieldError(input, false);
  }
}

function parseRemoteUrl(value, { label, required }) {
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) return { error: `请输入${label}。` };
    return { url: "" };
  }
  let parsed;
  try {
    parsed = new URL(trimmed, location.href);
  } catch {
    return { error: `${label}格式无效，请输入有效的 http(s) 地址或同源相对路径。` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { error: `${label}仅支持 http: 或 https: 协议。` };
  }
  if (parsed.username || parsed.password) {
    return { error: `${label}不可包含内嵌用户名或密码。` };
  }
  return { url: parsed.href };
}

function validateRemoteField(field) {
  const result = parseRemoteUrl(field.input.value, field);
  setFieldError(field.input, result.error ?? "");
  return result;
}

function resetRemoteErrors() {
  for (const field of remoteFields) {
    setFieldError(field.input, "");
  }
}

function populateRemoteUrls(urls) {
  element("remote-maidata").value = urls.maidata ?? "";
  element("remote-audio").value = urls.audio ?? "";
  element("remote-cover").value = urls.cover ?? "";
  element("remote-video").value = urls.video ?? "";
  resetRemoteErrors();
}

function enableChartControls() {
  difficulty.disabled = media.disabled = !loaded;
}

async function run(action) {
  sources.disabled = true;
  try {
    await action();
  } catch (error) {
    if (!signal.aborted) status(error.message);
  } finally {
    if (!signal.aborted) {
      sources.disabled = false;
      enableChartControls();
    }
  }
}

function applyLoadedInfo(info, fallbackTitle) {
  loaded = true;
  difficulty.replaceChildren(...info.charts.map(({ id, label }) => new Option(label, String(id))));
  difficulty.value = String(info.difficultyId);
  currentTitle = info.title || fallbackTitle;
  status(currentTitle);
}

async function loadLocal(selected) {
  loaded = false;
  const info = await preview.load({ ...selected.chart, video: undefined, filePath: selected.path });
  loaded = true;
  difficulty.replaceChildren(...info.charts.map(({ id, label }) => new Option(label, String(id))));
  difficulty.value = String(info.difficultyId);
  if (selected.files) {
    const { metadataVideoPath } = await preview.getDocument();
    const resources = resolveMetadataMedia(selected, metadataVideoPath);
    if ("video" in resources || "cover" in resources) {
      await preview.setResources({
        ...("video" in resources ? { video: resources.video ?? null } : {}),
        ...("cover" in resources ? { cover: resources.cover } : {}),
      });
    }
  }
  currentTitle = info.title || selected.chart.maidata.name || "已载入谱面";
  status(currentTitle);
}

async function loadRemote(urls, fallbackTitle) {
  loaded = false;
  const payload = {
    maidata: { url: urls.maidata },
    ...(urls.audio ? { audio: urls.audio } : {}),
    ...(urls.cover ? { cover: urls.cover } : {}),
    ...(urls.video ? { video: urls.video } : {}),
  };
  const info = await preview.load(payload);
  applyLoadedInfo(info, fallbackTitle);
}

element("example-chart").addEventListener("click", () => {
  projects = [];
  element("project-row").hidden = true;
  populateRemoteUrls(DEMO_URLS);
  void run(() => loadRemote(DEMO_URLS, "MiaCode Example"));
}, { signal });

for (const field of remoteFields) {
  field.input.addEventListener("input", () => {
    if (field.input.getAttribute("aria-invalid") === "true") {
      const result = parseRemoteUrl(field.input.value, field);
      if (!result.error) setFieldError(field.input, "");
    }
  }, { signal });
}

remoteForm.addEventListener("submit", event => {
  event.preventDefault();
  const urls = {};
  let firstInvalid = null;
  let firstError = "";
  for (const field of remoteFields) {
    const result = validateRemoteField(field);
    if (result.error) {
      if (!firstInvalid) {
        firstInvalid = field.input;
        firstError = result.error;
      }
    } else if (result.url) {
      urls[field.key] = result.url;
    }
  }
  if (firstInvalid) {
    if (remotePanel && !remotePanel.open) remotePanel.open = true;
    firstInvalid.focus();
    status(firstError);
    return;
  }
  projects = [];
  element("project-row").hidden = true;
  void run(() => loadRemote(urls, "已载入远程谱面"));
}, { signal });

element("folder").addEventListener("change", event => {
  const files = Array.from(event.target.files);
  event.target.value = "";
  if (!files.length) return;
  void run(async () => {
    const selection = inspectChartFolder(files);
    projects = selection.projects;
    project.replaceChildren(...projects.map(({ label }, index) => new Option(label, String(index))));
    element("project-row").hidden = projects.length === 1;
    const selected = selection.preferred ?? projects[0];
    project.value = String(projects.indexOf(selected));
    await loadLocal(selected);
  });
}, { signal });

element("maidata").addEventListener("change", event => {
  const [maidata] = event.target.files;
  event.target.value = "";
  if (!maidata) return;
  projects = [];
  element("project-row").hidden = true;
  void run(() => loadLocal({ chart: { maidata } }));
}, { signal });

project.addEventListener("change", () => {
  void run(() => loadLocal(projects[Number(project.value)]));
}, { signal });

difficulty.addEventListener("change", () => {
  void run(async () => {
    try {
      await preview.selectDifficulty(Number(difficulty.value));
      if (currentTitle) status(currentTitle);
    } finally {
      difficulty.value = String((await preview.getState()).difficultyId);
    }
  });
}, { signal });

canvasAspect.addEventListener("change", () => {
  void run(async () => {
    try {
      const resolution = await preview.setCanvasSize({ width: Number(canvasAspect.value), height: canvasHeight });
      canvasWidth = resolution.width;
      if (currentTitle) status(currentTitle);
    } finally {
      canvasAspect.value = String(canvasWidth);
    }
  });
}, { signal });

for (const kind of ["audio", "cover", "video"]) {
  element(kind).addEventListener("change", event => {
    const [file] = event.target.files;
    event.target.value = "";
    if (!file) return;
    void run(async () => {
      await preview.setResources({ [kind]: file });
      status(file.name);
    });
  }, { signal });
}

if (propertiesLink) {
  propertiesLink.addEventListener("click", event => {
    event.preventDefault();
    element("properties")?.scrollIntoView();
    history.replaceState(null, "", new URL("#properties", location.href));
  }, { signal });
}

if (copyButton && exampleCode) {
  copyButton.addEventListener("click", async () => {
    clearTimeout(copyTimer);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(exampleCode.textContent ?? "");
      if (signal.aborted) return;
      copyButton.textContent = "已复制";
      if (copyStatus) copyStatus.textContent = "已复制到剪贴板";
      copyTimer = setTimeout(() => {
        copyButton.textContent = "复制代码";
        if (copyStatus) copyStatus.textContent = "";
      }, 1500);
    } catch {
      if (!signal.aborted && copyStatus) copyStatus.textContent = "请手动选择复制";
    }
  }, { signal });
}

preview.on("progress", ({ stage }) => status(stage));
void preview.ready.then(() => {
  sources.disabled = false;
  status("请选择谱面文件或文件夹");
}).catch(error => {
  if (!signal.aborted) status(error.message);
});
window.addEventListener("pagehide", event => {
  if (event.persisted) return;
  clearTimeout(copyTimer);
  lifetime.abort();
  preview.destroy();
}, { signal });
