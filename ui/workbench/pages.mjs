import { element as h, button, field, section } from "../components/dom.mjs";
import { number, range, formRow } from "../components/forms.mjs";
import { createPreferences } from "./preferences.mjs";
import { createPreviewSettings } from "./preview-settings.mjs";
import { createAudioSettings } from "./audio-settings.mjs";
import { createMetadata } from "./metadata.mjs";
import { createVideoExport } from "./video-export.mjs";
import { createCoverEditor } from "./cover-editor.mjs";
import { createAbout } from "./about.mjs";

export const PAGE_NAMES = Object.freeze({
  welcome: "欢迎", metadata: "谱面信息", preferences: "偏好设置", latency: "BPM 与延迟",
  export: "视频导出", cover: "封面编辑",
  "preview-settings": "预览设置", "audio-settings": "音频设置", about: "关于 MiaCode",
});

export function createPage(key, { viewState, documentSession, command, nativeCover = false }) {
  const prefs = viewState.preferences;
  const page = h("div", { className: "page", dataset: { page: key } });
  const action = (id, args) => command(id, args);
  if (key === "welcome") {
    page.className = "welcome";
    const recent = (documentSession.recentDocuments || []).slice(0, 8);
    const recentTime = new Intl.DateTimeFormat(prefs.languageToken === "system" ? undefined : prefs.languageToken, {
      month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    page.append(h("div", { className: "welcome-column" },
      h("h1", { className: "welcome-title" }, "MiaCode"),
      h("div", { className: "action-row welcome-actions" },
        button("新建", () => action("file.new"), { className: "welcome-new" }),
        button("打开", () => action("file.open"), { className: "welcome-open", title: "打开谱面文件夹", "aria-label": "打开谱面文件夹" })),
      h("hr"), h("h2", {}, "最近打开"),
      h("div", { className: "recent-documents" }, recent.length
        ? recent.map(item => h("div", { className: "recent-document" },
          button(item.label, () => action("file.openRecent", { id: item.id, path: item.path, fromWelcome: true }), { className: "recent-open" }),
          h("span", { className: "recent-path" },
            h("span", { className: "recent-path-text" }, item.path),
            item.updatedAt && recent.some(other => other !== item && other.path === item.path)
              ? h("time", { datetime: new Date(item.updatedAt).toISOString() }, ` · ${recentTime.format(item.updatedAt)}`) : null),
          button("删除", () => action("file.removeRecent", { id: item.id, path: item.path }), { symbol: "remove", className: "chrome recent-remove", iconOnly: true })))
        : h("p", { className: "recent-empty" }, "暂无最近文档"))));
    return page;
  }
  page.append(h("h1", {}, PAGE_NAMES[key] || key));
  if (key === "metadata") {
    page.classList.add("metadata-page");
    page.replaceChildren(createMetadata({ viewState, documentSession, command }));
  } else if (key === "preferences") {
    page.classList.add("preferences-page");
    const preferences=createPreferences({ viewState, documentSession, command });
    page.append(preferences);page.destroy=()=>preferences.destroy();
  } else if (key === "preview-settings") {
    page.classList.add("settings-page");
    page.append(createPreviewSettings({ viewState, documentSession, command }));
  } else if (key === "audio-settings") {
    page.classList.add("audio-settings-page");
    page.append(createAudioSettings({ viewState, documentSession, command }));
  } else if (key === "latency") {
    page.classList.add("native-form", "latency-page");
    page.replaceChildren(
      formRow("BPM", number("latency.bpm", (documentSession.bpm ?? 120).toFixed(3), action, { min: 1, step: .001, id: "latencyBpmField" }),
        button("自动检测", () => action("latency.detectBpm"), { id: "latencyDetectBpmButton", disabled: !documentSession.trackAvailable })),
      h("output", { className: "caption", id: "latency-bpm-result" }, documentSession.bpmDetectResult || ""),
      formRow("计数拍", number("latency.clockCount", documentSession.clockCount ?? 4, action, { min: 1, step: 1, id: "latencyClockCountField" })),
      formRow("偏移", number("latency.offsetSeconds", (documentSession.offsetSeconds ?? 0).toFixed(3), action, { step: .001, id: "latencyOffsetField" }),
        button("自动检测", () => action("latency.detectOffset"), { id: "latencyDetectOffsetButton", disabled: !documentSession.trackAvailable })),
      h("output", { className: "caption", id: "latency-offset-result" }, documentSession.offsetDetectResult || ""),
      section("试听", h("div", { className: "form-row audition-row" }, h("span", { className: "form-label" }, "细分"),
        h("div", { className: "choice-row", role: "group", "aria-label": "细分" }, ...[4, 8, 16].map(value => button(`1/${value}`, () => action("latency.subdivision", { value }), { "aria-pressed": String((documentSession.subdivision ?? 4) === value) }))),
        button(documentSession.auditionRunning ? "暂停" : "开始试听", () => action("latency.toggleAudition"), { id: "latencyAuditionButton", className: documentSession.auditionRunning ? "" : "primary" })),
        range("音效音量", "latency.sfxVolumePercent", documentSession.sfxVolumePercent ?? 60, 0, 100, action, 1, "%")),
      h("output", { id: "latency-result", role: "status" }));
  } else if (key === "export") {
    page.classList.add("video-export-page");
    page.replaceChildren(createVideoExport({ viewState, documentSession, command }));
    page.updateProgress=session=>page.firstElementChild.updateProgress(session);
    page.updateAudition=state=>page.firstElementChild.updateAudition(state);
    page.updatePreview=state=>page.firstElementChild.updatePreview(state);
  } else if (key === "cover") {
    page.classList.add("cover-page");
    const editor = createCoverEditor({ viewState, documentSession, command, nativeCover });
    page.replaceChildren(editor);
    page.destroy = () => editor.destroy?.();
    page.updateDocument = snapshot => editor.updateDocument?.(snapshot);
    page.deactivate = () => editor.deactivate?.();
  } else if (key === "about") {
    page.classList.add("about-page");
    page.append(createAbout({ viewState, documentSession }));
  }
  return page;
}
