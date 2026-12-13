import { promisify } from "util";
import { exec } from "child_process";
import { writeFile, mkdtemp, rm, readdir } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { AppError } from "../middleware/errorHandler";
import { config } from "../config";
import { SourceFormat } from "@wavtopia/core-storage";

const execAsync = promisify(exec);

export interface ConvertedStem {
  name: string;
  type: string;
  buffer: Buffer;
  filename: string;
}

const MODULE_FORMATS: ReadonlySet<string> = new Set([
  SourceFormat.XM,
  SourceFormat.IT,
  SourceFormat.S3M,
  SourceFormat.MOD,
]);

/** Whether a track's original format is a tracker module (not audio). */
export function isModuleFormat(format: string | null | undefined): boolean {
  return !!format && MODULE_FORMATS.has(format);
}

interface ConversionResult {
  fullTrackWavBuffer: Buffer;
  stems: ConvertedStem[];
}

/**
 * Orders stem WAV files ("output_1.wav", "output_02.wav", ...) by their
 * numeric track number, so that "output_10.wav" comes after "output_9.wav"
 * regardless of zero padding, and returns the stem name and filename for each.
 */
export function orderStemFiles(
  files: string[]
): { sourceFile: string; trackNum: string; name: string; filename: string }[] {
  return files
    .map((file) => ({ file, match: file.match(/^output_(\d+)\.wav$/) }))
    .filter(
      (entry): entry is { file: string; match: RegExpMatchArray } =>
        entry.match !== null
    )
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]))
    .map(({ file, match }) => ({
      sourceFile: file,
      trackNum: match[1],
      name: `Track ${match[1]}`,
      filename: `track_${match[1]}.wav`,
    }));
}

async function convertFullTrack(
  moduleFormat: SourceFormat,
  modulePath: string,
  tempDir: string,
  fullTrackOutput: string
): Promise<{ stdout: string; stderr: string }> {
  // TODO: Try libxmp for mod files
  if (moduleFormat === SourceFormat.XM || moduleFormat === SourceFormat.MOD) {
    const { stdout, stderr } = await execAsync(
      `"${config.tools.milkyCliPath}" "${modulePath}" -output "${join(
        tempDir,
        fullTrackOutput
      )}"`
    );
    return { stdout, stderr };
  }

  if (moduleFormat === SourceFormat.IT || moduleFormat === SourceFormat.S3M) {
    const { stdout, stderr } = await execAsync(
      `"${config.tools.schismTrackerPath}" --headless --diskwrite="${join(
        tempDir,
        fullTrackOutput
      )}" "${modulePath}"`
    );
    return { stdout, stderr };
  }

  throw new AppError(500, `Unsupported module format: ${moduleFormat}`);
}

async function convertStems(
  moduleFormat: SourceFormat,
  modulePath: string,
  tempDir: string,
  stemsBaseName: string
): Promise<{ stdout: string; stderr: string }> {
  // TODO: Try libxmp for mod files
  if (moduleFormat === SourceFormat.XM || moduleFormat === SourceFormat.MOD) {
    const { stdout, stderr } = await execAsync(
      `"${config.tools.milkyCliPath}" "${modulePath}" -output "${join(
        tempDir,
        stemsBaseName
      )}" -multi-track`
    );
    return { stdout, stderr };
  }

  if (moduleFormat === SourceFormat.IT || moduleFormat === SourceFormat.S3M) {
    const { stdout, stderr } = await execAsync(
      `"${config.tools.schismTrackerPath}" --headless --diskwrite="${join(
        tempDir,
        stemsBaseName.replace(".wav", "_%c.wav")
      )}" "${modulePath}"`
    );
    return { stdout, stderr };
  }

  throw new AppError(500, `Unsupported module format: ${moduleFormat}`);
}

export async function convertModuleToWAV(
  moduleBuffer: Buffer,
  moduleFormat: SourceFormat
): Promise<ConversionResult> {
  try {
    // Create temporary directory
    const tempDir = await mkdtemp(join(tmpdir(), "wavtopia-"));
    const modulePath = join(tempDir, `input.${moduleFormat}`);
    const fullTrackOutput = "full_track.wav";
    const stemsBaseName = "output.wav"; // Base name for stem files (will become output_01.wav, etc.)

    try {
      // Write module file to temp directory
      await writeFile(modulePath, moduleBuffer);

      // First, convert the full track
      const { stderr: fullTrackStderr } = await convertFullTrack(
        moduleFormat,
        modulePath,
        tempDir,
        fullTrackOutput
      );

      if (fullTrackStderr) {
        console.error("Full track conversion stderr:", fullTrackStderr);
      }

      // Read the full track WAV
      const fullTrackWavBuffer = await readWavFile(
        join(tempDir, fullTrackOutput)
      );

      // Then convert individual stems
      const { stderr: stemsStderr } = await convertStems(
        moduleFormat,
        modulePath,
        tempDir,
        stemsBaseName
      );

      if (stemsStderr) {
        console.error("Stems conversion stderr:", stemsStderr);
      }

      // Find all generated stem WAV files in the temp directory, in track order
      const stemFiles = orderStemFiles(await readdir(tempDir));

      // Create stems from the WAV files
      const convertedStems: ConvertedStem[] = await Promise.all(
        stemFiles.map(async (stemFile) => ({
          name: stemFile.name, // Default name if we don't have specific track info
          type: "audio", // Default type if we don't have specific track info
          buffer: await readWavFile(join(tempDir, stemFile.sourceFile)),
          filename: stemFile.filename,
        }))
      );

      return {
        fullTrackWavBuffer,
        stems: convertedStems,
      };
    } finally {
      // Clean up temporary directory
      await rm(tempDir, { recursive: true, force: true });
    }
  } catch (error) {
    console.error("Error converting module to WAV:", error);
    // Keep specific errors (e.g. an unsupported format)
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError(500, "Failed to convert module to WAV stems");
  }
}

async function readWavFile(path: string): Promise<Buffer> {
  try {
    const { readFile } = await import("fs/promises");
    return await readFile(path);
  } catch (error) {
    console.error("Error reading WAV file:", error);
    throw new AppError(500, "Failed to read converted WAV file");
  }
}
