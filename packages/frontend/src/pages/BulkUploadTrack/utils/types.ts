export interface FileMatch {
  track: File;
  coverArt?: File;
  title: string;
  path: string;
  uploaded?: boolean;
}

export interface BulkUploadState {
  defaultArtistName: string;
  defaultLicenseId: string | undefined;
  matches: FileMatch[];
  // Index (within the current upload batch) of the track being uploaded, or
  // -1 when not uploading
  currentUploadIndex: number;
  // Number of tracks in the current upload batch
  uploadTotal: number;
  isUploading: boolean;
  // Path of the track currently being uploaded
  currentUploadPath?: string;
  uploadedTracks: string[];
  error?: string;
  unmatchedCoverArt: File[];
}

export interface DraggedCoverArt {
  sourceId: string;
  file: File;
}
