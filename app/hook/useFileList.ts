import { useState } from "react";
import { S3Credentials, S3Object } from "@/lib/types";
import { useFileListQuery } from "@/lib/s3-api";

const EMPTY: S3Object[] = [];

/**
 * The file listing for one folder, plus a page-level error slot that action
 * failures (e.g. bulk delete) can write into alongside the query's own error.
 */
export function useFileList(bucket: string, prefix: string, credentials: S3Credentials | null) {
  const query = useFileListQuery(bucket, prefix, credentials);
  const [actionError, setActionError] = useState<string | null>(null);
  // Dismissing hides the current query error until a different one occurs.
  const [dismissedError, setDismissedError] = useState<Error | null>(null);

  const queryError = query.error && query.error !== dismissedError ? query.error.message : null;

  const setError = (message: string | null) => {
    setActionError(message);
    if (message === null && query.error) setDismissedError(query.error);
  };

  return {
    files: query.data ?? EMPTY,
    loading: query.isLoading,
    error: actionError ?? queryError,
    setError,
  };
}
