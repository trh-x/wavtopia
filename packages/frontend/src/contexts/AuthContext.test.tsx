import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const me = vi.hoisted(() => vi.fn());
vi.mock("@/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/client")>();
  return { ...actual, api: { auth: { me } } };
});

import { ApiError } from "@/api/client";
import { AuthProvider, useAuth } from "./AuthContext";
import { auth } from "@/utils/auth";
import { apiRequest } from "@/api/client";

function ShowUser() {
  const { user, isLoading } = useAuth();
  if (isLoading) return <p>loading</p>;
  return <p>{user ? `user:${user.username}` : "anonymous"}</p>;
}

function renderAuth() {
  return render(
    <MemoryRouter>
      <AuthProvider>
        <ShowUser />
      </AuthProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  me.mockReset();
});

describe("AuthProvider", () => {
  it("loads the user from a stored token", async () => {
    auth.setToken("tok");
    me.mockResolvedValue({ user: { id: "1", username: "alice" } });
    renderAuth();
    expect(await screen.findByText("user:alice")).toBeInTheDocument();
  });

  it("removes a rejected token", async () => {
    auth.setToken("expired");
    me.mockRejectedValue(new ApiError("Invalid token", 401));
    renderAuth();
    expect(await screen.findByText("anonymous")).toBeInTheDocument();
    expect(auth.getToken()).toBeNull();
  });

  it("keeps the token when the server can't be reached", async () => {
    auth.setToken("valid");
    me.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderAuth();
    expect(await screen.findByText("anonymous")).toBeInTheDocument();
    expect(auth.getToken()).toBe("valid");
  });

  it("keeps the token on a server error", async () => {
    auth.setToken("valid");
    me.mockRejectedValueOnce(new ApiError("Internal server error", 500));
    renderAuth();
    await waitFor(() => expect(screen.queryByText("loading")).toBeNull());
    expect(auth.getToken()).toBe("valid");
  });

  it("logs the user out when any request finds the token expired", async () => {
    auth.setToken("tok");
    me.mockResolvedValue({ user: { id: "1", username: "alice" } });
    renderAuth();
    await screen.findByText("user:alice");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ message: "expired" }, { status: 401 }))
    );
    await act(async () => {
      await apiRequest("/tracks", { token: "tok" }).catch(() => {});
    });

    expect(screen.getByText("anonymous")).toBeInTheDocument();
    expect(auth.getToken()).toBeNull();
    vi.unstubAllGlobals();
  });
});
