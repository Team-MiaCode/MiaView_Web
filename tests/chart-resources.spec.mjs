import assert from "node:assert/strict";
import test from "node:test";
import { resourceFile, stageResource, relocatePath, resolveChartResource, resolveChartMedia } from "../services/chart-resources.mjs";
import { projectArchive } from "../services/zip-store.mjs";

test("Resource staging backs up canonical files and retains sibling projects", async () => {
  const files = new Map([["Collection/A/bg.jpg", new File(["old"], "bg.jpg")], ["Collection/A/bg_bak.jpg", new File(["older"], "bg_bak.jpg")],
    ["Collection/B/bg.png", new File(["sibling"], "bg.png")]]);
  const staged = stageResource(files, "Collection/A/maidata.txt", "cover", new File(["new"], "picked.PNG"));
  assert.equal(staged.path, "Collection/A/bg.png");
  assert.equal(await staged.files.get("Collection/A/bg_bak_2.jpg").text(), "old");
  assert.equal(await staged.files.get("Collection/B/bg.png").text(), "sibling");
  assert.equal(staged.writes.get("Collection/A/bg.jpg"), null);
  assert.equal(staged.file.webkitRelativePath, staged.path);
  assert.equal(await files.get("Collection/A/bg.jpg").text(), "old");
});
test("PV removal includes the selected custom file and all fallback names", () => {
  const paths = ["Song/assets/clip.webm", "Song/PV.MP4", "Song/bg.webm", "Song/track.wav"];
  const files = new Map(paths.map(path => [path, resourceFile(new File([path], path.split("/").at(-1)), path)]));
  const staged = stageResource(files, "Song/maidata.txt", "video", null, paths[0]);
  for (const path of paths.slice(0,3)) { assert.equal(staged.files.has(path), false); assert.equal(staged.writes.get(path), null); }
  assert.ok(staged.files.has("Song/assets/clip_bak.webm")); assert.ok(staged.files.has("Song/track.wav"));
});
test("Video fields resolve inside the uploaded tree, with case and relative directories", () => {
  const video = new File(["video"], "clip.webm"), files = new Map([["Collection/common/Clip.WEBM", video]]);
  assert.equal(resolveChartResource(files, "Collection/Song/maidata.txt", "../common/clip.webm"), video);
  assert.equal(resolveChartResource(files, "Collection/Song/maidata.txt", "../../clip.webm"), null);
  assert.equal(relocatePath("Collection/Song/maidata.txt", "Collection", "Export"), "Export/Song/maidata.txt");
  assert.throws(() => relocatePath("Other/bg.png", "Collection", "Export"));
});
test("Stored ZIP exports UTF-8 paths, CRC and exact file bytes", async () => {
  const archive = await projectArchive(new Map([["歌曲/maidata.txt", new File(["123456789"], "maidata.txt")], ["歌曲/assets.bin", new Blob([new Uint8Array([0,255,13,10])])]]));
  const bytes = new Uint8Array(await archive.arrayBuffer()), view = new DataView(bytes.buffer);
  assert.equal(view.getUint32(0,true), 0x04034b50);
  assert.equal(view.getUint16(6,true), 0x800); assert.equal(view.getUint32(14,true), 0xcbf43926);
  const size = view.getUint16(26,true);
  assert.equal(new TextDecoder().decode(bytes.subarray(30,30+size)), "歌曲/maidata.txt");
  assert.equal(new TextDecoder().decode(bytes.subarray(30+size,39+size)), "123456789");
  assert.equal(view.getUint32(bytes.length-22,true),0x06054b50); assert.equal(view.getUint16(bytes.length-12,true),2);
  await assert.rejects(projectArchive(new Map([["../outside.txt", new Blob(["data"])]])), /路径/);
});

test("Chart metadata selects uploaded video or image before default PV names", () => {
  const video = new File(["video"], "clip.WEBM"), image = new File(["image"], "frame.PNG");
  const files = new Map([["Song/assets/clip.webm", video], ["Song/assets/frame.png", image]]);
  assert.deepEqual(resolveChartMedia(files, "Song/maidata.txt", "assets/CLIP.WEBM"), { video });
  assert.deepEqual(resolveChartMedia(files, "Song/maidata.txt", "assets/frame.png"), { video: undefined, cover: image });
  assert.deepEqual(resolveChartMedia(files, "Song/maidata.txt", "../outside.webm"), {});
});

test("Stage resource preserves cross-directory shared assets and nested sibling charts", async () => {
  const sharedVideo = resourceFile(new File(["shared-video"], "clip.webm"), "Collection/common/clip.webm");
  const sharedPoster = resourceFile(new File(["shared-poster"], "poster.jpg"), "Collection/common/poster.jpg");
  const localFallback = resourceFile(new File(["fallback"], "bg.webm"), "Collection/A/bg.webm");
  const nestedSibling = resourceFile(new File(["sub-video"], "sub.webm"), "Collection/A/Sub/sub.webm");
  const files = new Map([
    ["Collection/common/clip.webm", sharedVideo],
    ["Collection/common/poster.jpg", sharedPoster],
    ["Collection/A/bg.webm", localFallback],
    ["Collection/A/Sub/maidata.txt", resourceFile(new File(["&inote_5=1,E"], "maidata.txt"), "Collection/A/Sub/maidata.txt")],
    ["Collection/A/Sub/sub.webm", nestedSibling],
  ]);

  const removed = stageResource(files, "Collection/A/maidata.txt", "video", null, "Collection/common/clip.webm");
  assert.equal(removed.files.get("Collection/common/clip.webm"), sharedVideo);
  assert.equal(removed.writes.has("Collection/common/clip.webm"), false);
  assert.equal(removed.files.has("Collection/A/bg.webm"), false);
  assert.equal(removed.writes.get("Collection/A/bg.webm"), null);
  assert.ok(removed.files.has("Collection/A/bg_bak.webm"));

  const replaced = stageResource(files, "Collection/A/maidata.txt", "video", new File(["replacement"], "new.mp4"), "Collection/common/clip.webm");
  assert.equal(replaced.path, "Collection/A/pv.mp4");
  assert.equal(replaced.files.get("Collection/common/clip.webm"), sharedVideo);
  assert.equal(replaced.writes.has("Collection/common/clip.webm"), false);
  assert.deepEqual(resolveChartMedia(replaced.files, "Collection/B/maidata.txt", "../common/clip.webm"), { video: sharedVideo });

  const coverReplaced = stageResource(files, "Collection/A/maidata.txt", "cover", new File(["cover"], "cover.png"), "Collection/common/poster.jpg");
  assert.equal(coverReplaced.files.get("Collection/common/poster.jpg"), sharedPoster);
  assert.equal(coverReplaced.writes.has("Collection/common/poster.jpg"), false);

  const nestedPreserved = stageResource(files, "Collection/A/maidata.txt", "video", null, "Collection/A/Sub/sub.webm");
  assert.equal(nestedPreserved.files.get("Collection/A/Sub/sub.webm"), nestedSibling);
  assert.equal(nestedPreserved.writes.has("Collection/A/Sub/sub.webm"), false);
});
