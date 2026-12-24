import { S3Client, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { NextResponse, NextRequest } from "next/server";
import { isLegacyFolderMarker, sortS3Objects, toS3Prefix } from "@/lib/s3-prefix";
import { NO_STORE_HEADERS } from "@/lib/http-cache";
import { getS3Client, readS3Auth, serverTiming } from "@/lib/s3-client";

/**
 * Folders and files per page of a listing (S3 caps this at 1,000). Every folder
 * on a page costs one more S3 request, for its date.
 */
const PAGE_SIZE = 50;

const FOLDER_DATE_CONCURRENCY = 8;

/**
 * A folder's "last modified" is the newest file beneath it (subfolders
 * included), or "" when it holds no files. Only the first page (≤1000 keys) is
 * scanned so huge folders don't stall the listing.
 *
 * Folders have no size: S3 stores none, and a total over only the first 1,000
 * objects would be wrong for bigger folders.
 */
async function getFolderLastModified(
  client: S3Client,
  bucket: string,
  prefix: string,
  abortSignal: AbortSignal
): Promise<string> {
  if (abortSignal.aborted) return "";
  try {
    const res = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 1000 }),
      { abortSignal }
    );
    let latest = 0;
    for (const obj of res.Contents || []) {
      // Only real files count. Folder markers ("x/") and old ".keep"
      // placeholders date from when a folder was created, so an empty folder
      // (or one holding only empty subfolders) has no date.
      const key = obj.Key ?? "";
      if (key.endsWith("/") || isLegacyFolderMarker(key, obj.Size ?? 0)) continue;
      const t = obj.LastModified?.getTime() ?? 0;
      if (t > latest) latest = t;
    }
    return latest ? new Date(latest).toISOString() : "";
  } catch {
    // Shown as "—"; the folder itself still lists.
    return "";
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function GET(request: NextRequest) {
  // Aborts when the browser cancels, which stops the S3 requests too.
  const abortSignal = request.signal;
  try {
    const auth = readS3Auth(request);
    const { searchParams } = new URL(request.url);
    const bucket = searchParams.get("bucket");
    const prefixParam = searchParams.get("prefix") || "";
    // The `nextToken` of the page before; absent for the first page.
    const token = searchParams.get("token") || undefined;

    if (!auth) {
      return NextResponse.json(
        { error: "Missing S3 credentials or endpoint" },
        { status: 401 }
      );
    }

    if (!bucket) {
      return NextResponse.json(
        { error: "Bucket parameter required" },
        { status: 400 }
      );
    }

    // The searchParams already provides the decoded version
    // (Next.js automatically decodes URL parameters)
    // So we use the prefix as-is from searchParams
    const prefix = prefixParam;
    
    // The query param arrives decoded, but keys are stored with each segment
    // URL-encoded: folder "favicon_io (3)" is "favicon_io%20%283%29/" in S3,
    // and listing "favicon_io (3)/" would find nothing.
    const s3Prefix = toS3Prefix(prefix);

    const startedAt = performance.now();
    const client = getS3Client(auth);
    const data = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: s3Prefix,  // Use the properly encoded prefix for S3
        Delimiter: "/",
        MaxKeys: PAGE_SIZE,
        ContinuationToken: token,
      }),
      { abortSignal }
    );

    // Combine folders (CommonPrefixes) and files (Contents)
    // CommonPrefixes already include trailing "/" from S3 API
    const folderPrefixes = (data.CommonPrefixes || [])
      .map((cp) => cp.Prefix || "")
      .filter(Boolean);
    const folderDates = await mapWithConcurrency(folderPrefixes, FOLDER_DATE_CONCURRENCY, (p) =>
      getFolderLastModified(client, bucket, p, abortSignal)
    );
    const folders = folderPrefixes.map((Key, i) => ({
      Key,
      Size: 0,
      // S3 prefixes carry no date of their own; it comes from the files inside.
      // "" means none (empty folder, or the lookup failed).
      LastModified: folderDates[i],
      isFolder: true,
    }));

    const files =
      data.Contents?.filter(
        // Hide the folder's own "prefix/" marker and old ".keep" placeholders;
        // the folder still lists (empty) because its marker exists.
        (obj) => obj.Key !== s3Prefix && !isLegacyFolderMarker(obj.Key ?? "", obj.Size ?? 0)
      )
        .map((obj) => ({
          Key: obj.Key || "",
          Size: obj.Size || 0,
          LastModified: obj.LastModified?.toISOString() || new Date().toISOString(),
          ETag: obj.ETag,
          ContentType: obj.StorageClass,
          isFolder: false,
        })) || [];

    // Combine and sort: folders first, then files alphabetically. Only within
    // this page: S3 pages by key, with folders and files mixed.
    const combined = sortS3Objects([...folders, ...files]);
    const nextToken = (data.IsTruncated && data.NextContinuationToken) || null;

    return NextResponse.json(
      { files: combined, nextToken, prefix, bucket },
      { headers: { ...NO_STORE_HEADERS, ...serverTiming(startedAt) } }
    );
  } catch (err) {
    // Cancelled: nobody is waiting for this response.
    if (abortSignal.aborted) return new NextResponse(null, { status: 499 });

    console.error("S3 list error:", err);
    let errorMessage = "Failed to list S3 objects";
    if (err instanceof Error) {
      errorMessage = err.message;
    }
    return NextResponse.json(
      { error: errorMessage, details: String(err) },
      { status: 500 }
    );
  }
}