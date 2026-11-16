// Server only: imported by route handlers.
import { createHash } from "crypto";
import https from "https";
import { S3Client } from "@aws-sdk/client-s3";
import type { NextRequest } from "next/server";

export type S3Auth = {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  rejectUnauthorized: boolean;
};

/** The S3 credentials the browser sends in headers, or null if any are missing. */
export function readS3Auth(req: NextRequest): S3Auth | null {
  const endpoint = req.headers.get("x-s3-endpoint");
  const accessKeyId = req.headers.get("x-s3-access-key");
  const secretAccessKey = req.headers.get("x-s3-secret-key");
  if (!endpoint || !accessKeyId || !secretAccessKey) return null;

  return {
    endpoint,
    accessKeyId,
    secretAccessKey,
    rejectUnauthorized: req.headers.get("x-s3-reject-unauthorized") !== "false",
  };
}

// One client per credential, reused across requests: its keep-alive agent keeps
// TLS connections to the gateway open, so a request (and each of the per-folder
// lookups inside a listing) doesn't pay a fresh TCP + TLS handshake.
const MAX_CLIENTS = 50;
const clients = new Map<string, S3Client>();

export function getS3Client(auth: S3Auth): S3Client {
  const id = createHash("sha256")
    .update([auth.endpoint, auth.accessKeyId, auth.secretAccessKey, auth.rejectUnauthorized].join("\n"))
    .digest("hex");

  const cached = clients.get(id);
  if (cached) {
    // Re-insert so the map stays in least-recently-used order.
    clients.delete(id);
    clients.set(id, cached);
    return cached;
  }

  const client = new S3Client({
    endpoint: auth.endpoint,
    credentials: { accessKeyId: auth.accessKeyId, secretAccessKey: auth.secretAccessKey },
    forcePathStyle: true,
    region: "us-east-1",
    requestHandler: {
      connectionTimeout: 5000,
      requestTimeout: 10000,
      httpsAgent: new https.Agent({ rejectUnauthorized: auth.rejectUnauthorized, keepAlive: true }),
    },
  });

  clients.set(id, client);
  if (clients.size > MAX_CLIENTS) {
    const [oldestId, oldest] = clients.entries().next().value!;
    clients.delete(oldestId);
    oldest.destroy();
  }
  return client;
}

/**
 * A Server-Timing header with the time spent talking to S3. DevTools shows it
 * under Timing, which separates S3 time from time the request sat queued.
 */
export function serverTiming(startedAt: number): Record<string, string> {
  return { "Server-Timing": `s3;dur=${(performance.now() - startedAt).toFixed(1)}` };
}
