import { promisify } from "util";
import { exec } from "child_process";
import { writeFile, mkdtemp, rm, readFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { AppError } from "../middleware/errorHandler";

const execAsync = promisify(exec);

/**
 * Builds the shell command that converts a WAV file to a CBR MP3.
 *
 * FFmpeg is piped to LAME, and LAME's output through `cat`, which ensures a
 * zero start time in the MP3. When LAME writes directly to a file, it can add
 * padding/metadata that results in a non-zero start time (e.g. 0.025057s).
 * Piping through 'cat' maintains clean stream writing, preserving the exact
 * timing of the audio data. This is crucial for accurate seeking in the
 * browser's audio player.
 * TODO: Find a better solution that doesn't require piping through 'cat'.
 *
 * `pipefail` makes the command fail if any stage of the pipeline fails
 * (otherwise only the exit status of `cat` would be checked), so it must be
 * run with bash.
 */
export function buildMp3Command(
  wavPath: string,
  mp3Path: string,
  kbps: number
): string {
  if (!Number.isInteger(kbps) || kbps <= 0) {
    throw new Error(`Invalid MP3 bitrate: ${kbps}`);
  }
  // Note, to see more output in the logs, remove the -loglevel error flag
  return `set -o pipefail; ffmpeg -loglevel error -i "${wavPath}" -f wav - | lame -b ${kbps} --cbr --noreplaygain --pad-id3v2 - | cat > "${mp3Path}"`;
}

export async function convertWAVToMP3(
  wavBuffer: Buffer,
  kbps: number
): Promise<Buffer> {
  try {
    // Create temporary directory
    const tempDir = await mkdtemp(join(tmpdir(), "wavtopia-mp3-"));
    const wavPath = join(tempDir, "input.wav");
    const mp3Path = join(tempDir, "output.mp3");

    try {
      // Write WAV file to temp directory
      await writeFile(wavPath, wavBuffer);

      // Convert to MP3 using FFmpeg piped to LAME (see buildMp3Command)
      const { stderr } = await execAsync(
        buildMp3Command(wavPath, mp3Path, kbps),
        { shell: "/bin/bash" }
      );

      if (stderr) {
        console.error("MP3 conversion stderr:", stderr);
      }

      // Read the MP3 file
      const mp3Buffer = await readFile(mp3Path);
      if (mp3Buffer.length === 0) {
        throw new Error("MP3 conversion produced an empty file");
      }
      return mp3Buffer;
    } finally {
      // Clean up temporary directory
      await rm(tempDir, { recursive: true, force: true });
    }
  } catch (error) {
    console.error("Error converting WAV to MP3:", error);
    throw new AppError(500, "Failed to convert WAV to MP3");
  }
}
