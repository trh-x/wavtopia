import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { pathToFileURL } from "url";
import { Prisma, SourceFormat } from "@wavtopia/core-storage";
import { prisma } from "../../src/services/queue/common";

export async function createUser(
  overrides: Partial<Prisma.UserUncheckedCreateInput> = {}
) {
  const name = `user${randomUUID().slice(0, 8)}`;
  return prisma.user.create({
    data: {
      email: `${name}@example.com`,
      username: name,
      password: "x",
      freeQuotaSeconds: 3600,
      ...overrides,
    },
  });
}

export async function createTrack(
  user: { id: string },
  overrides: Partial<Prisma.TrackUncheckedCreateInput> = {}
) {
  const artist = await prisma.artist.create({ data: { name: "Artist" } });
  return prisma.track.create({
    data: {
      title: "My Track",
      primaryArtistId: artist.id,
      originalFormat: SourceFormat.XM,
      userId: user.id,
      ...overrides,
    },
  });
}

export async function createStem(
  track: { id: string },
  overrides: Partial<Prisma.StemUncheckedCreateInput> = {}
) {
  const index = await prisma.stem.count({ where: { trackId: track.id } });
  return prisma.stem.create({
    data: {
      trackId: track.id,
      index,
      name: `Stem ${index}`,
      type: "audio",
      ...overrides,
    },
  });
}

/** Writes a file into the upload directory and returns its file:// URL */
export function createUpload(name: string, content: Buffer | string = "data") {
  const filePath = path.join(process.env.UPLOAD_DIR!, `${randomUUID()}-${name}`);
  fs.writeFileSync(filePath, content);
  return pathToFileURL(filePath).href;
}

export function uploadExists(fileUrl: string) {
  return fs.existsSync(new URL(fileUrl));
}
