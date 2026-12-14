/**
 * Telephony & Speech-Engine Audio Codec Converter
 *
 * Twilio Media Streams carries 8-bit G.711 mu-law (PCMU / audio/x-mulaw) at 8000 Hz mono.
 * Sarvam Saaras V4 Realtime STT recommends 16-bit signed linear PCM (linear16 / pcm_s16le) at 16000 Hz mono
 * (and also supports 8000 Hz), while Twilio bidirectional outbound <Stream> playback expects headerless
 * 8000 Hz raw G.711 mu-law chunks (typically 160 bytes per 20 ms frame).
 */

const MULAW_BIAS = 0x84;
const MULAW_CLIP = 32635;

/** Decodes one G.711 mu-law byte (0..255) into a signed 16-bit linear PCM sample (-32768..32767). */
export function mulawByteToLinear16(uVal: number): number {
  const inverted = ~uVal & 0xff;
  const sign = inverted & 0x80;
  const exponent = (inverted >> 4) & 0x07;
  const mantissa = inverted & 0x0f;
  let sample = ((mantissa << 3) + MULAW_BIAS) << exponent;
  sample -= MULAW_BIAS;
  return sign !== 0 ? -sample : sample;
}

/** Encodes a signed 16-bit linear PCM sample (-32768..32767) into an 8-bit ITU-T G.711 mu-law byte. */
export function linear16ToMulawByte(sample: number): number {
  const clamped = Math.max(-32768, Math.min(32767, sample | 0));
  let sign = 0;
  let magnitude = clamped;
  if (clamped < 0) {
    sign = 0x80;
    magnitude = clamped === -32768 ? MULAW_CLIP : -clamped;
  }
  if (magnitude > MULAW_CLIP) magnitude = MULAW_CLIP;
  magnitude += MULAW_BIAS;

  let exponent = 7;
  for (let mask = 0x4000; (magnitude & mask) === 0 && exponent > 0; exponent--, mask >>= 1) {
    // find highest set segment bit
  }

  const mantissa = (magnitude >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

/** Decodes a buffer of G.711 mu-law 8 kHz bytes into 16-bit little-endian signed PCM at 8 kHz. */
export function mulaw8kToPcm8k(mulawBuf: Buffer): Buffer {
  const out = Buffer.allocUnsafe(mulawBuf.length * 2);
  for (let i = 0; i < mulawBuf.length; i++) {
    out.writeInt16LE(mulawByteToLinear16(mulawBuf[i]), i * 2);
  }
  return out;
}

export interface UpsampleState {
  lastSample: number;
  hasLast: boolean;
}

/**
 * Decodes G.711 mu-law 8000 Hz audio to 16-bit little-endian linear PCM (linear16) at 16000 Hz mono
 * via ITU-T G.711 decoding followed by 2x linear interpolation across sample boundaries.
 */
export function mulaw8kToPcm16k(mulawBuf: Buffer, state?: UpsampleState): Buffer {
  if (mulawBuf.length === 0) return Buffer.alloc(0);
  const out = Buffer.allocUnsafe(mulawBuf.length * 4);
  let writeOffset = 0;

  let prev = state?.hasLast ? state.lastSample : mulawByteToLinear16(mulawBuf[0]);
  for (let i = 0; i < mulawBuf.length; i++) {
    const curr = mulawByteToLinear16(mulawBuf[i]);
    if (i === 0 && !state?.hasLast) {
      out.writeInt16LE(curr, writeOffset);
      out.writeInt16LE(curr, writeOffset + 2);
    } else {
      const mid = Math.round((prev + curr) / 2);
      out.writeInt16LE(mid, writeOffset);
      out.writeInt16LE(curr, writeOffset + 2);
    }
    prev = curr;
    writeOffset += 4;
  }

  if (state) {
    state.lastSample = prev;
    state.hasLast = true;
  }
  return out;
}

/** Resamples mono 16-bit little-endian PCM from `fromRate` Hz to `toRate` Hz using linear interpolation. */
export function resamplePcm16Mono(pcmBuf: Buffer, fromRate: number, toRate: number): Buffer {
  const sampleCount = Math.floor(pcmBuf.length / 2);
  if (sampleCount === 0 || fromRate <= 0 || toRate <= 0) return Buffer.alloc(0);
  if (fromRate === toRate) return Buffer.from(pcmBuf.subarray(0, sampleCount * 2));

  const ratio = fromRate / toRate;
  const outCount = Math.max(1, Math.floor(sampleCount / ratio));
  const out = Buffer.allocUnsafe(outCount * 2);

  for (let i = 0; i < outCount; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = pcmBuf.readInt16LE(Math.min(idx, sampleCount - 1) * 2);
    const s1 = pcmBuf.readInt16LE(Math.min(idx + 1, sampleCount - 1) * 2);
    const interpolated = Math.round(s0 + (s1 - s0) * frac);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, interpolated)), i * 2);
  }
  return out;
}

/** Encodes mono 16-bit little-endian PCM (at `inputSampleRate` Hz) to 8000 Hz G.711 mu-law bytes. */
export function pcm16ToMulaw8k(pcmBuf: Buffer, inputSampleRate = 8000): Buffer {
  const mono8k = inputSampleRate === 8000 ? pcmBuf : resamplePcm16Mono(pcmBuf, inputSampleRate, 8000);
  const sampleCount = Math.floor(mono8k.length / 2);
  const out = Buffer.allocUnsafe(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = linear16ToMulawByte(mono8k.readInt16LE(i * 2));
  }
  return out;
}

export interface ParsedWavAudio {
  audioFormat: number; // 1 = PCM, 7 = mu-law
  numChannels: number;
  sampleRate: number;
  bitsPerSample: number;
  data: Buffer;
}

/** Parses RIFF/WAVE container chunks cleanly to inspect true codec and extract raw audio payload bytes. */
export function parseWavBuffer(buf: Buffer): ParsedWavAudio | null {
  if (buf.length < 44) return null;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') {
    return null;
  }

  let offset = 12;
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 8000;
  let bitsPerSample = 16;
  let hasFmt = false;
  let dataChunk: Buffer | null = null;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    const bodyEnd = Math.min(buf.length, bodyStart + chunkSize);

    if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(bodyStart);
      numChannels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
      hasFmt = true;
    } else if (chunkId === 'data') {
      dataChunk = buf.subarray(bodyStart, bodyEnd);
      break;
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    offset = bodyStart + paddedSize;
  }

  if (!hasFmt || !dataChunk) return null;
  return { audioFormat, numChannels, sampleRate, bitsPerSample, data: dataChunk };
}

function downmixPcm16ToMono(pcmBuf: Buffer, channels: number): Buffer {
  if (channels <= 1) return pcmBuf;
  const frameSize = channels * 2;
  const frames = Math.floor(pcmBuf.length / frameSize);
  const out = Buffer.allocUnsafe(frames * 2);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let ch = 0; ch < channels; ch++) {
      sum += pcmBuf.readInt16LE(i * frameSize + ch * 2);
    }
    out.writeInt16LE(Math.round(sum / channels), i * 2);
  }
  return out;
}

/**
 * Normalizes TTS output buffers (WAV/PCM, WAV/mu-law, raw linear16, or raw mu-law)
 * into headerless 8000 Hz 8-bit G.711 mu-law frames compatible with Twilio Media Streams.
 */
export function convertAudioToTwilioMulaw8k(
  audioBuf: Buffer,
  options?: { declaredCodec?: 'wav' | 'mulaw' | 'linear16'; sampleRate?: number },
): Buffer {
  if (!audioBuf || audioBuf.length === 0) return Buffer.alloc(0);

  const wav = parseWavBuffer(audioBuf);
  if (wav) {
    if (wav.audioFormat === 7 && wav.bitsPerSample === 8) {
      if (wav.sampleRate === 8000) {
        return Buffer.from(wav.data);
      }
      const pcm = mulaw8kToPcm8k(wav.data);
      return pcm16ToMulaw8k(pcm, wav.sampleRate);
    }
    if (wav.audioFormat === 1 && wav.bitsPerSample === 16) {
      const monoPcm = downmixPcm16ToMono(wav.data, wav.numChannels);
      return pcm16ToMulaw8k(monoPcm, wav.sampleRate);
    }
  }

  if (options?.declaredCodec === 'linear16') {
    return pcm16ToMulaw8k(audioBuf, options.sampleRate || 8000);
  }

  // Raw headerless mu-law bytes (e.g. Sarvam output_audio_codec='mulaw', speech_sample_rate=8000)
  return Buffer.from(audioBuf);
}

/** Slices raw 8000 Hz mu-law audio into fixed-duration frame buffers (default 160 bytes = 20 ms). */
export function chunkMulawFrames(mulawBuf: Buffer, frameBytes = 160): Buffer[] {
  if (!mulawBuf || mulawBuf.length === 0) return [];
  const frames: Buffer[] = [];
  for (let i = 0; i < mulawBuf.length; i += frameBytes) {
    frames.push(mulawBuf.subarray(i, Math.min(i + frameBytes, mulawBuf.length)));
  }
  return frames;
}
