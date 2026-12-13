import assert from "node:assert/strict";
import test from "node:test";
import { inspectChartFolder } from "../services/chart-folder.mjs";
import { resourceFile, resolveChartMedia } from "../services/chart-resources.mjs";
import { chartZipFiles } from "../services/chart-zip.mjs";
import { projectArchive } from "../services/zip-store.mjs";

async function extractStoredZip(archiveBlob, root = "Extracted") {
  const bytes = new Uint8Array(await archiveBlob.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const extracted = [];
  let offset = 0;
  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const size = view.getUint32(offset + 18, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const entryPath = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
    const entryBytes = bytes.slice(dataStart, dataStart + size);
    const file = new File([entryBytes], entryPath.split("/").at(-1));
    Object.defineProperty(file, "webkitRelativePath", { value: `${root}/${entryPath}` });
    extracted.push(file);
    offset = dataStart + size;
  }
  return extracted;
}

function chartField(sourceText, key) {
  const match = new RegExp(`(?:^|\\r?\\n)&${key}=([^\\r\\n]*)`, "i").exec(sourceText);
  return match?.[1] ?? "";
}

test("ZIP packaging retains subdirectory &video video assets and reloads identically", async () => {
  const clip = resourceFile(new File(["sub-video-bytes"], "clip.webm", { type: "video/webm" }), "Song/assets/clip.webm");
  const decoy = resourceFile(new File(["decoy-video"], "bg.webm", { type: "video/webm" }), "Song/bg.webm");
  const audio = resourceFile(new File(["mp3-data"], "track.mp3", { type: "audio/mpeg" }), "Song/track.mp3");
  const cover = resourceFile(new File(["jpg-data"], "bg.jpg", { type: "image/jpeg" }), "Song/bg.jpg");
  const sourceText = "&title=子目录视频\n&video=assets/clip.webm\n&inote_5=(120){4}1,E\n";

  const entries = await chartZipFiles({
    filePath: "Song/maidata.txt",
    input: { audio, cover, video: clip },
    files: [
      ["Song/assets/clip.webm", clip],
      ["Song/bg.webm", decoy],
      ["Song/track.mp3", audio],
      ["Song/bg.jpg", cover],
    ],
  }, sourceText, "assets/clip.webm");

  assert.deepEqual([...entries.keys()], ["maidata.txt", "track.mp3", "bg.jpg", "assets/clip.webm"]);
  assert.equal(await entries.get("maidata.txt").text(), sourceText);

  const archive = await projectArchive(entries);
  const { preferred } = inspectChartFolder(await extractStoredZip(archive));
  const reloadedText = await preferred.chart.maidata.text();
  assert.equal(reloadedText, sourceText);
  const media = resolveChartMedia(preferred.files, preferred.path, chartField(reloadedText, "video"));
  assert.equal(await media.video.text(), "sub-video-bytes");
});

test("ZIP packaging includes explicit &video images in root or subdirectories alongside bg cover", async () => {
  const cover = resourceFile(new File(["cover-bytes"], "bg.jpg", { type: "image/jpeg" }), "Song/bg.jpg");
  const rootPoster = resourceFile(new File(["root-poster"], "poster.jpg", { type: "image/jpeg" }), "Song/poster.jpg");
  const subPoster = resourceFile(new File(["sub-poster"], "poster.png", { type: "image/png" }), "Song/assets/poster.png");

  for (const [field, path, asset, expectedBytes] of [
    ["poster.jpg", "Song/poster.jpg", rootPoster, "root-poster"],
    ["assets/poster.png", "Song/assets/poster.png", subPoster, "sub-poster"],
  ]) {
    const sourceText = `&title=背景图片\n&video=${field}\n&inote_5=(120){4}1,E\n`;
    const entries = await chartZipFiles({
      filePath: "Song/maidata.txt",
      input: { cover },
      files: [["Song/bg.jpg", cover], [path, asset]],
    }, sourceText, field);

    assert.equal(entries.has("bg.jpg"), true);
    assert.equal(entries.has(field), true);
    assert.equal(await entries.get("maidata.txt").text(), sourceText);

    const archive = await projectArchive(entries);
    const { preferred } = inspectChartFolder(await extractStoredZip(archive));
    const reloadedText = await preferred.chart.maidata.text();
    const media = resolveChartMedia(preferred.files, preferred.path, chartField(reloadedText, "video"));
    assert.equal(media.video, undefined);
    assert.equal(await media.cover.text(), expectedBytes);
    assert.equal(await preferred.chart.cover.text(), "cover-bytes");
  }
});

test("ZIP packaging internalizes cross-directory &video assets without invalid paths or name collisions", async () => {
  const sharedClip = resourceFile(new File(["shared-clip"], "clip.webm", { type: "video/webm" }), "Collection/common/clip.webm");
  const sharedCover = resourceFile(new File(["shared-bg"], "bg.jpg", { type: "image/jpeg" }), "Collection/common/bg.jpg");
  const ownCover = resourceFile(new File(["own-bg"], "bg.jpg", { type: "image/jpeg" }), "Collection/A/bg.jpg");

  const videoSource = "&title=跨目录视频\n&video=../common/clip.webm\n&inote_5=(120){4}1,E\n";
  const videoEntries = await chartZipFiles({
    filePath: "Collection/A/maidata.txt",
    input: { cover: ownCover, video: sharedClip },
    files: [["Collection/A/bg.jpg", ownCover], ["Collection/common/clip.webm", sharedClip]],
  }, videoSource, "../common/clip.webm");

  assert.equal(videoEntries.has("clip.webm"), true);
  const rewrittenVideo = await videoEntries.get("maidata.txt").text();
  assert.match(rewrittenVideo, /(?:^|\n)&video=clip\.webm(?:\n|$)/);
  const extractedVideo = inspectChartFolder(await extractStoredZip(await projectArchive(videoEntries))).preferred;
  const loadedVideo = resolveChartMedia(extractedVideo.files, extractedVideo.path, chartField(await extractedVideo.chart.maidata.text(), "video"));
  assert.equal(await loadedVideo.video.text(), "shared-clip");

  const imageSource = "&title=跨目录图片\n&video=../common/bg.jpg\n&inote_5=(120){4}1,E\n";
  const imageEntries = await chartZipFiles({
    filePath: "Collection/A/maidata.txt",
    input: { cover: sharedCover },
    files: [["Collection/A/bg.jpg", ownCover], ["Collection/common/bg.jpg", sharedCover]],
  }, imageSource, "../common/bg.jpg");

  assert.equal(await imageEntries.get("bg.jpg").text(), "own-bg");
  assert.equal(await imageEntries.get("assets/bg.jpg").text(), "shared-bg");
  const rewrittenImage = await imageEntries.get("maidata.txt").text();
  assert.match(rewrittenImage, /(?:^|\n)&video=assets\/bg\.jpg(?:\n|$)/);
  const extractedImage = inspectChartFolder(await extractStoredZip(await projectArchive(imageEntries))).preferred;
  const loadedImage = resolveChartMedia(extractedImage.files, extractedImage.path, chartField(await extractedImage.chart.maidata.text(), "video"));
  assert.equal(await loadedImage.cover.text(), "shared-bg");
  assert.equal(await extractedImage.chart.cover.text(), "own-bg");
});
