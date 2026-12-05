import test from "node:test";
import assert from "node:assert/strict";
import { decodeSoundEffect } from "../renderer/sfx-decode.mjs";

const timing = { sampleRate: 44100, frames: 4410, leadingFrames: 1105 };

function buffer(length, sampleRate = 48000) {
  const channels = [new Float32Array(length), new Float32Array(length)];
  return { length, sampleRate, numberOfChannels: channels.length,
    getChannelData: channel => channels[channel],
    copyToChannel: (data, channel) => channels[channel].set(data) };
}

test("sound effects retain the decoder output when it has already applied gapless trimming", async () => {
  const decoded = buffer(4800);
  const result = await decodeSoundEffect({ decodeAudioData: async () => decoded }, null, timing);
  assert.equal(result, decoded);
});

test("sound effects remove untrimmed MP3 lead-in and padding at the decoder sample rate", async () => {
  const leadIn = 1203;
  const decoded = buffer(6800);
  decoded.getChannelData(0).set([0.5, 0.25], leadIn);
  decoded.getChannelData(1).set([-0.25, 0.5], leadIn);
  const context = { decodeAudioData: async () => decoded,
    createBuffer: (_, length, rate) => buffer(length, rate) };
  const result = await decodeSoundEffect(context, null, timing);
  assert.equal(result.length, 4800);
  assert.deepEqual(Array.from(result.getChannelData(0).slice(0, 2)), [0.5, 0.25]);
  assert.deepEqual(Array.from(result.getChannelData(1).slice(0, 2)), [-0.25, 0.5]);
});
