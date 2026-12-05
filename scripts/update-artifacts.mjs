import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export function rendererInventory(directory) {
  const paths = readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && (/\.(wasm|rcc|js|mjs|css|html|json|br|gz)$/.test(entry.name)
      || ["LICENSE", "LICENSE_SCOPE.md", "THIRD_PARTY_NOTICES.md", "video-demux-license.md"].includes(entry.name))
      && entry.name !== "artifact-manifest.json")
    .map(entry => entry.name);
  for (const subtree of ["sfx", "vendor"]) {
    const folder = join(directory, subtree);
    if (!existsSync(folder)) continue;
    paths.push(...readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry =>
        relative(directory, join(entry.parentPath, entry.name)).replaceAll("\\", "/")));
  }
  return paths.sort().map(path => {
    const bytes = readFileSync(join(directory, path));
    return { path, byteSize: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex") };
  });
}

export function writeRendererInventory(directory = join(root, "renderer")) {
  const files = rendererInventory(directory);
  writeFileSync(join(directory, "artifact-manifest.json"), JSON.stringify({ files }, null, 2) + "\n");
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeRendererInventory();
  console.log("Renderer inventory updated");
}
