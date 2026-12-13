import { config } from "../config";

export const MEDIA_SERVICE_AUTH_HEADER = "Authorization";

/**
 * Calls the media service. `path` is relative to the media service URL, e.g.
 * "/api/media/convert-audio". Adds the shared service token, when configured.
 */
export function mediaServiceFetch(
  path: string,
  init: RequestInit = {},
  services: { mediaServiceUrl: string; mediaServiceToken?: string } = config.services
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (services.mediaServiceToken) {
    headers.set(
      MEDIA_SERVICE_AUTH_HEADER,
      `Bearer ${services.mediaServiceToken}`
    );
  }
  return fetch(services.mediaServiceUrl + path, { ...init, headers });
}
