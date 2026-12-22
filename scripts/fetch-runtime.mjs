import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeInputsFingerprint, runtimeResourceFiles } from "./build-identity.mjs";
import { syncTheme } from "./sync-theme.mjs";
import { writeArtifacts } from "../native/artifacts.mjs";
import { sourcePin } from "./source-pin.mjs";
import { rendererAssetUrl } from "../renderer/runtime.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const outputOption = args.find(arg => arg.startsWith("--output="));
const outputArg = outputOption?.slice(9);
if (outputOption !== undefined && !outputArg?.trim())
  throw new Error("--output requires a non-empty directory path");
const defaultTarget = resolve(root, "renderer");
const targetDir = resolve(root, outputArg ?? "renderer");
const positional = args.filter(arg => !arg.startsWith("--"));
const base = new URL(positional[0] || "https://team-miacode.github.io/MiaView_Web/renderer/");
if (!base.pathname.endsWith("/")) base.pathname += "/";
async function bytes(path) {
  const response = await fetch(new URL(path, base));
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}
const identity = JSON.parse(await bytes("build-identity.json"));
const manifest = JSON.parse(await bytes("artifact-manifest.json"));
const toolchain = JSON.parse(readFileSync(join(root, "native/toolchain.json")));
const nativeProfile = identity.nativeBuildProfile ?? "editor";
if (sourcePin(root).upstreamGitCommit !== identity.upstreamGitCommit || identity.upstreamDirty ||
    nativeInputsFingerprint(identity.sourceRevision, toolchain, join(root, "native"), nativeProfile) !== identity.nativeInputsFingerprint)
  throw new Error("Published runtime does not match the pinned native source; build:native is required");
if (identity.product === "preview" && targetDir === defaultTarget) {
  const pkgPath = join(root, "package.json");
  const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")) : null;
  if (!existsSync(join(root, "source-config.json")) || pkg?.name !== "miacode-web-preview")
    throw new Error("Refusing to overwrite repository renderer/ with a preview runtime: run runtime:fetch inside a standalone preview package, or run npm run build:native:preview in the main repository");
}
const generated = new Set([
  "miacode-preview.js", "miacode-preview.wasm", "miacode-analysis.js", "miacode-analysis.wasm",
  "qtloader.js", "theme.css", "build-identity.json", "LICENSE", "LICENSE_SCOPE.md", "THIRD_PARTY_NOTICES.md",
  ...runtimeResourceFiles,
  ...(identity.product === "preview" ? ["video-demux.mjs", "video-demux-license.md"] : []),
]);
const files = manifest.files.filter(file => generated.has(file.path) || file.path.startsWith("sfx/"));
const manifestPaths = new Set(manifest.files.map(file => file.path));
if (identity.product === "preview") {
  for (const stale of ["miacode-analysis.js", "miacode-analysis.js.br", "miacode-analysis.js.gz",
    "miacode-analysis.wasm", "miacode-analysis.wasm.br", "miacode-analysis.wasm.gz", "miacode-export.rcc"])
    rmSync(join(targetDir, stale), { force: true });
  rmSync(join(targetDir, "vendor"), { recursive: true, force: true });
  const sfxDir = join(targetDir, "sfx");
  if (existsSync(sfxDir)) {
    for (const entry of readdirSync(sfxDir)) {
      if (!manifestPaths.has(`sfx/${entry}`)) rmSync(join(sfxDir, entry), { force: true });
    }
  }
}
for (let start = 0; start < files.length; start += 3) {
  await Promise.all(files.slice(start, start + 3).map(async file => {
    const destination = resolve(targetDir, file.path);
    if (!destination.startsWith(targetDir + "/") && !destination.startsWith(targetDir + "\\")) throw new Error("Invalid runtime path");
    if (existsSync(destination) && createHash("sha256").update(readFileSync(destination)).digest("hex") === file.sha256) return;
    const data = await bytes(file.url === undefined ? file.path : rendererAssetUrl(base, file, identity.version));
    if (data.length !== file.byteSize || createHash("sha256").update(data).digest("hex") !== file.sha256) throw new Error(`Runtime checksum mismatch: ${file.path}`);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, data);
    console.log(`Verified ${file.path}: ${data.length} bytes`);
  }));
}
const sourceDir = join(root, "vendor/MiaCode");
if (existsSync(join(sourceDir, "src/app/ui/theme/Theme.qml")) &&
    existsSync(join(sourceDir, "resources/themes/palettes.json"))) {
  syncTheme(sourceDir, identity.upstreamGitCommit, targetDir);
}
writeArtifacts(identity, { publicRoot: targetDir, product: identity.product, profile: nativeProfile });
