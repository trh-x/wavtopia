// Cover art formats the backend accepts. SVG is refused, as an SVG can
// contain scripts.
export const COVER_ART_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp"];

// For the `accept` attribute of file inputs
export const COVER_ART_ACCEPT = COVER_ART_EXTENSIONS.map((ext) => `.${ext}`).join(",");

export function isCoverArtFile(file: { name: string }): boolean {
  const dot = file.name.lastIndexOf(".");
  return (
    dot !== -1 &&
    COVER_ART_EXTENSIONS.includes(file.name.slice(dot + 1).toLowerCase())
  );
}
