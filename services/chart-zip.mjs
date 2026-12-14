import { chartDirectory, resourceNames, resolveChartResource } from "./chart-resources.mjs";
import { normalizedSource } from "../renderer/protocol.mjs";
import { fetchVerified } from "../renderer/runtime.mjs";

const mediaExtensions = { "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav",
  "audio/flac": "flac", "audio/ogg": "ogg", "audio/mp4": "m4a", "image/jpeg": "jpg", "image/png": "png",
  "image/webp": "webp", "video/mp4": "mp4", "video/webm": "webm" };

export function sanitizedZipStem(title) {
  const stem = String(title ?? "").trim().replace(/[\u0000\uD800-\uDFFF]/g, "")
    .replace(/[\u0001-\u001F<>:"/\\|?*]/g, "_").trim().replace(/[. ]+$/, "");
  return stem || "chart";
}

function isBackupPath(path) {
  const dot = path.lastIndexOf(".");
  const stem = dot > path.lastIndexOf("/") ? path.slice(0, dot) : path;
  return /_bak(?:_\d+)?$/i.test(stem);
}

function uniqueArchivePath(filename, hasPath) {
  if (!hasPath(filename)) return filename;
  const candidate = `assets/${filename}`;
  if (!hasPath(candidate)) return candidate;
  const dot = filename.lastIndexOf(".");
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const suffix = dot > 0 ? filename.slice(dot) : "";
  let index = 2;
  while (hasPath(`assets/${stem}_${index}${suffix}`)) index++;
  return `assets/${stem}_${index}${suffix}`;
}

function rewriteVideoField(sourceText, value) {
  return sourceText.replace(/(^|\uFEFF|\r?\n)&video=[^\r\n]*/gi, (_, prefix) => `${prefix}&video=${value}`);
}

export async function chartZipFiles(project, sourceText, videoFieldValue = "", signal) {
  if (!sourceText) throw new Error("谱面为空");
  const directory = chartDirectory(project.filePath), files = new Map(project.files);
  for (const [kind, resource] of Object.entries(project.input || {})) {
    if (!resource || !resourceNames[kind]) continue;
    if (resource.webkitRelativePath && files.has(resource.webkitRelativePath)) continue;
    let file = normalizedSource(resource, globalThis.document?.baseURI || import.meta.url);
    let filename = file.name || "";
    if (!(file instanceof Blob)) {
      const descriptor = file;
      filename = new URL(descriptor.url).pathname.split("/").at(-1);
      if (descriptor.sha256) file = new Blob([await fetchVerified(descriptor, signal)], { type: descriptor.contentType });
      else {
        const response = await fetch(descriptor.url, { signal, credentials: "omit" });
        if (!response.ok) throw new Error("素材读取失败");
        file = await response.blob();
        if (descriptor.contentType) file = new Blob([file], { type: descriptor.contentType });
      }
    }
    const extension = filename.split(".").at(-1).toLowerCase();
    const name = resourceNames[kind].find(name => name.endsWith(`.${extension}`))
      || resourceNames[kind].find(name => name.endsWith(`.${mediaExtensions[file.type]}`));
    if (!name && !file.webkitRelativePath) throw new Error("请选择支持的音频、封面或 PV 格式");
    const path = file.webkitRelativePath || directory + name;
    if (!files.has(path)) files.set(path, file);
  }
  const siblings = new Map([...files].filter(([path, file]) => file && chartDirectory(path) === directory)
    .map(([path, file]) => [path.slice(directory.length).toLowerCase(), { path, file }]));
  const archive = new Map([["maidata.txt", null]]);
  const usedPaths = new Set(["maidata.txt"]);
  const hasArchivePath = path => usedPaths.has(path.toLowerCase());
  const addEntry = (path, file) => {
    archive.set(path, file);
    usedPaths.add(path.toLowerCase());
  };
  const append = entry => {
    if (!entry || isBackupPath(entry.path)) return;
    const target = entry.path.split("/").at(-1);
    if (!hasArchivePath(target)) addEntry(target, entry.file);
  };
  const candidate = kind => resourceNames[kind].map(name => siblings.get(name)).find(Boolean);
  append(candidate("audio"));
  append(candidate("cover"));
  let exportedSource = sourceText;
  const override = resolveChartResource(files, project.filePath, videoFieldValue);
  const overrideEntry = override && [...files].find(([, file]) => file === override);
  const supportedOverride = overrideEntry && /\.(mp4|webm|jpg|jpeg|png|webp)$/i.test(overrideEntry[0]);
  if (supportedOverride) {
    const [overridePath] = overrideEntry;
    if (overridePath.startsWith(directory)) {
      const relativePath = overridePath.slice(directory.length);
      if (!hasArchivePath(relativePath)) addEntry(relativePath, override);
    } else {
      const targetPath = uniqueArchivePath(overridePath.split("/").at(-1), hasArchivePath);
      addEntry(targetPath, override);
      exportedSource = rewriteVideoField(exportedSource, targetPath);
    }
  } else {
    append(candidate("video"));
  }
  archive.set("maidata.txt", new File([exportedSource], "maidata.txt", { type: "text/plain;charset=utf-8" }));
  return archive;
}
