export function downsampleTo16k(input: Float32Array, sourceRate: number): Float32Array {
  if (input.length === 0 || sourceRate === 16000 || sourceRate <= 0) {
    return input;
  }

  const ratio = sourceRate / 16000;
  // Apply a lightweight 3-tap low-pass pre-filter when downsampling by >= 2x
  // to reduce aliasing on Marathi/Hindi retroflex consonants and sibilants.
  let filtered = input;
  if (ratio >= 2 && input.length >= 3) {
    const tmp = new Float32Array(input.length);
    tmp[0] = 0.75 * input[0] + 0.25 * input[1];
    for (let i = 1; i < input.length - 1; i++) {
      tmp[i] = 0.25 * input[i - 1] + 0.5 * input[i] + 0.25 * input[i + 1];
    }
    const last = input.length - 1;
    tmp[last] = 0.25 * input[last - 1] + 0.75 * input[last];
    filtered = tmp;
  }

  const newLength = Math.max(1, Math.round(filtered.length / ratio));
  const result = new Float32Array(newLength);
  const maxIdx = filtered.length - 1;

  for (let i = 0; i < newLength; i++) {
    const pos = i * ratio;
    const idx0 = Math.min(maxIdx, Math.floor(pos));
    const idx1 = Math.min(maxIdx, idx0 + 1);
    const frac = pos - idx0;
    result[i] = filtered[idx0] + frac * (filtered[idx1] - filtered[idx0]);
  }

  return result;
}

export function float32ToPcm16ArrayBuffer(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  return buffer;
}

export function float32ToPcm16Base64(samples: Float32Array): string {
  const buffer = float32ToPcm16ArrayBuffer(samples);
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function computeRmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  return Math.min(1, rms * 5);
}

export function mergeStreamTranscriptChunk(existing: string, incoming: string): string {
  if (!incoming) return existing;
  if (!existing) return incoming.replace(/^\s+/, '');

  const needsSpaceAfterSentence =
    /[.!?।]$/.test(existing) && /^\S/.test(incoming);
  const combined = needsSpaceAfterSentence
    ? `${existing} ${incoming}`
    : `${existing}${incoming}`;
  return combined.replace(/[ \t]{2,}/g, ' ');
}
