import type {
  PaginationParams,
  Track,
  User,
  PaginatedResponse,
  License,
  TrackEventType,
  PlaybackSource,
  AudioFormat,
  TrackUsageResponse,
  Notification,
  TrackStatus,
} from "@wavtopia/core-storage";
import { useToastsStore } from "@/hooks/useToasts";
import { auth } from "@/utils/auth";
import type { DeletedTrack } from "@/pages/Admin/DeletedTracks";

// TODO: This should come from core-storage:
export const NotificationType = {
  EARLY_ACCESS_REQUEST: "EARLY_ACCESS_REQUEST",
  STORAGE_QUOTA_WARNING: "STORAGE_QUOTA_WARNING",
  STORAGE_CHARGE_TRANSFERRED: "STORAGE_CHARGE_TRANSFERRED",
};

const API_URL = "/api";

interface FetchOptions extends RequestInit {
  token?: string | null;
  searchParams?: URLSearchParams;
  contentType?: string;
}

// TODO: This should be shared from the backend package
interface TrackUsageInput {
  eventType: TrackEventType;
  playbackSource?: PlaybackSource;
  format?: AudioFormat;
  duration?: number;
}

/**
 * An error response from the API. `status` is the HTTP status code.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body?: unknown
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Listener<T> = (value: T) => void;

function createEvent<T>() {
  const listeners = new Set<Listener<T>>();
  return {
    subscribe: (listener: Listener<T>) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit: (value: T) => listeners.forEach((listener) => listener(value)),
  };
}

const notificationEvent = createEvent<Notification>();
const unauthorizedEvent = createEvent<void>();

/**
 * Events from API responses, so that other modules (e.g. the auth context and
 * notification store) can react to them without the API client depending on
 * them.
 */
export const apiEvents = {
  /** A response included a new notification */
  onNotification: notificationEvent.subscribe,
  /** A request with a token was rejected as unauthorized (e.g. it expired) */
  onUnauthorized: unauthorizedEvent.subscribe,
};

async function readJson(response: Response): Promise<unknown> {
  // 204 No Content, or an empty body
  if (response.status === 204) return undefined;
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export const apiRequest = async <T = any>(
  endpoint: string,
  fetchOptions: FetchOptions = {},
  options: { noToast?: boolean } = {}
): Promise<T> => {
  const {
    token,
    searchParams,
    contentType,
    headers: customHeaders = {},
    ...rest
  } = fetchOptions;
  const { noToast = false } = options;

  const headers = new Headers(customHeaders);
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (contentType) {
    headers.set("Content-Type", contentType);
  }

  const url = new URL(`${API_URL}${endpoint}`, window.location.origin);
  if (searchParams) {
    // Merge with (rather than replace) any query in the endpoint
    searchParams.forEach((value, key) => url.searchParams.append(key, value));
  }

  const response = await fetch(url.toString(), {
    headers,
    ...rest,
  });

  if (!response.ok) {
    const body = await readJson(response);
    const errorMessage =
      body && typeof body === "object"
        ? (body as { message?: unknown; error?: unknown }).message ??
          (body as { error?: unknown }).error
        : undefined;

    if (response.status === 401 && token) {
      // The token is no longer valid (e.g. it has expired)
      auth.removeToken();
      unauthorizedEvent.emit();
    }

    throw new ApiError(
      `API request failed: ${
        typeof errorMessage === "string" && errorMessage
          ? errorMessage
          : response.statusText || `HTTP ${response.status}`
      }`,
      response.status,
      body
    );
  }

  const data = (await readJson(response)) as T;

  // If a request returns a notification, show it as a toast and increment the unread count.
  const notification = (data as { notification?: Notification } | undefined)
    ?.notification;
  if (notification && !noToast) {
    useToastsStore.getState().toasts.addToast({
      title: notification.title,
      message: notification.message,
      type:
        notification.type === NotificationType.STORAGE_QUOTA_WARNING
          ? "warning"
          : "info",
    });
    notificationEvent.emit(notification);
  }

  return data;
};

export const api = {
  auth: {
    login: async (email: string, password: string) => {
      return apiRequest("/auth/login", {
        method: "POST",
        contentType: "application/json",
        body: JSON.stringify({ email, password }),
      });
    },

    register: async (
      email: string,
      username: string,
      password: string,
      inviteCode?: string
    ) => {
      // TODO: Rename the route to /auth/register, as the page is also called Register.
      // Will need a documentation update.
      return apiRequest("/auth/signup", {
        method: "POST",
        contentType: "application/json",
        body: JSON.stringify({ email, username, password, inviteCode }),
      });
    },

    requestEarlyAccess: async (email: string) => {
      return apiRequest("/auth/request-early-access", {
        method: "POST",
        contentType: "application/json",
        body: JSON.stringify({ email }),
      }) as Promise<{ success: boolean }>;
    },

    me: async (token: string) => {
      return apiRequest("/auth/me", { token });
    },

    getEnabledFeatures: async (token: string | null) => {
      return apiRequest("/auth/enabled-features", { token }) as Promise<{
        flags: string[];
      }>;
    },
  },

  admin: {
    getFeatureFlags: async (token: string) => {
      return apiRequest("/admin/feature-flags", { token });
    },

    createFeatureFlag: async (
      token: string,
      data: {
        name: string;
        description?: string;
        isEnabled?: boolean;
      }
    ) => {
      return apiRequest("/admin/feature-flags", {
        method: "POST",
        token,
        contentType: "application/json",
        body: JSON.stringify(data),
      });
    },

    updateFeatureFlag: async (
      token: string,
      id: string,
      data: { isEnabled?: boolean; description?: string }
    ) => {
      return apiRequest(`/admin/feature-flags/${id}`, {
        method: "PATCH",
        token,
        contentType: "application/json",
        body: JSON.stringify(data),
      });
    },

    getInviteCodes: async (token: string) => {
      return apiRequest("/admin/invite-codes", { token });
    },

    createInviteCode: async (
      token: string,
      data: { maxUses?: number; expiresAt?: Date; reference?: string }
    ) => {
      return apiRequest("/admin/invite-codes", {
        method: "POST",
        token,
        contentType: "application/json",
        body: JSON.stringify(data),
      });
    },

    updateInviteCode: async (
      token: string,
      id: string,
      data: { isActive: boolean }
    ) => {
      return apiRequest(`/admin/invite-codes/${id}`, {
        method: "PATCH",
        token,
        contentType: "application/json",
        body: JSON.stringify(data),
      });
    },
  },

  storage: {
    getQuota: async (token: string) => {
      return apiRequest("/storage/quota", { token }) as Promise<{
        freeQuotaSeconds: number;
        paidQuotaSeconds: number;
        currentUsedQuotaSeconds: number;
        totalQuotaSeconds: number;
        isOverQuota: boolean;
      }>;
    },
  },

  track: {
    get: async (id: string, token: string | null) => {
      return apiRequest(`/track/${id}`, { token }) as Promise<Track>;
    },

    share: async (id: string, userIds: string[], token: string) => {
      return apiRequest(`/track/${id}/share`, {
        method: "POST",
        token,
        contentType: "application/json",
        body: JSON.stringify({ userIds }),
      });
    },

    unshare: async (id: string, userIds: string[], token: string) => {
      return apiRequest(`/track/${id}/share`, {
        method: "DELETE",
        token,
        contentType: "application/json",
        body: JSON.stringify({ userIds }),
      });
    },

    updateVisibility: async (id: string, isPublic: boolean, token: string) => {
      return apiRequest(`/track/${id}/visibility`, {
        method: "PATCH",
        token,
        contentType: "application/json",
        body: JSON.stringify({ isPublic }),
      }) as Promise<Track>;
    },

    /**
     * The track's module, for the browser player. Fetching it isn't counted
     * as a download.
     */
    getModule: async (id: string, token: string | null): Promise<ArrayBuffer> => {
      const headers = new Headers();
      if (token) headers.set("Authorization", `Bearer ${token}`);
      const response = await fetch(`${API_URL}/track/${id}/module`, { headers });
      if (!response.ok) {
        throw new ApiError(
          `Failed to load the module: HTTP ${response.status}`,
          response.status,
          undefined
        );
      }
      return response.arrayBuffer();
    },

    recordUsage: async (
      id: string,
      data: TrackUsageInput,
      token: string | null,
      stemId?: string
    ): Promise<TrackUsageResponse> => {
      const endpoint = stemId
        ? `/track/${id}/stem/${stemId}/usage`
        : `/track/${id}/usage`;

      return apiRequest(endpoint, {
        method: "POST",
        token,
        contentType: "application/json",
        body: JSON.stringify(data),
      });
    },

    upload: async (formData: FormData, token: string) => {
      return apiRequest("/track", {
        method: "POST",
        token,
        body: formData,
      }) as Promise<{ track: Track; notification?: Notification }>;
    },

    update: async (
      id: string,
      data: {
        title: string;
        primaryArtistName: string;
        bpm?: number;
        key?: string;
        genreNames?: string[];
        description?: string;
        isExplicit: boolean;
        isPublic: boolean;
        licenseId: string;
        releaseDate?: string;
        releaseDatePrecision?: string;
      },
      token: string
    ) => {
      return apiRequest(`/track/${id}`, {
        method: "PATCH",
        token,
        contentType: "application/json",
        body: JSON.stringify(data),
      }) as Promise<Track>;
    },

    fork: async (
      id: string,
      data: {
        title?: string;
        description?: string;
        isPublic?: boolean;
      },
      token: string
    ) => {
      return apiRequest(`/track/${id}/fork`, {
        method: "POST",
        token,
        contentType: "application/json",
        body: JSON.stringify(data),
      }) as Promise<Track>;
    },

    getForks: async (id: string, token: string | null) => {
      return apiRequest(`/track/${id}/forks`, { token }) as Promise<{
        original: {
          id: string;
          title: string;
          primaryArtistName: string;
          createdAt: string;
          isPublic: boolean;
          forkCount: number;
          user: {
            id: string;
            username: string;
          };
        } | null; // null when the original is private, unshared or deleted
        forks: Array<{
          id: string;
          title: string;
          primaryArtistName: string;
          createdAt: string;
          isPublic: boolean;
          forkCount: number;
          user: {
            id: string;
            username: string;
          };
        }>;
        total: number;
      }>;
    },

    replaceAudio: async (id: string, formData: FormData, token: string) => {
      return apiRequest(`/track/${id}/audio`, {
        method: "PATCH",
        token,
        body: formData,
      }) as Promise<{ message: string; track: Track }>;
    },
  },

  stem: {
    create: async (trackId: string, data: FormData, token: string) => {
      return apiRequest(`/track/${trackId}/stem`, {
        method: "POST",
        token,
        body: data,
      });
    },

    update: async (
      trackId: string,
      stemId: string,
      data: FormData,
      token: string
    ) => {
      return apiRequest(`/track/${trackId}/stem/${stemId}`, {
        method: "PATCH",
        token,
        body: data,
      });
    },

    delete: async (trackId: string, stemId: string, token: string) => {
      return apiRequest(`/track/${trackId}/stem/${stemId}`, {
        method: "DELETE",
        token,
      });
    },
  },

  tracks: {
    list: async (
      token: string,
      params?: PaginationParams & {
        sortField?: string;
        sortDirection?: "asc" | "desc";
      }
    ) => {
      const searchParams = new URLSearchParams();
      if (params?.cursor) searchParams.set("cursor", params.cursor);
      if (params?.limit) searchParams.set("limit", params.limit.toString());
      if (params?.sortField) searchParams.set("sortField", params.sortField);
      if (params?.sortDirection)
        searchParams.set("sortDirection", params.sortDirection);

      return apiRequest("/tracks", { token, searchParams }) as Promise<
        PaginatedResponse<Track>
      >;
    },

    listPublic: async (params?: PaginationParams) => {
      const searchParams = new URLSearchParams();
      if (params?.cursor) searchParams.set("cursor", params.cursor);
      if (params?.limit) searchParams.set("limit", params.limit.toString());

      return apiRequest("/tracks/public", { searchParams }) as Promise<
        PaginatedResponse<Track>
      >;
    },

    listShared: async (token: string, params?: PaginationParams) => {
      const searchParams = new URLSearchParams();
      if (params?.cursor) searchParams.set("cursor", params.cursor);
      if (params?.limit) searchParams.set("limit", params.limit.toString());

      return apiRequest("/tracks/shared", { token, searchParams }) as Promise<
        PaginatedResponse<Track>
      >;
    },

    listAvailable: async (token: string, params?: PaginationParams) => {
      const searchParams = new URLSearchParams();
      if (params?.cursor) searchParams.set("cursor", params.cursor);
      if (params?.limit) searchParams.set("limit", params.limit.toString());

      return apiRequest("/tracks/available", {
        token,
        searchParams,
      }) as Promise<PaginatedResponse<Track>>;
    },

    delete: async (trackIds: string | string[], token: string) => {
      const ids = Array.isArray(trackIds) ? trackIds : [trackIds];
      return apiRequest("/tracks", {
        method: "DELETE",
        token,
        contentType: "application/json",
        body: JSON.stringify({ trackIds: ids }),
      });
    },

    getDeletedTracks: async (
      token: string,
      params: PaginationParams & {
        status: TrackStatus | "ALL";
        sortField?: string;
        sortDirection?: "asc" | "desc";
      }
    ) => {
      const searchParams = new URLSearchParams({
        limit: String(params.limit ?? 20),
      });
      if (params.status !== "ALL") {
        searchParams.set("status", params.status);
      }
      if (params.cursor) {
        searchParams.set("cursor", params.cursor);
      }
      if (params.sortField) {
        searchParams.set("sortField", params.sortField);
      }
      if (params.sortDirection) {
        searchParams.set("sortDirection", params.sortDirection);
      }
      return apiRequest<{
        items: DeletedTrack[];
        metadata: { hasNextPage: boolean; nextCursor?: string };
      }>(`/tracks/deleted`, {
        token,
        searchParams,
      });
    },

    getDeletedTracksCount: async (
      token: string,
      { status }: { status: TrackStatus | "ALL" }
    ) => {
      const searchParams = new URLSearchParams();
      if (status !== "ALL") {
        searchParams.set("status", status);
      }
      return apiRequest<{ count: number }>(`/tracks/deleted/count`, {
        token,
        searchParams,
      });
    },
  },

  licenses: {
    get: async (id: string) => {
      return apiRequest(`/licenses/${id}`) as Promise<License>;
    },
  },

  users: {
    /**
     * Find a user by their email address. Only their public profile (id and
     * username) is returned.
     */
    lookupByEmail: async (email: string, token: string) => {
      return apiRequest("/auth/users/lookup", {
        token,
        searchParams: new URLSearchParams({ email }),
      }) as Promise<Pick<User, "id" | "username">>;
    },
  },

  notifications: {
    getNotifications: async (
      token: string,
      {
        limit,
        offset,
        includeRead,
      }: { limit?: number; offset?: number; includeRead?: boolean } = {}
    ) => {
      const params = new URLSearchParams();
      if (limit) params.append("limit", limit.toString());
      if (offset) params.append("offset", offset.toString());
      if (includeRead) params.append("includeRead", "true");

      return apiRequest(`/notifications?${params.toString()}`, { token });
    },

    getUnreadCount: async (token: string) => {
      return apiRequest("/notifications/unread-count", { token });
    },

    markAsRead: async (token: string, notificationId: string) => {
      return apiRequest(
        `/notifications/${notificationId}/read`,
        {
          method: "POST",
          token,
        },
        {
          noToast: true,
        }
      );
    },

    markAllAsRead: async (token: string) => {
      return apiRequest("/notifications/mark-all-read", {
        method: "POST",
        token,
      });
    },
  },
};
