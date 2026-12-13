import { describe, expect, it } from "vitest";
import {
  buildPaginationQuery,
  paginationQuerySchema,
} from "../../src/routes/tracks";

const createdAt = new Date("2024-01-01T00:00:00Z");

describe("buildPaginationQuery", () => {
  it("orders by the sort field, then createdAt, then id", () => {
    const { orderBy, cursorCondition } = buildPaginationQuery(
      "title",
      "asc",
      null
    );
    expect(orderBy).toEqual([
      { title: "asc" },
      { createdAt: "asc" },
      { id: "asc" },
    ]);
    expect(cursorCondition).toEqual({});
  });

  it("puts nulls last for nullable fields", () => {
    const { orderBy } = buildPaginationQuery("duration", "desc", null);
    expect(orderBy[0]).toEqual({ duration: { sort: "desc", nulls: "last" } });
  });

  it("builds a keyset condition that includes the id tiebreaker", () => {
    const { cursorCondition } = buildPaginationQuery("title", "desc", {
      sortValue: "M",
      createdAt,
      id: "id-1",
    });
    expect(cursorCondition).toEqual({
      OR: [
        { title: { lt: "M" } },
        { title: "M", createdAt: { lt: createdAt } },
        { title: "M", createdAt, id: { lt: "id-1" } },
      ],
    });
  });

  it("includes null rows after a non-null cursor for nullable fields", () => {
    const { cursorCondition } = buildPaginationQuery("duration", "asc", {
      sortValue: 10,
      createdAt,
      id: "id-1",
    });
    expect(cursorCondition.OR).toContainEqual({ duration: null });
    expect(cursorCondition.OR).toContainEqual({ duration: { gt: 10 } });
  });

  it("only continues within null rows after a null cursor", () => {
    const { cursorCondition } = buildPaginationQuery("duration", "asc", {
      sortValue: null,
      createdAt,
      id: "id-1",
    });
    expect(cursorCondition).toEqual({
      OR: [
        { duration: null, createdAt: { gt: createdAt } },
        { duration: null, createdAt, id: { gt: "id-1" } },
      ],
    });
  });
});

describe("paginationQuerySchema", () => {
  it("coerces the limit", () => {
    expect(paginationQuerySchema.parse({ limit: "10" })).toEqual({ limit: 10 });
  });

  it.each([
    { limit: "0" },
    { limit: "101" },
    { limit: "1.5" },
    { sortField: "password" },
    { sortDirection: "up" },
  ])("rejects %j", (query) => {
    expect(paginationQuerySchema.safeParse(query).success).toBe(false);
  });
});
