import { useState } from "react";
import { api, ApiError } from "../../api/client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { useTrack } from "@/pages/TrackDetails/contexts/TrackContext";

interface TrackSharingControlsProps {
  token: string;
}

export function TrackSharingControls({ token }: TrackSharingControlsProps) {
  const { track } = useTrack();
  const [userEmail, setUserEmail] = useState("");
  const [shareError, setShareError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const shareTrackMutation = useMutation({
    mutationFn: async (email: string) => {
      // Look up the user by email, rather than listing every user
      const user = await api.users.lookupByEmail(email, token);
      return api.track.share(track.id, [user.id], token);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["track", track.id] });
      setUserEmail("");
      setShareError(null);
    },
    onError: (error) => {
      setShareError(
        error instanceof ApiError && error.status === 404
          ? "No user found with that email address"
          : "Failed to share the track"
      );
    },
  });

  const unshareTrackMutation = useMutation({
    mutationFn: async (userIds: string[]) => {
      return api.track.unshare(track.id, userIds, token);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["track", track.id] });
    },
  });

  const handleShare = () => {
    const email = userEmail.trim();
    if (email) {
      shareTrackMutation.mutate(email);
    }
  };

  const handleUnshare = async (userId: string) => {
    await unshareTrackMutation.mutateAsync([userId]);
  };

  return (
    <div className="mt-6 space-y-4">
      <h3 className="text-lg font-semibold">Track Sharing</h3>

      <div className="flex space-x-2">
        <Input
          type="email"
          placeholder="Enter user email to share with"
          value={userEmail}
          onChange={(e) => setUserEmail(e.target.value)}
          className="flex-1"
        />
        <Button
          onClick={handleShare}
          disabled={!userEmail.trim() || shareTrackMutation.isPending}
        >
          Share
        </Button>
      </div>

      {shareError && (
        <p role="alert" className="text-sm text-red-600">
          {shareError}
        </p>
      )}

      {track.sharedWith && track.sharedWith.length > 0 && (
        <div className="mt-4">
          <h4 className="text-sm font-medium mb-2">Shared with:</h4>
          <ul className="space-y-2">
            {track.sharedWith.map((share) => (
              <li
                key={share.userId}
                className="flex items-center justify-between bg-white border border-gray-200 p-2 rounded"
              >
                <span className="text-gray-900">{share.user.email}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleUnshare(share.userId)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
