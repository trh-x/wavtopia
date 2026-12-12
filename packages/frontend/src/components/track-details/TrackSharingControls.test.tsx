import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { lookupByEmail, share, unshare } = vi.hoisted(() => ({
  lookupByEmail: vi.fn(),
  share: vi.fn(),
  unshare: vi.fn(),
}));
vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/client")>();
  return {
    ...actual,
    api: { users: { lookupByEmail }, track: { share, unshare } },
  };
});
vi.mock("@/pages/TrackDetails/contexts/TrackContext", () => ({
  useTrack: () => ({
    track: {
      id: "track-1",
      sharedWith: [{ userId: "u2", user: { email: "bob@example.com" } }],
    },
  }),
}));

import { ApiError } from "../../api/client";
import { TrackSharingControls } from "./TrackSharingControls";

function renderControls() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <TrackSharingControls token="tok" />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  lookupByEmail.mockReset();
  share.mockReset().mockResolvedValue({});
  unshare.mockReset().mockResolvedValue({});
});

describe("TrackSharingControls", () => {
  it("looks the user up by email and shares the track with them", async () => {
    lookupByEmail.mockResolvedValue({ id: "u3", username: "carol" });
    renderControls();
    await userEvent.type(
      screen.getByPlaceholderText(/user email/i),
      " carol@example.com "
    );
    await userEvent.click(screen.getByRole("button", { name: "Share" }));

    await waitFor(() =>
      expect(share).toHaveBeenCalledWith("track-1", ["u3"], "tok")
    );
    expect(lookupByEmail).toHaveBeenCalledWith("carol@example.com", "tok");
  });

  it("explains when there's no user with that email", async () => {
    lookupByEmail.mockRejectedValue(new ApiError("User not found", 404));
    renderControls();
    await userEvent.type(screen.getByPlaceholderText(/user email/i), "x@y.z");
    await userEvent.click(screen.getByRole("button", { name: "Share" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No user found with that email address"
    );
    expect(share).not.toHaveBeenCalled();
  });

  it("lists who the track is shared with and removes shares", async () => {
    renderControls();
    expect(screen.getByText("bob@example.com")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(unshare).toHaveBeenCalledWith("track-1", ["u2"], "tok")
    );
  });
});
