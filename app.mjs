import { randomUuid } from "./renderer/browser-crypto.mjs";
import { createPreview } from "./sdk/index.mjs";
import { ViewState } from "./services/view-state.mjs";
import { Workbench } from "./ui/workbench/workbench.mjs";
import { inspectChartFolder } from "./services/chart-folder.mjs";
import { openDialog } from "./ui/components/dialog.mjs";
import { element as h } from "./ui/components/dom.mjs";
import { translate, formatMessage } from "./ui/components/translate.mjs";
import { BrowserFiles } from "./services/browser-files.mjs";
import { DEMO_CHART } from "./services/demo-chart.mjs";
import { ProjectStore } from "./services/project-store.mjs";
import { DATABASE_UPGRADE_MESSAGE } from "./services/database.mjs";
import { HUD_AREAS, previewSettingsFromValues, previewValuesFromSettings } from "./services/preview-appearance.mjs";
import { stageResource, relocatePath, resourceFile, resolveChartResource, resolveChartMedia, inputPaths, hydrateProjectResources } from "./services/chart-resources.mjs";
import { decodeMaidata } from "./renderer/runtime.mjs";
import { WorkbenchShortcuts } from "./services/shortcuts.mjs";
import { PLAYBACK_RATES } from "./renderer/playback.mjs";
import { PreferenceAssets } from "./services/preference-assets.mjs";
import { AppBackground } from "./services/app-background.mjs";
import { UserFonts } from "./services/user-fonts.mjs";
import { VideoExportJobs,videoFileName } from "./services/video-export-jobs.mjs";
import { createWorkbenchPreview } from "./services/preview-window.mjs";
import { UserAppearance } from "./services/user-appearance.mjs";
import { DEFAULT_PERFORMANCE, performanceSettings, frameRateForMode } from "./renderer/performance-settings.mjs";
import { coverFileName } from "./services/cover-files.mjs";
import { openCoverPresets } from "./ui/workbench/cover-presets.mjs";
import { timelineSecondAtX, timelineCenteredScroll, timelineZoomedScroll } from "./ui/workbench/timeline-playback.mjs";
import { TIMELINE_ZOOM_PRESETS } from "./ui/workbench/timeline-controls.mjs";
import { exportPreferences } from "./services/export-preferences.mjs";
import { coverPreferences } from "./services/cover-preferences.mjs";
import { chartZipFiles } from "./services/chart-zip.mjs";
import { projectArchive } from "./services/zip-store.mjs";

const MURI_SETTINGS = ["previewMode", "handRadiusPx", "wifiNeedC", "staticTapOnSlideThresholdMs"];
const editorText = text => (text ?? "").replace(/\r\n?/g, "\n");

export function createWorkbench(container, options = {}) {
  const viewState = new ViewState(options.storage ?? localStorage);
  const workbench = new Workbench(container, viewState);
  workbench.nativeCover = true;
  let preview;
  let coverSource;
  let coverFile;
  let theme = viewState.activeThemeToken;
  const abort = new AbortController();
  const initialResolution = options.preview?.resolution ?? { width: 1080, height: 1080 };
  let canvasSize = "";
  let timelineSequence = 0;
  let loadSequence = 0;
  let loadingDocument = false;
  let editSequence = 0;
  let editPending = Promise.resolve();
  let selectionFrame = 0, selectionSequence = 0, selectionKey = null;
  let project, recoveryTimer;
  let savePending = Promise.resolve();
  let mediaPending = Promise.resolve();
  let analysisTimer, editPreviewTimer, analysisSequence = 0;
  let analysisLanguage = viewState.preferences.languageToken || "zh";
  let authoringContext = false;
  let latencyPage = false, latencyPending = Promise.resolve();
  let navigationPending = Promise.resolve();
  let playbackPending = Promise.resolve();
  let playbackTarget;
  let navigationKey = viewState.activeEditorKey, navigationPanel = viewState.bottomPanel, navigationView = viewState.compactView;
  let previewValuesPending=Promise.resolve();
  let performancePending=Promise.resolve(), performanceOperation=performancePending, performanceCommands=Promise.resolve(), performanceKey;
  function performanceValues() {
    return Object.fromEntries([...Object.keys(DEFAULT_PERFORMANCE), "timelineFrameRateMode"].map(key => [key, viewState.preferences[key] ?? (DEFAULT_PERFORMANCE[key] ?? 1)]));
  }
  function updatePerformance(values = performanceValues()) {
    if (!preview) return Promise.resolve();
    const key = JSON.stringify(values);
    if (key === performanceKey) return performanceOperation;
    const { timelineFrameRateMode, ...rendering } = values;
    frameRateForMode(timelineFrameRateMode); performanceSettings({}, rendering);
    performanceKey = key;
    const operation = performancePending.then(async () => {
      const result = await preview.setPerformance(rendering);
      workbench.timelineView.setFrameRateMode(timelineFrameRateMode);
      return result;
    });
    performancePending = operation.catch(() => { if (performanceKey === key) performanceKey = null; });
    performanceOperation = operation;
    return operation;
  }
  const shortcuts = new WorkbenchShortcuts({ root: container, signal: abort.signal,
    normalize: sequences => preview.setInputShortcuts(sequences), execute: command,
    error: error => workbench.status(error.message),
    enabled: (id, event) => {
      const documentReady = workbench.documentSession.hasDocument && !loadingDocument;
      if (id.startsWith("transform.") || id === "editor.overwrite_mode") return documentReady && viewState.activeEditorKey.startsWith("difficulty:");
      if (id.startsWith("timeline.")) return documentReady && (event.type !== "wheel" || workbench.timelineView.root.contains(event.target));
      if (id.startsWith("preview.")) return documentReady;
      return true;
    },
    changed: rows => {
      workbench.documentSession.shortcutRows = rows;
      if (viewState.activeEditorKey === "preferences") { workbench.pageKey = ""; workbench.update(); }
    } });
  const blockedDatabases = new Set();
  const reportDatabaseUpgrade = (name, blocked) => {
    if (blocked) blockedDatabases.add(name);
    else blockedDatabases.delete(name);
    if (blockedDatabases.size) workbench.status(DATABASE_UPGRADE_MESSAGE);
    else if (workbench.statusLabel.textContent === DATABASE_UPGRADE_MESSAGE) workbench.status("");
  };
  const projectStore = options.projectStore ?? new ProjectStore(undefined, undefined, reportDatabaseUpgrade);
  const preferenceAssets = new PreferenceAssets(undefined, reportDatabaseUpgrade);
  const background = new AppBackground(workbench.root,viewState,preferenceAssets,settings=>preview.normalizeBackground(settings));
  let userFonts, userAppearance;
  let fileService;
  let exportOutput = {};
  let introBackground,introSound,exportRequestActive=false;
  let coverOutputHandle, coverExportActive = false;
  let introPending=Promise.resolve(),introQueued=0;
  let exportPageActive = false, exportSyncSequence = 0;
  let zipExportActive = false;
  workbench.documentSession.exportValues = { ...viewState.preferences.exportValues };
  function showFontSamples(settings = workbench.documentSession.previewSettings, values = viewState.preferences.previewValues) {
    const paths = [settings?.hudFontPaths?.[HUD_AREAS[values?.hudFontAreaIndex ?? 0]]];
    if (exportPageActive) {
      const { introFontDisplayPath, introFontBodyPath } = workbench.documentSession.exportValues;
      paths.push(introFontDisplayPath, introFontBodyPath);
    }
    return userFonts.show(paths);
  }
  function saveExportPreferences() {
    viewState.setPreference("exportValues", exportPreferences(workbench.documentSession.exportValues || {}));
  }
  async function syncExportPreview() {
    if (!exportPageActive || !workbench.documentSession.hasDocument) return;
    const sequence = ++exportSyncSequence, generation = workbench.documentSession.documentOpenGeneration;
    return runIntro(async () => {
      if (!exportPageActive || sequence !== exportSyncSequence || generation !== workbench.documentSession.documentOpenGeneration) return;
      const values = workbench.documentSession.exportValues;
      const state = await preview.setExportPreview({ ...values, ...introSettings(),
        showChartInfoHud: values.showChartInfoHud ?? false, showObjectStatsHud: values.showObjectStatsHud ?? false });
      if (!exportPageActive || generation !== workbench.documentSession.documentOpenGeneration) {
        await preview.setExportPreview({ enabled: false }); return;
      }
      if (sequence !== exportSyncSequence) return;
      workbench.documentSession.duration = state.duration;
      workbench.documentSession.exportPreviewMinimum = state.minimum;
      values.introPvStartSeconds = state.exportPreview.introPvStartSeconds;
      values.exportStartSeconds = state.playback.exportStartSeconds;
      values.exportEndSeconds = state.playback.exportEndSeconds;
      applyPlaybackState(state);
      return state;
    });
  }
  async function updateExportPage(active) {
    await pausePlayback();
    await showFontSamples();
    if (active) {
      const values = workbench.documentSession.exportValues;
      const charts = workbench.documentSession.charts || [];
      values.selectedDifficultyId = [workbench.documentSession.activeDifficultyId, values.selectedDifficultyId, charts[0]?.id]
        .find(id => charts.some(chart => chart.id === id));
      await syncExportPreview();
      refreshExport();
    } else {
      const state = await runIntro(() => preview.setExportPreview({ enabled: false }));
      workbench.documentSession.duration = state.duration;
      applyPlaybackState(state);
      canvasSize = ""; await fitCanvas(); await refreshTimeline();
    }
  }
  function runIntro(action) {
    ++introQueued;
    const result=introPending.then(action);
    introPending=result.catch(()=>{});
    void result.finally(()=>--introQueued).catch(()=>{});
    return result;
  }
  function introSettings() {return {...Object.fromEntries(Object.entries(workbench.documentSession.exportValues||{}).filter(([key])=>key.startsWith("intro"))),
    introSound: introSound || null,
    introBackground:workbench.documentSession.exportValues?.introBackgroundModeIndex===1?introBackground:undefined};}
  const exportJobs=new VideoExportJobs({root:container,previewOptions:options.preview,assets:preferenceAssets,
    changed:state=>{workbench.setExportStatus(state);workbench.status(state.message);},
    deliver:async(video,filename)=>{
      if(video.blob)await fileService.download(video.blob,filename);
      if(video.wavBlob)await fileService.download(video.wavBlob,videoFileName(filename,".wav"));
    }});
  const refreshExport=()=>{if(viewState.activeEditorKey==="export"){workbench.pageKey="";workbench.update();}};
  async function chooseExportFile(values, output = exportOutput) {
    if (!project || loadingDocument) return;
    const capabilities=await preview.getExportCapabilities(values);
    if (output !== exportOutput || loadingDocument) return;
    if(!fileService.pickSaveFile)return null;
    try {
      const handle=await fileService.pickSaveFile({suggestedName:videoFileName(values.outputPath,capabilities.extension),
        types:[{description:capabilities.extension.slice(1).toUpperCase(),accept:{[capabilities.mimeType]:[capabilities.extension]}}]});
      if (output !== exportOutput || loadingDocument) return;
      values.outputPath = (workbench.documentSession.exportValues ||= {}).outputPath = handle.name;
      output.fileHandle = handle;
      refreshExport();
      return handle;
    } catch (error) {
      if (output !== exportOutput || loadingDocument || error.name === "AbortError") return;
      if (error.name === "SecurityError") return null;
      throw error;
    }
  }
  async function chooseCoverFile(name, owner) {
    if (loadingDocument) return;
    try {
      const handle = await fileService.pickSaveFile({ suggestedName: name,
        types: [{ description: /\.png$/i.test(name) ? "PNG" : "JPEG", accept: { "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"] } }] });
      if (project !== owner || loadingDocument) return;
      coverOutputHandle = handle;
      return handle;
    } catch (error) {
      if (project !== owner || loadingDocument || error.name === "AbortError") return;
      if (error.name === "SecurityError") return null;
      throw error;
    }
  }
  function recordProject(snapshot = workbench.documentSession, { owner = project, chartText = workbench.sourceEditor.input.value,
    session = workbench.documentSession, activeEditorKey = viewState.activeEditorKey } = {}) {
    return { ...owner, sourceText: snapshot.sourceText, chartText, dirty: Boolean(snapshot.dirty || owner.mediaDirty || editorText(chartText) !== editorText(snapshot.chartText)),
      inputPaths: inputPaths(owner.input), savedInputPaths: inputPaths(owner.savedInput),
      activeDifficultyId: snapshot.activeDifficultyId, title: snapshot.title, updatedAt: Date.now(),
      unifiedDesignerEnabled: snapshot.unifiedDesignerEnabled,
      audioSettings: session.audio?.settings,
      introPvStartSeconds: session.exportValues?.introPvStartSeconds ?? 0,
      coverExport: { coverValues: session.coverValues, coverLayers: session.coverLayers, coverFiles: session.coverFiles },
      editorState: { activeEditorKey, openEditorTabs: [...new Set([...viewState.openEditorTabs, activeEditorKey])] } };
  }
  async function flushRecovery(snapshot = workbench.documentSession) {
    clearTimeout(recoveryTimer); recoveryTimer = null;
    if (project && snapshot.hasDocument) await projectStore.put(recordProject(snapshot));
  }
  async function refreshRecent() {
    const recentDocuments = (await projectStore.recent()).map(record => ({
      id: record.id, label: record.title || record.filePath, path: record.filePath, updatedAt: record.updatedAt,
    }));
    workbench.setDocument({ ...workbench.documentSession, recentDocuments });
  }
  function scheduleRecovery(snapshot) {
    if (!project || !snapshot.hasDocument) return;
    clearTimeout(recoveryTimer);
    const record = recordProject(snapshot);
    recoveryTimer = setTimeout(() => { recoveryTimer = null; void projectStore.put(record).catch(error => workbench.status(error.message)); }, 2000);
  }
  const timelineOptions = { zoomScale: .5, waveformBrightness: .5, measureLineBrightness: 1,
    followPreviewEnabled: false, followProgressEnabled: true, ...viewState.preferences.timelineOptions,
    horizontalScrollValue: 0, cursorSeconds: 0, playbackEntrySeconds: 0 };
  workbench.timelineControls.update(timelineOptions);
  workbench.timelineView.followProgressEnabled = timelineOptions.followProgressEnabled;
  let followSequence = 0, followRequest, followSecond, timelineNavigation = 0;
  function resetTimelineFollow() {
    ++followSequence;
    followRequest = followSecond = undefined;
    workbench.sourceEditor.setFollowState({ active: false });
  }
  async function updateTimelineFollow(second, { reveal = false, center = false } = {}) {
    const doc = workbench.documentSession;
    if (!timelineOptions.followPreviewEnabled || !doc.hasDocument || loadingDocument || latencyPage) return;
    const source = workbench.sourceEditor;
    const { revision, documentOpenGeneration, activeDifficultyId } = doc;
    const text = source.input.value;
    if (text !== editorText(doc.chartText)) return;
    const matches = snapshot => snapshot.revision === revision && snapshot.documentOpenGeneration === documentOpenGeneration
      && snapshot.activeDifficultyId === activeDifficultyId;
    if (!reveal && followRequest?.reveal && matches(followRequest)) return;
    const sequence = ++followSequence;
    followRequest = { revision, documentOpenGeneration, activeDifficultyId, reveal };
    try {
      const state = await preview.getTimelineFollow(second);
      if (sequence !== followSequence || !matches(workbench.documentSession) || source.input.value !== text
        || !timelineOptions.followPreviewEnabled || loadingDocument || latencyPage) return;
      source.setFollowState(state, { reveal, center });
    } finally {
      if (sequence === followSequence) followRequest = undefined;
    }
  }
  async function refreshTimeline() {
    if (!preview) return;
    const bounds = workbench.timelineView.root.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const sequence = ++timelineSequence;
    const style = getComputedStyle(workbench.root);
    const colors = {};
    for (const key of ["window", "header", "sidebar", "base", "border", "axis", "gridMajor", "gridSubdivision", "gridMinor", "laneEven", "laneOdd", "label", "textSecondary", "waveStroke"]) {
      const surface = { window: "surface", header: "panel", sidebar: "panel", base: "surface" }[key];
      const value = style.getPropertyValue(surface ? `--background-${surface}` : `--timeline-${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`).trim();
      const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value);
      if (hex) {
        const [red, green, blue] = hex[1].match(/../g).map(channel => parseInt(channel, 16));
        colors[key] = [red, green, blue, hex[2] ? parseInt(hex[2], 16) / 255 : 1];
        continue;
      }
      const channels = value.startsWith("rgb") ? value.match(/[\d.]+/g).map(Number) : null;
      colors[key] = channels ? [channels[0], channels[1], channels[2], channels[3] ?? 1] : value;
    }
    const state = await preview.getTimeline({ ...timelineOptions, width: Math.round(bounds.width), height: Math.round(bounds.height), colors,
      ...workbench.timelineControls.headerLimits(bounds),
      noteSkin: workbench.documentSession.previewSettings?.noteSkin || "DX",
      playheadSeconds: workbench.previewTransport.state.currentTime });
    if (sequence !== timelineSequence) return;
    workbench.documentSession.timelineSceneState = state;
    workbench.timelineView.setState(state);
    if (!workbench.previewTransport.state.playing) await updateTimelineFollow(workbench.previewTransport.state.currentTime);
  }
  const canvasResize = new ResizeObserver(() => { void fitCanvas().catch(error => workbench.status(error.message)); });
  async function fitCanvas() {
    if (!preview) return;
    if (exportPageActive) return;
    const bounds = workbench.previewContainer.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const scale = Math.min(1080 / bounds.height, 4096 / Math.max(bounds.width, bounds.height));
    const size = viewState.preferences.previewCanvasFreeAspect
      ? { width: Math.max(1, Math.round(bounds.width * scale)), height: Math.max(1, Math.round(bounds.height * scale)) }
      : initialResolution;
    const key = `${size.width}x${size.height}`;
    if (key === canvasSize) return;
    const state = await preview.getState();
    if (exportPageActive || state.exportPreview) return;
    canvasSize = key;
    await preview.setCanvasSize(size);
  }
  const fileInput = document.createElement("input");
  fileInput.type = "file"; fileInput.hidden = true;
  workbench.root.append(fileInput);
  const reader = async (accept, multiple = false, directory = false, purpose = "asset", chartScoped = false) => {
    const fallback = () => {
      fileInput.value = ""; fileInput.accept = accept; fileInput.multiple = multiple;
      fileInput.toggleAttribute("webkitdirectory", directory);
      return new Promise(resolve => {
        fileInput.onchange = () => resolve([...fileInput.files]);
        fileInput.oncancel = () => resolve([]);
        fileInput.click();
      });
    };
    return !directory && fileService?.openFiles
      ? fileService.openFiles({ accept, multiple, purpose, projectId: chartScoped ? project?.id : undefined, fallback }) : fallback();
  };
  fileService = options.fileService ?? new BrowserFiles({ readDirectory: () => reader("", true, true), assets: preferenceAssets });
  function mediaSnapshot(snapshot) {
    const input = project?.input || {};
    if (coverFile !== input.cover) {
      if (coverSource) URL.revokeObjectURL(coverSource);
      coverFile = input.cover;
      coverSource = coverFile instanceof Blob ? URL.createObjectURL(coverFile) : undefined;
    }
    const pathOf = file => file?.webkitRelativePath || file?.name || "";
    const folderFiles = new Map(project?.files);
    if (snapshot.hasDocument) folderFiles.set(snapshot.filePath, resourceFile(new File([snapshot.sourceText], "maidata.txt", { type: "text/plain" }), snapshot.filePath));
    return { dirty: snapshot.dirty || Boolean(project?.mediaDirty), metadataDirty: snapshot.metadataDirty || Boolean(project?.mediaDirty), mediaDirty: Boolean(project?.mediaDirty), folderFiles,
      trackAvailable: Boolean(input.audio), videoAvailable: Boolean(input.video), metadataHasVideo: Boolean(input.video),
      metadataCoverSource: coverSource, metadataResolvedVideoPath: pathOf(input.video), trackPath: pathOf(input.audio), coverPath: pathOf(input.cover) };
  }
  async function importMedia(kind, file) {
    const owner = project, generation = workbench.documentSession.documentOpenGeneration;
    if (!owner || loadingDocument) return;
    await workbench.sourceEditor.pending; await editPending;
    if (owner !== project) return;
    const imageField = kind === "cover" && resolveChartResource(new Map(owner.files), owner.filePath, workbench.documentSession.metadataVideoPath);
    const replacedImageField = imageField && imageField === owner.input.cover;
    const staged = stageResource(new Map(owner.files), owner.filePath, kind, file, owner.input[kind]?.webkitRelativePath);
    await preview.setResources({ [kind]: staged.file });
    if (owner !== project || generation !== workbench.documentSession.documentOpenGeneration) return;
    const writes = new Map(owner.resourceChanges), savedFiles = new Map(owner.savedFiles);
    for (const [path, value] of staged.writes) {
      if (value === null && !savedFiles.has(path)) writes.delete(path);
      else writes.set(path, value);
    }
    owner.input = { ...owner.input, [kind]: staged.file || undefined };
    owner.files = [...staged.files]; owner.resourceChanges = [...writes]; owner.mediaDirty = writes.size > 0;
    if (kind === "video" || replacedImageField) {
      const value = kind === "video" ? staged.file?.name || "" : "";
      const result = await preview.documentCommand("document.metadataVideoPath", { value, documentOpenGeneration: generation });
      applyDocument(result.document);
    }
    const snapshot = await preview.getDocument();
    workbench.setDocument({ ...workbench.documentSession, ...snapshot, ...mediaSnapshot(snapshot) });
    applyPlaybackState(await preview.getState());
    await refreshTimeline(); await flushRecovery();
    workbench.status(staged.file ? `导入素材：${staged.file.name}` : "PV 素材移除");
    return staged;
  }
  function chooseProject(projects) {
    const select = h("select", { "aria-label": "谱面文件夹" }, projects.map((project, index) => h("option", { value: index }, project.label)));
    return new Promise(resolve => {
      openDialog(container, { title: "选择谱面文件夹", body: h("div", {}, h("p", {}, "所选目录包含多个谱面文件夹，请选择要打开的谱面。"), select), height: 260,
        actions: [{ label: "取消", value: "cancel" }, { label: "打开", value: "open", primary: true }],
        close: result => resolve(result === "open" ? projects[Number(select.value)] : null) });
    });
  }
  function mountPreview() {
    workbench.root.classList.add("preview-initializing");
    workbench.previewContainer.replaceChildren();
    preview = createPreview(workbench.previewContainer, {
      resolution: { width: 1080, height: 1080 }, layout: "fit", diagnostics: false,
      theme: viewState.activeThemeToken, ...options.preview, controls: false,
    });
    preview = createWorkbenchPreview(preview, { root: workbench.root, viewState, assets: preferenceAssets, resolution: initialResolution, preview: options.preview,
      command, introSettings, exportSettings: () => ({ ...workbench.documentSession.exportValues, ...introSettings() }), error: error => workbench.status(error.message),
      shortcut: (event, root) => shortcuts.input(event, root, id => id.startsWith("preview.")),
      releaseShortcuts: () => shortcuts.releaseHeld(),
      changed: detached => {
        workbench.root.classList.toggle("preview-is-detached", detached);
        workbench.previewTransport.setDetached(detached);
        let placeholder = workbench.previewContainer.querySelector(".preview-detached-placeholder");
        if (!placeholder) {
          placeholder = document.createElement("button"); placeholder.className = "preview-detached-placeholder";
          placeholder.textContent = "嵌回预览"; placeholder.addEventListener("click", () => { void command("preview.detach").catch(error=>workbench.status(error.message)); });
          workbench.previewContainer.append(placeholder);
        }
        placeholder.hidden = !detached;
      } });
    userFonts=new UserFonts(preview,preferenceAssets);
    userAppearance=new UserAppearance(preview,preferenceAssets);
    preview.on("progress", event => workbench.status(event.stage));
    preview.on("shortcutInput", event => shortcuts.remoteInput(event,preview.iframe));
    preview.on("introAuditionChanged",state=>workbench.setIntroAudition(state));
    preview.on("exportPreviewChanged", state => {
      workbench.previewTransport.update(state);
      workbench.documentSession.introAuditionPlaying = state.auditionPlaying;
      workbench.content.firstElementChild?.updatePreview?.(state);
    });
    preview.on("error", event => workbench.status(event.message));
    preview.on("touchPadAuthoring", event => {
      const doc = workbench.documentSession;
      if (loadingDocument || event.documentOpenGeneration !== doc.documentOpenGeneration
        || event.difficulty !== doc.activeDifficultyId || viewState.activeEditorKey !== `difficulty:${doc.activeDifficultyId}`) return;
      void command("edit.touchPadAuthoring", { ...event.action, documentOpenGeneration: event.documentOpenGeneration,
        difficulty: event.difficulty }).catch(error => workbench.status(error.message));
    });
    preview.on("timeupdate", state => {
      applyPlaybackState(state);
      workbench.timelineView.setPlayback(state);
      if (!state.playing && !workbench.timelineView.interacting && workbench.timelineView.scrollValue !== undefined)
        timelineOptions.horizontalScrollValue = workbench.timelineView.scrollValue;
      if (state.playing && state.currentTime !== followSecond) {
        followSecond = state.currentTime;
        void updateTimelineFollow(state.currentTime, { reveal: true, center: true }).catch(error => workbench.status(error.message));
      }
    });
    preview.on("seeked", ({ currentTime }) => {
      const moved = currentTime !== followSecond;
      followSecond = currentTime;
      if (!timelineNavigation && moved)
        void updateTimelineFollow(currentTime, { reveal: true }).catch(error => workbench.status(error.message));
    });
    preview.on("playbackChanged", playback => workbench.previewTransport.update({ playback }));
    return preview.ready.then(async () => {
      await updatePerformance();
      await preview.setPlayback({ rate: viewState.preferences.previewPlaybackRate ?? 1 });
      workbench.documentSession.userFonts=await userFonts.restore();
      Object.assign(workbench.documentSession,await userAppearance.list());
      await preview.setMediaSettings({ hidePv: Boolean(viewState.preferences.previewHidePv) });
      const audio = viewState.preferences.audioSettings
        ? await preview.audioCommand("audio.restoreSettings", { settings: viewState.preferences.audioSettings })
        : await preview.audioCommand("audio.getSettings");
      workbench.documentSession.audio = audio;
      const values = previewSettingsFromValues(viewState.preferences.previewValues || {});
      if (Object.keys(values).length) await showFontSamples(await userAppearance.apply(values));
      const state = await preview.getState();
      workbench.documentSession.previewSettings = state.settings;
      workbench.documentSession.previewValues = { ...viewState.preferences.previewValues, ...previewValuesFromSettings(state.settings) };
      return preview;
    }).finally(() => workbench.root.classList.remove("preview-initializing"));
  }
  function applyPlaybackState(state) {
    if (state.playing && !workbench.previewTransport.state.playing) {
      timelineOptions.playbackEntrySeconds = workbench.previewTransport.state.currentTime;
      void refreshTimeline().catch(error => workbench.status(error.message));
    }
    workbench.previewTransport.update(state);
    workbench.documentSession.positionSeconds = state.currentTime;
    if (exportPageActive) workbench.content.firstElementChild?.updatePreview?.(state);
    Object.assign(workbench.documentSession, { statistics: state.statistics, statisticsAvailable: state.statisticsAvailable });
    workbench.noteStatistics.update(state.statistics || [], { dataAvailable: state.statisticsAvailable,
      noteSkin: workbench.documentSession.previewSettings?.noteSkin });
    workbench.setLatency({ ...state, latency: state.latency || { onPage: latencyPage, subdivision: workbench.documentSession.subdivision ?? 4,
      sfxVolumePercent: workbench.documentSession.sfxVolumePercent ?? 60 } });
  }
  async function pausePlayback() {
    if (!workbench.previewTransport.loaded) return;
    playbackTarget = undefined; playbackPending = Promise.resolve();
    const state = await preview.pause();
    applyPlaybackState(state); workbench.timelineView.setPlayback(state);
    return state;
  }
  function updateLatencyPage() {
    const doc = workbench.documentSession;
    const onPage = Boolean(project && doc.hasDocument && !loadingDocument && viewState.activeEditorKey === "latency");
    if (onPage === latencyPage) return;
    latencyPage = onPage;
    if (onPage) resetTimelineFollow();
    latencyPending = preview.setLatency({ onPage, bpm: doc.bpm || 120, offsetSeconds: doc.offsetSeconds || 0 }).then(async state => {
      if (state.latency.onPage !== latencyPage) return;
      applyPlaybackState(state); await refreshTimeline();
    });
    void latencyPending.catch(error => workbench.status(error.message));
  }
  function updateAuthoringContext() {
    const doc = workbench.documentSession;
    const enabled = Boolean(!loadingDocument && doc.hasDocument && doc.activeDifficultyId > 0
      && viewState.activeEditorKey === `difficulty:${doc.activeDifficultyId}`);
    if (enabled === authoringContext) return;
    authoringContext = enabled;
    void preview.setSettings({ touchPadAuthoringContext: enabled }).then(settings => {
      workbench.documentSession.previewSettings = settings;
    }).catch(error => { workbench.status(error.message); });
  }
  function scheduleAnalysis() {
    clearTimeout(analysisTimer);
    const sequence = ++analysisSequence;
    const doc = workbench.documentSession;
    workbench.setAnalysis({ pending: doc.hasDocument && doc.activeDifficultyId > 0,
      validationRows: [], muriRows: [], syntaxErrorCount: 0, syntaxWarningCount: 0 });
    if (!doc.hasDocument || !doc.activeDifficultyId) return;
    analysisTimer = setTimeout(async () => {
      try {
        const result = await preview.getAnalysis(viewState.preferences.languageToken || "zh");
        const current = workbench.documentSession;
        if (sequence !== analysisSequence || result.documentOpenGeneration !== current.documentOpenGeneration
          || result.revision !== current.revision || result.difficultyId !== current.activeDifficultyId) return;
        workbench.setAnalysis(result);
      } catch (error) { workbench.status(error.message); }
    }, 180);
  }
  async function open(input, filePath = "maidata.txt", folderFiles = new Map(), savedProject = null) {
    await mediaPending;
    await workbench.sourceEditor.pending; await editPending;
    await flushRecovery();
    const sequence = ++loadSequence;
    loadingDocument = true;
    resetTimelineFollow();
    updateAuthoringContext();
    workbench.sourceEditor.input.readOnly = true;
    workbench.status("读取谱面");
    let info, previewError;
    try { info = await preview.load({ ...input, video: folderFiles.size ? undefined : input.video, filePath }); }
    catch (error) { previewError = error.message; }
    if (sequence !== loadSequence) return info;
    let snapshot;
    try { snapshot = await preview.getDocument(); }
    catch (error) {
      if (sequence === loadSequence) { loadingDocument = false; workbench.sourceEditor.input.readOnly = false; }
      throw error;
    }
    if (sequence !== loadSequence) return info;
    if (savedProject?.unifiedDesignerEnabled) snapshot = (await preview.documentCommand("document.restorePreferences", { unifiedDesignerEnabled: true })).document;
    if (folderFiles.size && snapshot.hasDocument) {
      const resolved = resolveChartMedia(folderFiles, filePath, snapshot.metadataVideoPath);
      input = { ...input, ...resolved };
      try { await preview.setResources({ video: input.video || null, ...("cover" in resolved ? { cover: resolved.cover } : {}) }); }
      catch (error) { previewError = error.message; }
      if (sequence !== loadSequence) return info;
    }
    const nextProject = savedProject || { id: randomUuid(), filePath, savedSourceText: snapshot.sourceText,
      input: { audio: input.audio, cover: input.cover, video: input.video }, files: [...folderFiles].filter(([path]) => path !== filePath) };
    nextProject.savedSourceText = snapshot.sourceText;
    nextProject.diskSourceText ??= typeof input.maidata === "string" ? input.maidata
      : input.maidata instanceof Blob ? decodeMaidata(await input.maidata.arrayBuffer()) : snapshot.sourceText;
    nextProject.input = { ...nextProject.input, audio: input.audio, cover: input.cover, video: input.video };
    nextProject.resourceRoot ??= filePath.includes("/") ? filePath.split("/")[0] : "";
    nextProject.savedInput ??= { ...nextProject.input }; nextProject.savedFiles ??= [...nextProject.files];
    nextProject.resourceChanges ??= [];
    const storedAudio = savedProject?.audioSettings ?? viewState.preferences.audioSoftwareDefault ?? viewState.preferences.audioSettings;
    const sharedCover = (await preferenceAssets.get("cover-preferences")) || {};
    const cover = nextProject.coverExport || sharedCover;
    if (storedAudio) await preview.audioCommand("audio.restoreSettings", { settings: storedAudio });
    const playback = await preview.getState();
    if (sequence !== loadSequence) return info;
    const activeEditorKey = snapshot.activeDifficultyId ? `difficulty:${snapshot.activeDifficultyId}` : "metadata";
    const session = { ...info, ...snapshot, previewError, folderFiles,
      ...Object.fromEntries(["userFonts", "userSkins", "userOutlines", "shortcutRows", "recentDocuments"].map(key => [key, workbench.documentSession[key]])),
      introSoundFileName: introSound?.name,
      exportValues: { ...viewState.preferences.exportValues, introPvStartSeconds: nextProject.introPvStartSeconds ?? 0 },
      coverValues: { ...cover.coverValues }, coverLayers: cover.coverLayers,
      coverFiles: cover.coverFiles || [], coverDirty: false,
      audio: playback.audio,
      previewSettings: playback.settings, previewValues: { ...viewState.preferences.previewValues, ...previewValuesFromSettings(playback.settings) } };
    const restoringProject = savedProject?.sourceText != null;
    let recoveryError;
    if (snapshot.hasDocument && !restoringProject) {
      // Commit the recent entry before the editor becomes visible; closing the tab can interrupt later writes.
      try {
        await projectStore.put(recordProject(snapshot, { owner: nextProject, chartText: snapshot.chartText, session, activeEditorKey }));
      } catch (error) { recoveryError = error; }
    }
    if (sequence !== loadSequence) return info;
    project = nextProject; loadingDocument = false; workbench.sourceEditor.input.readOnly = false;
    exportOutput = {};
    viewState.setPreference("lastSessionProjectId", project.id);
    coverOutputHandle = null;
    workbench.setDocument({ ...session, ...mediaSnapshot(snapshot) });
    followSecond = playback.currentTime;
    scheduleAnalysis();
    viewState.openEditor(activeEditorKey);
    applyPlaybackState(playback);
    timelineOptions.horizontalScrollValue = 0; timelineOptions.cursorSeconds = 0; timelineOptions.playbackEntrySeconds = 0;
    await refreshTimeline();
    if (recoveryError || restoringProject) await flushRecovery(snapshot);
    await refreshRecent();
    workbench.status(previewError || `${snapshot.title || filePath} · ${info?.noteCount ?? 0} 个音符`);
    return info;
  }
  function applyDocument(snapshot) {
    workbench.setDocument({ ...workbench.documentSession, ...snapshot, dirty: snapshot.dirty || Boolean(project?.mediaDirty),
      metadataDirty: snapshot.metadataDirty || Boolean(project?.mediaDirty), difficultyId: snapshot.activeDifficultyId });
    scheduleRecovery(snapshot);
    scheduleAnalysis();
    updateAuthoringContext();
  }
  const save = async (all = false, saveAs = false) => {
    if (!workbench.documentSession.hasDocument) return;
    const savingProject = project;
    const section = all || saveAs ? 0 : viewState.activeEditorKey.startsWith("difficulty:") ? workbench.documentSession.activeDifficultyId : -1;
    const binding = savingProject.binding;
    const target = await fileService.saveTarget(binding, saveAs, { ...savingProject, all: all || saveAs });
    if (!target) return;
    const followsBinding = !saveAs && !target.copyResources && target.fileHandle && target.fileHandle === binding?.fileHandle;
    const operation = savePending.then(() => saveDocument(savingProject,
      followsBinding && savingProject.binding?.fileHandle ? savingProject.binding : target, section));
    savePending = operation.catch(() => {});
    return operation;
  };
  async function saveDocument(savingProject, target, section) {
    await mediaPending;
    await workbench.sourceEditor.pending;
    await editPending;
    if (savingProject !== project) return;
    const generation = workbench.documentSession.documentOpenGeneration;
    const saved = await preview.getDocumentSaveText(section);
    const resources = { ...savingProject, files: [...savingProject.files], input: { ...savingProject.input }, resourceChanges: [...savingProject.resourceChanges] };
    // A pending import can finish after the file picker chose a text-only target.
    if (section === 0 && resources.files.length && target.fileHandle && !target.directoryHandle)
      target = { filePath: savingProject.filePath, download: true };
    const mapping = path => target.copyResources ? relocatePath(path, resources.resourceRoot, target.resourceRoot) : path;
    const entries = target.copyResources ? resources.files.map(([path, file]) => [mapping(path), file]) : resources.resourceChanges;
    let rebindMedia = {};
    if (section === 0 && target.download && resources.files.length) await fileService.downloadProject(resources, saved.sourceText);
    else {
      if (section === 0 && target.directoryHandle) await fileService.writeResources(target, entries);
      await fileService.write(target, saved.sourceText);
      if (section === 0 && target.directoryHandle) await fileService.removeResources(target, entries);
    }
    if (section === 0) {
      const pending = new Map(savingProject.resourceChanges);
      for (const [path, file] of resources.resourceChanges) if (pending.get(path) === file) pending.delete(path);
      const persisted = target.directoryHandle ? await fileService.readResources(target, resources.files.map(([path]) => mapping(path))) : null;
      const captured = new Map(resources.files), currentInput = savingProject.input;
      const mapFiles = (files, savedPoint = false) => files.map(([path, file]) => [mapping(path),
        persisted && file && (savedPoint || captured.get(path) === file) ? persisted.get(mapping(path))
          : file && target.copyResources ? resourceFile(file, mapping(path)) : file]);
      const mapInput = (input, files) => Object.fromEntries(Object.entries(input).map(([kind, file]) =>
        [kind, file?.webkitRelativePath ? new Map(files).get(mapping(file.webkitRelativePath)) : file]));
      savingProject.savedFiles = mapFiles(resources.files, true);
      savingProject.savedInput = mapInput(resources.input, savingProject.savedFiles);
      savingProject.files = mapFiles(savingProject.files);
      savingProject.input = mapInput(savingProject.input, savingProject.files);
      if (target.copyResources) {
        savingProject.resourceChanges = mapFiles([...pending]);
        savingProject.resourceRoot = target.resourceRoot;
      } else savingProject.resourceChanges = [...pending];
      savingProject.mediaDirty = savingProject.resourceChanges.length > 0;
      if (persisted) for (const kind of ["audio", "cover", "video"]) {
        const selected = currentInput[kind];
        if (selected && selected === resources.input[kind] && (target.copyResources
          || resources.resourceChanges.some(([path, file]) => file && path === selected.webkitRelativePath))) rebindMedia[kind] = savingProject.input[kind];
      }
    }
    const { copyResources, ...binding } = target;
    savingProject.binding = binding; savingProject.filePath = target.filePath; savingProject.savedSourceText = saved.sourceText;
    savingProject.diskSourceText = saved.sourceText;
    if (savingProject !== project || loadingDocument || generation !== workbench.documentSession.documentOpenGeneration) {
      const previous = await projectStore.get(savingProject.id);
      if (previous) await projectStore.put({ ...previous, binding, savedSourceText: saved.sourceText, diskSourceText: saved.sourceText, filePath: target.filePath,
        input: savingProject.input, files: savingProject.files, savedInput: savingProject.savedInput, savedFiles: savingProject.savedFiles,
        inputPaths: inputPaths(savingProject.input), savedInputPaths: inputPaths(savingProject.savedInput),
        resourceChanges: savingProject.resourceChanges, resourceRoot: savingProject.resourceRoot, mediaDirty: savingProject.mediaDirty,
        dirty: previous.sourceText !== saved.sourceText || savingProject.mediaDirty });
      return;
    }
    if (Object.keys(rebindMedia).length) await preview.setResources(rebindMedia);
    await workbench.sourceEditor.pending; await editPending;
    const result = await preview.documentCommand("document.markSectionSaved", { section, sourceText: saved.sourceText,
      filePath: target.filePath, documentOpenGeneration: generation });
    applyDocument(result.document);
    workbench.setDocument({ ...workbench.documentSession, ...mediaSnapshot(result.document) });
    await flushRecovery(result.document);
    await refreshRecent();
    workbench.status(target.download ? "谱面文件已生成" : "谱面文件已保存");
  }
  async function confirmDocumentChange() {
    await mediaPending;
    await workbench.sourceEditor.pending; await editPending;
    if (!workbench.documentSession.dirty) return true;
    const changingProject = project;
    const choice = await new Promise(resolve => openDialog(container, {
      title: "保存谱面修改", height: 260, body: h("p", {}, `${workbench.documentSession.title || "谱面"}包含编辑内容，请选择保存方式。`),
      actions: [{ label: "取消", value: "cancel" }, { label: "放弃修改", value: "discard" }, { label: "保存全部", value: "save", primary: true }], close: resolve,
    }));
    if (changingProject !== project) return false;
    if (choice === "save") { await save(true); return !workbench.documentSession.dirty; }
    if (choice === "discard") {
      if (project.mediaDirty || ["audio", "cover", "video"].some(kind => project.input[kind] !== project.savedInput[kind])) {
        await preview.setResources(Object.fromEntries(["audio", "cover", "video"].map(kind => [kind, project.savedInput[kind] || null])));
        project.input = { ...project.savedInput }; project.files = [...project.savedFiles]; project.resourceChanges = []; project.mediaDirty = false;
      }
      const result = await preview.documentCommand("document.replaceSource", { sourceText: project.savedSourceText,
        documentOpenGeneration: workbench.documentSession.documentOpenGeneration });
      applyDocument(result.document);
      workbench.setDocument({ ...workbench.documentSession, ...mediaSnapshot(result.document) });
      await flushRecovery(); return true;
    }
    return false;
  }
  async function command(id, args = {}) {
    if (id === "preferences.performance") {
      const operation = performanceCommands.then(async () => {
        await updatePerformance({ ...performanceValues(), ...args });
        viewState.setPreferences(args);
      });
      performanceCommands = operation.catch(() => {}); return operation;
    }
    if(id==="preview.detach")return preview.windowRouter.toggle();
    if (id === "export.packAsZip") {
      if (!workbench.documentSession.hasDocument || zipExportActive) return;
      zipExportActive = true;
      let dialog;
      const controller = new AbortController();
      const t = key => translate(key, viewState.preferences.languageToken || "zh");
      try {
        const owner = project;
        const target = await fileService.chartZipTarget(workbench.documentSession.metadataTitle, owner.binding);
        if (!target) return;
        await mediaPending; await workbench.sourceEditor.pending; await editPending;
        if (owner !== project) return;
        const generation = workbench.documentSession.documentOpenGeneration;
        const saved = await preview.getDocumentSaveText(0);
        if (owner !== project || generation !== workbench.documentSession.documentOpenGeneration) return;
        const progress = h("progress", { max: 1, value: 0, "aria-label": t("export.export_as_zip") });
        const message = h("p", {}, t("export.preparing_package"));
        dialog = openDialog(container, { title: t("export.export_as_zip"), height: 250,
          body: h("div", {}, progress, message), actions: [{ label: t("action.cancel"), value: "cancel" }],
          close: () => controller.abort() });
        const files = await chartZipFiles(owner, saved.sourceText, workbench.documentSession.metadataVideoPath, controller.signal);
        progress.max = files.size;
        const archive = await projectArchive(files, { signal: controller.signal, onProgress: async (current, total, name) => {
          progress.value = current - 1;
          message.textContent = formatMessage(t("export.packaging_1_2_3"), current, total, name);
          await new Promise(resolve => setTimeout(resolve, 0));
        } });
        await fileService.write(target, archive);
        workbench.status(`${target.filePath} · ${files.size} 个文件`);
      } catch (error) {
        if (error.name === "AbortError") workbench.status(t("export.packaging_canceled"));
        else throw error;
      } finally {
        dialog?.close(); zipExportActive = false;
      }
      return;
    }
    if(id==="export.settings") {
      await navigationPending;
      Object.assign(workbench.documentSession.exportValues||={},args);
      if ("outputPath" in args || "outputMode" in args) exportOutput = {};
      if ("introFontDisplayPath" in args || "introFontBodyPath" in args) await showFontSamples();
      if ("outputMode" in args) {
        const values = workbench.documentSession.exportValues;
        const capabilities = await preview.getExportCapabilities(values);
        values.outputPath = videoFileName(values.outputPath, capabilities.extension);
        refreshExport();
      }
      saveExportPreferences();
      if (exportPageActive && Object.keys(args).length === 1 && "introAuditionLoop" in args) return preview.setExportPreview(args);
      const state = await syncExportPreview();
      if ("selectedDifficultyId" in args) refreshExport();
      if ("introPvStartSeconds" in args) { scheduleRecovery(workbench.documentSession); if (state?.minimum < 0) await preview.seek(state.minimum); }
      return state;
    }
    if(id==="export.toggleIntroAudition")return runIntro(async()=>{
      if(viewState.activeEditorKey!=="export")return preview.setIntroAudition({enabled:false});
      const state=await preview.getState(),values=introSettings();
      const result=await preview.setIntroAudition({...values,playing:!(state.exportPreview?.auditionPlaying ?? state.introAudition?.playing)});
      if(viewState.activeEditorKey!=="export")await preview.setIntroAudition({enabled:false});
      return result;
    });
    if (id === "export.introScrubbing") return preview.setExportPreview({ cardDimmed: args.active });
    if(id==="export.setExportRangeSeconds") {
      await navigationPending;
      const values=workbench.documentSession.exportValues||={};values.exportStartSeconds=args.start;values.exportEndSeconds=args.end;
      await syncExportPreview();
      await pausePlayback();
      return preview.seek(args.second ?? args.start);
    }
    if(id==="export.browseOutputPath")return chooseExportFile(workbench.documentSession.exportValues||={});
    if(id==="export.browseIntroSound" || id==="export.resetIntroSound") {
      if(id==="export.browseIntroSound") {
        const [file]=await reader(".wav,.mp3,.ogg,.flac,.m4a",false,false,"intro_sound");if(!file)return;
        introSound=file;await preferenceAssets.put({id:"intro-sound",kind:"audio",file});
      } else {introSound=null;await preferenceAssets.delete("intro-sound");}
      workbench.documentSession.introSoundFileName=introSound?.name;
      await syncExportPreview();refreshExport();return;
    }
    if(id==="export.browseIntroBackground") {
      const files=await reader(".png,.jpg,.jpeg,.webp,.bmp");if(!files.length)return;
      const image=await createImageBitmap(files[0]);image.close();introBackground=files[0];
      (workbench.documentSession.exportValues||={}).introCustomBackgroundPath=files[0].name;
      await preferenceAssets.put({ id: "export-intro-background", kind: "export", file: introBackground });
      saveExportPreferences(); await syncExportPreview(); refreshExport(); return;
    }
    if(id==="export.importIntroFonts") {
      const files=await reader(".ttf,.otf",true,false,"intro_font");for(const file of files)await userFonts.import(file);
      workbench.documentSession.userFonts=userFonts.list();refreshExport();return;
    }
    if(id==="export.resetIntroFonts") {
      Object.assign(workbench.documentSession.exportValues||={},{introFontDisplayPath:"",introFontBodyPath:""});
      await showFontSamples();
      saveExportPreferences(); await syncExportPreview(); refreshExport(); return;
    }
    if(id==="job.cancel")return exportJobs.cancel();
    if(id==="export.video") {
      if(exportRequestActive)throw new Error("视频导出任务运行中");
      exportRequestActive=true;
      try {
        if(!project)throw new Error("请打开谱面工程");
        const owner = project, output = exportOutput;
        const isCurrent = () => project === owner && !loadingDocument && output === exportOutput;
        if (!isCurrent()) return;
        const values={...(workbench.documentSession.exportValues||{})};
        const fileHandle = output.fileHandle ?? await chooseExportFile(values, output);
        if (fileHandle === undefined) return;
        await editPending;
        await introPending;
        if (!isCurrent()) return;
        await preview.setIntroAudition({enabled:false});
        const [document,state,audio]=await Promise.all([preview.getDocument(),preview.getState(),preview.audioCommand("audio.getSettings")]);
        if (!isCurrent()) return;
        const request={chart:{...owner.input,maidata:document.sourceText,filePath:document.filePath},
          difficulty:values.selectedDifficultyId??document.activeDifficultyId,fileName:values.outputPath,fileHandle};
        return await exportJobs.start(request,{...values,introSound:introSound || null,introBackground:values.introBackgroundModeIndex===1?introBackground:undefined,
          showChartInfoHud:values.showChartInfoHud??false,showObjectStatsHud:values.showObjectStatsHud??false,clockCountEnabled:values.clockCountEnabled??true},
          {settings:state.settings,audio:audio.settings,performance:state.performance,hidePv:Boolean(viewState.preferences.previewHidePv)});
      } finally {exportRequestActive=false;}
    }
    if (id === "background.choose") {
      const files=await reader(".png,.jpg,.jpeg,.webp,.bmp");
      if(files.length)await background.replace(files[0]);
      return;
    }
    if (id === "background.clear") return background.clear();
    if (id === "preferences.background") return background.update(args);
    if (id === "skin.import") {
      const folder=await fileService.openFolder({id:"miacode-skin",mode:"read"});
      if(!folder?.files.length)return;
      const result=await userAppearance.importSkin(folder.files);
      Object.assign(workbench.documentSession,await userAppearance.list());
      await command("preview.values",{skinDirectoryName:result.skinDirectoryName});
      return result;
    }
    if (id === "preview.importJudgeLine") {
      const files=await reader(".png");if(!files.length)return;
      const result=await userAppearance.importJudgeLine(files[0]);
      Object.assign(workbench.documentSession,await userAppearance.list());
      await command("preview.values",{customOutlineFileName:result.customOutlineFileName});
      return result;
    }
    if (id === "preview.importHudFont") {
      const area=HUD_AREAS[viewState.preferences.previewValues?.hudFontAreaIndex ?? 0];
      const files=await reader(".ttf,.otf",false,false,"hud_font");if(!files.length)return;
      const font=await userFonts.import(files[0]);
      workbench.documentSession.userFonts=userFonts.list();
      await command("preview.values",{hudFontPaths:{[area]:font.path}});
      workbench.status(`导入字体：${font.family}`);return font;
    }
    if (id === "preview.resetHudFont") return command("preview.values",{hudFontPath:""});
    if (id === "shortcut.capture") {
      shortcuts.releaseHeld(); shortcuts.captureHasKey = false;
      let recorded = null, sequence = 0;
      const value = h("output", { className: "shortcut-recording" }, "按下组合键或滚动鼠标滚轮");
      const dialog = openDialog(container, { title: "录制快捷键", height: 260, body: value,
        actions: [{ label: "取消", value: "cancel" }, { label: "清除", value: "clear" }, { label: "保存", value: "save", primary: true }],
        close: result => {
          shortcuts.capture = null; ++sequence;
          if (result === "clear" || result === "save" && recorded !== null)
            void shortcuts.set(args.id, result === "clear" ? "" : recorded).then(() => viewState.setPreference("shortcuts", shortcuts.overrides)).catch(error => workbench.status(error.message));
        } });
      const saveButton = dialog.querySelector(".primary"); saveButton.disabled = true;
      shortcuts.capture = text => {
        if (text === null) { dialog.close("cancel"); return; }
        const request = ++sequence;
        saveButton.disabled = true; recorded = null;
        void preview.normalizeShortcuts({ [args.id]: text }).then(bindings => {
          if (request !== sequence || !dialog.open) return;
          if (args.id === "preview.pause_display_hold" && bindings[args.id].wheelDirection) { value.textContent = "按住显示需要键盘组合键"; return; }
          recorded = bindings[args.id].canonicalText; value.textContent = bindings[args.id].displayText;
          saveButton.disabled = false;
        }).catch(error => { if (request === sequence) value.textContent = error.message; });
      };
      return;
    }
    if (id === "shortcut.reset" || id === "shortcut.resetAll") {
      if (id === "shortcut.reset") await shortcuts.reset(args.id);
      else await shortcuts.configure();
      viewState.setPreference("shortcuts", shortcuts.overrides); return;
    }
    if (id === "editor.font_decrease" || id === "editor.font_increase")
      return viewState.setPreference("editorFontSize", Math.max(8, Math.min(28, viewState.preferences.editorFontSize + (id === "editor.font_increase" ? 1 : -1))));
    if (id === "preview.stop_or_play") return command("preview.stop");
    if (id === "preview.play_pause_global") return command("preview.toggle");
    if (id === "preview.pause_display_hold") {
      if (args.active && (await preview.getState()).playing) return;
      return preview.setSettings({ pauseDisplayAltHoldActive: args.active });
    }
    if (id === "preview.speed_down" || id === "preview.speed_up") {
      const rate = workbench.previewTransport.state.rate;
      const next = id === "preview.speed_up" ? PLAYBACK_RATES.find(value => value > rate) ?? 2 : PLAYBACK_RATES.findLast(value => value < rate) ?? .25;
      return preview.setPlayback({ rate: next });
    }
    if (id === "timeline.zoom_in" || id === "timeline.zoom_out") return command("timeline.zoom", { delta: id === "timeline.zoom_in" ? -120 : 120 });
    if (id.startsWith("latency.")) {
      await latencyPending;
      const doc = workbench.documentSession;
      if (id === "latency.toggleAudition") { const state = await preview.getState(); return state.playing ? preview.pause() : preview.play(); }
      if (id === "latency.subdivision" || id === "latency.sfxVolumePercent") {
        const key = id.slice(8);
        const state = await preview.setLatency({ [key]: args.value }); workbench.setLatency(state); return state;
      }
      let field, value = args.value, result;
      if (id === "latency.detectBpm" || id === "latency.detectOffset") {
        const generation = doc.documentOpenGeneration;
        const bpm = id === "latency.detectBpm";
        result = bpm ? await preview.detectLatency("bpm") : await preview.detectLatency("offset", { bpm: doc.bpm, offsetSeconds: doc.offsetSeconds });
        if (generation !== workbench.documentSession.documentOpenGeneration) return;
        value = bpm ? result.bpm : result.offsetSeconds;
        field = bpm ? "document.wholeBpm" : "document.metadataFirst";
        doc[bpm ? "bpmDetectResult" : "offsetDetectResult"] = `${bpm ? "检测 BPM" : "检测偏移"}：${value.toFixed(3)}${bpm ? "" : " s"}`;
      } else field = { "latency.bpm": "document.wholeBpm", "latency.offsetSeconds": "document.metadataFirst", "latency.clockCount": "document.metadataClockCount" }[id];
      if (!field || !Number.isFinite(value) || field !== "document.metadataFirst" && value <= 0) throw new Error("请输入有效的 BPM、拍数或偏移");
      const change = await preview.documentCommand(field, { value: field === "document.metadataClockCount" ? String(Math.max(1, Math.round(value))) : value.toFixed(3),
        documentOpenGeneration: doc.documentOpenGeneration });
      applyDocument(change.document); await refreshTimeline(); return result || change;
    }
    if (id === "media.audioInfo") {
      if (!project || loadingDocument) { workbench.status("请选择谱面文件夹"); return; }
      const owner = project, generation = workbench.documentSession.documentOpenGeneration;
      const selection = reader(".mp3,.wav,.flac,.ogg,.m4a",false,false,"metadata_audio",true);
      const operation = Promise.all([mediaPending, selection]).then(async ([, files]) => {
        if (!files.length || owner !== project) return;
        await workbench.sourceEditor.pending; await editPending;
        const info = await preview.readAudioInfo(files[0]);
        if (owner !== project || generation !== workbench.documentSession.documentOpenGeneration) return;
        if (!info.valid) { workbench.status("音频中未找到 ID3v2 标签"); return info; }
        for (const [field, value] of [["document.metadataTitle", info.title], ["document.metadataArtist", info.artist]]) {
          if (!value) continue;
          const result = await preview.documentCommand(field, { value, documentOpenGeneration: generation });
          if (owner !== project) return;
          applyDocument(result.document);
        }
        if (info.cover) {
          const accepted = !owner.input.cover || await new Promise(resolve => openDialog(container, {
            title: "从音频读取信息", height: 260, body: h("p", {}, "使用音频内嵌封面替换工程封面？"),
            actions: [{ label: "取消", value: "cancel" }, { label: "替换", value: "replace", primary: true }],
            close: value => resolve(value === "replace") }));
          if (owner !== project) return;
          if (accepted) {
            const data = Uint8Array.from(atob(info.cover.base64), character => character.charCodeAt(0));
            await importMedia("cover", new File([data], "bg.jpg", { type: info.cover.mimeType }));
          }
        }
        if (owner !== project) return;
        await flushRecovery();
        workbench.status(info.coverError || "音频标签读取完成");
        return info;
      });
      mediaPending = operation.catch(() => {});
      return operation;
    }
    if (["media.audio", "media.cover", "media.video", "media.removeVideo"].includes(id)) {
      if (!project) { workbench.status("请选择谱面文件夹"); return; }
      const owner = project;
      const kind = id === "media.removeVideo" ? "video" : id.slice(6);
      let selection;
      if (id === "media.removeVideo") {
        selection = new Promise(resolve => openDialog(container, { title: "移除 PV", height: 260,
          body: h("p", {}, "移除当前 PV，保存工程时保留原素材备份。"), actions: [{ label: "取消", value: "cancel" }, { label: "移除", value: "remove", primary: true }],
          close: value => resolve(value === "remove" ? { file: undefined } : null) }));
      } else {
        const accepted = { audio: ".mp3,.wav,.flac,.ogg,.m4a", cover: ".jpg,.jpeg,.png,.webp", video: ".mp4,.webm" }[kind];
        selection = reader(accepted,false,false,kind === "audio" ? "metadata_audio" : kind === "cover" ? "chart_image" : "chart_video",true).then(files => files.length ? { file: files[0] } : null);
      }
      const operation = Promise.all([mediaPending, selection]).then(([, selected]) =>
        selected && owner === project ? importMedia(kind, selected.file) : undefined);
      mediaPending = operation.catch(() => {});
      return operation;
    }
    if (id === "analysis.activateRow") {
      await workbench.sourceEditor.pending; await editPending;
      const doc = workbench.documentSession;
      if (args.documentOpenGeneration !== doc.documentOpenGeneration || args.revision !== doc.revision
        || args.difficultyId !== doc.activeDifficultyId) return;
      viewState.openEditor(`difficulty:${doc.activeDifficultyId}`);
      const lines = workbench.sourceEditor.input.value.split("\n");
      const position = lines.slice(0, args.line - 1).reduce((offset, line) => offset + line.length + 1, 0)
        + Math.min(Math.max(0, args.column - 1), lines[args.line - 1]?.length ?? 0);
      workbench.sourceEditor.jumpToPosition(position);
      if (args.second >= 0) await preview.seek(args.second);
      return;
    }
    if (["edit.findNext", "edit.findPrevious", "edit.replaceAndFind", "edit.replaceAll"].includes(id)) {
      await workbench.sourceEditor.pending; await editPending;
      const result = workbench.sourceEditor.search(id, args);
      await editPending;
      return result;
    }
    if (id === "edit.bookmark" || id === "edit.renameBookmarkPrompt") {
      const rename = id === "edit.renameBookmarkPrompt";
      const session = workbench.documentSession;
      const bookmark = session.charts.find(chart => chart.id === session.activeDifficultyId)?.bookmarks?.find(bookmark => bookmark.line === args.line);
      const title = h("input", { type: "text", "aria-label": "书签名称", value: bookmark?.title || "书签" });
      openDialog(container, { title: rename ? "重命名书签" : "添加书签", height: 220, body: h("label", {}, "书签名称", title),
        actions: [{ label: "取消", value: "cancel" }, { label: rename ? "重命名" : "添加", value: "add", primary: true }],
        close: result => {
          if (result === "add" && session.documentOpenGeneration === workbench.documentSession.documentOpenGeneration && session.activeDifficultyId === workbench.documentSession.activeDifficultyId)
            void command(rename ? "edit.renameBookmark" : "edit.createBookmark", { ...args, title: title.value }).catch(error => workbench.status(error.message));
        } });
      title.focus(); title.select();
      return;
    }
    if (id === "document.navigateToBookmark") {
      if (args.difficulty !== workbench.documentSession.activeDifficultyId) await command("document.selectDifficulty", args);
      viewState.openEditor(`difficulty:${args.difficulty}`);
      const lines = workbench.sourceEditor.input.value.split("\n");
      workbench.sourceEditor.jumpToPosition(lines.slice(0, args.line - 1).reduce((position, line) => position + line.length + 1, 0));
      return;
    }
    if (id === "editor.overwrite_mode") return viewState.setPreference("editorOverwriteMode", !viewState.preferences.editorOverwriteMode);
    if (id.startsWith("transform.") || ["edit.normalizeChart", "edit.acceptCompletion", "edit.selectCompletionIndex", "edit.dismissCompletion", "edit.triggerCompletion", "edit.touchPadAuthoring", "edit.createBookmark", "edit.renameBookmark", "edit.deleteBookmark"].includes(id)) {
      await workbench.sourceEditor.pending;
      await editPending;
      const source = workbench.sourceEditor;
      if (args.documentOpenGeneration != null && args.documentOpenGeneration !== workbench.documentSession.documentOpenGeneration
        || args.difficulty != null && args.difficulty !== workbench.documentSession.activeDifficultyId) return;
      const input = source.input;
      const text = input.value;
      const generation = workbench.documentSession.documentOpenGeneration;
      const difficulty = workbench.documentSession.activeDifficultyId;
      const linePosition = args.line ? text.split("\n").slice(0, args.line - 1).reduce((position, line) => position + line.length + 1, 0) : null;
      const result = await preview.editorCommand(id, { ...args, text,
        ...(id === "edit.normalizeChart" ? { sourceText: workbench.documentSession.sourceText, preferences: viewState.preferences } : {}),
        anchor: linePosition ?? (input.selectionDirection === "backward" ? input.selectionEnd : input.selectionStart),
        position: linePosition ?? (input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd) });
      if (input.value !== text || workbench.documentSession.documentOpenGeneration !== generation || workbench.documentSession.activeDifficultyId !== difficulty) return;
      if (result.consumed) source.applyTransaction(result.transaction);
      source.updateCompletion(result);
      await editPending;
      return result;
    }
    if (["cover.browseActiveLayerImage", "cover.browseBackgroundImage"].includes(id)) return (await reader(".png,.jpg,.jpeg,.webp,.bmp",false,false,id === "cover.browseBackgroundImage" ? "cover_background" : "cover_image",true))[0];
    if (["cover.importActiveLayerFont", "cover.importCardDisplayFont", "cover.importCardBodyFont"].includes(id)) {
      const [file] = await reader(".ttf,.otf",false,false,"cover_font"); if (!file) return;
      await userFonts.import(file); workbench.documentSession.userFonts = userFonts.list(); return file;
    }
    if (id === "cover.browseOutputFile") {
      if (!fileService.pickSaveFile) return workbench.documentSession.coverValues?.outputFile || "card.jpg";
      const name = coverFileName(workbench.documentSession.coverValues?.outputFile);
      return (await chooseCoverFile(name, project))?.name;
    }
    if (id === "cover.importLayout") {
      const [file] = await reader(".json",false,false,"cover_layout"); return file ? JSON.parse(await file.text()) : null;
    }
    if (id === "cover.saveLayout" || id === "cover.managePresets" || id === "cover.export") {
      const canvas = workbench.root.querySelector(".cover-page:not([hidden]) .cover-editor")?.coverRenderer;
      if (!canvas) throw new Error("请打开封面编辑器");
      if (id === "cover.managePresets") return openCoverPresets(container, preferenceAssets, () => canvas.layoutFile());
      if (id === "cover.saveLayout") {
        const composition = await canvas.layoutFile();
        return fileService.download(new Blob([JSON.stringify(composition, null, 2)], { type: "application/json" }), "MiaCode-cover.json");
      }
      if (coverExportActive) throw new Error("封面导出任务运行中");
      coverExportActive = true;
      try {
        const owner = project;
        const name = coverFileName(workbench.documentSession.coverValues?.outputFile);
        let handle = coverOutputHandle;
        if (fileService.pickSaveFile && handle?.name !== name) {
          handle = await chooseCoverFile(name, owner);
          if (handle === undefined) return;
        }
        const filename = handle?.name || name;
        const result = await canvas.exportImage({ type: /\.png$/i.test(filename) ? "image/png" : "image/jpeg" });
        if (project !== owner || loadingDocument) return;
        if (handle) await fileService.write({ fileHandle: handle }, result.blob);
        else await fileService.download(result.blob, filename);
        workbench.status(`封面导出完成：${filename}`); return { ...result, name: filename };
      } finally { coverExportActive = false; }
    }
    if (id === "cover.canvasChanged") {
      const doc = workbench.documentSession;
      doc.coverDirty = true; scheduleRecovery(doc);
      return preferenceAssets.put({ id: "cover-preferences", kind: "cover-preferences",
        ...coverPreferences(doc.coverValues, doc.coverLayers, doc.coverFiles) });
    }
    if (id === "cover.error") { workbench.status(args.message); return; }
    if (id === "audio.saveAsSoftwareDefault") {
      const audio = await preview.audioCommand("audio.getSettings");
      viewState.setPreference("audioSoftwareDefault", audio.settings);
      workbench.status("音频设置保存为本地默认值"); return audio;
    }
    if (id === "audio.restoreSoftwareDefault") {
      args = { settings: viewState.preferences.audioSoftwareDefault || {} };
      id = "audio.restoreSettings";
    }
    if (id.startsWith("audio.")) {
      const audio = await preview.audioCommand(id, args);
      workbench.setAudio(audio);
      viewState.setPreference("audioSettings", audio.settings);
      await flushRecovery();
      return audio;
    }
    if (id === "timeline.viewport") return refreshTimeline();
    if (id === "timeline.playbackViewport") {
      timelineOptions.horizontalScrollValue = args.horizontalScrollValue;
      return refreshTimeline();
    }
    if (id === "timeline.settings") {
      const scene = workbench.documentSession.timelineSceneState;
      const center = scene && timelineSecondAtX(scene, scene.viewportSize.width / 2, workbench.timelineView.scrollValue);
      Object.assign(timelineOptions, args);
      viewState.setPreference("timelineOptions", Object.fromEntries(["zoomScale", "waveformBrightness", "measureLineBrightness", "followPreviewEnabled", "followProgressEnabled"].map(key => [key, timelineOptions[key]])));
      if (scene && args.zoomScale !== undefined) {
        timelineOptions.horizontalScrollValue = timelineZoomedScroll(scene, center, timelineOptions.zoomScale);
      }
      if (Object.hasOwn(args, "followProgressEnabled")) workbench.timelineView.followProgressEnabled = args.followProgressEnabled;
      workbench.timelineControls.update(timelineOptions);
      if (args.followPreviewEnabled === false) resetTimelineFollow();
      else if (args.followPreviewEnabled) {
        const { currentTime, playing } = workbench.previewTransport.state;
        followSecond = currentTime;
        await updateTimelineFollow(currentTime, { reveal: true, center: playing });
      }
      return refreshTimeline();
    }
    if (id === "timeline.pause") return pausePlayback();
    if (id === "timeline.dragBegin") {
      const wasPlaying = workbench.previewTransport.state.playing;
      const paused = await pausePlayback();
      if (!paused) return;
      const scene = workbench.documentSession.timelineSceneState;
      if (wasPlaying && scene && timelineOptions.followProgressEnabled) {
        timelineOptions.horizontalScrollValue = timelineCenteredScroll(scene, paused.currentTime);
        workbench.timelineView.setScroll(timelineOptions.horizontalScrollValue);
      }
      if (scene && timelineOptions.followProgressEnabled) {
        const second = timelineSecondAtX(scene, scene.viewportSize.width / 2, workbench.timelineView.scrollValue);
        if (Math.abs(second - paused.currentTime) * scene.pixelsPerSecond > .5) await preview.seek(second);
      }
      return refreshTimeline();
    }
    if (id === "timeline.scroll" || id === "timeline.drag" || id === "timeline.dragEnd") {
      if (id === "timeline.scroll") await pausePlayback();
      const state = workbench.documentSession.timelineSceneState;
      timelineOptions.horizontalScrollValue = Math.max(0, Math.min(Math.max(0, (state?.contentWidth ?? 0) - (state?.viewportSize.width ?? 0)),
        (args.horizontalScrollValue ?? timelineOptions.horizontalScrollValue) + (args.delta ?? 0)));
      if (state && (timelineOptions.followProgressEnabled || id === "timeline.dragEnd")) {
        const second = timelineSecondAtX(state, state.viewportSize.width / 2, timelineOptions.horizontalScrollValue);
        await preview.seek(second);
      }
      return refreshTimeline();
    }
    if (id === "timeline.zoom") {
      const index = TIMELINE_ZOOM_PRESETS.findLastIndex(value => value <= timelineOptions.zoomScale);
      const next = Math.max(0, Math.min(TIMELINE_ZOOM_PRESETS.length - 1, index + (args.delta < 0 ? 1 : -1)));
      return command("timeline.settings", { zoomScale: TIMELINE_ZOOM_PRESETS[next] });
    }
    if (id === "timeline.navigateAtPoint") {
      const scene = workbench.documentSession.timelineSceneState;
      const second = args.second ?? timelineSecondAtX(scene, args.x, args.horizontalScrollValue);
      await pausePlayback();
      if (args.horizontalScrollValue !== undefined && args.horizontalScrollValue !== timelineOptions.horizontalScrollValue) {
        timelineOptions.horizontalScrollValue = args.horizontalScrollValue;
        await refreshTimeline();
      }
      const target = await preview.navigateTimeline({ ...args, y: 0 });
      ++followSequence;
      followRequest = undefined;
      ++timelineNavigation;
      try {
        const state = await preview.seek(second);
        followSecond = state.currentTime;
      } finally { --timelineNavigation; }
      if (!latencyPage) {
        viewState.openEditor(`difficulty:${workbench.documentSession.activeDifficultyId}`);
        if (target.resolved) workbench.sourceEditor.jumpToPosition(target.position);
      }
      timelineOptions.cursorSeconds = target.resolved ? target.second : 0;
      timelineOptions.horizontalScrollValue = timelineCenteredScroll(scene, workbench.previewTransport.state.currentTime);
      return refreshTimeline();
    }
    if (id === "preview.toggle") {
      playbackTarget = !(playbackTarget ?? workbench.previewTransport.state.playing);
      const operation = playbackTarget
        ? navigationPending.then(() => playbackPending === operation ? preview.play() : undefined)
        : preview.pause();
      playbackPending = operation;
      const settled = () => { if (playbackPending === operation) playbackTarget = undefined; };
      void operation.then(settled, settled);
      return operation;
    }
    if (id === "preview.stop") {
      await pausePlayback();
      if (exportPageActive) return preview.setExportPreview({ stop: true });
      if(workbench.documentSession.introAudition?.active)return;
      return preview.seek(0);
    }
    if (id === "preview.pause") return pausePlayback();
    if (id === "preview.seek") { await pausePlayback(); return preview.seek(args.second); }
    if (id === "preview.rate") {
      const result = await preview.setPlayback({ rate: args.rate });
      viewState.setPreference("previewPlaybackRate", args.rate);
      return result;
    }
    if (id === "preview.toggleFreeAspect") {
      viewState.setPreference("previewCanvasFreeAspect", !viewState.preferences.previewCanvasFreeAspect);
      return fitCanvas();
    }
    if (id === "preview.toggleHidePv") {
      const hidePv = !viewState.preferences.previewHidePv;
      await preview.setMediaSettings({ hidePv });
      viewState.setPreference("previewHidePv", hidePv);
      return;
    }
    if (id === "preview.rangeMode") {
      const values = workbench.documentSession.exportValues || {};
      const state = await preview.getState();
      return preview.setPlayback({ rangePlaybackEnabled: args.enabled, exportStartSeconds: values.exportStartSeconds ?? 0, exportEndSeconds: values.exportEndSeconds || state.duration });
    }
    if (id === "edit.find" || id.startsWith("page.") || id.startsWith("view.")) return workbench.command(id, args);
    if (id === "editor.close") {
      viewState.closeEditor(args.key);
      await navigationPending;
      const key = viewState.activeEditorKey;
      if (key.startsWith("difficulty:") && Number(key.slice(11)) !== workbench.documentSession.activeDifficultyId)
        await command("document.selectDifficulty", { difficulty: Number(key.slice(11)) });
      return;
    }
    if (id === "file.demo") { if (await confirmDocumentChange()) return open({ maidata: DEMO_CHART }); return; }
    if (id === "file.new") { if (await confirmDocumentChange()) return open({ maidata: "&title=新谱面\n&artist=\n&first=0\n&lv_5=\n&inote_5=(120){4}E\n" }); return; }
    if (id === "file.close") {
      if (!await confirmDocumentChange()) return;
      await flushRecovery();
      const result = await preview.documentCommand("document.close", { documentOpenGeneration: workbench.documentSession.documentOpenGeneration });
      project = null; viewState.setPreference("lastSessionProjectId", null); applyDocument(result.document);
      resetTimelineFollow();
      exportOutput = {};
      coverOutputHandle = null;
      viewState.openEditorTabs = ["welcome"]; viewState.editorHistory = []; viewState.openEditor("welcome");
      return;
    }
    if (id === "file.open" || id === "file.openFolder") {
      const folder = await fileService.openFolder();
      const files = folder?.files || [];
      if (!files.length) return;
      const { projects, preferred } = inspectChartFolder(files);
      const selected = preferred || await chooseProject(projects);
      if (!selected) return;
      if (!await confirmDocumentChange()) return;
      workbench.status(`载入文件夹：${selected.label} · ${files.length} 个文件`);
      const binding = { filePath: selected.path, fileHandle: folder.handles.get(selected.path), directoryHandle: folder.directoryHandle };
      const previous = await projectStore.findProject(binding);
      const savedProject = { id: previous && !previous.dirty && previous.recent !== false ? previous.id : randomUuid(), filePath: selected.path,
        binding,
        input: { audio: selected.chart.audio, cover: selected.chart.cover, video: selected.chart.video },
        files: [...selected.files].filter(([path]) => path !== selected.path) };
      await open(selected.chart, selected.path, selected.files, savedProject);
      return;
    }
    if (id === "file.save" || id === "file.saveAll" || id === "file.saveAs") return save(id === "file.saveAll", id === "file.saveAs");
    if (id === "file.flushRecovery") { await mediaPending; await workbench.sourceEditor.pending; await editPending; return flushRecovery(); }
    if (id === "file.openRecent" || id === "file.restore") {
      let record = args.id ? await projectStore.getSummary(args.id) : null;
      if (!record) {
        const records = (await projectStore.listSummaries()).filter(record => id === "file.openRecent" || record.dirty);
        if (!records.length) { workbench.status("自动保存列表为空"); return; }
        const select = h("select", { "aria-label": "自动保存项目" }, records.map(record => h("option", { value: record.id }, `${record.title || record.filePath} · ${new Date(record.updatedAt).toLocaleString()}`)));
        const selected = await new Promise(resolve => openDialog(container, { title: "恢复自动保存", height: 260, body: select,
          actions: [{ label: "取消", value: "cancel" }, { label: "恢复", value: "restore", primary: true }], close: value => resolve(value === "restore" ? select.value : null) }));
        if (!selected) return;
        record = records.find(record => record.id === selected);
      }
      if (!await confirmDocumentChange()) return;
      let saved = await projectStore.get(record.id);
      const diskBytes = saved ? await fileService.readProjectSource(saved) : null;
      if (!saved || !diskBytes && (saved.binding?.fileHandle || saved.binding?.directoryHandle)) {
        const choice = await new Promise(resolve => openDialog(container, {
          title: "谱面路径无法打开", height: 260,
          body: h("p", {}, `${record.filePath}。是否删除此最近记录？`),
          actions: [{ label: "取消", value: "cancel" }, { label: "删除记录", value: "remove" },
            ...(saved ? [{ label: "打开恢复副本", value: "recover", primary: true }] : [])], close: resolve,
        }));
        if (choice === "remove") await command("file.removeRecent", { id: record.id });
        if (choice !== "recover") return;
        saved = { ...saved, binding: undefined };
      }
      record = hydrateProjectResources(await fileService.restoreProjectResources(saved));
      let restoreEdits = record.dirty;
      if (diskBytes) {
        const diskSource = decodeMaidata(diskBytes);
        if (diskSource !== record.diskSourceText) {
          if (restoreEdits) {
            const choice = await new Promise(resolve => openDialog(container, {
              title: "谱面文件内容变动", height: 260,
              body: h("p", {}, "文件内容与自动保存记录的保存点存在差异，请选择打开的内容。"),
              actions: [{ label: "取消", value: "cancel" }, { label: "打开文件内容", value: "disk" },
                { label: "恢复编辑内容", value: "recover", primary: true }], close: resolve,
            }));
            if (choice === "cancel") return;
            restoreEdits = choice === "recover";
          }
          record.savedSourceText = diskSource;
          record.diskSourceText = diskSource;
          if (!restoreEdits) {
            record.sourceText = diskSource; record.dirty = false;
            record.input = { ...record.savedInput }; record.files = [...record.savedFiles]; record.resourceChanges = []; record.mediaDirty = false;
          }
        }
      }
      const files = new Map(record.files);
      const source = new File([record.savedSourceText], "maidata.txt", { type: "text/plain" });
      Object.defineProperty(source, "webkitRelativePath", { value: record.filePath });
      files.set(record.filePath, source);
      await open({ ...record.input, maidata: record.savedSourceText, difficulty: record.activeDifficultyId }, record.filePath, files, record);
      if (project !== record || loadingDocument) return;
      const generation = workbench.documentSession.documentOpenGeneration;
      const isCurrent = () => project === record && !loadingDocument && generation === workbench.documentSession.documentOpenGeneration;
      if (restoreEdits && record.sourceText !== record.savedSourceText) {
        const result = await preview.documentCommand("document.replaceSource", { sourceText: record.sourceText,
          documentOpenGeneration: generation });
        if (!isCurrent()) return;
        applyDocument(result.document);
      }
      if (restoreEdits && editorText(record.chartText) !== editorText(workbench.documentSession.chartText)) {
        const result = await preview.documentCommand("document.replaceActiveDifficultyChart", { value: record.chartText,
          difficulty: record.activeDifficultyId, documentOpenGeneration: generation });
        if (!isCurrent()) return;
        applyDocument(result.document);
      }
      if (record.editorState) {
        const restored = await preview.documentCommand("document.restorePreferences", { unifiedDesignerEnabled: Boolean(record.unifiedDesignerEnabled) });
        if (!isCurrent()) return;
        applyDocument(restored.document);
        viewState.openEditorTabs = [...record.editorState.openEditorTabs];
        if (args.fromWelcome) {
          if (!viewState.openEditorTabs.includes("welcome")) viewState.openEditorTabs.unshift("welcome");
          const difficulty = restored.document.activeDifficultyId;
          viewState.openEditor(difficulty ? `difficulty:${difficulty}` : "metadata");
        } else {
          viewState.openEditor(record.editorState.activeEditorKey);
        }
      }
      await flushRecovery();
      return;
    }
    if (id === "file.removeRecent") {
      await projectStore.removeRecent(args.id);
      if (project?.id === args.id) project.recent = false;
      await refreshRecent(); return;
    }
    if (id === "document.selectDifficulty") {
      await workbench.sourceEditor.pending;
      await editPending;
      await pausePlayback();
      if (args.difficulty !== workbench.documentSession.activeDifficultyId) await preview.selectDifficulty(args.difficulty);
      resetTimelineFollow();
      applyDocument(await preview.getDocument());
      viewState.openEditor(`difficulty:${args.difficulty}`);
      applyPlaybackState(await preview.getState());
      await refreshTimeline();
      return;
    }
    if (id.startsWith("document.") && id !== "document.designerSlots") {
      await editPending;
      const result = await preview.documentCommand(id, { ...args, documentOpenGeneration: workbench.documentSession.documentOpenGeneration });
      applyDocument(result.document);
      if (result.previewError) workbench.status(result.previewError);
      await refreshTimeline();
      return;
    }
    if (id === "preview.settings") {
      const settings = await userAppearance.apply(args);
      await showFontSamples(settings);
      workbench.documentSession.previewSettings = settings;
      viewState.setPreference("previewValues", { ...viewState.preferences.previewValues, ...previewValuesFromSettings(settings), hudFontPaths: settings.hudFontPaths });
      await refreshTimeline();
      if (MURI_SETTINGS.some(key => key in args)) scheduleAnalysis();
      return;
    }
    if (id === "preview.values") {
      const operation=previewValuesPending.then(async()=>{
        const values = { ...viewState.preferences.previewValues, ...args };
        const changes=previewSettingsFromValues(Object.fromEntries(Object.entries(args).filter(([key])=>key!=="hudFontPath")));
        if("hudFontPath" in args)changes.hudFontPaths={[HUD_AREAS[values.hudFontAreaIndex ?? 0]]:args.hudFontPath};
        const settings = Object.keys(changes).length ? await userAppearance.apply(changes) : (await preview.getState()).settings;
        await showFontSamples(settings, values);
        values.hudFontPaths=settings.hudFontPaths;
        values.hudFontPath=settings.hudFontPaths[HUD_AREAS[values.hudFontAreaIndex ?? 0]];
        workbench.documentSession.previewSettings = settings;
        workbench.documentSession.previewValues = { ...values, ...previewValuesFromSettings(settings) };
        viewState.setPreference("previewValues", {...values,...previewValuesFromSettings(settings)});
        if("hudFontPath" in args || "hudFontAreaIndex" in args || "hudFontPaths" in args || "skinDirectoryName" in args || "customOutlineFileName" in args) {
          workbench.pageKey=null;workbench.update();
        }
        await refreshTimeline(); if (MURI_SETTINGS.some(key => key in args)) scheduleAnalysis(); return settings;
      });
      previewValuesPending=operation.catch(()=>{});return operation;
    }
    if (id === "edit.selectAll") { workbench.sourceEditor.focus(); workbench.sourceEditor.input.select(); return; }
    if (id === "edit.copy") {
      const input = workbench.sourceEditor.input;
      return navigator.clipboard.writeText(input.value.slice(input.selectionStart, input.selectionEnd));
    }
    if (id === "edit.cut" || id === "edit.paste") {
      const source = workbench.sourceEditor;
      await source.pending; await editPending;
      const before = source.capture(), generation = source.generation, difficulty = source.bufferKey;
      const replacement = id === "edit.cut" ? "" : await navigator.clipboard.readText();
      if (id === "edit.cut") await navigator.clipboard.writeText(before.text.slice(before.selectionStart, before.selectionEnd));
      if (source.generation !== generation || source.bufferKey !== difficulty || source.input.value !== before.text) return;
      source.applyTransaction({ hasEdit: true, replacementStart: before.selectionStart, replacementEnd: before.selectionEnd, replacementText: replacement,
        anchor: before.selectionStart + replacement.length, position: before.selectionStart + replacement.length });
      await editPending; return;
    }
    if (id === "edit.undo" || id === "edit.redo") {
      const source = workbench.sourceEditor;
      await source.pending; await editPending;
      source[id.slice(5)]();
      await preview.editorCommand("edit.dismissCompletion", { text: source.input.value });
      await editPending; return;
    }
    workbench.status("此操作需要可编辑谱面事务");
  }
  workbench.sourceEditor.nativePolicy = (id, args) => preview.editorCommand(id, { ...args, settings: {
    halfWidthInputEnabled: (viewState.preferences.editorInputHandlingMode ?? 1) !== 2,
    autoCompletionEnabled: viewState.preferences.editorAutoCompletion ?? true,
    overwriteMode: Boolean(viewState.preferences.editorOverwriteMode),
    wholeBpm: workbench.documentSession.wholeBpm || "",
  } });
  workbench.sourceEditor.onError = error => workbench.status(error.message);
  const pauseForTextInteraction = () => {
    if (workbench.previewTransport.state.playing || playbackTarget === true) {
      navigationPending = pausePlayback();
      void navigationPending.catch(error => workbench.status(error.message));
    }
  };
  for (const type of ["pointerdown", "wheel"]) workbench.sourceEditor.viewport.addEventListener(type, pauseForTextInteraction, { passive: true, signal: abort.signal });
  workbench.sourceEditor.input.addEventListener("keydown", event => {
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(event.key)) pauseForTextInteraction();
  }, { signal: abort.signal });
  workbench.sourceEditor.overwriteEnabled = () => Boolean(viewState.preferences.editorOverwriteMode);
  workbench.sourceEditor.onSelection = () => {
    if (selectionFrame) return;
    selectionFrame = requestAnimationFrame(async () => {
      selectionFrame = 0;
      const input = workbench.sourceEditor.input;
      const text = input.value, start = input.selectionStart, end = input.selectionEnd;
      const enabled = viewState.preferences.editorSelectionBeatDisplay ?? true;
      if (selectionKey?.text === text && selectionKey.start === start && selectionKey.end === end && selectionKey.enabled === enabled) return;
      selectionKey = { text, start, end, enabled };
      const sequence = ++selectionSequence;
      if (!enabled || start === end) { workbench.selectionLabel.textContent = ""; workbench.selectionLabel.title = ""; return; }
      try {
        const summary = await preview.editorCommand("edit.selectionBeats", { text, anchor: start, position: end });
        if (sequence !== selectionSequence) return;
        const language = viewState.preferences.languageToken || "zh";
        const detail = summary.parts.map(part => `${part.count}/${part.denominator}`).join(" + ");
        const value = summary.parts.length > 1 ? `${summary.totalCommaCount} (${detail})` : detail;
        workbench.selectionLabel.textContent = summary.totalCommaCount ? formatMessage(translate("document.selection_beats", language), `${summary.exact ? "" : "~ "}${value}`) : "";
        workbench.selectionLabel.title = summary.exact ? detail : formatMessage(translate("document.selection_beats_inexact", language), detail);
      } catch (error) { workbench.status(error.message); }
    });
  };
  workbench.addEventListener("command", event => {
    event.detail.result = command(event.detail.id, event.detail.args);
    void event.detail.result.catch(error => workbench.status(error.message));
  }, { signal: abort.signal });
  function scheduleEditedPreview() {
    clearTimeout(editPreviewTimer);
    editPreviewTimer = setTimeout(() => {
      void preview.getState().then(state => { applyPlaybackState(state); return refreshTimeline(); })
        .catch(error => workbench.status(error.message));
    }, 120);
  }
  workbench.sourceEditor.input.addEventListener("beforeinput", () => {
    clearTimeout(editPreviewTimer);
    const pending = workbench.sourceEditor.pending;
    void pending.then(() => { if (pending === workbench.sourceEditor.pending) scheduleEditedPreview(); });
  }, { signal: abort.signal });
  workbench.addEventListener("sourcechange", event => {
    const sequence = ++editSequence;
    const generation = workbench.documentSession.documentOpenGeneration;
    editPending = preview.documentCommand("document.replaceActiveDifficultyChart", { value: event.detail,
      documentOpenGeneration: generation, difficulty: workbench.documentSession.activeDifficultyId, deferPreview: true }).then(result => {
      if (sequence !== editSequence || generation !== result.document.documentOpenGeneration) return;
      applyDocument(result.document);
      if (result.previewError) workbench.status(result.previewError);
      scheduleEditedPreview();
    });
    void editPending.catch(error => workbench.status(error.message));
    const title = `* ${workbench.documentSession.title || "未命名谱面"}`;
    if (workbench.titleLabel.textContent !== title) workbench.titleLabel.textContent = title;
  }, { signal: abort.signal });
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented) return;
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    const id = key === "o" ? "file.open" : key === "s" ? event.shiftKey ? "file.saveAll" : "file.save" : null;
    if (id) { event.preventDefault(); void command(id).catch(error => workbench.status(error.message)); }
  }, { signal: abort.signal });
  window.addEventListener("beforeunload", event => {
    if (workbench.documentSession.dirty) { event.preventDefault(); event.returnValue = ""; }
  }, { signal: abort.signal });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) void flushRecovery().catch(error => workbench.status(error.message));
  }, { signal: abort.signal });
  const ready = mountPreview().then(async () => {
    introSound=(await preferenceAssets.get("intro-sound"))?.file;
    workbench.documentSession.introSoundFileName=introSound?.name;
    introBackground = (await preferenceAssets.get("export-intro-background"))?.file;
    await background.update({});
    await background.restore();
    await shortcuts.configure(viewState.preferences.shortcuts);
    canvasResize.observe(workbench.previewContainer);
    await fitCanvas();
    await refreshTimeline();
    await refreshRecent();
    if (viewState.preferences.autoRestoreLastSessionFile && viewState.preferences.lastSessionProjectId && await projectStore.getSummary(viewState.preferences.lastSessionProjectId))
      await command("file.openRecent", { id: viewState.preferences.lastSessionProjectId });
    workbench.status("预览就绪"); return workbench;
  }).catch(error => { workbench.status(error.message); throw error; });
  viewState.addEventListener("change", () => {
    const switched = navigationKey !== viewState.activeEditorKey || navigationPanel !== viewState.bottomPanel || navigationView !== viewState.compactView;
    if (switched && project && !loadingDocument) void flushRecovery().catch(error => workbench.status(error.message));
    navigationKey = viewState.activeEditorKey; navigationPanel = viewState.bottomPanel; navigationView = viewState.compactView;
    const exporting = viewState.activeEditorKey === "export" && workbench.documentSession.hasDocument;
    if (exporting !== exportPageActive) {
      exportPageActive = exporting;
      navigationPending = navigationPending.then(() => updateExportPage(exporting)).catch(error => workbench.status(error.message));
    }
    const stopIntro = viewState.activeEditorKey!=="export"&&(workbench.documentSession.introAudition?.active||introQueued);
    if (stopIntro || switched && (workbench.previewTransport.state.playing || playbackTarget === true)) {
      navigationPending = navigationPending.then(async () => {
        await pausePlayback();
        if (stopIntro) { await runIntro(()=>preview.setIntroAudition({enabled:false})); await pausePlayback(); }
      }).catch(error => workbench.status(error.message));
    }
    preview?.windowRouter.updateAppearance();
    void updatePerformance().catch(error => workbench.status(error.message));
    void navigationPending.then(() => { updateLatencyPage(); updateAuthoringContext(); }).catch(error => workbench.status(error.message));
    const language = viewState.preferences.languageToken || "zh";
    if (language !== analysisLanguage) { analysisLanguage = language; scheduleAnalysis(); }
    if (theme === viewState.activeThemeToken) return;
    theme = viewState.activeThemeToken;
    void preview.setTheme(theme).catch(error => workbench.status(error.message));
    void refreshTimeline().catch(error => workbench.status(error.message));
  }, { signal: abort.signal });
  void ready.catch(() => {});
  return { workbench, viewState, ready, load: open, command,
    async getDocument() { await workbench.sourceEditor.pending; await editPending; return preview.getDocument(); },
    async getDocumentSaveText(section = 0) { await workbench.sourceEditor.pending; await editPending; return preview.getDocumentSaveText(section); },
    get preview() { return preview; },
    destroy() { clearTimeout(analysisTimer);clearTimeout(editPreviewTimer); ++analysisSequence; void flushRecovery().then(() => projectStore.close()).catch(error => workbench.status(error.message)); exportJobs.destroy();background.destroy();userFonts?.destroy();void preferenceAssets.close().catch(error=>workbench.status(error.message));abort.abort(); cancelAnimationFrame(selectionFrame); canvasResize.disconnect(); preview?.destroy(); if (coverSource) URL.revokeObjectURL(coverSource); workbench.destroy(); viewState.destroy(); },
  };
}

const root = document.getElementById("workbench");
if (root) {
  const editor = createWorkbench(root);
  root.editor = editor;
  window.addEventListener("pagehide", () => editor.destroy(), { once: true });
}
