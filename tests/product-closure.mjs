import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runtimeResourceFiles } from "../scripts/build-identity.mjs";
import { checkFileReferences } from "../scripts/file-closure.mjs";

const base = resolve(process.env.MIACODE_PRODUCTS_ROOT || "build-devtools/products");
const authority = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const generated = new Set(["miacode-preview.js", "miacode-preview.wasm", "miacode-analysis.js", "miacode-analysis.wasm", "qtloader.js", "theme.css", "build-identity.json", "artifact-manifest.json", "LICENSE", "LICENSE_SCOPE.md", "THIRD_PARTY_NOTICES.md", ...runtimeResourceFiles]);
const commonDirectories = new Set(["sdk", "renderer", "services", "ui", "native", "scripts", "dev", "backend"]);
function files(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(item => {
    if ([".deps", "vendor", "node_modules", "build-devtools", "artifacts", ".git"].includes(item.name)) return [];
    const path = join(directory, item.name);
    assert.ok(!lstatSync(path).isSymbolicLink(), `Product symlink: ${path}`);
    return item.isDirectory() ? files(path) : [path];
  });
}
for (const product of ["editor", "preview"]) {
  const root = realpathSync(join(base, product));
  let checked = 0;
  for (const file of files(root)) {
    const local = relative(root, file).replaceAll("\\", "/");
    if (commonDirectories.has(local.split("/")[0])
      && !(product === "preview" && ["renderer/video-demux.mjs", "renderer/video-demux-license.md"].includes(local))
      && !(local.startsWith("renderer/") && (generated.has(local.slice(9)) || /\.(br|gz)$/.test(local) || local.startsWith("renderer/sfx/")))) {
      const source = resolve(authority, product === "preview" && local === "renderer/player-features.mjs"
        ? "products/preview/player-features.mjs" : local);
      assert.ok(existsSync(source), `${product}: unexpected common source ${local}`);
      assert.ok(readFileSync(file).equals(readFileSync(source)), `${product}: shared source differs ${local}`);
    }
    checked += checkFileReferences(root, file, product);
  }
  const { sourcePin } = await import(pathToFileURL(join(root, "scripts/source-pin.mjs")));
  assert.deepEqual(sourcePin(root), JSON.parse(readFileSync(join(root, "source-config.json"), "utf8")));
  const { rendererVersion, nativeInputsFingerprint } = await import(pathToFileURL(join(root, "scripts/build-identity.mjs")));
  const identity = JSON.parse(readFileSync(join(root, "renderer/build-identity.json"), "utf8"));
  const toolchain = JSON.parse(readFileSync(join(root, "native/toolchain.json"), "utf8"));
  const nativeProfile = identity.nativeBuildProfile ?? "editor";
  assert.equal(identity.nativeInputsFingerprint, nativeInputsFingerprint(identity.sourceRevision, toolchain, join(root, "native"), nativeProfile));
  assert.equal(identity.version, rendererVersion(identity.sourceRevision, toolchain, join(root, "native"), join(root, "renderer"), nativeProfile));
  for (const name of ["index.html", "app.mjs", "page.css"]) {
    const source = resolve(authority, product === "preview" ? "products/preview" : "", name);
    assert.ok(readFileSync(join(root, name)).equals(readFileSync(source)), `${product}: entry differs ${name}`);
  }
  console.log(`${product}: ${checked} local imports and resources remain within the product; source and runtime identities verified`);
}
