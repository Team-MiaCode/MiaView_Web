import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const host = readFileSync(new URL("../native/browser-host.cpp", import.meta.url), "utf8");
const resources = readFileSync(new URL("../native/browser-assets.qrc.in", import.meta.url), "utf8");
const cmake = readFileSync(new URL("../native/CMakeLists.txt", import.meta.url), "utf8");

test("DX and SD tap assets are packaged in the independent skin resource", () => {
  assert.match(cmake, /qt_add_binary_resources\(web_skins\s+"[^"]*browser-assets\.qrc"\s+DESTINATION\s+"[^"]*miacode-skins\.rcc"\)/);
  for (const skin of ["skinDX", "skinSD"])
    assert.ok(resources.includes(`alias="assets/skin/${skin}/tap.png"`), skin);
});

test("native host mounts skins only once the independent resource is registered", () => {
  assert.match(host, /setAssetRoot\(QStringLiteral\("\/assets"\)\)/);
  const mounts = [...host.matchAll(/\bmountAssets\("(:\/assets\/[^"]+)"\)/g)].map(match => match[1]);
  assert.deepEqual(mounts, [":/assets/skin", ":/assets/noteguide", ":/assets/background"]);
  assert.match(host, /void miacode_builtin_skins_ready\(\) \{\s*mountAssets\(":\/assets\/skin"\);\s*mountAssets\(":\/assets\/noteguide"\);/);
});
