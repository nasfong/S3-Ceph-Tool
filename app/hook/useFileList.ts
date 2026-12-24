import { useState } from "react";
import { useIsMutating } from "@tanstack/react-query";
import { S3Credentials, S3Object } from "@/lib/types";
import { useFileListQuery } from "@/lib/s3-api";

const EMPTY: S3Object[] = [];

/**
 * The tokens of the pages opened in a folder, from the first page (null) to the
 * one on screen. S3 only links a page to the next one, so going back needs the
 * tokens already used.
 */
type PageTrail = (string | null)[];
const FIRST_PAGE: PageTrail = [null];

/**
 * The file listing for one folder, a page at a time, plus a page-level error
 * slot that action failures (e.g. bulk delete) can write into alongside the
 * query's own error.
 */
export function useFileList(bucket: string, prefix: string, credentials: S3Credentials | null) {
  const folder = `${bucket}/${prefix}`;

  // Kept per folder, so going back up returns to the page you left.
  const [trails, setTrails] = useState<Record<string, PageTrail>>({});
  const trail = trails[folder] ?? FIRST_PAGE;
  const setTrail = (next: PageTrail) => setTrails((prev) => ({ ...prev, [folder]: next }));

  const query = useFileListQuery(bucket, prefix, trail[trail.length - 1], credentials);
  const files = query.data?.files ?? EMPTY;
  // While a page loads, `query` still holds the page before it.
  const changingPage = query.isPlaceholderData;
  const nextToken = changingPage ? null : (query.data?.nextToken ?? null);

  // The last page was emptied (its rows were deleted): show the one before it.
  // Not during a mutation, when rows may be gone only optimistically and come
  // back if it fails. Adjusted during render.
  const mutating = useIsMutating() > 0;
  if (
    trail.length > 1 &&
    !mutating &&
    query.isSuccess &&
    !query.isFetching &&
    files.length === 0 &&
    nextToken === null
  ) {
    setTrail(trail.slice(0, -1));
  }

  const [actionError, setActionError] = useState<string | null>(null);
  // Dismissing hides the current query error until a different one occurs.
  const [dismissedError, setDismissedError] = useState<Error | null>(null);

  // An action's error is about the folder it ran in: opening another one drops
  // it, or it would hide that folder's own error. Adjusted during render.
  const [errorFolder, setErrorFolder] = useState(folder);
  if (errorFolder !== folder) {
    setErrorFolder(folder);
    setActionError(null);
  }

  const queryError = query.error && query.error !== dismissedError ? query.error.message : null;

  const setError = (message: string | null) => {
    setActionError(message);
    // Only an error that was on screen can be dismissed.
    if (message === null && actionError === null && query.error) setDismissedError(query.error);
  };

  return {
    files,
    loading: query.isLoading,
    error: actionError ?? queryError,
    setError,
    page: trail.length,
    changingPage,
    hasNextPage: nextToken !== null,
    nextPage: () => {
      if (nextToken !== null) setTrail([...trail, nextToken]);
    },
    previousPage: () => {
      if (trail.length > 1) setTrail(trail.slice(0, -1));
    },
    /** Makes a folder open on its first page, not the one it was left on. */
    forgetPage: (folderPrefix: string) =>
      setTrails((prev) => ({ ...prev, [`${bucket}/${folderPrefix}`]: FIRST_PAGE })),
  };
}
