import { useCallback, useRef, useState } from "react";
import { encodeS3Component, normalizePrefix } from "./s3-prefix";
import { S3Credentials, UploadItem, UploadStatus } from "./types";
import { setUploadHeaders } from "./upload-header";

// How many files upload at the same time
const UPLOAD_CONCURRENCY = 3;

export function useUpload(
  bucket: string,
  prefix: string,
  credentials: S3Credentials,
  /** Called once after a batch finishes, if at least one file was stored. */
  onBatchComplete?: () => void,
) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const runningRef = useRef(false);
  // Queued items cancelled or removed mid-batch, so their worker skips them.
  const skippedRef = useRef(new Set<string>());

  // Patch a single item by id (merges partial updates)
  const updateItem = useCallback((id: string, updates: Partial<UploadItem>) => {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...updates } : item)),
    );
  }, []);

  // ─── Add files to the queue ──────────────────────────────────────────────────
  // Builds the final S3 key for each file:
  //   encodedPrefix + encodedRelativePath
  // webkitRelativePath preserves folder structure when user uploads a folder.
  const addFiles = useCallback(
    (files: File[]) => {
      // Drop empty files unless it's the only file selected
      const filesToUpload = files.filter(
        (f) => f.size > 0 || files.length === 1,
      );
      if (filesToUpload.length === 0) return;

      // Encode each folder segment in the current prefix
      // e.g. "my folder (3)/" → "my%20folder%20%283%29/"
      const encodedPrefix = normalizePrefix(prefix)
        .split("/")
        .filter(Boolean)
        .map(encodeS3Component)
        .join("/")
        .concat(prefix ? "/" : ""); // keep trailing slash if prefix exists

      const newItems: UploadItem[] = filesToUpload.map((file) => {
        // Use folder-relative path when uploading a directory, otherwise just filename
        const relativePath = file.webkitRelativePath || file.name;

        // Encode every path segment (handles spaces, parens, special chars)
        const encodedPath = relativePath
          .split("/")
          .map((part) => (part ? encodeS3Component(part) : ""))
          .join("/");

        const key = encodedPrefix + encodedPath;
        return {
          id: crypto.randomUUID(),
          file,
          key, // final S3 object key (fully encoded)
          status: "pending" as UploadStatus,
          progress: 0,
        };
      });
      setItems((prev) => [...prev, ...newItems]);
    },
    [prefix],
  );

  // ─── Upload a single item via XHR (supports progress + cancel) ──────────────
  const uploadOne = useCallback(
    async (item: UploadItem) => {
      updateItem(item.id, { status: "uploading", progress: 0 });

      // Resolves true when stored, false when cancelled; rejects on failure.
      return new Promise<boolean>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const abort = new AbortController();

        // Store controller so cancel() can abort mid-upload
        updateItem(item.id, { abortController: abort });

        // Track upload progress
        xhr.upload.addEventListener("progress", (e) => {
          const percent = Math.round((e.loaded / e.total) * 100);

          if (e.lengthComputable) {
            updateItem(item.id, {
              progress: percent,
              status: percent === 100 ? "finishing" : "uploading",
            });
          }
        });

        xhr.addEventListener("load", () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            updateItem(item.id, { status: "done", progress: 100 });
            resolve(true);
          } else {
            const msg = tryParseError(xhr.responseText) ?? `HTTP ${xhr.status}`;
            updateItem(item.id, { status: "error", error: msg });
            reject();
          }
        });

        xhr.addEventListener("error", () => {
          updateItem(item.id, { status: "error", error: "Network error" });
          reject();
        });

        xhr.addEventListener("abort", () => {
          updateItem(item.id, { status: "cancelled", progress: 0 });
          resolve(false); // cancelled is not a failure
        });

        // Wire AbortController → XHR abort
        abort.signal.addEventListener("abort", () => xhr.abort());

        // Build multipart request

        xhr.open("POST", "/api/s3/upload");
        setUploadHeaders(xhr, item, bucket, credentials);

        xhr.send(item.file); // file is the entire body, nothing else
      });
    },
    [bucket, credentials, updateItem],
  );

  // ─── Start uploading all pending items (UPLOAD_CONCURRENCY at a time) ────────
  // A worker pool rather than fixed chunks: a slow file doesn't hold back the
  // next ones. The batch ends with one onBatchComplete call, not one per file.
  const startUpload = useCallback(async () => {
    // Later items stay "pending" while the first ones upload, so without this
    // a second click would start them a second time.
    if (runningRef.current) return;
    const pending = items.filter((i) => i.status === "pending");
    if (pending.length === 0) return;

    runningRef.current = true;
    setUploading(true);
    let next = 0;
    let uploaded = 0;
    const worker = async () => {
      while (next < pending.length) {
        const item = pending[next++];
        // Cancelled or removed while it waited in the queue.
        if (skippedRef.current.has(item.id)) continue;
        try {
          if (await uploadOne(item)) uploaded++;
        } catch {
          // Already marked as an error on the item.
        }
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.min(UPLOAD_CONCURRENCY, pending.length) }, worker),
      );
    } finally {
      runningRef.current = false;
      skippedRef.current.clear();
      setUploading(false);
      if (uploaded > 0) onBatchComplete?.();
    }
  }, [items, uploadOne, onBatchComplete]);

  // ─── Item management ─────────────────────────────────────────────────────────
  const cancel = useCallback(
    (id: string) => {
      skippedRef.current.add(id);
      items.find((i) => i.id === id)?.abortController?.abort();
      updateItem(id, { status: "cancelled", progress: 0 });
    },
    [items, updateItem],
  );

  const remove = useCallback((id: string) => {
    skippedRef.current.add(id);
    setItems((p) => p.filter((i) => i.id !== id));
  }, []);
  const clearDone = useCallback(
    () =>
      setItems((p) =>
        p.filter((i) => i.status === "pending" || i.status === "uploading"),
      ),
    [],
  );
  const clearAll = useCallback(() => setItems([]), []);

  // ─── Derived state (computed each render, no extra state needed) ──────────────
  const allDone = items.every((i) =>
    ["done", "error", "cancelled"].includes(i.status),
  );
  const hasErrors = items.some((i) => i.status === "error");
  // First failure message, so the modal can show what actually went wrong
  // (e.g. a read-only credential) instead of just marking rows failed.
  const errorMessage =
    items.find((i) => i.status === "error" && i.error)?.error ?? null;
  const totalBytes = items.reduce((sum, i) => sum + i.file.size, 0);
  const doneCount = items.filter((i) => i.status === "done").length;

  return {
    items,
    uploading,
    addFiles,
    startUpload,
    cancel,
    remove,
    clearDone,
    clearAll,
    allDone,
    hasErrors,
    errorMessage,
    totalBytes,
    doneCount,
  };
}

// ─── Utility ──────────────────────────────────────────────────────────────────
function tryParseError(responseText: string): string | null {
  try {
    return JSON.parse(responseText)?.error ?? null;
  } catch {
    return null;
  }
}
