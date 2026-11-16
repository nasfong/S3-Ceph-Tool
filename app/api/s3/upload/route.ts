import { S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import https from "https";
import { NextRequest, NextResponse } from "next/server";
import { Readable } from "stream";

export const runtime = "nodejs";
export const maxDuration = 300;

// ─── Memory budget ────────────────────────────────────────────────────────────
// The request body is streamed straight into S3; a file is never held whole.
// What stays in memory is the multipart buffers: per upload, about
// (QUEUE_SIZE + 1) × partSize — parts in flight plus the one being filled.
// With 5 MiB parts that's ~15 MiB per upload, and at most MAX_CONCURRENT
// uploads run per server process, so the total stays bounded no matter how
// many users upload at once (default: 4 × ~15 MiB ≈ 60 MiB).

const MiB = 1024 * 1024;
/** S3's smallest allowed part (except the last). */
const MIN_PART_SIZE = 5 * MiB;
/** S3 allows at most 10,000 parts per object. */
const MAX_PARTS = 10_000;
/** Parts uploaded in parallel within one file. */
const QUEUE_SIZE = 2;
/** Uploads streamed at once by this process; the rest wait their turn. */
const MAX_CONCURRENT = Math.max(1, Number(process.env.UPLOAD_MAX_CONCURRENT) || 4);

/**
 * The smallest part size that still fits the file in 10,000 parts: 5 MiB up to
 * ~48 GiB, then growing in whole MiB. Unknown sizes get 10 MiB (~97 GiB max).
 */
function partSizeFor(fileSize: number): number {
  if (!Number.isFinite(fileSize) || fileSize <= 0) return 10 * MiB;
  return Math.max(MIN_PART_SIZE, Math.ceil(fileSize / MAX_PARTS / MiB) * MiB);
}

// ─── Concurrency limit ────────────────────────────────────────────────────────
// Waiting costs no memory: the body isn't read until a slot is granted, so TCP
// backpressure holds the client's bytes back.

let activeUploads = 0;
const waiting: Array<() => void> = [];

/** Resolves with a release function once an upload slot is free. */
function acquireUploadSlot(signal: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const grant = () => {
      activeUploads++;
      let released = false;
      resolve(() => {
        if (released) return;
        released = true;
        activeUploads--;
        waiting.shift()?.();
      });
    };

    if (activeUploads < MAX_CONCURRENT) {
      grant();
      return;
    }

    const onAbort = () => {
      const i = waiting.indexOf(wake);
      if (i !== -1) waiting.splice(i, 1);
      reject(new Error("Upload cancelled while waiting"));
    };
    const wake = () => {
      signal.removeEventListener("abort", onAbort);
      grant();
    };
    waiting.push(wake);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function POST(req: NextRequest) {
  let releaseSlot: (() => void) | undefined;

  try {
    const endpoint = req.headers.get("x-s3-endpoint") || "";
    const accessKeyId = req.headers.get("x-s3-access-key") || "";
    const secretAccessKey = req.headers.get("x-s3-secret-key") || "";
    const rejectUnauthorized =
      req.headers.get("x-s3-reject-unauthorized") !== "false";
    const bucket = req.headers.get("x-bucket") || "";
    const key = req.headers.get("x-key") || "";
    const contentType =
      req.headers.get("content-type") || "application/octet-stream";
    const fileName = decodeURIComponent(req.headers.get("x-file-name") || "");
    // The browser sets Content-Length from the File; x-file-size is the fallback.
    const fileSize = Number(req.headers.get("content-length") || req.headers.get("x-file-size") || 0);

    if (!req.body || !bucket || !key) {
      return NextResponse.json(
        { error: "Missing required fields: file, bucket, key" },
        { status: 400 },
      );
    }

    releaseSlot = await acquireUploadSlot(req.signal);

    const client = new S3Client({
      endpoint,
      credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: true,
      region: "us-east-1",
      requestHandler: {
        // Time allowed for a single socket to stall, not the whole upload.
        // Generous so large multipart parts on slow links don't get killed.
        requestTimeout: 0,
        connectionTimeout: 10000,
        httpsAgent: new https.Agent({
          rejectUnauthorized,
          keepAlive: true,
        }),
      },
    });

    const partSize = partSizeFor(fileSize);
    const isDev = process.env.NODE_ENV !== "production";
    if (isDev) {
      console.log("[POST /api/s3/upload] Starting upload:", {
        fileName,
        fileSize,
        partSize,
        bucket,
        key,
        activeUploads,
      });
    }

    const upload = new Upload({
      client,
      params: {
        Bucket: bucket,
        Key: key,
        // Streamed: read only as fast as parts are sent to S3.
        Body: Readable.fromWeb(req.body as unknown as import("node:stream/web").ReadableStream),
        ContentType: contentType,
      },
      queueSize: QUEUE_SIZE,
      partSize,
      leavePartsOnError: false,
    });

    // Browser cancelled (or the connection dropped): stop now and abort the
    // multipart upload, rather than leaving its buffers and parts behind.
    const onClientAbort = () => void upload.abort().catch(() => {});
    req.signal.addEventListener("abort", onClientAbort, { once: true });

    try {
      await upload.done();
    } finally {
      req.signal.removeEventListener("abort", onClientAbort);
      client.destroy();
    }

    return NextResponse.json({ success: true, key });
  } catch (err) {
    if (req.signal.aborted) {
      // Nobody is waiting for this response.
      return new NextResponse(null, { status: 499 });
    }

    console.error("[POST /api/s3/upload]", err);
    let message = "Upload failed";
    if (err instanceof Error) {
      message = err.message;
    } else if (typeof err === "object" && err !== null) {
      const errorObj = err as unknown as { message?: string; Code?: string };
      message = errorObj.message || errorObj.Code || JSON.stringify(err);
    }

    // A read-only credential fails here with a bare "Access Denied". Say what
    // actually went wrong, so the user knows it isn't a broken upload.
    const httpStatus = (err as { $metadata?: { httpStatusCode?: number } }).$metadata
      ?.httpStatusCode;
    if (httpStatus === 403 || /access denied/i.test(message)) {
      return NextResponse.json(
        { error: "You do not have permission to upload to this bucket." },
        { status: 403 },
      );
    }

    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    releaseSlot?.();
  }
}
