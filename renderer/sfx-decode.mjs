const KNOWN_MP3_LEAD_INS = [0, 529, 576, 1105];
const SILENCE_THRESHOLD = 1e-4;

function findOnset(buffer) {
  let peak = 0;
  for (let channel = 0; channel < buffer.numberOfChannels; ++channel) {
    const samples = buffer.getChannelData(channel);
    for (let index = 0; index < samples.length; ++index) {
      const magnitude = Math.abs(samples[index]);
      if (magnitude > peak) peak = magnitude;
    }
  }
  if (peak === 0) return -1;
  // Match scripts/preview-product.mjs readWaveTiming() onset threshold.
  const threshold = Math.max(peak * 0.01, 1e-3);
  let onset = buffer.length;
  for (let channel = 0; channel < buffer.numberOfChannels; ++channel) {
    const samples = buffer.getChannelData(channel);
    for (let index = 0; index < onset; ++index) {
      if (Math.abs(samples[index]) >= threshold) {
        onset = index;
        break;
      }
    }
  }
  return onset === buffer.length ? -1 : onset;
}

function isSilentBefore(buffer, end, threshold = SILENCE_THRESHOLD) {
  const limit = Math.min(end, buffer.length);
  for (let channel = 0; channel < buffer.numberOfChannels; ++channel) {
    const samples = buffer.getChannelData(channel);
    for (let index = 0; index < limit; ++index)
      if (Math.abs(samples[index]) >= threshold) return false;
  }
  return true;
}

export async function decodeSoundEffect(context, data, timing) {
  const decoded = await context.decodeAudioData(data);
  if (!timing) return decoded;

  const scale = decoded.sampleRate / timing.sampleRate;
  const frames = Math.round(timing.frames * scale);
  const leadIn = Math.round(timing.leadingFrames * scale);
  const padding = decoded.length - frames;
  // Decoders that honor the gapless tags already return the source duration.
  if (padding <= 1) return decoded;

  let start;
  if (Number.isFinite(timing.onsetFrame)) {
    const actualOnset = findOnset(decoded);
    if (actualOnset >= 0) {
      const detected = actualOnset - Math.round(timing.onsetFrame * scale);
      const candidates = KNOWN_MP3_LEAD_INS.map(value => Math.round(value * scale)).filter(value => value <= padding);
      start = candidates.reduce((best, candidate) =>
        Math.abs(candidate - detected) < Math.abs(best - detected) ? candidate : best, candidates[0] ?? 0);
    } else {
      start = padding >= leadIn ? leadIn : 0;
    }
  } else {
    // An untrimmed MP3 includes both encoder and decoder lead-in. If there
    // is only trailing padding or audible samples inside lead-in, keep start at 0.
    start = padding >= leadIn && isSilentBefore(decoded, leadIn) ? leadIn : 0;
  }
  const sound = context.createBuffer(decoded.numberOfChannels, frames, decoded.sampleRate);
  for (let channel = 0; channel < decoded.numberOfChannels; ++channel)
    sound.copyToChannel(decoded.getChannelData(channel).subarray(start, start + frames), channel);
  return sound;
}
