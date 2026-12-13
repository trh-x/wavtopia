export {
  DEFAULT_URL_EXPIRY_SECONDS,
  StorageService,
  buildAttachmentContentDisposition,
  type StorageFile,
} from "./services/storage";
export { PrismaService } from "./services/prisma";
export {
  deleteLocalFile,
  ensureDirectoryExists,
  normalizeFilePath,
} from "./services/local-storage";
export { createNotification } from "./services/notifications";
export { isFileReferencedElsewhere } from "./services/file-references";
export {
  isRetryableTransactionError,
  runTransactionWithRetry,
} from "./services/transactions";
export {
  incrementTrackQuotaSeconds,
  lockStemCharge,
  lockTrackCharge,
  transferReleasedCharges,
  type ReleasedStem,
  type ReleasedFullTrack,
} from "./services/quota-transfer";
export {
  checkUserHasCapacity,
  updateUserStorage,
  type UpdateStorageParams,
  type StorageUpdateResult,
} from "./services/user-storage";
export {
  config,
  type StorageConfig,
  type DatabaseConfig,
  type RedisConfig,
  type SharedConfig,
} from "./config";

// Re-export specific types we want to expose
export {
  Prisma,
  User,
  Role,
  SourceFormat,
  TrackStatus,
  InviteCode,
  FeatureFlag,
  Notification,
  NotificationType,
  AudioFileConversionStatus,
  DatePrecision,
  License,
  LicenseType,
  // Track event and format types
  TrackEventType,
  PlaybackSource,
  AudioFormat,
  TrackEvent,
  UserTrackActivity,
} from ".prisma/client";

export {
  type Track,
  type Stem,
  type TrackShare,
  type Genre,
  type PaginatedResponse,
  type PaginationParams,
  type TrackUsageResponse,
  type SortedCursor,
  type CursorSortValue,
  InvalidCursorError,
  encodeCursor,
  decodeCursor,
} from "./types";
export * from "./auth";
export * from "./utils/formatBytes";
export * from "./utils/formatSeconds";
