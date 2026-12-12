import { promisify } from "util";
import { exec } from "child_process";
import { writeFile, mkdtemp, rm, readFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";

const execAsync = promisify(exec);

/**
 * Builds the FFmpeg command that mixes the stem WAV files into one WAV file.
 */
export function buildMixCommand(stemPaths: string[], outputPath: string) {
  if (stemPaths.length === 0) {
    throw new Error("At least one stem is required to mix a track");
  }
  // For each stem input: -i stem_file.wav
  // Then use amix filter to combine them: -filter_complex "amix=inputs=N:duration=longest"
  const inputArgs = stemPaths.map((path) => `-i "${path}"`).join(" ");
  const mixFilter = `amix=inputs=${
    stemPaths.length
  }:duration=longest:weights=${stemPaths.map(() => "1").join(" ")}`;

  return `ffmpeg -loglevel error ${inputArgs} -filter_complex "${mixFilter}" -c:a pcm_s16le "${outputPath}"`;
}

// Audio mixing service to combine stems into a full track
export async function mixStemsToFullTrack(
  stems: Array<{
    buffer: Buffer;
    name: string;
  }>
): Promise<Buffer> {
  try {
    // Create temporary directory
    const tempDir = await mkdtemp(join(tmpdir(), "wavtopia-mix-"));

    try {
      // Write all stem files to temp directory
      const stemPaths: string[] = [];
      for (let i = 0; i < stems.length; i++) {
        const stemPath = join(tempDir, `stem_${i}.wav`);
        await writeFile(stemPath, stems[i].buffer);
        stemPaths.push(stemPath);
      }

      // Use FFmpeg to mix all stems together
      const outputPath = join(tempDir, "mixed_output.wav");

      // Build FFmpeg command to mix all stems
      const command = buildMixCommand(stemPaths, outputPath);

      console.log(`Mixing ${stems.length} stems with FFmpeg...`);
      const { stderr } = await execAsync(command);

      if (stderr) {
        console.error("FFmpeg mixing stderr:", stderr);
      }

      // Read the mixed output
      const mixedBuffer = await readFile(outputPath);
      console.log(`Successfully mixed ${stems.length} stems into full track`);

      return mixedBuffer;
    } finally {
      // Clean up temporary directory
      await rm(tempDir, { recursive: true, force: true });
    }
  } catch (error) {
    console.error("Error mixing stems:", error);
    throw new Error(`Failed to mix stems: ${error}`);
  }
}

/**
 * Converts an MP3 buffer to a 16-bit PCM WAV buffer.
 */
export async function convertMp3ToWav(mp3Buffer: Buffer): Promise<Buffer> {
  const tempDir = await mkdtemp(join(tmpdir(), "wavtopia-convert-"));
  try {
    const inputPath = join(tempDir, "input.mp3");
    const outputPath = join(tempDir, "output.wav");

    await writeFile(inputPath, mp3Buffer);

    const { stderr } = await execAsync(
      `ffmpeg -loglevel error -i "${inputPath}" -c:a pcm_s16le "${outputPath}"`
    );

    if (stderr) {
      console.error("MP3 to WAV conversion stderr:", stderr);
    }

    return await readFile(outputPath);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
