import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const [mainInput, featureInput, target] = process.argv.slice(2);
if (!mainInput || !featureInput || !target)
  throw new Error("Usage: node scripts/compose-pages.mjs MAIN FEATURE OUTPUT");
const main = resolve(mainInput), feature = resolve(featureInput), output = resolve(target);
const demoPath = "examples/sdk-preview";
const demo = resolve(feature, demoPath);
if (existsSync(output)) throw new Error(`Use an empty Pages output directory: ${output}`);
for (const directory of [main, feature]) {
  for (const file of ["index.html", "sdk/index.mjs", "renderer/index.html", "renderer/artifact-manifest.json"])
    if (!existsSync(resolve(directory, file))) throw new Error(`Pages input is missing ${file}: ${directory}`);
}
for (const file of ["index.html", "app.mjs", "page.css"])
  if (!existsSync(resolve(demo, file))) throw new Error(`SDK demo is missing ${file}: ${demo}`);
const previewIdentityPath = resolve(feature, "preview/renderer/build-identity.json");
const previewIdentity = existsSync(previewIdentityPath) ? JSON.parse(readFileSync(previewIdentityPath, "utf8")) : null;
const allowLegacy = process.env.ALLOW_LEGACY_FEATURE_PREVIEW === "1";
const validProfile = previewIdentity?.nativeBuildProfile === "preview-only"
  || (allowLegacy && previewIdentity?.nativeBuildProfile === undefined);
if (previewIdentity?.product !== "preview" || !validProfile)
  throw new Error("Feature Pages must include the lightweight preview-only runtime");
mkdirSync(output, { recursive: true });
const publishedBranches = new Set([resolve(main, "feature"), resolve(main, "standalone-preview")]);
cpSync(main, output, { recursive: true, filter: path => !publishedBranches.has(path) });
cpSync(feature, resolve(output, "feature"), { recursive: true });
const demoEntry = resolve(output, "standalone-preview", demoPath);
mkdirSync(demoEntry, { recursive: true });
const html = readFileSync(resolve(demo, "index.html"), "utf8");
writeFileSync(resolve(demoEntry, "index.html"), html.replace("<head>", `<head>\n  <base href="../../../feature/${demoPath}/">`));
writeFileSync(resolve(output, ".nojekyll"), "");
writeFileSync(resolve(output, "deployment.json"), JSON.stringify({
  main: { branch: "main", commit: process.env.MAIN_SHA, path: "/" },
  feature: { branch: "WebEditorDev", commit: process.env.FEATURE_SHA, path: "/feature/" },
  sdkPreview: {
    branch: "WebEditorDev",
    commit: process.env.FEATURE_SHA,
    runtimeCommit: process.env.FEATURE_SHA,
    path: `/feature/${demoPath}/`,
    legacyPath: `/standalone-preview/${demoPath}/`,
  },
}, null, 2) + "\n");
console.log(`Main, feature and SDK preview Pages prepared: ${output}`);
