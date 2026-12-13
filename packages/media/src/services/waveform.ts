export interface WaveformGenerationResult {
  peaks: number[];
  duration: number;
}

export interface WavFormat {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitDepth: number;
  float: boolean;
}

export interface ParsedWav {
  format: WavFormat;
  data: Buffer;
}

const WAVE_FORMAT_PCM = 0x0001;
const WAVE_FORMAT_IEEE_FLOAT = 0x0003;
const WAVE_FORMAT_EXTENSIBLE = 0xfffe;

// Number of samples (across all channels) summarised by each min/max peak pair
const SAMPLES_PER_PEAK = 1000;

export class InvalidWavError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidWavError";
  }
}

/**
 * Parses a RIFF/WAVE buffer, returning its format and audio data. Supports
 * PCM (8/16/24/32-bit) and IEEE float (32/64-bit), including
 * WAVE_FORMAT_EXTENSIBLE files.
 */
export function parseWav(buffer: Buffer): ParsedWav {
  if (
    buffer.length < 12 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new InvalidWavError("Not a RIFF/WAVE file");
  }

  let format: WavFormat | undefined;
  let data: Buffer | undefined;
  let offset = 12;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    let chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;

    if (chunkId === "data") {
      // Streamed WAVs may have a size of 0 (or too large); use what's there
      if (chunkSize === 0 || chunkStart + chunkSize > buffer.length) {
        chunkSize = buffer.length - chunkStart;
      }
      data = buffer.subarray(chunkStart, chunkStart + chunkSize);
    } else if (chunkId === "fmt ") {
      if (chunkSize < 16 || chunkStart + 16 > buffer.length) {
        throw new InvalidWavError("Invalid fmt chunk");
      }
      let audioFormat = buffer.readUInt16LE(chunkStart);
      if (audioFormat === WAVE_FORMAT_EXTENSIBLE && chunkSize >= 26) {
        // The first two bytes of the SubFormat GUID are the actual format
        audioFormat = buffer.readUInt16LE(chunkStart + 24);
      }
      format = {
        audioFormat,
        channels: buffer.readUInt16LE(chunkStart + 2),
        sampleRate: buffer.readUInt32LE(chunkStart + 4),
        byteRate: buffer.readUInt32LE(chunkStart + 8),
        blockAlign: buffer.readUInt16LE(chunkStart + 12),
        bitDepth: buffer.readUInt16LE(chunkStart + 14),
        float: audioFormat === WAVE_FORMAT_IEEE_FLOAT,
      };
    }

    if (format && data) break;

    // Chunks are padded to an even number of bytes
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }

  if (!format) throw new InvalidWavError("Missing fmt chunk");
  if (!data) throw new InvalidWavError("Missing data chunk");

  if (format.audioFormat !== WAVE_FORMAT_PCM && !format.float) {
    throw new InvalidWavError(
      `Unsupported WAV encoding (format ${format.audioFormat})`
    );
  }
  if (format.channels < 1 || format.sampleRate < 1) {
    throw new InvalidWavError("Invalid channel count or sample rate");
  }
  const supportedDepths = format.float ? [32, 64] : [8, 16, 24, 32];
  if (!supportedDepths.includes(format.bitDepth)) {
    throw new InvalidWavError(`Unsupported bit depth: ${format.bitDepth}`);
  }

  return { format, data };
}

/**
 * Returns a function that reads the sample at a byte offset, normalised to
 * [-1, 1].
 */
function createSampleReader(
  format: WavFormat
): (buffer: Buffer, offset: number) => number {
  if (format.float) {
    return format.bitDepth === 64
      ? (b, o) => b.readDoubleLE(o)
      : (b, o) => b.readFloatLE(o);
  }
  switch (format.bitDepth) {
    case 8:
      // 8-bit WAV samples are unsigned
      return (b, o) => (b.readUInt8(o) - 128) / 128;
    case 16:
      return (b, o) => b.readInt16LE(o) / 32768;
    case 24:
      return (b, o) => b.readIntLE(o, 3) / 8388608;
    case 32:
    default:
      return (b, o) => b.readInt32LE(o) / 2147483648;
  }
}

/**
 * Generates waveform peaks (alternating max/min values, each pair summarising
 * SAMPLES_PER_PEAK samples) and the duration in seconds for a WAV buffer.
 */
export async function generateWaveformData(
  audioBuffer: Buffer
): Promise<WaveformGenerationResult> {
  const { format, data } = parseWav(audioBuffer);

  const bytesPerSample = format.bitDepth / 8;
  const blockAlign = format.blockAlign || bytesPerSample * format.channels;
  // Ignore any trailing partial frame
  const frameCount = Math.floor(data.length / blockAlign);
  const sampleCount = frameCount * format.channels;
  const readSample = createSampleReader(format);

  const peaks: number[] = [];
  let currentMax = 0;
  let currentMin = 0;
  let samplesInPeak = 0;

  for (let frame = 0; frame < frameCount; frame++) {
    const frameOffset = frame * blockAlign;
    for (let channel = 0; channel < format.channels; channel++) {
      const sample = readSample(data, frameOffset + channel * bytesPerSample);

      currentMax = Math.max(currentMax, sample);
      currentMin = Math.min(currentMin, sample);
      samplesInPeak++;

      if (samplesInPeak >= SAMPLES_PER_PEAK) {
        peaks.push(currentMax, currentMin);
        currentMax = 0;
        currentMin = 0;
        samplesInPeak = 0;
      }
    }
  }

  // Add any remaining samples
  if (samplesInPeak > 0) {
    peaks.push(currentMax, currentMin);
  }

  return {
    peaks,
    duration: sampleCount / format.channels / format.sampleRate,
  };
}
