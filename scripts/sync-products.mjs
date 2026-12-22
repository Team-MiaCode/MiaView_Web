import { cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sourcePin } from "./source-pin.mjs";
import { nativeInputsFingerprint, rendererVersion, runtimeResourceFiles } from "./build-identity.mjs";
import { writeRendererInventory } from "./update-artifacts.mjs";
import { bundlePreviewVideo, compressPreviewSounds, isEditorRuntimePath } from "./preview-product.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runtime = process.argv.includes("--runtime");
const allowEditorRuntime = process.argv.includes("--allow-editor-runtime");
const previewRuntimeOption = process.argv.find(arg => arg.startsWith("--preview-runtime="));
const previewRuntimeArg = previewRuntimeOption?.slice(18);
if (previewRuntimeOption !== undefined && !previewRuntimeArg?.trim())
  throw new Error("--preview-runtime requires a non-empty directory path");
const previewRuntime = previewRuntimeArg ? resolve(root, previewRuntimeArg) : null;
const outputOption = process.argv.find(arg => arg.startsWith("--output="));
const outputArg = outputOption?.slice(9);
if (outputOption !== undefined && !outputArg?.trim())
  throw new Error("--output requires a non-empty directory path");
const output = resolve(root, outputArg ?? "build-devtools/products");
if (existsSync(output)) throw new Error(`Use an empty product output directory: ${output}`);
if (runtime) {
  if (!previewRuntime && !allowEditorRuntime)
    throw new Error("Packaging preview with --runtime requires --preview-runtime=<dir> (or explicit --allow-editor-runtime)");
  const dirtyCheck = spawnSync("git", ["-C", "vendor/MiaCode", "status", "--porcelain", "--untracked-files=no"], {
    cwd: root, encoding: "utf8",
  });
  if (dirtyCheck.status !== 0)
    throw new Error(dirtyCheck.stderr || "Initialize vendor/MiaCode before syncing runtime products");
  if (dirtyCheck.stdout.trim() !== "")
    throw new Error("vendor/MiaCode has uncommitted tracked changes; commit or revert before syncing runtime products");
}
const generated = new Set(["miacode-preview.js", "miacode-preview.wasm", "miacode-analysis.js", "miacode-analysis.wasm", "qtloader.js", "theme.css", "build-identity.json", "artifact-manifest.json", "LICENSE", "LICENSE_SCOPE.md", "THIRD_PARTY_NOTICES.md", "sfx", ...runtimeResourceFiles]);
const rootOnly = new Set(["scripts/sync-products.mjs", "tests/editor-template-smoke.mjs", "tests/products-smoke.mjs", "tests/product-closure.mjs", "tests/product-builds.mjs"]);
const configuration = sourcePin(root);
const packageSource = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
for (const product of ["editor", "preview"]) {
  const destination = join(output, product);
  mkdirSync(destination, { recursive: true });
  const excluded = new Set(rootOnly);
  if (product === "preview") for (const path of ["sdk/editor.mjs", "sdk/editor.d.mts", "renderer/editor.html", "renderer/editor.mjs", "examples/editor.html", "examples/editor-demo.mjs", "tests/types-editor.ts"]) excluded.add(path);
  for (const name of ["sdk", "renderer", "services", "ui", "native", "scripts", "dev", "tests", "examples", "backend", "docs", ".assets"]) {
    cpSync(join(root, name), join(destination, name), { recursive: true, filter: path => {
      const relative = path.slice(root.length + 1).replaceAll("\\", "/");
      const local = relative.slice(name.length + 1);
      if (product === "preview" && runtime && isEditorRuntimePath(relative)) return false;
      if (excluded.has(relative) || relative.split("/").includes("__pycache__") || relative.endsWith(".pyc")) return false;
      if (name === "native" && ["build", "build-release", "build-dev-refactor-release"].includes(local.split("/")[0])) return false;
      if (name === "renderer" && !runtime && (generated.has(local.split("/")[0]) || /\.(br|gz)$/.test(local))) return false;
      return true;
    } });
  }
  const entries = ["index.html", "app.mjs", "page.css", "tsconfig.json"];
  if (product === "editor" || !runtime) entries.push("preview-window.html");
  for (const name of entries)
    copyFileSync(join(root, product === "preview" && ["index.html", "app.mjs", "page.css"].includes(name) ? "products/preview" : "", name), join(destination, name));
  copyFileSync(join(root, "examples/pages.html"), join(destination, "examples/index.html"));
  copyFileSync(join(root, "products", product, "README.md"), join(destination, "README.md"));
  const productPackage = { ...packageSource, name: `miacode-web-${product}`, description: product === "editor" ? "MiaCode Web Editor" : "MiaView Web Preview", scripts: { ...packageSource.scripts }, exports: { ...packageSource.exports } };
  for (const command of ["sync:products", "test:editor-template", "test:products", "check:products"]) delete productPackage.scripts[command];
  if (product === "editor") {
    productPackage.main = "./sdk/editor.mjs"; productPackage.types = "./sdk/editor.d.mts";
    productPackage.exports["./preview"] = packageSource.exports["."];
    productPackage.exports["."] = packageSource.exports["./editor"];
  } else {
    delete productPackage.exports["./editor"];
    const previewScripts = new Set(["build:pages", "dev", "test", "check", "check:repo", "check:source", "check:types", "build:native", "sync:artifacts", "sync:ui", "sync:fonts", "sync:labels", "source:init", "runtime:fetch", "sync:media",
      "test:browser", "test:firework", "test:ui", "test:video-geometry", "test:pv-sync", "test:preview-lifecycle", "test:preview-resources", "test:preview-benchmark", "test:preview-parity"]);
    productPackage.scripts = Object.fromEntries(Object.entries(productPackage.scripts).filter(([name]) => previewScripts.has(name)));
  }
  productPackage.files = ["index.html", "app.mjs", "page.css", "preview-window.html", "sdk", "renderer", "ui", "services", "backend", "README.md"];
  if (product === "preview" && runtime) productPackage.files = productPackage.files.filter(name => name !== "preview-window.html");
  writeFileSync(join(destination, "package.json"), JSON.stringify(productPackage, null, 2) + "\n");
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  lock.name = productPackage.name; lock.packages[""].name = productPackage.name;
  writeFileSync(join(destination, "package-lock.json"), JSON.stringify(lock, null, 2) + "\n");
  writeFileSync(join(destination, "source-config.json"), JSON.stringify(configuration, null, 2) + "\n");
  writeFileSync(join(destination, ".gitignore"), readFileSync(join(root, ".gitignore"), "utf8") + "\n/vendor/MiaCode/\n");
  if (product === "preview") {
    const typeConfig = JSON.parse(readFileSync(join(destination, "tests/tsconfig.json"), "utf8"));
    typeConfig.files = typeConfig.files.filter(path => path !== "types-editor.ts");
    writeFileSync(join(destination, "tests/tsconfig.json"), JSON.stringify(typeConfig, null, 2) + "\n");
    if (runtime) {
      const renderer = join(destination, "renderer"), native = join(destination, "native");
      if (previewRuntime) {
        if (!existsSync(previewRuntime))
          throw new Error(`Missing --preview-runtime directory: ${previewRuntime}`);
        const previewIdentityPath = join(previewRuntime, "build-identity.json");
        if (!existsSync(previewIdentityPath))
          throw new Error(`Missing --preview-runtime identity: ${previewIdentityPath}`);
        const previewIdentity = JSON.parse(readFileSync(previewIdentityPath, "utf8"));
        if (previewIdentity.nativeBuildProfile !== "preview-only")
          throw new Error(`Expected preview-only --preview-runtime profile, got: ${previewIdentity.nativeBuildProfile}`);
        const git = (...args) => {
          const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
          if (result.status !== 0) throw new Error(result.stderr || "Initialize vendor/MiaCode before syncing preview runtime");
          return result.stdout.trim();
        };
        const upstreamCommit = git("-C", "vendor/MiaCode", "rev-parse", "HEAD");
        const upstreamTree = git("-C", "vendor/MiaCode", "rev-parse", "HEAD^{tree}");
        const expectedRevision = createHash("sha256").update(upstreamTree).digest("hex");
        const toolchain = JSON.parse(readFileSync(join(native, "toolchain.json"), "utf8"));
        if (previewIdentity.upstreamDirty ||
          previewIdentity.upstreamGitCommit !== configuration.upstreamGitCommit ||
          previewIdentity.upstreamGitCommit !== upstreamCommit ||
          previewIdentity.upstreamTree !== upstreamTree ||
          previewIdentity.sourceRevision !== expectedRevision ||
          previewIdentity.nativeInputsFingerprint !== nativeInputsFingerprint(previewIdentity.sourceRevision, toolchain, native, "preview-only"))
          throw new Error("Preview runtime does not match the pinned native source; run build:native:preview");
        const previewFiles = ["miacode-preview.wasm", "miacode-preview.wasm.br", "miacode-preview.wasm.gz",
          "miacode-preview.js", "miacode-preview.js.br", "miacode-preview.js.gz",
          "qtloader.js", "miacode-slides.rcc", "miacode-skins.rcc", "miacode-skins.rcc.br", "miacode-hud.rcc",
          "theme.css", "LICENSE", "THIRD_PARTY_NOTICES.md", "build-identity.json"];
        for (const name of previewFiles) {
          const source = join(previewRuntime, name);
          if (!existsSync(source)) throw new Error(`Missing --preview-runtime file: ${source}`);
          copyFileSync(source, join(renderer, name));
        }
        const previewSfx = join(previewRuntime, "sfx");
        if (!existsSync(previewSfx)) throw new Error(`Missing --preview-runtime sfx directory: ${previewSfx}`);
        cpSync(previewSfx, join(renderer, "sfx"), { recursive: true });
      }
      copyFileSync(join(root, "products/preview/player-features.mjs"), join(renderer, "player-features.mjs"));
      await bundlePreviewVideo(join(root, "renderer"), renderer);
      await compressPreviewSounds(renderer);
      const identity = JSON.parse(readFileSync(join(renderer, "build-identity.json"), "utf8"));
      identity.product = "preview";
      identity.version = rendererVersion(identity.sourceRevision, JSON.parse(readFileSync(join(native, "toolchain.json"), "utf8")), native, renderer, identity.nativeBuildProfile ?? "editor");
      writeFileSync(join(renderer, "build-identity.json"), JSON.stringify(identity, null, 2) + "\n");
      writeRendererInventory(renderer);
    }
  }
  console.log(`Synchronized ${product}: ${destination}`);
}
