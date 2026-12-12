import { Job, Worker } from "bullmq";
import {
  SourceFormat,
  deleteLocalFile,
  updateUserStorage,
} from "@wavtopia/core-storage";
import {
  createQueue,
  prisma,
  setupQueueMonitoring,
  standardJobOptions,
  calculateTotalQuotaSeconds,
  quotaSecondsFor,
} from "./common";
import { uploadFile, getLocalFile, deleteFile } from "../storage";
import { convertWAVToMP3 } from "../mp3-converter";
import { generateWaveformData } from "../waveform";
import { convertAudioToFormat } from "../audio-file-converter";

// Utility function to upload an MP3 file
// TODO: DRY this with duplicate functions in codebase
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
      size: buffer.length,
    },
    directory
  );
}

// Utility function to upload a FLAC file
// TODO: DRY this with duplicate functions in codebase
async function uploadFlacFile(
  buffer: Buffer,
  filename: string,
  directory: string
): Promise<string> {
  return uploadFile(
    {
      buffer,
      originalname: `${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}.flac`,
      mimetype: "audio/flac",
      size: buffer.length,
    },
    directory
  );
}

// Create queue
export const audioProcessingQueue =
  createQueue<AudioProcessingJob>("audio-processing");

// Set up monitoring
setupQueueMonitoring(audioProcessingQueue, "Audio Processing");

interface StemFileData {
  url: string;
  size: number;
  originalName: string;
  metadata: {
    name: string;
    type: string;
  };
}

interface AudioProcessingJob {
  trackId: string;
  stemFiles?: StemFileData[];
}

// Queue a track for audio processing
export async function queueAudioProcessing(
  trackId: string,
  stemFiles?: StemFileData[]
): Promise<string> {
  const job = await audioProcessingQueue.add(
    "process-audio",
    { trackId, stemFiles },
    standardJobOptions
  );
  return job.id!;
}

async function deleteLocalFiles(urls: (string | null | undefined)[]) {
  for (const url of urls) {
    if (!url) continue;
    try {
      await deleteLocalFile(url);
    } catch (error) {
      console.error(`Failed to delete local file ${url}:`, error);
    }
  }
}

async function deleteUploadedFiles(keys: string[]) {
  for (const key of keys) {
    try {
      await deleteFile(key);
    } catch (error) {
      console.error(`Failed to delete uploaded file ${key}:`, error);
    }
  }
}

// Process audio file (WAV/FLAC) - generates MP3 and waveform data
export async function audioProcessingProcessor(job: Job<AudioProcessingJob>) {
  console.log(`Processing audio job ${job.id} for track: ${job.data.trackId}`);

  const { trackId, stemFiles = [] } = job.data;

  // First check if track exists
  const track = await prisma.track.findUnique({
    where: { id: trackId },
  });

  if (!track) {
    throw new Error(`Track not found: ${trackId}`);
  }

  if (!track.originalUrl) {
    throw new Error(`Track ${trackId} has no original file URL`);
  }

  // Check if this is actually an audio file
  if (
    track.originalFormat !== SourceFormat.WAV &&
    track.originalFormat !== SourceFormat.FLAC
  ) {
    throw new Error(`Track ${trackId} is not a WAV or FLAC file`);
  }

  const user = await prisma.user.findUnique({
    where: { id: track.userId },
  });

  if (!user) {
    throw new Error(`User not found: ${track.userId}`);
  }

  // All the local upload files for this track. These are only deleted once
  // the job has finished, so that it can be retried if any step fails.
  const localFiles = [
    track.originalUrl,
    track.coverArt,
    ...stemFiles.map((stemFile) => stemFile.url),
  ];

  if (user.isOverQuota) {
    await deleteLocalFiles(localFiles);

    console.warn(
      `User ${track.userId} has exceeded their storage quota. The track will not be converted. The original file and cover art have been cleared.`
    );

    await prisma.track.update({
      where: { id: trackId },
      data: {
        originalUrl: null,
        coverArt: null,
      },
    });

    return;
  }

  const uploadedFiles: string[] = [];

  try {
    const originalFile = await getLocalFile(track.originalUrl);
    const originalName = track.title.replace(/[^a-zA-Z0-9._-]/g, "_");

    // Upload cover art if provided
    let coverArtUrl: string | undefined;
    if (track.coverArt) {
      const coverArtFile = await getLocalFile(track.coverArt);
      console.log("Uploading cover art...");
      coverArtUrl = await uploadFile(coverArtFile, "covers/");
      uploadedFiles.push(coverArtUrl);
      console.log("Cover art uploaded:", coverArtUrl);
    }

    // For audio files, we process them as a single "full track"
    // We don't extract stems since they weren't separated at upload time
    console.log("Processing audio file...");

    let wavBuffer: Buffer;
    let flacBuffer: Buffer;
    if (track.originalFormat === SourceFormat.WAV) {
      // WAV file can be used directly
      wavBuffer = originalFile.buffer;
      flacBuffer = await convertAudioToFormat(originalFile.buffer, "flac");
    } else {
      // FLAC file - convert to WAV first for processing
      console.log("Converting FLAC to WAV for processing...");
      wavBuffer = await convertAudioToFormat(originalFile.buffer, "wav");
      console.log("FLAC to WAV conversion completed");
      flacBuffer = originalFile.buffer;
    }

    // Generate MP3 from the audio file
    const kbps = 320; // High quality for uploaded audio
    const mp3Buffer = await convertWAVToMP3(wavBuffer, kbps);

    // Generate waveform data
    const waveformResult = await generateWaveformData(wavBuffer);
    console.log("Generated waveform data");

    // Upload MP3
    const mp3Url = await uploadMp3File(
      mp3Buffer,
      `${originalName}_full`,
      "tracks/"
    );
    uploadedFiles.push(mp3Url);
    console.log("Full track MP3 uploaded");

    const flacUrl = await uploadFlacFile(
      flacBuffer,
      `${originalName}_full`,
      "tracks/"
    );
    uploadedFiles.push(flacUrl);
    console.log("Full track FLAC uploaded");

    // Process stem files if provided
    const processedStems: {
      index: number;
      name: string;
      type: string;
      mp3Url: string;
      mp3SizeBytes: number;
      flacUrl: string;
      flacSizeBytes: number;
      waveformData: number[];
      duration: number;
      quotaSeconds: number;
    }[] = [];

    if (stemFiles.length > 0) {
      console.log(`Processing ${stemFiles.length} stem files...`);

      for (let i = 0; i < stemFiles.length; i++) {
        const stemFile = stemFiles[i];
        console.log(
          `Processing stem ${i + 1}/${stemFiles.length}: ${
            stemFile.metadata.name
          }`
        );

        try {
          // Get the stem file
          const stemFileData = await getLocalFile(stemFile.url);

          // Convert stem to WAV if it's FLAC
          let stemWavBuffer: Buffer;
          let stemFlacBuffer: Buffer;
          const stemExtension = stemFile.originalName
            .split(".")
            .pop()
            ?.toLowerCase();
          if (stemExtension === "flac") {
            console.log(
              `Converting FLAC stem ${stemFile.metadata.name} to WAV for processing...`
            );
            stemWavBuffer = await convertAudioToFormat(
              stemFileData.buffer,
              "wav"
            );
            stemFlacBuffer = stemFileData.buffer;
          } else {
            stemWavBuffer = stemFileData.buffer;
            stemFlacBuffer = await convertAudioToFormat(
              stemFileData.buffer,
              "flac"
            );
          }

          // Generate MP3 from the stem file
          const stemMp3Buffer = await convertWAVToMP3(stemWavBuffer, 192); // Lower quality for stems

          // Generate waveform data for stem
          const stemWaveformResult = await generateWaveformData(stemWavBuffer);

          const stemName = `${originalName}_${stemFile.metadata.name.replace(
            /[^a-z0-9]/gi,
            "_"
          )}`;

          // Upload stem MP3
          const stemMp3Url = await uploadMp3File(
            stemMp3Buffer,
            stemName,
            "stems/"
          );
          uploadedFiles.push(stemMp3Url);

          // Upload original stem file
          const stemFlacUrl = await uploadFlacFile(
            stemFlacBuffer,
            stemName,
            "stems/"
          );
          uploadedFiles.push(stemFlacUrl);

          processedStems.push({
            index: processedStems.length,
            name: stemFile.metadata.name,
            type: stemFile.metadata.type,
            mp3Url: stemMp3Url,
            mp3SizeBytes: stemMp3Buffer.length,
            flacUrl: stemFlacUrl,
            flacSizeBytes: stemFlacBuffer.length,
            waveformData: stemWaveformResult.peaks,
            duration: stemWaveformResult.duration,
            quotaSeconds: quotaSecondsFor(stemWaveformResult.duration),
          });

          console.log(`Stem ${stemFile.metadata.name} processed successfully`);
        } catch (stemError) {
          console.error(
            `Error processing stem ${stemFile.metadata.name}:`,
            stemError
          );
          // Continue processing other stems even if one fails
        }
      }
    }

    const totalQuotaSeconds = calculateTotalQuotaSeconds(
      waveformResult.duration,
      processedStems.map((stem) => stem.duration)
    );

    // Update the track, its stems and the user's storage usage together
    const notification = await prisma.$transaction(async (tx) => {
      await tx.track.update({
        where: { id: trackId },
        data: {
          originalUrl: null, // fullTrackFlacUrl is the main file URL for audio tracks
          coverArt: coverArtUrl,
          fullTrackMp3Url: mp3Url,
          mp3SizeBytes: mp3Buffer.length,
          fullTrackFlacUrl: flacUrl,
          flacSizeBytes: flacBuffer.length,
          isFlacSource: true,
          waveformData: waveformResult.peaks,
          duration: waveformResult.duration,
          totalQuotaSeconds,
          fullTrackQuotaSeconds: quotaSecondsFor(waveformResult.duration),
          stems: {
            create: processedStems,
          },
        },
      });

      const result = await updateUserStorage(
        {
          secondsChange: totalQuotaSeconds,
          userId: user.id,
        },
        tx
      );
      return result.notification;
    });

    console.log(`Audio processing completed for track ${trackId}`);

    if (notification) {
      console.warn(
        `User ${user.id} has exceeded their storage quota. Quota warning: ${notification.message}`
      );
    }

    // The uploaded copies are now referenced by the track, so the local
    // upload files (including those of any stems that failed) can be removed
    await deleteLocalFiles(localFiles);

    return {
      trackId,
      status: "completed",
      mp3Url,
      duration: waveformResult.duration,
      stemsProcessed: processedStems.length,
    };
  } catch (error) {
    console.error(`Error processing audio for track ${trackId}:`, error);

    // Remove anything uploaded by this attempt; the local files are kept so
    // that the job can be retried
    await deleteUploadedFiles(uploadedFiles);

    throw error;
  }
}

// Worker
export const worker = new Worker("audio-processing", audioProcessingProcessor, {
  connection: audioProcessingQueue.opts.connection,
  concurrency: 2,
});

worker.on("completed", (job) => {
  console.log(`Audio processing job ${job.id} completed`);
});

worker.on("failed", (job, err) => {
  console.error(`Audio processing job ${job?.id} failed:`, err);
});

// Cleanup function
export async function cleanup(): Promise<void> {
  await worker.close();
  await audioProcessingQueue.close();
}
