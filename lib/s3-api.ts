"use client";

import { useState } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  queryOptions,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { getHeaders } from "./session";
import { invalidateEverywhere, notifyOtherTabs } from "./cross-tab";
import { fetchObjectDeletionJob, fetchS3UserDetail, startObjectDeletion } from "./graphql-s3";
import {
  STARTING,
  failureDetail,
  jobState,
  progressOf,
  toOutcome,
  waitForDeletionJob,
  type DeletionOutcome,
  type DeletionProgress,
} from "./deletion-job";
import { AuthMode, S3Bucket, S3Credentials, S3Object } from "./types";
import {
  folderPagePrefix,
  parentPagePrefix,
  prefixAndAncestors,
  sortS3Objects,
  toS3Prefix,
} from "./s3-prefix";

// ─── Query keys ───────────────────────────────────────────────────────────────

export const s3Keys = {
  /** The Keycloak user's S3 account (gateway). One user per page load. */
  userDetail: () => ["s3UserDetail"] as const,
  buckets: () => ["buckets"] as const,
  acl: (bucket: string) => ["acl", bucket] as const,
  /** Every listing in a bucket, any prefix — for dropping a deleted bucket. */
  listAll: (bucket: string) => ["list", bucket] as const,
  /** `prefix` is the page prefix — build it with the helpers in s3-prefix. */
  list: (bucket: string, prefix: string) => ["list", bucket, prefix] as const,
  presign: (bucket: string, key: string) => ["presign", bucket, key] as const,
};

export type BucketAcl = { isPublic: boolean | null };

// ─── Transport ────────────────────────────────────────────────────────────────

/** A non-2xx API response; `data` is the parsed body (e.g. `bucketNotEmpty`). */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public data: Record<string, unknown>
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type RequestOptions = {
  method?: string;
  json?: unknown;
  fallbackError: string;
};

async function request<T>(
  path: string,
  creds: S3Credentials,
  { method = "GET", json, fallbackError }: RequestOptions
): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: {
      ...getHeaders(creds),
      ...(json !== undefined && { "Content-Type": "application/json" }),
    },
    body: json !== undefined ? JSON.stringify(json) : undefined,
    // React Query is the only cache; the browser's is shared across tabs and
    // would serve one tab the response another tab already made stale.
    cache: "no-store",
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const message = (data.error as string) || (data.details as string) || fallbackError;
    throw new ApiError(message, res.status, data);
  }
  return data as T;
}

function requireCreds(creds: S3Credentials | null | undefined): S3Credentials {
  if (!creds) throw new Error("Not signed in");
  return creds;
}

// ─── Fetchers ─────────────────────────────────────────────────────────────────

export async function fetchBuckets(creds: S3Credentials) {
  const data = await request<{ buckets?: S3Bucket[] }>("/api/s3/buckets", creds, {
    fallbackError: "Failed to fetch buckets",
  });
  return data.buckets ?? [];
}

export function fetchAcl(creds: S3Credentials, bucket: string) {
  return request<BucketAcl>(`/api/s3/acl?bucket=${encodeURIComponent(bucket)}`, creds, {
    fallbackError: "Failed to fetch bucket ACL",
  });
}

export async function fetchFileList(creds: S3Credentials, bucket: string, prefix: string) {
  const qs = new URLSearchParams({ bucket, ...(prefix && { prefix }) });
  const data = await request<{ files?: S3Object[] }>(`/api/s3/list?${qs}`, creds, {
    fallbackError: "Failed to fetch files",
  });
  return data.files ?? [];
}

async function fetchPresignedGetUrl(creds: S3Credentials, bucket: string, key: string) {
  const qs = new URLSearchParams({ bucket, key, action: "GetObject", expiresIn: "3600" });
  const data = await request<{ url: string }>(`/api/s3/presign?${qs}`, creds, {
    fallbackError: "Failed to generate pre-signed URL",
  });
  return data.url;
}

function deleteObject(creds: S3Credentials, bucket: string, key: string) {
  const qs = new URLSearchParams({ bucket, key });
  return request(`/api/s3/object?${qs}`, creds, {
    method: "DELETE",
    fallbackError: "Failed to delete file",
  });
}

/**
 * Deletes files and folders ("…/" keys, recursively) in one request; the server
 * batches them into DeleteObjects calls of up to 1000 keys. For access-key
 * sessions, which have no gateway token for the deletion job.
 */
async function deleteKeysDirectly(
  creds: S3Credentials,
  bucket: string,
  keys: string[]
): Promise<DeletionOutcome> {
  const data = await request<{ deletedCount?: number; failed?: { key: string; message: string }[] }>(
    "/api/s3/delete-folder",
    creds,
    { method: "DELETE", json: { bucket, keys }, fallbackError: "Failed to delete" }
  );
  const failed = data.failed ?? [];
  return {
    finished: true,
    deletedObjects: data.deletedCount ?? 0,
    failedObjects: failed.length,
    failureDetail: failureDetail(failed),
  };
}

/** Deletes the keys through a gateway job, following it to its end. */
async function deleteKeysWithJob(
  bucket: string,
  keys: string[],
  onProgress: (progress: DeletionProgress) => void
): Promise<DeletionOutcome> {
  onProgress(STARTING);
  const start = await startObjectDeletion({
    bucketName: bucket,
    files: keys.filter((k) => !k.endsWith("/")),
    folders: keys.filter((k) => k.endsWith("/")),
  });
  if (jobState(start) === "failed") {
    throw new Error(start.message || `The deletion job could not start (status ${start.status})`);
  }

  onProgress({ ...STARTING, phase: "running" });
  const result = await waitForDeletionJob(start.jobId, {
    fetchJob: fetchObjectDeletionJob,
    onUpdate: (job) => onProgress(progressOf(job)),
  });
  return toOutcome(result);
}

// ─── Cache helpers ────────────────────────────────────────────────────────────

/**
 * Store a bucket list, plus each bucket's visibility under its own ACL key so
 * the bucket page can read it without a request of its own.
 */
export function seedBuckets(qc: QueryClient, buckets: S3Bucket[]) {
  qc.setQueryData(s3Keys.buckets(), buckets);
  for (const b of buckets) {
    if (b.isPublic !== undefined) {
      qc.setQueryData<BucketAcl>(s3Keys.acl(b.Name), { isPublic: b.isPublic });
    }
  }
}

/**
 * Objects were added to or removed from the folder at `prefix`.
 *
 * That folder's listing changed, and so did the parent listings: each shows
 * this folder (or one of its ancestors) as a row whose date comes from the
 * newest object inside it. Only the listing on screen refetches; the parents
 * are just marked stale, so they cost nothing unless you navigate back up.
 */
function markFolderChanged(qc: QueryClient, bucket: string, prefix: string) {
  // Other open tabs showing these folders refetch too.
  for (const p of prefixAndAncestors(prefix)) {
    invalidateEverywhere(qc, s3Keys.list(bucket, p));
  }
}

type ListSnapshot = { key: QueryKey; previous: S3Object[] | undefined };

/**
 * Applies a mutation's expected result to the folder listing right away and
 * returns what to restore if the request fails.
 */
async function updateListOptimistically(
  qc: QueryClient,
  bucket: string,
  prefix: string,
  update: (rows: S3Object[]) => S3Object[]
): Promise<ListSnapshot> {
  const key = s3Keys.list(bucket, prefix);
  // A refetch already in flight would land after this and undo it.
  await qc.cancelQueries({ queryKey: key, exact: true });
  const previous = qc.getQueryData<S3Object[]>(key);
  if (previous) qc.setQueryData<S3Object[]>(key, update(previous));
  return { key, previous };
}

function rollbackList(qc: QueryClient, snapshot: ListSnapshot | undefined) {
  if (snapshot?.previous) qc.setQueryData(snapshot.key, snapshot.previous);
}

/** A deleted folder's own listing and every listing below it no longer exist. */
function dropFolderSubtree(qc: QueryClient, bucket: string, folderKey: string) {
  const root = folderPagePrefix(folderKey);
  qc.removeQueries({
    predicate: ({ queryKey: [kind, b, p] }) =>
      kind === "list" && b === bucket && typeof p === "string" && p.startsWith(root),
  });
}

// ─── Queries ──────────────────────────────────────────────────────────────────

/**
 * The signed-in Keycloak user's S3 account. Every caller shares one request
 * and its cached result: `data` is the account, or null when there is none.
 * Enable it only once a Keycloak token is stored.
 */
export function useS3UserDetail(enabled: boolean) {
  return useQuery({
    queryKey: s3Keys.userDetail(),
    queryFn: () => fetchS3UserDetail(),
    enabled,
    staleTime: 5 * 60_000,
    retry: 1,
    refetchOnWindowFocus: false,
  });
}

export function useBucketsQuery(creds: S3Credentials | null) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: s3Keys.buckets(),
    queryFn: async () => {
      const buckets = await fetchBuckets(requireCreds(creds));
      // ACLs arrive with the list; give each its own cache entry.
      seedBuckets(qc, buckets);
      return buckets;
    },
    enabled: !!creds,
  });
}

export function useAclQuery(bucket: string, creds: S3Credentials | null) {
  return useQuery({
    queryKey: s3Keys.acl(bucket),
    queryFn: () => fetchAcl(requireCreds(creds), bucket),
    enabled: !!creds && !!bucket,
  });
}

function fileListQueryOptions(
  creds: S3Credentials | null | undefined,
  bucket: string,
  prefix: string
) {
  return queryOptions({
    queryKey: s3Keys.list(bucket, prefix),
    queryFn: () => fetchFileList(requireCreds(creds), bucket, prefix),
  });
}

export function useFileListQuery(bucket: string, prefix: string, creds: S3Credentials | null) {
  return useQuery({
    ...fileListQueryOptions(creds, bucket, prefix),
    enabled: !!creds && !!bucket,
  });
}

/**
 * Warm the cache for a folder before it's opened (e.g. on hover). A no-op when
 * that listing is already cached and fresh, so repeated hovers cost nothing.
 */
export function usePrefetchFolder(bucket: string, creds: S3Credentials | null | undefined) {
  const qc = useQueryClient();
  return (folderKey: string) => {
    if (!creds) return;
    // A prefetch is best-effort: if it fails, opening the folder retries.
    qc.query(fileListQueryOptions(creds, bucket, folderPagePrefix(folderKey))).catch(() => {});
  };
}

export function usePresignedUrlQuery(bucket: string, key: string, creds: S3Credentials | null) {
  return useQuery({
    queryKey: s3Keys.presign(bucket, key),
    queryFn: () => fetchPresignedGetUrl(requireCreds(creds), bucket, key),
    enabled: !!creds,
    // The URL is signed for an hour; re-sign well before it expires.
    staleTime: 30 * 60_000,
    retry: false,
  });
}

// ─── Mutations ────────────────────────────────────────────────────────────────

export function useSetBucketAclMutation(creds: S3Credentials | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ bucket, isPublic }: { bucket: string; isPublic: boolean }) =>
      request<{ isPublic: boolean }>("/api/s3/acl", requireCreds(creds), {
        method: "PUT",
        json: { bucket, isPublic },
        fallbackError: "Failed to update bucket ACL",
      }),
    // The server confirms the new value, so write it in rather than refetching.
    onSuccess: ({ isPublic }, { bucket }) => {
      qc.setQueryData<BucketAcl>(s3Keys.acl(bucket), { isPublic });
      qc.setQueryData<S3Bucket[]>(s3Keys.buckets(), (prev) =>
        prev?.map((b) => (b.Name === bucket ? { ...b, isPublic } : b))
      );
      notifyOtherTabs(s3Keys.acl(bucket));
      notifyOtherTabs(s3Keys.buckets());
    },
  });
}

export function useCreateBucketMutation(creds: S3Credentials | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (bucketName: string) =>
      request("/api/s3/buckets", requireCreds(creds), {
        method: "POST",
        json: { bucketName },
        fallbackError: "Failed to create bucket",
      }),
    onSuccess: () => invalidateEverywhere(qc, s3Keys.buckets()),
  });
}

export function useDeleteBucketMutation(creds: S3Credentials | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ bucket, force }: { bucket: string; force: boolean }) =>
      request(
        `/api/s3/buckets/${encodeURIComponent(bucket)}${force ? "?force=true" : ""}`,
        requireCreds(creds),
        { method: "DELETE", fallbackError: "Unknown error" }
      ),
    onSuccess: (_data, { bucket }) => {
      qc.setQueryData<S3Bucket[]>(s3Keys.buckets(), (prev) =>
        prev?.filter((b) => b.Name !== bucket)
      );
      qc.removeQueries({ queryKey: s3Keys.acl(bucket) });
      qc.removeQueries({ queryKey: s3Keys.listAll(bucket) });
      notifyOtherTabs(s3Keys.buckets());
      notifyOtherTabs(s3Keys.listAll(bucket), { exact: false });
    },
  });
}

export function useCreateFolderMutation(
  creds: S3Credentials | null,
  bucket: string,
  prefix: string
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (folderName: string) =>
      request("/api/s3/create-folder", requireCreds(creds), {
        method: "POST",
        json: { bucket, folderName, prefix: prefix || undefined },
        fallbackError: "Failed to create folder",
      }),
    onMutate: (folderName) =>
      updateListOptimistically(qc, bucket, prefix, (rows) => {
        // Same key the server writes: encoded parent + encoded name + "/".
        const Key = `${toS3Prefix(prefix)}${encodeURIComponent(folderName)}/`;
        if (rows.some((r) => r.Key === Key)) return rows;
        // A new folder is empty, so it has no date (shown as "—").
        const row: S3Object = { Key, Size: 0, LastModified: "", isFolder: true };
        return sortS3Objects([...rows, row]);
      }),
    onError: (_err, _name, snapshot) => rollbackList(qc, snapshot),
    onSettled: () => markFolderChanged(qc, bucket, prefix),
  });
}

/** Deletes one file, from the folder that contains it. */
export function useDeleteObjectMutation(creds: S3Credentials | null, bucket: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (key: string) => deleteObject(requireCreds(creds), bucket, key),
    onMutate: (key) =>
      updateListOptimistically(qc, bucket, parentPagePrefix(key), (rows) =>
        rows.filter((r) => r.Key !== key)
      ),
    onError: (_err, _key, snapshot) => rollbackList(qc, snapshot),
    onSuccess: (_data, key) => qc.removeQueries({ queryKey: s3Keys.presign(bucket, key) }),
    onSettled: (_data, _err, key) => markFolderChanged(qc, bucket, parentPagePrefix(key)),
  });
}

/**
 * Delete Selected: deletes rows of the folder at `prefix` — files, and folders
 * with everything in them.
 *
 * Signed in with Keycloak, the gateway deletes them in a job
 * (s3_deleteBucketObjects) that is polled until it ends, and `progress`
 * follows it. Access-key sessions delete through /api/s3/delete-folder.
 *
 * Rows aren't removed from the listing up front: a job can fail or delete only
 * part of a selection. Whatever the outcome, the listing is refetched, and the
 * mutation settles only once that refetch is done, so the rows on screen are
 * what S3 now holds.
 *
 * Resolves with the outcome (which may report failed objects, or a job whose
 * end wasn't seen). Rejects when the job couldn't start or failed.
 */
export function useDeleteObjectsMutation(
  creds: S3Credentials | null,
  mode: AuthMode,
  bucket: string,
  prefix: string
) {
  const qc = useQueryClient();
  const [progress, setProgress] = useState<DeletionProgress | null>(null);

  const mutation = useMutation({
    mutationFn: (keys: string[]) => {
      const signedIn = requireCreds(creds);
      if (mode === "keycloak") return deleteKeysWithJob(bucket, keys, setProgress);
      setProgress({ ...STARTING, phase: "running" });
      return deleteKeysDirectly(signedIn, bucket, keys);
    },
    // Runs even when the job failed or its end wasn't seen: some of the
    // selection may be gone from S3 by now.
    onSettled: async (_outcome, _err, keys) => {
      // The next delete starts from no progress, not this one's last state.
      setProgress(null);
      for (const key of keys) {
        if (key.endsWith("/")) dropFolderSubtree(qc, bucket, key);
        else qc.removeQueries({ queryKey: s3Keys.presign(bucket, key) });
      }
      // Other tabs may have the deleted folders' own listings cached.
      if (keys.some((k) => k.endsWith("/"))) {
        notifyOtherTabs(s3Keys.listAll(bucket), { exact: false });
      }
      markFolderChanged(qc, bucket, prefix);
      // Wait for the listing on screen to refetch (joining the refetch just
      // started), so the rows shown match S3 when the mutation settles.
      await qc.refetchQueries(
        { queryKey: s3Keys.list(bucket, prefix), exact: true, type: "active" },
        { cancelRefetch: false }
      );
    },
  });

  return { ...mutation, progress: mutation.isPending ? progress : null };
}

/**
 * Uploads stream through XHR (for progress), so they only need the cache
 * step. Call once per finished batch, not per file.
 */
export function useMarkFolderChanged(bucket: string, prefix: string) {
  const qc = useQueryClient();
  return () => markFolderChanged(qc, bucket, prefix);
}
