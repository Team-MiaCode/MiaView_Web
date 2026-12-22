import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { rendererVersion, nativeInputsFingerprint } from "./build-identity.mjs";
import { sourcePin } from "./source-pin.mjs";
import { verifyRenderer } from "./verify-renderer.mjs";
const root = new URL("../", import.meta.url);
const identity = verifyRenderer(fileURLToPath(new URL("renderer/", root)));
assert.equal(identity.upstream, "MiaCodeWebGL");
assert.equal(identity.protocolVersion, 1);
assert.equal(identity.upstreamDirty, false, "Shipped artifacts must come from committed upstream source");
assert.match(identity.upstreamGitCommit, /^[a-f0-9]{40}$/);
assert.match(identity.sourceRevision, /^[a-f0-9]{64}$/);
assert.match(identity.nativeInputsFingerprint, /^[a-f0-9]{64}$/);
if (process.argv.includes("--source")) {
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: fileURLToPath(root), encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  assert.equal(sourcePin(fileURLToPath(root)).upstreamGitCommit, identity.upstreamGitCommit);
  assert.equal(git("-C", "vendor/MiaCode", "rev-parse", "HEAD"), identity.upstreamGitCommit);
  const tree = git("-C", "vendor/MiaCode", "rev-parse", "HEAD^{tree}");
  assert.equal(tree, identity.upstreamTree);
  assert.equal(createHash("sha256").update(tree).digest("hex"), identity.sourceRevision);
  assert.equal(git("-C", "vendor/MiaCode", "status", "--porcelain", "--untracked-files=no"), "");
  const toolchain = JSON.parse(readFileSync(new URL("native/toolchain.json", root)));
  for (const [key, value] of Object.entries(toolchain)) assert.equal(identity[key], value);
  const nativeProfile = identity.nativeBuildProfile ?? "editor";
  assert.equal(identity.nativeInputsFingerprint, nativeInputsFingerprint(identity.sourceRevision, toolchain,
    fileURLToPath(new URL("native/", root)), nativeProfile), "Native inputs changed; rebuild JS/WASM");
  assert.equal(identity.version, rendererVersion(identity.sourceRevision, toolchain,
    fileURLToPath(new URL("native/", root)), fileURLToPath(new URL("renderer/", root)), nativeProfile),
    "Adapter or renderer changed; rebuild the versioned artifacts");
}
const player = readFileSync(new URL("renderer/player.mjs", root), "utf8");
assert.ok(player.includes("attachSdkBridge"));
assert.ok(player.includes("createPlayerController"));
for (const name of readdirSync(new URL("renderer/", root)).filter(name => name.endsWith(".mjs"))) {
  const source = readFileSync(new URL(`renderer/${name}`, root), "utf8");
  assert.ok(!source.includes("../dev/") && !source.includes("__dev-charts"), name);
}
assert.ok(
  !player.includes("manifest.player") &&
    !player.includes("/api/v1") &&
    !player.includes("trustedHostMessage"),
);
assert.ok(
  readFileSync(new URL("renderer/miacode-preview.wasm", root)).byteLength >
    1000000,
);
console.log("Renderer hashes and independent bridge verified" +
  (process.argv.includes("--source") ? "; source matches the pinned submodule" : ""));
