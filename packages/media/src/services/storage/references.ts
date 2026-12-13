import { isFileReferencedElsewhere as isReferenced } from "@wavtopia/core-storage";
import { prisma } from "../queue/common";
import { deleteFile } from "../storage";

/**
 * Returns true if a track or stem (other than those excluded) still
 * references the file, in which case the file must not be deleted. See
 * isFileReferencedElsewhere in core-storage.
 */
export function isFileReferencedElsewhere(
  fileUrl: string,
  exclude: { trackId?: string; stemId?: string } = {}
): Promise<boolean> {
  return isReferenced(prisma, fileUrl, exclude);
}

/**
 * Deletes those of the given files that no track or stem (other than those
 * excluded) references any more. Failures are logged rather than thrown,
 * since the database has already been updated by the time files are removed.
 */
export async function deleteUnreferencedFiles(
  fileUrls: (string | null | undefined)[],
  exclude: { trackId?: string; stemId?: string } = {}
): Promise<void> {
  const urls = [...new Set(fileUrls.filter((url): url is string => !!url))];
  for (const url of urls) {
    try {
      if (!(await isFileReferencedElsewhere(url, exclude))) {
        await deleteFile(url);
      }
    } catch (error) {
      console.error(`Error deleting file ${url}:`, error);
    }
  }
}
