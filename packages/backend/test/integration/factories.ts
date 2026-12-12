import { vi } from "vitest";
import { randomUUID } from "crypto";
import {
  hashPassword,
  LicenseType,
  Prisma,
  Role,
  SourceFormat,
} from "@wavtopia/core-storage";
import { prisma } from "../../src/lib/prisma";
import { generateToken } from "../../src/services/auth";

export const DEFAULT_PASSWORD = "password123";

let counter = 0;
function unique(prefix: string) {
  counter += 1;
  return `${prefix}${counter}${randomUUID().slice(0, 6)}`;
}

export async function createUser(
  overrides: Partial<Prisma.UserUncheckedCreateInput> = {}
) {
  const name = unique("user");
  return prisma.user.create({
    data: {
      email: `${name}@example.com`,
      username: name,
      password: await hashPassword(DEFAULT_PASSWORD),
      freeQuotaSeconds: 3600,
      ...overrides,
    },
  });
}

export async function createAdmin(
  overrides: Partial<Prisma.UserUncheckedCreateInput> = {}
) {
  return createUser({ role: Role.ADMIN, ...overrides });
}

export function authHeader(user: { id: string; role: Role }) {
  return { Authorization: `Bearer ${generateToken(user)}` };
}

export async function getLicense(type: LicenseType = LicenseType.CC_BY_NC_SA) {
  return prisma.license.findFirstOrThrow({ where: { type } });
}

export async function createTrack(
  user: { id: string },
  overrides: Partial<Prisma.TrackUncheckedCreateInput> = {},
  options: { artistName?: string } = {}
) {
  const artistName = options.artistName ?? unique("Artist ");
  const artist =
    (await prisma.artist.findFirst({ where: { name: artistName } })) ??
    (await prisma.artist.create({ data: { name: artistName } }));
  const license = await getLicense();

  return prisma.track.create({
    data: {
      title: unique("Track "),
      primaryArtistId: artist.id,
      originalFormat: SourceFormat.XM,
      originalUrl: `originals/${randomUUID()}.xm`,
      fullTrackMp3Url: `tracks/${randomUUID()}.mp3`,
      userId: user.id,
      licenseId: license.id,
      ...overrides,
    },
  });
}

export async function createStem(
  track: { id: string },
  overrides: Partial<Prisma.StemUncheckedCreateInput> = {}
) {
  const count = await prisma.stem.count({ where: { trackId: track.id } });
  return prisma.stem.create({
    data: {
      trackId: track.id,
      index: count,
      name: `Stem ${count}`,
      type: "audio",
      mp3Url: `stems/${randomUUID()}.mp3`,
      ...overrides,
    },
  });
}

/**
 * Stubs the global fetch used to call the media service. Returns the mock so
 * tests can inspect calls.
 */
export function mockMediaService(
  respond: (url: string, init?: RequestInit) => Response | Promise<Response> = () =>
    Response.json({ status: "success", jobId: "job-1" }, { status: 202 })
) {
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) =>
    respond(String(input), init)
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
