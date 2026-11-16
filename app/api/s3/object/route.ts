import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { NextResponse, NextRequest } from "next/server";
import { getS3Client, readS3Auth, serverTiming } from "@/lib/s3-client";

export async function DELETE(request: NextRequest) {
  try {
    const auth = readS3Auth(request);
    const { searchParams } = new URL(request.url);
    const bucket = searchParams.get("bucket");
    const key = searchParams.get("key");

    if (!auth) {
      return NextResponse.json({ error: "Missing S3 credentials or endpoint" }, { status: 401 });
    }
    if (!bucket || !key) {
      return NextResponse.json({ error: "Bucket and key parameters required" }, { status: 400 });
    }

    const startedAt = performance.now();
    await getS3Client(auth).send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));

    return NextResponse.json({ success: true }, { headers: serverTiming(startedAt) });
  } catch (err) {
    console.error("S3 delete error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete object" },
      { status: 500 }
    );
  }
}
