import { storage } from "./storage";

const authStorage = storage.namespace("auth");

/**
 * Reads the user ID from a JWT's payload, without verifying it. Only for
 * client-side purposes such as cache keys; the server verifies tokens.
 */
export function getTokenUserId(token: string | null): string | null {
  if (!token) return null;
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const userId = JSON.parse(json)?.userId;
    return typeof userId === "string" ? userId : null;
  } catch {
    return null;
  }
}

export const auth = {
  /**
   * Get the stored auth token
   */
  getToken: (): string | null => {
    return authStorage.get("token");
  },

  /**
   * Set the auth token
   */
  setToken: (token: string): void => {
    authStorage.set("token", token);
  },

  /**
   * Remove the auth token
   */
  removeToken: (): void => {
    authStorage.remove("token");
  },

  /**
   * Append token to URL if available, as a properly encoded query parameter
   * (preserving any existing query string and fragment)
   */
  appendTokenToUrl: (url: string): string => {
    const token = auth.getToken();
    if (!token) return url;

    const hashIndex = url.indexOf("#");
    const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
    const hash = hashIndex === -1 ? "" : url.slice(hashIndex);
    const separator = base.includes("?")
      ? base.endsWith("?") || base.endsWith("&")
        ? ""
        : "&"
      : "?";
    return `${base}${separator}token=${encodeURIComponent(token)}${hash}`;
  },
};
