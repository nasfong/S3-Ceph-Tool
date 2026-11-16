import { DeleteObjectsCommand, ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { NextResponse, NextRequest } from "next/server";
import { getS3Client, readS3Auth, serverTiming } from "@/lib/s3-client";

/** DeleteObjects accepts at most 1000 keys per call. */
const BATCH_SIZE = 1000;

type DeleteFailure = { key: string; message: string };

/**
 * Deletes `keys` in one go. A key ending in "/" is a folder: it and every
 * object under it are deleted. Listing and deleting both run in pages of 1000.
 */
async function deleteKeys(client: S3Client, bucket: string, keys: string[]) {
  let deletedCount = 0;
  const failed: DeleteFailure[] = [];
  let batch: string[] = [];

  const flush = async () => {
    if (batch.length === 0) return;
    const toDelete = batch;
    batch = [];

    const res = await client.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        // Quiet: the response lists only the failures.
        Delete: { Objects: toDelete.map((Key) => ({ Key })), Quiet: true },
      })
    );
    const errors = res.Errors ?? [];
    deletedCount += toDelete.length - errors.length;
    failed.push(...errors.map((e) => ({ key: e.Key ?? "", message: e.Message ?? e.Code ?? "Delete failed" })));
  };

  const add = async (key: string) => {
    batch.push(key);
    if (batch.length === BATCH_SIZE) await flush();
  };

  for (const key of new Set(keys)) {
    if (!key.endsWith("/")) {
      await add(key);
      continue;
    }

    // A folder: everything under the prefix, including its own "prefix/" marker.
    let continuationToken: string | undefined;
    do {
      const page = await client.send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix: key, ContinuationToken: continuationToken })
      );
      for (const obj of page.Contents ?? []) {
        if (obj.Key) await add(obj.Key);
      }
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (continuationToken);
  }

  await flush();
  return { deletedCount, failed };
}

/**
 * Body: { bucket, keys: string[] } — files and folders ("…/") mixed. Used for a
 * single folder and for a bulk selection, so either is one request.
 * Responds 200 with `failed` listing any object S3 refused to delete.
 */
export async function DELETE(request: NextRequest) {
  try {
    const auth = readS3Auth(request);
    if (!auth) {
      return NextResponse.json({ error: "Missing S3 credentials or endpoint" }, { status: 401 });
    }

    const { bucket, keys } = await request.json();
    if (!bucket || !Array.isArray(keys) || keys.length === 0 || !keys.every((k) => typeof k === "string" && k)) {
      return NextResponse.json(
        { error: "bucket and a non-empty keys array are required" },
        { status: 400 }
      );
    }

    const startedAt = performance.now();
    const result = await deleteKeys(getS3Client(auth), bucket, keys);

    return NextResponse.json({ success: result.failed.length === 0, ...result }, { headers: serverTiming(startedAt) });
  } catch (err) {
    console.error("Delete error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete", details: String(err) },
      { status: 500 }
    );
  }
}
