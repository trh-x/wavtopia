/**
 * Builds a WAV file buffer for tests.
 */
export function createWav({
  sampleRate = 8000,
  channels = 1,
  bitDepth = 16,
  float = false,
  extensible = false,
  samples,
  extraChunks = [],
}: {
  sampleRate?: number;
  channels?: number;
  bitDepth?: number;
  float?: boolean;
  extensible?: boolean;
  // Interleaved samples in [-1, 1]
  samples: number[];
  extraChunks?: { id: string; data: Buffer }[];
}): Buffer {
  const bytesPerSample = bitDepth / 8;
  const blockAlign = channels * bytesPerSample;
  const data = Buffer.alloc(samples.length * bytesPerSample);

  samples.forEach((sample, i) => {
    const offset = i * bytesPerSample;
    if (float) {
      if (bitDepth === 64) data.writeDoubleLE(sample, offset);
      else data.writeFloatLE(sample, offset);
      return;
    }
    switch (bitDepth) {
      case 8:
        data.writeUInt8(Math.round(sample * 127) + 128, offset);
        break;
      case 16:
        data.writeInt16LE(Math.round(sample * 32767), offset);
        break;
      case 24:
        data.writeIntLE(Math.round(sample * 8388607), offset, 3);
        break;
      case 32:
        data.writeInt32LE(Math.round(sample * 2147483647), offset);
        break;
    }
  });

  const formatCode = float ? 3 : 1;
  const fmt = Buffer.alloc(extensible ? 40 : 16);
  fmt.writeUInt16LE(extensible ? 0xfffe : formatCode, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(sampleRate, 4);
  fmt.writeUInt32LE(sampleRate * blockAlign, 8);
  fmt.writeUInt16LE(blockAlign, 12);
  fmt.writeUInt16LE(bitDepth, 14);
  if (extensible) {
    fmt.writeUInt16LE(22, 16); // cbSize
    fmt.writeUInt16LE(bitDepth, 18); // valid bits
    fmt.writeUInt32LE(0, 20); // channel mask
    fmt.writeUInt16LE(formatCode, 24); // SubFormat GUID (first 2 bytes)
  }

  const chunk = (id: string, body: Buffer) => {
    const header = Buffer.alloc(8);
    header.write(id, 0, "ascii");
    header.writeUInt32LE(body.length, 4);
    const pad = body.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0);
    return Buffer.concat([header, body, pad]);
  };

  const body = Buffer.concat([
    Buffer.from("WAVE", "ascii"),
    chunk("fmt ", fmt),
    ...extraChunks.map((c) => chunk(c.id, c.data)),
    chunk("data", data),
  ]);

  const riff = Buffer.alloc(8);
  riff.write("RIFF", 0, "ascii");
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

/** A sine wave of the given duration */
export function sine(seconds: number, sampleRate = 8000, channels = 1) {
  const frames = Math.round(seconds * sampleRate);
  const samples: number[] = [];
  for (let i = 0; i < frames; i++) {
    const value = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    for (let c = 0; c < channels; c++) samples.push(value);
  }
  return samples;
}
