import { describe, expect, it, vi } from "vitest";
import { NotificationType } from ".prisma/client";
import {
  checkUserHasCapacity,
  updateUserStorage,
} from "../../src/services/user-storage";

type FakeUser = {
  id: string;
  currentUsedQuotaSeconds: number;
  freeQuotaSeconds: number;
  paidQuotaSeconds: number;
  isOverQuota: boolean;
};

/**
 * A minimal in-memory stand-in for the parts of PrismaClient that
 * updateUserStorage uses, supporting `{ increment }` updates.
 */
function createFakePrisma(initial: FakeUser) {
  const user = { ...initial };
  const notifications: any[] = [];

  const prisma = {
    user: {
      findUniqueOrThrow: vi.fn(async () => ({ ...user })),
      update: vi.fn(async ({ data }: any) => {
        for (const [key, value] of Object.entries<any>(data)) {
          if (value && typeof value === "object" && "increment" in value) {
            (user as any)[key] += value.increment;
          } else {
            (user as any)[key] = value;
          }
        }
        return { ...user };
      }),
    },
    notification: {
      create: vi.fn(async ({ data }: any) => {
        const n = { id: `n${notifications.length + 1}`, ...data };
        notifications.push(n);
        return n;
      }),
    },
  };

  return { prisma: prisma as any, user, notifications };
}

const baseUser: FakeUser = {
  id: "u1",
  currentUsedQuotaSeconds: 100,
  freeQuotaSeconds: 600,
  paidQuotaSeconds: 0,
  isOverQuota: false,
};

describe("updateUserStorage", () => {
  it("increments usage atomically rather than writing a computed total", async () => {
    const { prisma, user } = createFakePrisma(baseUser);
    await updateUserStorage({ userId: "u1", secondsChange: 50 }, prisma);

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { currentUsedQuotaSeconds: { increment: 50 } },
    });
    expect(user.currentUsedQuotaSeconds).toBe(150);
    expect(user.isOverQuota).toBe(false);
  });

  it("does not lose concurrent updates when given a stale user object", async () => {
    const { prisma, user } = createFakePrisma(baseUser);
    // Both callers read the same initial state
    const stale = { ...baseUser };
    await Promise.all([
      updateUserStorage({ user: stale, secondsChange: 10 }, prisma),
      updateUserStorage({ user: stale, secondsChange: 20 }, prisma),
    ]);
    expect(user.currentUsedQuotaSeconds).toBe(130);
  });

  it("marks the user over quota and notifies them when crossing the quota", async () => {
    const { prisma, user, notifications } = createFakePrisma(baseUser);
    const result = await updateUserStorage(
      { userId: "u1", secondsChange: 600 },
      prisma
    );

    expect(user.isOverQuota).toBe(true);
    expect(result.user.isOverQuota).toBe(true);
    expect(notifications).toHaveLength(1);
    expect(result.notification).toMatchObject({
      userId: "u1",
      type: NotificationType.STORAGE_QUOTA_WARNING,
      metadata: { currentUsage: 700, quota: 600 },
    });
    expect(result.notification!.message).toContain("10 m");
    expect(result.notification!.message).toContain("11.7 m");
  });

  it("does not notify again when already over quota", async () => {
    const { prisma, notifications } = createFakePrisma({
      ...baseUser,
      currentUsedQuotaSeconds: 700,
      isOverQuota: true,
    });
    const result = await updateUserStorage(
      { userId: "u1", secondsChange: 10 },
      prisma
    );
    expect(result.notification).toBeUndefined();
    expect(notifications).toHaveLength(0);
  });

  it("clears the over-quota flag once usage drops back within quota", async () => {
    const { prisma, user } = createFakePrisma({
      ...baseUser,
      currentUsedQuotaSeconds: 700,
      isOverQuota: true,
    });
    await updateUserStorage({ userId: "u1", secondsChange: -200 }, prisma);
    expect(user.currentUsedQuotaSeconds).toBe(500);
    expect(user.isOverQuota).toBe(false);
  });

  it("treats usage exactly at the quota as within quota", async () => {
    const { prisma, user } = createFakePrisma(baseUser);
    await updateUserStorage({ userId: "u1", secondsChange: 500 }, prisma);
    expect(user.currentUsedQuotaSeconds).toBe(600);
    expect(user.isOverQuota).toBe(false);
  });

  it("never lets usage go below zero", async () => {
    const { prisma, user } = createFakePrisma(baseUser);
    const result = await updateUserStorage(
      { userId: "u1", secondsChange: -1000 },
      prisma
    );
    expect(user.currentUsedQuotaSeconds).toBe(0);
    expect(result.user.currentUsedQuotaSeconds).toBe(0);
  });

  it("includes paid quota in the total", async () => {
    const { prisma, user } = createFakePrisma({
      ...baseUser,
      paidQuotaSeconds: 1000,
    });
    await updateUserStorage({ userId: "u1", secondsChange: 1000 }, prisma);
    expect(user.isOverQuota).toBe(false);
  });

  it("ignores non-finite changes", async () => {
    const { prisma, user } = createFakePrisma(baseUser);
    await updateUserStorage({ userId: "u1", secondsChange: NaN }, prisma);
    expect(user.currentUsedQuotaSeconds).toBe(100);
  });
});

describe("checkUserHasCapacity", () => {
  it("returns true when the change fits exactly", async () => {
    const { prisma } = createFakePrisma(baseUser);
    await expect(
      checkUserHasCapacity({ user: baseUser, secondsChange: 500 }, prisma)
    ).resolves.toBe(true);
  });

  it("returns false when the change exceeds the quota", async () => {
    const { prisma } = createFakePrisma(baseUser);
    await expect(
      checkUserHasCapacity({ userId: "u1", secondsChange: 501 }, prisma)
    ).resolves.toBe(false);
  });
});
