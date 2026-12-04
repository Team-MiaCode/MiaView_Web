export async function decodeSoundEffect(context, data, timing) {
  const decoded = await context.decodeAudioData(data);
  if (!timing) return decoded;

  const scale = decoded.sampleRate / timing.sampleRate;
  const frames = Math.round(timing.frames * scale);
  const leadIn = Math.round(timing.leadingFrames * scale);
  const padding = decoded.length - frames;
  // Decoders that honor the gapless tags already return the source duration.
  if (padding <= 1) return decoded;

  // An untrimmed MP3 includes both encoder and decoder lead-in. If there
  // is only trailing padding, keep the decoded start.
  const start = padding >= leadIn ? leadIn : 0;
  const sound = context.createBuffer(decoded.numberOfChannels, frames, decoded.sampleRate);
  for (let channel = 0; channel < decoded.numberOfChannels; ++channel)
    sound.copyToChannel(decoded.getChannelData(channel).subarray(start, start + frames), channel);
  return sound;
}
