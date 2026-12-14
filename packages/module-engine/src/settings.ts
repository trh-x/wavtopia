/**
 * The settings every render uses, in the browser and on the server, so that
 * playback, downloads, the stored MP3 and the waveforms all match.
 */

/**
 * The sample rate everything renders at. Seek checkpoints are stored in
 * frames at this rate, so the browser must render at it too.
 */
export const SAMPLE_RATE = 44100;

// libopenmpt's render parameter IDs (OPENMPT_MODULE_RENDER_* in libopenmpt.h).
export const RENDER_PARAM = {
  masterGainMillibel: 1,
  stereoSeparationPercent: 2,
  interpolationFilterLength: 3,
  volumeRampingStrength: 4,
} as const;

/**
 * libopenmpt's defaults, set explicitly so that a change of default in a
 * later libopenmpt doesn't change the output unnoticed.
 */
export const RENDER_SETTINGS: Record<keyof typeof RENDER_PARAM, number> = {
  masterGainMillibel: 0,
  stereoSeparationPercent: 100,
  interpolationFilterLength: 8,
  volumeRampingStrength: -1,
};

export const CTL_SETTINGS: Record<string, string> = {
  // Restore sample positions when jumping to a row (the default).
  "seek.sync_samples": "1",
};
