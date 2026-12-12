-- AlterTable
ALTER TABLE "tracks" ADD COLUMN "full_track_quota_seconds" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "stems" ADD COLUMN "quota_seconds" INTEGER NOT NULL DEFAULT 0;

-- Backfill: record what each existing stem and full track was charged.
--
-- Audio on a track that isn't a fork was uploaded to it, and charged to its
-- owner. Audio on a fork may have been copied from its upstream track (and
-- not charged) or uploaded to the fork; that can't be told apart reliably from
-- the data, so it's recorded as uncharged (the column's default of 0). That
-- way a fork's owner can never be refunded more than they were charged, at
-- worst missing out on a refund for audio uploaded before this migration.
UPDATE "stems" s
SET "quota_seconds" = CEIL(s."duration")::INTEGER
FROM "tracks" t
WHERE t."id" = s."track_id"
  AND NOT t."is_fork"
  AND s."duration" IS NOT NULL;

UPDATE "tracks"
SET "full_track_quota_seconds" = CEIL("duration")::INTEGER
WHERE NOT "is_fork"
  AND "duration" IS NOT NULL;
