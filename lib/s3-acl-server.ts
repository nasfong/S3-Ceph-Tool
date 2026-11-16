import { S3Client, GetBucketPolicyCommand } from "@aws-sdk/client-s3";

/**
 * Whether a bucket allows anonymous reads, judged from its bucket policy
 * (MinIO-style storage uses policies, not ACLs, for public access).
 *
 * Returns null when this credential may not read the policy: we genuinely
 * cannot tell, and reporting "private" would present a guess as fact.
 */
export async function getBucketIsPublic(s3: S3Client, bucket: string): Promise<boolean | null> {
  try {
    const { Policy } = await s3.send(new GetBucketPolicyCommand({ Bucket: bucket }));
    if (!Policy) return false;
    const policy = JSON.parse(Policy);
    return (
      policy.Statement?.some(
        (statement: Record<string, unknown>) =>
          statement.Effect === "Allow" &&
          statement.Principal === "*" &&
          (Array.isArray(statement.Action)
            ? statement.Action.includes("s3:GetObject")
            : statement.Action === "s3:GetObject" || statement.Action === "*")
      ) || false
    );
  } catch (err) {
    const name = (err as { name?: string }).name;
    const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    // No policy at all means the bucket really is private.
    return status === 403 || name === "AccessDenied" ? null : false;
  }
}
