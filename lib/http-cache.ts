/**
 * Headers for GET responses of the S3 routes: never stored by the browser.
 *
 * Listings change from other tabs, other apps and direct S3 uploads, and the
 * browser's HTTP cache is shared by every tab — a cached response would show
 * old data until a hard reload. React Query is the only cache, in memory.
 */
export const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;
