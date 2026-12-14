-- AlterTable
ALTER TABLE "tracks" ADD COLUMN     "render_engine" TEXT,
ADD COLUMN     "seek_checkpoints" JSONB;

-- AlterTable
ALTER TABLE "stems" ADD COLUMN     "channel" INTEGER;
