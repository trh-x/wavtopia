-- AlterTable
ALTER TABLE "tracks" ADD COLUMN "full_track_quota_seconds" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "stems" ADD COLUMN "quota_seconds" INTEGER NOT NULL DEFAULT 0;

-- Backfill: record what each existing stem and full track was charged.
--
-- Audio is charged to the track whose upload produced it. Forks share their
-- upstream track's files until they're replaced, so audio counts as charged to
-- a track unless an older track also has the file (the one it was copied
-- from). MP3s are only produced by uploads, never by WAV/FLAC conversions, so
-- the MP3 identifies the upload (falling back to the FLAC for stems without
-- an MP3).
UPDATE "stems" s
SET "quota_seconds" = CEIL(s."duration")::INTEGER
FROM "tracks" t
WHERE t."id" = s."track_id"
  AND s."duration" IS NOT NULL
  AND COALESCE(s."mp3_url", s."flac_url") IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "stems" s2
    JOIN "tracks" t2 ON t2."id" = s2."track_id"
    WHERE s2."id" <> s."id"
      AND COALESCE(s2."mp3_url", s2."flac_url") = COALESCE(s."mp3_url", s."flac_url")
      AND t2."created_at" < t."created_at"
  );

UPDATE "tracks" t
SET "full_track_quota_seconds" = CEIL(t."duration")::INTEGER
WHERE t."duration" IS NOT NULL
  AND COALESCE(t."full_track_mp3_url", t."full_track_flac_url") IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "tracks" t2
    WHERE t2."id" <> t."id"
      AND COALESCE(t2."full_track_mp3_url", t2."full_track_flac_url")
        = COALESCE(t."full_track_mp3_url", t."full_track_flac_url")
      AND t2."created_at" < t."created_at"
  );
