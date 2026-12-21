/**
 * Following an S3 object-deletion job to its end: the gateway's
 * s3_deleteBucketObjects queues it, s3_getObjectDeletionJob reports on it.
 *
 * No React and no fetch here (the job lookup is passed in), so these rules can
 * be tested on their own. Type-only imports keep it that way.
 */
import type { ObjectDeletionJob, ObjectDeletionJobError } from "./graphql-s3";

// ─── Status ───────────────────────────────────────────────────────────────────

export type JobState = "running" | "completed" | "failed";

/** The gateway's s3_ObjectDeletionStatus enum. */
export type ObjectDeletionStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "PARTIALLY_FAILED" | "FAILED";

// PENDING and PROCESSING are still running. PARTIALLY_FAILED has finished: the
// page reports it like COMPLETED, with its failed objects in a banner. Anything
// unknown is treated as running, unless `completedAt` says the job has ended.
export function jobState(job: { status?: string | null; completedAt?: number | string | null }): JobState {
  switch (job.status) {
    case "FAILED":
      return "failed";
    case "COMPLETED":
    case "PARTIALLY_FAILED":
      return "completed";
    default:
      return job.completedAt ? "completed" : "running";
  }
}

// ─── Progress ─────────────────────────────────────────────────────────────────

/** What the confirm modal shows while a deletion runs. */
export type DeletionProgress = {
  /** "starting": asking for a job. "running": objects are being deleted. */
  phase: "starting" | "running";
  /** null until the job has counted the objects to delete. */
  totalObjects: number | null;
  deletedObjects: number;
  failedObjects: number;
};

export const STARTING: DeletionProgress = {
  phase: "starting",
  totalObjects: null,
  deletedObjects: 0,
  failedObjects: 0,
};

export function progressOf(job: ObjectDeletionJob): DeletionProgress {
  return {
    phase: "running",
    totalObjects: job.totalObjects || null,
    deletedObjects: job.deletedObjects ?? 0,
    failedObjects: failedCount(job),
  };
}

/** deletedObjects / totalObjects as 0–100, or null while the total is unknown. */
export function progressPercent(progress: DeletionProgress): number | null {
  if (!progress.totalObjects) return null;
  return Math.min(100, Math.max(0, (progress.deletedObjects / progress.totalObjects) * 100));
}

function failedCount(job: ObjectDeletionJob): number {
  const reported = Math.max(job.failedObjects ?? 0, job.errors?.length ?? 0);
  // A partial failure must never read as a clean success, even if the counts lag.
  if (job.status === "PARTIALLY_FAILED" && reported === 0) {
    return Math.max(1, (job.totalObjects ?? 0) - (job.deletedObjects ?? 0));
  }
  return reported;
}

// ─── Polling ──────────────────────────────────────────────────────────────────

export type JobWaitResult =
  | { state: "completed"; job: ObjectDeletionJob }
  | { state: "failed"; job: ObjectDeletionJob }
  /** Still running when time ran out. `job` is the last state seen. */
  | { state: "timeout"; job: ObjectDeletionJob | null; timeoutMs: number }
  /** Too many lookups in a row failed. The job may well still be running. */
  | { state: "unreachable"; job: ObjectDeletionJob | null; error: unknown };

export type WaitOptions = {
  fetchJob: (jobId: string) => Promise<ObjectDeletionJob | null>;
  /** Called with every state the job reports. */
  onUpdate?: (job: ObjectDeletionJob) => void;
  /** First wait between lookups; each wait is 1.5× the last, up to maxIntervalMs. */
  intervalMs?: number;
  maxIntervalMs?: number;
  /** How long to follow a job that keeps running. */
  timeoutMs?: number;
  /** Failed lookups in a row (network errors, unknown job) before giving up. */
  maxConsecutiveErrors?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export const DELETION_JOB_TIMEOUT_MS = 10 * 60_000;

/** Polls the job until it completes or fails, time runs out, or it can't be reached. */
export async function waitForDeletionJob(jobId: string, options: WaitOptions): Promise<JobWaitResult> {
  const {
    fetchJob,
    onUpdate,
    intervalMs = 1000,
    maxIntervalMs = 5000,
    timeoutMs = DELETION_JOB_TIMEOUT_MS,
    maxConsecutiveErrors = 5,
    sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    now = Date.now,
  } = options;

  const deadline = now() + timeoutMs;
  let delay = intervalMs;
  let lastJob: ObjectDeletionJob | null = null;
  let errorsInARow = 0;

  for (;;) {
    try {
      const job = await fetchJob(jobId);
      // Right after queuing, a lookup can miss the job; a few misses are allowed.
      if (!job) throw new Error("The deletion job was not found");

      errorsInARow = 0;
      lastJob = job;
      onUpdate?.(job);

      const state = jobState(job);
      if (state !== "running") return { state, job };
    } catch (error) {
      errorsInARow += 1;
      if (errorsInARow >= maxConsecutiveErrors) return { state: "unreachable", job: lastJob, error };
    }

    const remaining = deadline - now();
    if (remaining <= 0) return { state: "timeout", job: lastJob, timeoutMs };
    await sleep(Math.min(delay, remaining));
    delay = Math.min(delay * 1.5, maxIntervalMs);
  }
}

// ─── Outcome ──────────────────────────────────────────────────────────────────

/** How a Delete Selected ended, for the page to report. */
export type DeletionOutcome =
  | { finished: true; deletedObjects: number; failedObjects: number; failureDetail: string | null }
  /** The job's end wasn't seen (timeout, lost contact); it may still be running. */
  | { finished: false; message: string };

type ErrorLike = Pick<ObjectDeletionJobError, "key" | "message"> & { code?: string | null };

/** The first error, and how many more there are; else `lastError`. */
export function failureDetail(errors: ErrorLike[] | null | undefined, lastError?: string | null): string | null {
  const first = errors?.find((e) => e.message || e.code);
  if (!first) return lastError?.trim() || null;

  const reason = first.message || first.code;
  const more = errors!.length - 1;
  return `${first.key ? `${first.key}: ` : ""}${reason}${more > 0 ? ` (and ${more} more)` : ""}`;
}

const objects = (n: number) => `${n.toLocaleString()} object${n === 1 ? "" : "s"}`;

/** "(120 of 4,000 objects deleted so far)", or "" before anything was counted. */
function soFar(job: ObjectDeletionJob | null): string {
  if (!job?.totalObjects) return "";
  return ` (${(job.deletedObjects ?? 0).toLocaleString()} of ${objects(job.totalObjects)} deleted so far)`;
}

const errorMessage = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Unknown error";

/** The page's outcome for a finished wait. A failed job throws, with its reason. */
export function toOutcome(result: JobWaitResult): DeletionOutcome {
  switch (result.state) {
    case "completed": {
      const { job } = result;
      return {
        finished: true,
        deletedObjects: job.deletedObjects ?? 0,
        failedObjects: failedCount(job),
        failureDetail: failureDetail(job.errors, job.lastError),
      };
    }
    case "failed": {
      const { job } = result;
      const reason = (failureDetail(job.errors, job.lastError) ?? `status ${job.status}`).replace(/\.+$/, "");
      const deleted = job.deletedObjects ?? 0;
      const partial =
        deleted > 0
          ? ` ${deleted.toLocaleString()} of ${objects(job.totalObjects ?? deleted)} were deleted before it stopped.`
          : "";
      throw new Error(`The deletion job failed: ${reason}.${partial}`);
    }
    case "timeout":
      return {
        finished: false,
        message:
          `The deletion is still running after ${Math.round(result.timeoutMs / 60_000)} minutes${soFar(result.job)}. ` +
          "It continues on the server; refresh this folder later to see the result.",
      };
    case "unreachable":
      return {
        finished: false,
        message:
          `Lost contact with the deletion job (${errorMessage(result.error)})${soFar(result.job)}. ` +
          "It may still be running; refresh this folder later to see the result.",
      };
  }
}
