import { describe, expect, it, vi } from "vitest";
import { apiEvents, ApiError, apiRequest } from "./client";
import { auth } from "@/utils/auth";
import { useToastsStore } from "@/hooks/useToasts";

function mockFetch(response: Response) {
  const fetchMock = vi.fn(async () => response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("apiRequest", () => {
  it("sends the token and content type, and returns the JSON body", async () => {
    const fetchMock = mockFetch(Response.json({ ok: true }));
    const data = await apiRequest("/things", {
      method: "POST",
      token: "tok",
      contentType: "application/json",
      body: "{}",
    });
    expect(data).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${window.location.origin}/api/things`);
    const headers = init.headers as Headers;
    expect(headers.get("Authorization")).toBe("Bearer tok");
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("merges searchParams with a query already in the endpoint", async () => {
    const fetchMock = mockFetch(Response.json({}));
    await apiRequest("/things?a=1", {
      searchParams: new URLSearchParams({ b: "2" }),
    });
    expect(fetchMock.mock.calls[0][0]).toBe(
      `${window.location.origin}/api/things?a=1&b=2`
    );
  });

  it("throws an ApiError with the status and server message", async () => {
    mockFetch(Response.json({ message: "Track not found" }, { status: 404 }));
    const error = await apiRequest("/track/x").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 404,
      message: "API request failed: Track not found",
    });
  });

  it("falls back to the status for non-JSON error bodies", async () => {
    mockFetch(new Response("<html>Bad Gateway</html>", { status: 502 }));
    await expect(apiRequest("/x")).rejects.toMatchObject({
      status: 502,
      message: "API request failed: HTTP 502",
    });
  });

  it("handles empty and 204 responses", async () => {
    mockFetch(new Response(null, { status: 204 }));
    await expect(apiRequest("/x", { method: "DELETE" })).resolves.toBeUndefined();
    mockFetch(new Response("", { status: 200 }));
    await expect(apiRequest("/x")).resolves.toBeUndefined();
    mockFetch(new Response("null", { status: 200 }));
    await expect(apiRequest("/x")).resolves.toBeNull();
  });

  it("clears the token and notifies listeners when a token is rejected", async () => {
    auth.setToken("expired");
    const listener = vi.fn();
    const unsubscribe = apiEvents.onUnauthorized(listener);
    mockFetch(Response.json({ message: "Invalid token" }, { status: 401 }));

    await expect(apiRequest("/auth/me", { token: "expired" })).rejects.toThrow();

    expect(auth.getToken()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("doesn't treat a 401 without a token as an expired session", async () => {
    auth.setToken("keep");
    const listener = vi.fn();
    const unsubscribe = apiEvents.onUnauthorized(listener);
    mockFetch(Response.json({ message: "Invalid credentials" }, { status: 401 }));

    await expect(apiRequest("/auth/login", { method: "POST" })).rejects.toThrow();

    expect(auth.getToken()).toBe("keep");
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("shows returned notifications as a toast and emits an event", async () => {
    const listener = vi.fn();
    const unsubscribe = apiEvents.onNotification(listener);
    const notification = {
      title: "Storage Quota Warning",
      message: "Over quota",
      type: "STORAGE_QUOTA_WARNING",
    };
    mockFetch(Response.json({ track: {}, notification }));

    await apiRequest("/track", { method: "POST" });

    expect(listener).toHaveBeenCalledWith(notification);
    const toasts = useToastsStore.getState().toasts.items;
    expect(toasts.at(-1)).toMatchObject({ title: "Storage Quota Warning", type: "warning" });
    unsubscribe();
  });
});
