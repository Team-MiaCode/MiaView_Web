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

test("sound effects detect 44.1kHz/48kHz lead-in candidates using onsetFrame and ignore trailing padding", async () => {
  for (const sampleRate of [44100, 48000]) {
    const scale = sampleRate / 44100;
    const frames = Math.round(4410 * scale);
    const onsetFrame = 120;
    const scaledOnset = Math.round(onsetFrame * scale);
    const caseTiming = { sampleRate: 44100, frames: 4410, leadingFrames: 1105, onsetFrame };
    for (const lead of [0, 529, 576, 1105]) {
      const expectedStart = Math.round(lead * scale);
      const trailing = Math.round(1200 * scale);
      const decoded = buffer(frames + expectedStart + trailing, sampleRate);
      decoded.getChannelData(0)[expectedStart + scaledOnset] = 0.5;
      decoded.getChannelData(1)[expectedStart + scaledOnset + 1] = -0.25;
      const context = {
        decodeAudioData: async () => decoded,
        createBuffer: (_, length, rate) => buffer(length, rate),
      };
      const result = await decodeSoundEffect(context, null, caseTiming);
      assert.equal(result.length, frames);
      assert.equal(result.getChannelData(0)[scaledOnset], 0.5, `rate=${sampleRate} lead=${lead}`);
      assert.equal(result.getChannelData(1)[scaledOnset + 1], -0.25, `rate=${sampleRate} lead=${lead}`);
    }
  }
});

test("sound effects without onsetFrame fall back to silence validation before trimming lead-in", async () => {
  const leadIn = 1203;
  const decoded = buffer(6800);
  decoded.getChannelData(0)[100] = 0.5;
  const context = {
    decodeAudioData: async () => decoded,
    createBuffer: (_, length, rate) => buffer(length, rate),
  };
  const result = await decodeSoundEffect(context, null, timing);
  assert.equal(result.length, 4800);
  assert.equal(result.getChannelData(0)[100], 0.5);
  assert.ok(leadIn > 100);
});

test("sound effects onset threshold matches preview-product relative peak threshold and ignores weak pre-ringing", async () => {
  const decoded = buffer(4800 + 1203 + 500, 48000);
  const onsetFrame = 120;
  const scale = 48000 / 44100;
  const scaledOnset = Math.round(onsetFrame * scale);
  // Weak pre-ringing above 1e-4 but below 1% of peak (0.5 * 0.01 = 0.005).
  decoded.getChannelData(0)[50] = 0.002;
  decoded.getChannelData(0)[1203 + scaledOnset] = 0.5;
  const context = {
    decodeAudioData: async () => decoded,
    createBuffer: (_, length, rate) => buffer(length, rate),
  };
  const result = await decodeSoundEffect(context, null, { ...timing, onsetFrame });
  assert.equal(result.length, 4800);
  assert.equal(result.getChannelData(0)[scaledOnset], 0.5);
});

test("sound effects trim full silent lead-in even when resampled onset deviates from onsetFrame", async () => {
  const leadIn = 1203;
  const decoded = buffer(4800 + leadIn + 500, 48000);
  // Entire [0, leadIn) is silent; actual onset shifted far past onsetFrame=0 (simulating resampling).
  decoded.getChannelData(0)[leadIn + 800] = 0.75;
  const context = {
    decodeAudioData: async () => decoded,
    createBuffer: (_, length, rate) => buffer(length, rate),
  };
  const result = await decodeSoundEffect(context, null, { ...timing, onsetFrame: 0 });
  assert.equal(result.length, 4800);
  assert.equal(result.getChannelData(0)[800], 0.75);
});

test("sound effects handle half-trimmed 529-sample lead-in when full leadIn is non-silent", async () => {
  const scale = 48000 / 44100;
  const halfLead = Math.round(529 * scale);
  const onsetFrame = 20;
  const scaledOnset = Math.round(onsetFrame * scale);
  const decoded = buffer(4800 + 1203 + 200, 48000);
  // Audible sample exists inside [halfLead, 1203), so full 1203 lead-in must not be trimmed.
  decoded.getChannelData(0)[halfLead + scaledOnset] = 0.5;
  const context = {
    decodeAudioData: async () => decoded,
    createBuffer: (_, length, rate) => buffer(length, rate),
  };
  const result = await decodeSoundEffect(context, null, { ...timing, onsetFrame });
  assert.equal(result.length, 4800);
  assert.equal(result.getChannelData(0)[scaledOnset], 0.5);
});
