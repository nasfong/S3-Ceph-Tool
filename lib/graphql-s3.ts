import { Constants, SERVICE_CODE_HEADER } from "@/constants/constants";
import { UserService } from "./auth/auth";
import { handleApiErrors } from "./auth/session-check";
import { loadCredentials } from "./session";
import type { S3Credentials } from "./types";

export type S3UserDetail = {
  accessKey: string;
  id: string;
  mysabayUserId: string;
  secretKey: string;
  status: string;
  uid: string;
};

type GraphQLError = { message: string; extensions?: { code?: string } };

type S3UserDetailResponse = {
  data?: { s3_getUserDetail: S3UserDetail | null };
  errors?: GraphQLError[];
};

const GRAPHQL_ENDPOINT = Constants.GATEWAY_GQL_URL;

const GET_S3_USER_DETAIL_QUERY = `
  query getS3UserDetail {
    s3_getUserDetail {
      accessKey
      id
      mysabayUserId
      secretKey
      status
      uid
    }
  }
`;

/** Sends the stored Keycloak token, read fresh on every request. */
const gatewayHeaders = (): Record<string, string> => {
  const token = UserService.getToken();
  return {
    "Content-Type": "application/json",
    "service-code": SERVICE_CODE_HEADER,
    ...(token && { Authorization: `Bearer ${token}` }),
  };
};

/**
 * Fetch the signed-in user's S3 account from the gateway. Don't call this
 * directly from components — use `useS3UserDetail()` (lib/s3-api), which shares
 * one cached request between every caller.
 *
 * - resolves with the account, or null when the gateway says there is none
 *   (a 4xx or a GraphQL error);
 * - throws when the gateway can't answer (network failure, 5xx), so the query
 *   retries and the caller can show an error rather than "no account".
 *
 * An auth-looking failure first asks Keycloak about the token, and logs out if
 * Keycloak rejects it.
 */
export const fetchS3UserDetail = async (): Promise<S3UserDetail | null> => {
  const response = await fetch(GRAPHQL_ENDPOINT, {
    method: "POST",
    headers: gatewayHeaders(),
    body: JSON.stringify({ query: GET_S3_USER_DETAIL_QUERY }),
  });

  if (!response.ok) {
    if (response.status >= 500) {
      throw new Error(`Gateway returned HTTP ${response.status}`);
    }
    await handleApiErrors([{ statusCode: response.status }]);
    return null;
  }

  const { data, errors }: S3UserDetailResponse = await response.json();

  if (errors?.length) {
    await handleApiErrors(
      errors.map((e) => ({ code: e.extensions?.code, message: e.message }))
    );
    return null;
  }

  return data?.s3_getUserDetail ?? null;
};

// ─── Object deletion jobs ─────────────────────────────────────────────────────

export type DeleteBucketObjectsInput = {
  bucketName: string;
  /** File keys. */
  files: string[];
  /** Folder prefixes ("…/"): each is deleted with everything under it. */
  folders: string[];
};

/** What s3_deleteBucketObjects answers: the job it queued, not its result. */
export type DeletionJobStart = {
  jobId: string;
  /** s3_ObjectDeletionStatus: PENDING, PROCESSING, COMPLETED, PARTIALLY_FAILED or FAILED. */
  status: string | null;
  message: string | null;
};

export type ObjectDeletionJobError = {
  key: string | null;
  versionId: string | null;
  code: string | null;
  message: string | null;
};

export type ObjectDeletionJob = {
  jobId: string;
  /** s3_ObjectDeletionStatus: PENDING, PROCESSING, COMPLETED, PARTIALLY_FAILED or FAILED. */
  status: string | null;
  bucketName: string | null;
  /** In a versioned bucket, every version and delete marker counts as one. */
  totalObjects: number | null;
  /** totalObjects is still being counted, or is Ceph's figure for a whole bucket. */
  totalIsEstimate: boolean | null;
  /** Not deleted yet, failed ones included. */
  remainingObjects: number | null;
  /** 0 to 100, from confirmed deletions. */
  progressPercentage: number | null;
  deletedObjects: number | null;
  failedObjects: number | null;
  /** Only the first failures; failedObjects has the full count. */
  errors: ObjectDeletionJobError[] | null;
  lastError: string | null;
  /** Epoch milliseconds, e.g. 1797823883754. */
  startedAt: number | null;
  completedAt: number | null;
  createdAt: number | null;
  updatedAt: number | null;
};

const DELETE_BUCKET_OBJECTS_MUTATION = `
  mutation S3_deleteBucketObjects($input: s3_DeleteBucketObjectsInput!) {
    s3_deleteBucketObjects(input: $input) {
      jobId
      status
      message
    }
  }
`;

const GET_OBJECT_DELETION_JOB_QUERY = `
  query S3_getObjectDeletionJob($jobId: String!) {
    s3_getObjectDeletionJob(jobId: $jobId) {
      jobId
      status
      bucketName
      totalObjects
      totalIsEstimate
      remainingObjects
      progressPercentage
      deletedObjects
      failedObjects
      errors {
        key
        versionId
        code
        message
      }
      lastError
      startedAt
      completedAt
      createdAt
      updatedAt
    }
  }
`;

/**
 * Runs one S3 gateway operation and returns its `data`. It sends the usual
 * gateway headers (service code, plus the Keycloak token when one is stored)
 * and the S3 keys, in every sign-in mode. Throws on any failure (a network
 * error, a non-2xx, a GraphQL error) with the gateway's message.
 *
 * A tab signed in with access keys never sends a token: one still stored is
 * left over from another sign-in, and may be expired or someone else's.
 *
 * When a token was sent, auth-looking failures first go through the same
 * session check as fetchS3UserDetail. Without one there is no Keycloak
 * session to check, and the error just stands.
 */
async function s3GatewayRequest<T>(
  query: string,
  variables: Record<string, unknown>,
  creds: S3Credentials,
  signal?: AbortSignal
): Promise<T> {
  const headers: Record<string, string> = {
    ...gatewayHeaders(),
    "x-s3-access-key": creds.accessKey,
    "x-s3-secret-key": creds.secretKey,
  };
  if (loadCredentials()) delete headers.Authorization;
  const checkSession = headers.Authorization ? handleApiErrors : async () => {};

  const response = await fetch(GRAPHQL_ENDPOINT, {
    method: "POST",
    headers,
    body: JSON.stringify({ query, variables }),
    signal,
  });

  if (!response.ok) {
    if (response.status < 500) await checkSession([{ statusCode: response.status }]);
    // A GraphQL server can explain a 4xx/5xx in the body; a proxy's error page can't.
    const body: { errors?: GraphQLError[] } | null = await response.json().catch(() => null);
    throw new Error(body?.errors?.[0]?.message || `Gateway returned HTTP ${response.status}`);
  }

  const { data, errors }: { data?: T | null; errors?: GraphQLError[] } = await response.json();

  if (errors?.length) {
    await checkSession(errors.map((e) => ({ code: e.extensions?.code, message: e.message })));
    throw new Error(errors[0].message || "The gateway returned an error");
  }
  if (!data) throw new Error("The gateway returned no data");
  return data;
}

/**
 * Queues the deletion of `files` and `folders` in a bucket. Resolving means
 * only that the job exists: poll it with fetchObjectDeletionJob.
 */
export async function startObjectDeletion(
  creds: S3Credentials,
  input: DeleteBucketObjectsInput
): Promise<DeletionJobStart> {
  const data = await s3GatewayRequest<{ s3_deleteBucketObjects: Partial<DeletionJobStart> | null }>(
    DELETE_BUCKET_OBJECTS_MUTATION,
    { input },
    creds
  );
  const start = data.s3_deleteBucketObjects;
  const jobId = typeof start?.jobId === "string" ? start.jobId.trim() : "";
  if (!jobId) {
    throw new Error(start?.message || "The gateway did not return a deletion job id");
  }
  return { jobId, status: start?.status ?? null, message: start?.message ?? null };
}

/** A status lookup that hangs this long counts as a failed poll. */
const JOB_LOOKUP_TIMEOUT_MS = 15_000;

/**
 * The job's current state, or null when the gateway doesn't know the id. Each
 * lookup gives up after JOB_LOOKUP_TIMEOUT_MS, so a stalled request can't keep
 * the delete pending forever. (Starting a job has no such limit: abandoning a
 * slow start could queue the same deletion twice on retry.)
 */
export async function fetchObjectDeletionJob(
  creds: S3Credentials,
  jobId: string
): Promise<ObjectDeletionJob | null> {
  const data = await s3GatewayRequest<{ s3_getObjectDeletionJob: ObjectDeletionJob | null }>(
    GET_OBJECT_DELETION_JOB_QUERY,
    { jobId },
    creds,
    AbortSignal.timeout(JOB_LOOKUP_TIMEOUT_MS)
  );
  return data.s3_getObjectDeletionJob;
}
