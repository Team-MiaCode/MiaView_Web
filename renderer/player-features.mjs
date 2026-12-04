export const editorFeatures = {
  videoExport: () => import("./video-export.mjs"),
  coverPv: () => import("./cover-pv.mjs"),
  introAudition: () => import("./intro-audition.mjs"),
  exportPreview: () => import("./export-preview.mjs"),
  analysis: () => import("./analysis-client.mjs"),
};
