"use client";

import { useEffect, useRef, useState } from "react";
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
  jobState,
  progressOf,
  toOutcome,
  waitForDeletionJob,
  type DeletionOutcome,
  type DeletionProgress,
} from "./deletion-job";
import { S3Bucket, S3Credentials, S3ListPage, S3Object } from "./types";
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
  /**
   * Every page of one folder's listing (not its subfolders'). `prefix` is the
   * page prefix — build it with the helpers in s3-prefix.
   */
  list: (bucket: string, prefix: string) => ["list", bucket, prefix] as const,
  /** One page of it. `token` is null for the first page. */
  listPage: (bucket: string, prefix: string, token: string | null) =>
    ["list", bucket, prefix, token] as const,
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
  signal?: AbortSignal;
};

async function request<T>(
  path: string,
  creds: S3Credentials,
  { method = "GET", json, fallbackError, signal }: RequestOptions
): Promise<T> {
  const res = await fetch(path, {
    method,
    signal,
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
  // Cancelled halfway through the body: not an empty response.
  signal?.throwIfAborted();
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

export async function fetchFileList(
  creds: S3Credentials,
  bucket: string,
  prefix: string,
  token: string | null,
  signal?: AbortSignal
): Promise<S3ListPage> {
  const qs = new URLSearchParams({ bucket, ...(prefix && { prefix }), ...(token && { token }) });
  const data = await request<Partial<S3ListPage>>(`/api/s3/list?${qs}`, creds, {
    fallbackError: "Failed to fetch files",
    signal,
  });
  return { files: data.files ?? [], nextToken: data.nextToken ?? null };
}

async function fetchPresignedGetUrl(creds: S3Credentials, bucket: string, key: string) {
  const qs = new URLSearchParams({ bucket, key, action: "GetObject", expiresIn: "3600" });
  const data = await request<{ url: string }>(`/api/s3/presign?${qs}`, creds, {
    fallbackError: "Failed to generate pre-signed URL",
  });
  return data.url;
}

/**
 * The only way anything is deleted: files and folders ("…/" keys, with
 * everything under them) go to a gateway job (s3_deleteBucketObjects, sent
 * with the S3 keys), which is followed to its end.
 */
async function deleteKeys(
  creds: S3Credentials,
  bucket: string,
  keys: string[],
  onProgress: (progress: DeletionProgress) => void = () => {}
): Promise<DeletionOutcome> {
  onProgress(STARTING);
  const start = await startObjectDeletion(creds, {
    bucketName: bucket,
    files: keys.filter((k) => !k.endsWith("/")),
    folders: keys.filter((k) => k.endsWith("/")),
  });
  if (jobState(start) === "failed") {
    throw new Error(start.message || `The deletion job could not start (status ${start.status})`);
  }

  onProgress({ ...STARTING, phase: "waiting" });
  const result = await waitForDeletionJob(start.jobId, {
    fetchJob: (jobId) => fetchObjectDeletionJob(creds, jobId),
    onUpdate: (job) => onProgress(progressOf(job)),
  });
  return toOutcome(result);
}

/** Deletes one file (see deleteKeys). Rejects unless the file is gone. */
async function deleteObject(
  creds: S3Credentials,
  bucket: string,
  key: string,
  onProgress: (progress: DeletionProgress) => void
): Promise<void> {
  const outcome = await deleteKeys(creds, bucket, [key], onProgress);
  if (!outcome.finished) throw new Error(outcome.message);
  if (outcome.failures.failedObjects > 0) {
    const reason = outcome.failures.listed[0]?.reason ?? outcome.lastError;
    throw new Error(reason ? `Failed to delete file: ${reason}` : "Failed to delete file");
  }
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
    invalidateEverywhere(qc, s3Keys.list(bucket, p), { exact: false });
  }
}

type ListSnapshot = [key: QueryKey, previous: S3ListPage | undefined][];

/**
 * Applies a mutation's expected result to the folder's cached pages right away
 * and returns what to restore if the request fails.
 */
async function updateListOptimistically(
  qc: QueryClient,
  bucket: string,
  prefix: string,
  update: (page: S3ListPage, isFirst: boolean) => S3Object[]
): Promise<ListSnapshot> {
  const queryKey = s3Keys.list(bucket, prefix);
  // A refetch already in flight would land after this and undo it.
  await qc.cancelQueries({ queryKey });
  const snapshot: ListSnapshot = qc.getQueriesData<S3ListPage>({ queryKey });
  for (const [key, page] of snapshot) {
    // The token ends the key (see s3Keys.listPage); the first page has none.
    if (page) qc.setQueryData<S3ListPage>(key, { ...page, files: update(page, key[3] === null) });
  }
  return snapshot;
}

function rollbackList(qc: QueryClient, snapshot: ListSnapshot | undefined) {
  for (const [key, page] of snapshot ?? []) if (page) qc.setQueryData(key, page);
}

/**
 * Whether a key's place is on this page, listed or not. S3 orders a listing by
 * key, so it is when the key falls between the page's rows, or beyond them at
 * either end of the folder. `afterStart` says the key is known to come after
 * the page's start, as every key does on the first page.
 */
export function belongsOnPage(
  { files, nextToken }: S3ListPage,
  afterStart: boolean,
  key: string
): boolean {
  return (
    (afterStart || files.some((r) => r.Key < key)) &&
    (nextToken === null || files.some((r) => r.Key > key))
  );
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
  prefix: string,
  token: string | null
) {
  return queryOptions({
    queryKey: s3Keys.listPage(bucket, prefix, token),
    // Using the signal makes React Query cancel the request once nothing on
    // screen needs it (another page or folder was opened).
    queryFn: ({ signal }) => fetchFileList(requireCreds(creds), bucket, prefix, token, signal),
  });
}

/** One page of a folder's listing; `token` is null for the first page. */
export function useFileListQuery(
  bucket: string,
  prefix: string,
  token: string | null,
  creds: S3Credentials | null
) {
  return useQuery({
    ...fileListQueryOptions(creds, bucket, prefix, token),
    enabled: !!creds && !!bucket,
    // Turning the page keeps the old rows up until the new ones arrive. Opening
    // another folder doesn't: its rows would look like that folder's.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === bucket && previousQuery.queryKey[2] === prefix
        ? previous
        : undefined,
  });
}

/** How long the pointer rests on a folder before its listing is prefetched. */
const HOVER_DELAY_MS = 150;

/**
 * Warms the cache with a folder's first page before it's opened. Only for the
 * folder the pointer rests on: browsers run about 6 requests at a time per
 * site, so prefetching every folder passed over would hold up the one opened.
 *
 * A no-op when that page is already cached and fresh, so repeated hovers cost
 * nothing.
 */
export function usePrefetchFolder(
  bucket: string,
  creds: S3Credentials | null | undefined,
  folderKey: string
) {
  const qc = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The row can disappear under the pointer, which sends no leave event.
  useEffect(() => () => clearTimeout(timer.current), []);

  const options = fileListQueryOptions(creds, bucket, folderPagePrefix(folderKey), null);
  const load = () => {
    clearTimeout(timer.current);
    // A prefetch is best-effort: if it fails, opening the folder retries.
    if (creds) qc.query(options).catch(() => {});
  };
  const opened = useRef(false);

  return {
    /** The pointer is on the folder. */
    onEnter: () => {
      opened.current = false;
      clearTimeout(timer.current);
      timer.current = setTimeout(load, HOVER_DELAY_MS);
    },
    /** The pointer left it: stop, unless the folder is being opened. */
    onLeave: () => {
      clearTimeout(timer.current);
      if (opened.current) return;
      // "inactive": never a listing that is on screen.
      qc.cancelQueries({ queryKey: options.queryKey, exact: true, type: "inactive" });
    },
    /** The folder is being opened: its page takes over this request. */
    onOpen: () => {
      opened.current = true;
      load();
    },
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
      updateListOptimistically(qc, bucket, prefix, (page, isFirst) => {
        // Same key the server writes: encoded parent + encoded name + "/".
        const Key = `${toS3Prefix(prefix)}${encodeURIComponent(folderName)}/`;
        if (page.files.some((r) => r.Key === Key)) return page.files;
        if (!belongsOnPage(page, isFirst, Key)) return page.files;
        // A new folder is empty, so it has no date (shown as "—").
        const row: S3Object = { Key, Size: 0, LastModified: "", isFolder: true };
        return sortS3Objects([...page.files, row]);
      }),
    onError: (_err, _name, snapshot) => rollbackList(qc, snapshot),
    onSettled: () => markFolderChanged(qc, bucket, prefix),
  });
}

/**
 * A finished delete stays pending at least this long, so the confirm modal can
 * show its result even when the listing refreshes at once.
 */
const SHOW_DONE_MS = 1500;

/** That wait, which `skip` ends early: the user has closed the modal. */
function createDoneWait() {
  let end = () => {};
  return {
    start: () =>
      new Promise<void>((resolve) => {
        end = resolve;
        setTimeout(resolve, SHOW_DONE_MS);
      }),
    skip: () => end(),
  };
}

/**
 * Deletes one file, from the folder that contains it, through a gateway job
 * that `progress` follows. Once done, `skipDoneWait` settles it at once.
 */
export function useDeleteObjectMutation(creds: S3Credentials | null, bucket: string) {
  const qc = useQueryClient();
  const [progress, setProgress] = useState<DeletionProgress | null>(null);
  const [doneWait] = useState(createDoneWait);

  const mutation = useMutation({
    mutationFn: (key: string) => deleteObject(requireCreds(creds), bucket, key, setProgress),
    onMutate: (key) =>
      updateListOptimistically(qc, bucket, parentPagePrefix(key), ({ files }) =>
        files.filter((r) => r.Key !== key)
      ),
    onError: (_err, _key, snapshot) => rollbackList(qc, snapshot),
    onSettled: async (_data, err, key) => {
      markFolderChanged(qc, bucket, parentPagePrefix(key));
      if (err) {
        // A retry mustn't start by showing this attempt's result.
        setProgress(null);
        return;
      }
      await doneWait.start();
      // Last: the file's preview is still open until now, and would ask for a
      // new URL for the deleted file.
      qc.removeQueries({ queryKey: s3Keys.presign(bucket, key) });
    },
  });

  return {
    ...mutation,
    progress: mutation.isPending ? progress : null,
    skipDoneWait: doneWait.skip,
  };
}

/**
 * Delete Selected: deletes rows of the folder at `prefix` — files, and folders
 * with everything in them.
 *
 * The gateway deletes them in a job (see deleteKeys) that is polled until it
 * ends, and `progress` follows it.
 *
 * Rows aren't removed from the listing up front: a job can fail or delete only
 * part of a selection. Whatever the outcome, the listing is refetched, and the
 * mutation settles only once that refetch is done, so the rows on screen are
 * what S3 now holds. Meanwhile `progress` holds a finished job's result, for a
 * minimum time that `skipDoneWait` ends (the refetch is still waited for).
 *
 * `prefix` is passed with the keys, not to the hook: a running mutation picks
 * up the hook's latest arguments, so going Back to another folder mid-delete
 * would refresh that folder instead.
 *
 * Resolves with the outcome (which may report failed objects, or a job whose
 * end wasn't seen). Rejects when the job couldn't start or failed.
 */
export function useDeleteObjectsMutation(creds: S3Credentials | null, bucket: string) {
  const qc = useQueryClient();
  const [progress, setProgress] = useState<DeletionProgress | null>(null);
  const [doneWait] = useState(createDoneWait);

  const mutation = useMutation({
    // Not left to mutationFn, which waits while the browser is offline: until
    // then the modal would show the last delete's result as this one's.
    onMutate: () => setProgress(null),
    mutationFn: ({ keys }: { keys: string[]; prefix: string }) =>
      deleteKeys(requireCreds(creds), bucket, keys, setProgress),
    // Runs even when the job failed or its end wasn't seen: some of the
    // selection may be gone from S3 by now.
    onSettled: async (outcome, _err, { keys, prefix }) => {
      const minimumWait = outcome?.finished ? doneWait.start() : undefined;
      // Only a finished job has a result to show while the listing refreshes.
      if (!outcome?.finished) setProgress(null);
      for (const key of keys) {
        if (key.endsWith("/")) dropFolderSubtree(qc, bucket, key);
        else qc.removeQueries({ queryKey: s3Keys.presign(bucket, key) });
      }
      // Other tabs may have the deleted folders' own listings cached.
      if (keys.some((k) => k.endsWith("/"))) {
        notifyOtherTabs(s3Keys.listAll(bucket), { exact: false });
      }
      markFolderChanged(qc, bucket, prefix);
      // The selection can span pages: drop the folder's other cached pages, or
      // turning to one would show its deleted rows until it refetched.
      qc.removeQueries({ queryKey: s3Keys.list(bucket, prefix), type: "inactive" });
      // Wait for the page on screen to refetch (joining the refetch just
      // started), so the rows shown match S3 when the mutation settles.
      await qc.refetchQueries(
        { queryKey: s3Keys.list(bucket, prefix), type: "active" },
        { cancelRefetch: false }
      );
      await minimumWait;
    },
  });

  return {
    ...mutation,
    progress: mutation.isPending ? progress : null,
    skipDoneWait: doneWait.skip,
  };
}

/**
 * Uploads stream through XHR (for progress), so they only need the cache
 * step. Call once per finished batch, not per file.
 */
export function useMarkFolderChanged(bucket: string, prefix: string) {
  const qc = useQueryClient();
  return () => markFolderChanged(qc, bucket, prefix);
}
