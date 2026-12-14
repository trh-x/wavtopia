import { StorageFile } from "@wavtopia/core-storage";
import { ConvertedStem } from "./module-converter";
import { convertWAVToMP3 } from "./mp3-converter";
import { generateWaveformData } from "./waveform";
import { uploadFile } from "./storage";

// Converts rendered module audio to MP3 and uploads it, for a track's full
// track and stems. Shared by the track conversion job and the re-render CLI,
// so it lives outside the queue modules (importing one starts its worker).

// Utility function to upload an MP3 file
async function uploadMp3File(
  buffer: Buffer,
  filename: string,
  directory: string
): Promise<string> {
  return uploadFile(
    {
      buffer,
      originalname: `${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}.mp3`,
      mimetype: "audio/mpeg",
    } as StorageFile,
    directory
  );
}

// Utility function to process a stem
export async function processStem(
  stem: ConvertedStem,
  originalName: string,
  index: number,
  totalCount: number
): Promise<{
  name: string;
  type: string;
  index: number;
  channel: number;
  mp3Url: string;
  mp3SizeBytes: number;
  waveformData: number[];
  duration: number;
}> {
  console.log(`Processing stem ${index + 1}/${totalCount}: ${stem.name}`);

  // TODO: Make this configurable
  const kbps = 192;
  const mp3Buffer = await convertWAVToMP3(stem.buffer, kbps);
  const stemName = `${originalName}_${stem.name.replace(/[^a-z0-9]/gi, "_")}`;

  const waveformResult = await generateWaveformData(stem.buffer);
  console.log(`Generated waveform data for stem: ${stem.name}`);

  const mp3Url = await uploadMp3File(mp3Buffer, stemName, "stems/");

  console.log(`Stem ${stem.name} MP3 uploaded`);
  return {
    name: stem.name,
    type: stem.type,
    index,
    channel: stem.channel,
    mp3Url,
    mp3SizeBytes: mp3Buffer.length,
    waveformData: waveformResult.peaks,
    duration: waveformResult.duration,
  };
}

// Utility function to process full track
export async function processFullTrack(
  buffer: Buffer,
  originalName: string
): Promise<{
  mp3Url: string;
  mp3SizeBytes: number;
  waveformData: number[];
  duration: number;
}> {
  // Generate waveform data for full track
  console.log("Generating waveform data for full track...");
  const waveformResult = await generateWaveformData(buffer);
  console.log("Full track waveform data generated");

  // Convert full track to MP3
  console.log("Converting full track to MP3...");

  // TODO: Make this configurable
  const kbps = 320;
  const mp3Buffer = await convertWAVToMP3(buffer, kbps);
  console.log("Full track MP3 conversion complete");

  // Upload MP3 file
  console.log("Uploading full track MP3 file...");
  const mp3Url = await uploadMp3File(
    mp3Buffer,
    `${originalName}_full`,
    "tracks/"
  );
  console.log("Full track MP3 uploaded");

  return {
    mp3Url,
    mp3SizeBytes: mp3Buffer.length,
    waveformData: waveformResult.peaks,
    duration: waveformResult.duration,
  };
}
