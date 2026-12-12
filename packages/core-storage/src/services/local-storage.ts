import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

export function normalizeFilePath(filePathOrUrl: string): string {
  if (filePathOrUrl.startsWith("file://")) {
    // Convert file:// URL to local path
    try {
      return fileURLToPath(filePathOrUrl);
    } catch {
      // Not a valid file URL (e.g. contains a stray "%"); fall back to
      // stripping the scheme so that the path can still be used.
      return filePathOrUrl.slice("file://".length);
    }
  }
  return filePathOrUrl;
}

export async function deleteLocalFile(filePathOrUrl: string): Promise<void> {
  const filePath = normalizeFilePath(filePathOrUrl);

  try {
    // Check if file exists before attempting deletion
    await fs.access(filePath);
    await fs.unlink(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // File doesn't exist, we can consider this a success
      return;
    }
    console.error("Failed to delete local file:", error);
    // Preserve the original error code (e.g. EACCES) so callers can inspect it
    const wrapped: NodeJS.ErrnoException & { cause?: unknown } = new Error(
      "Failed to delete local file"
    );
    wrapped.code = (error as NodeJS.ErrnoException).code;
    wrapped.cause = error;
    throw wrapped;
  }
}

export async function ensureDirectoryExists(
  directoryPath: string
): Promise<void> {
  try {
    await fs.mkdir(directoryPath, { recursive: true });
  } catch (error) {
    console.error("Failed to create directory:", error);
    throw new Error("Failed to create directory");
  }
}
