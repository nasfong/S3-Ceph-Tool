"use client";

import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * Keeps open tabs in sync: when a mutation finishes in one tab (upload, delete,
 * new folder, bucket change), every other tab invalidates the same queries.
 * A listing on screen refetches right away; cached ones are marked stale and
 * refetch when next shown. Messages carry only query keys, never credentials.
 */
const CHANNEL_NAME = "storage-console:queries";

type InvalidateMessage = { type: "invalidate"; queryKey: QueryKey; exact: boolean };

let channel: BroadcastChannel | null | undefined;

const getChannel = (): BroadcastChannel | null => {
  if (channel === undefined) {
    channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL_NAME);
  }
  return channel;
};

/**
 * Tells every other open tab to invalidate `queryKey`. With `exact: false`, it
 * also covers every query under it (e.g. ["list", bucket] = all its folders).
 */
export function notifyOtherTabs(queryKey: QueryKey, { exact = true } = {}): void {
  getChannel()?.postMessage({ type: "invalidate", queryKey, exact } satisfies InvalidateMessage);
}

/**
 * Invalidates `queryKey` in this tab and in every other open tab. With
 * `exact: false`, it also covers every query under it.
 */
export function invalidateEverywhere(
  qc: QueryClient,
  queryKey: QueryKey,
  { exact = true } = {}
): void {
  qc.invalidateQueries({ queryKey, exact });
  notifyOtherTabs(queryKey, { exact });
}

/** Applies other tabs' invalidations to this tab's cache. Returns the unsubscribe. */
export function listenForOtherTabs(qc: QueryClient): () => void {
  const ch = getChannel();
  if (!ch) return () => {};

  const onMessage = (e: MessageEvent<InvalidateMessage>) => {
    if (e.data?.type === "invalidate" && Array.isArray(e.data.queryKey)) {
      qc.invalidateQueries({ queryKey: e.data.queryKey, exact: e.data.exact !== false });
    }
  };
  ch.addEventListener("message", onMessage);
  return () => ch.removeEventListener("message", onMessage);
}
