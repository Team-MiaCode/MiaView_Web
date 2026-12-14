import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { previewRuntimeDirectories } from "./preview-product.mjs";

const [packagePath = "build-devtools/products/preview", outputPath = "build-devtools/sdk-preview-demo", demoSource = "."] = process.argv.slice(2);
const sdk = resolve(packagePath), root = resolve(demoSource), output = resolve(outputPath);
if (existsSync(output)) throw new Error("Use an empty SDK demo directory: " + output);
const demo = "examples/sdk-preview";
for (const file of ["index.html", "app.mjs", "page.css"])
  if (!existsSync(resolve(root, demo, file))) throw new Error("Missing SDK demo input: " + file);
const verified = spawnSync(process.execPath, ["scripts/verify.mjs"], { cwd: sdk, stdio: "inherit" });
if (verified.error || verified.status !== 0) throw verified.error ?? new Error("Invalid SDK input package");
mkdirSync(resolve(output, "examples"), { recursive: true });
for (const name of previewRuntimeDirectories)
  cpSync(resolve(sdk, name), resolve(output, name), { recursive: true });
cpSync(resolve(root, demo), resolve(output, demo), { recursive: true });
const home = readFileSync(resolve(root, demo, "index.html"), "utf8")
  .replaceAll('="../../', '="./')
  .replace('href="./page.css"', 'href="./examples/sdk-preview/page.css"')
  .replace('src="./app.mjs"', 'src="./examples/sdk-preview/app.mjs"');
writeFileSync(resolve(output, "index.html"), home);
for (const name of ["react-preview.jsx", "chart-website-adapter.mjs"])
  copyFileSync(resolve(root, "examples", name), resolve(output, "examples", name));
copyFileSync(resolve(root, demo, "README.md"), resolve(output, "README.md"));
console.log("SDK demo ready: " + output);
