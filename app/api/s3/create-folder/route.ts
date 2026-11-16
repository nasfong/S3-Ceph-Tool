import { PutObjectCommand } from "@aws-sdk/client-s3";
import { NextResponse, NextRequest } from "next/server";
import { getS3Client, readS3Auth, serverTiming } from "@/lib/s3-client";
import { toS3Prefix } from "@/lib/s3-prefix";

export async function POST(request: NextRequest) {
  try {
    const auth = readS3Auth(request);
    if (!auth) {
      return NextResponse.json({ error: "Missing S3 credentials or endpoint" }, { status: 401 });
    }

    const { bucket, folderName, prefix } = await request.json();
    if (!bucket || !folderName) {
      return NextResponse.json(
        { error: "bucket and folderName parameters required" },
        { status: 400 }
      );
    }

    // `prefix` is the page prefix (decoded); keys are stored encoded per segment,
    // the same way uploads and the listing build them.
    const folderKey = `${toS3Prefix(prefix || "")}${encodeURIComponent(folderName)}/`;

    // A folder is a zero-byte object whose key ends in "/". The listing shows it
    // as a folder in the parent and hides it inside the folder itself.
    const startedAt = performance.now();
    await getS3Client(auth).send(
      new PutObjectCommand({ Bucket: bucket, Key: folderKey, Body: "" })
    );

    return NextResponse.json(
      { success: true, folderKey },
      { headers: serverTiming(startedAt) }
    );
  } catch (err) {
    console.error("Create folder error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create folder", details: String(err) },
      { status: 500 }
    );
  }
}
