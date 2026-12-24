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
    case "PENDING":
    case "PROCESSING":
      return "running";
    default:
      return job.completedAt ? "completed" : "running";
  }
}

// ─── Progress ─────────────────────────────────────────────────────────────────

/** What the confirm modal shows while a deletion runs. */
export type DeletionProgress = {
  /**
   * - "starting": asking the gateway for a job.
   * - "waiting": queued, nothing deleted yet.
   * - "preparing": counting the objects, nothing deleted yet.
   * - "deleting": objects are being deleted.
   * - "retrying": queued again after a temporary error, partly done.
   * - "done": the job has finished; some objects may have failed.
   */
  phase: "starting" | "waiting" | "preparing" | "deleting" | "retrying" | "done";
  /** null until the job has a total. */
  totalObjects: number | null;
  totalIsEstimate: boolean;
  deletedObjects: number;
  failedObjects: number;
  /** 0–100, or null while there is nothing meaningful to show. */
  percent: number | null;
  /** Estimated from the speed so far; null when it can't be told. */
  secondsLeft: number | null;
  /** Why the job is retrying, when the gateway says. */
  retryReason: string | null;
};

export const STARTING: DeletionProgress = {
  phase: "starting",
  totalObjects: null,
  totalIsEstimate: false,
  deletedObjects: 0,
  failedObjects: 0,
  percent: null,
  secondsLeft: null,
  retryReason: null,
};

function phaseOf(job: ObjectDeletionJob): DeletionProgress["phase"] {
  const deleted = job.deletedObjects ?? 0;
  if (jobState(job) === "completed") return "done";
  if (job.status === "PENDING") return deleted > 0 ? "retrying" : "waiting";
  if (deleted === 0 && (job.totalIsEstimate || !job.totalObjects)) return "preparing";
  return "deleting";
}

export function progressOf(job: ObjectDeletionJob): DeletionProgress {
  const phase = phaseOf(job);
  const deletedObjects = job.deletedObjects ?? 0;
  const failedObjects = failedCount(job);
  // A finished job's total is known, even if the gateway never replaced its estimate.
  const settled = phase === "done" && !!job.totalIsEstimate;
  // Until something is deleted the bar pulses: an empty one would look stuck.
  const showsPercent = phase === "done" || (!!job.deletedObjects && !!job.totalObjects);
  // Done with nothing failed is 100%, even if the job had nothing to count.
  const percent = phase === "done" && failedObjects === 0 ? 100 : (job.progressPercentage ?? 0);
  return {
    phase,
    totalObjects: (settled ? deletedObjects + failedObjects : job.totalObjects) || null,
    totalIsEstimate: !settled && !!job.totalIsEstimate,
    deletedObjects,
    failedObjects,
    percent: showsPercent ? Math.min(100, Math.max(0, percent)) : null,
    secondsLeft: phase === "deleting" ? secondsLeft(job) : null,
    retryReason: phase === "retrying" ? job.lastError?.trim() || null : null,
  };
}

/** Too little has run before this for the speed to mean anything. */
const MIN_ELAPSED_MS = 5_000;

/**
 * Time left at the job's average speed. Uses only the gateway's timestamps, so
 * a wrong clock on the user's machine doesn't matter. null while the total is
 * an estimate: the answer would keep changing.
 */
function secondsLeft(job: ObjectDeletionJob): number | null {
  const { deletedObjects, remainingObjects, startedAt, updatedAt } = job;
  if (job.totalIsEstimate || !deletedObjects || remainingObjects == null || !startedAt || !updatedAt) return null;

  const elapsedMs = updatedAt - startedAt;
  if (elapsedMs < MIN_ELAPSED_MS) return null;

  // remainingObjects includes the failed ones, which are already dealt with.
  const left = Math.max(0, remainingObjects - (job.failedObjects ?? 0));
  return left === 0 ? null : (left * elapsedMs) / deletedObjects / 1000;
}

/** The line above the progress bar. */
export function progressText(progress: DeletionProgress): string {
  const { phase, totalObjects, totalIsEstimate, deletedObjects } = progress;
  const total = totalObjects ? `${totalIsEstimate ? "about " : ""}${objects(totalObjects)}` : null;
  const counts = total
    ? `${deletedObjects.toLocaleString()} of ${total} deleted`
    : `${objects(deletedObjects)} deleted`;

  switch (phase) {
    case "starting":
      return "Starting deletion…";
    case "waiting":
      return "Waiting to start…";
    case "preparing":
      return total ? `Preparing… ${total}` : "Preparing…";
    case "retrying":
      return `Retrying… ${counts}`;
    case "deleting":
    case "done":
      return counts;
  }
}

/** "Less than a minute left", "About 5 min left", "About 1 h 20 min left". */
export function timeLeftText(seconds: number): string {
  if (seconds < 60) return "Less than a minute left";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `About ${minutes} min left`;
  const rest = minutes % 60;
  return `About ${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""} left`;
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

export const DELETION_JOB_TIMEOUT_MS = 60 * 60_000;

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

export type DeletionFailure = { key: string; versionId: string | null; reason: string };

/** The objects a job couldn't delete. */
export type DeletionFailures = {
  /** Only the first ones: the gateway doesn't list them all. */
  listed: DeletionFailure[];
  /** The full count. */
  failedObjects: number;
};

/** How a Delete Selected ended, for the page to report. */
export type DeletionOutcome =
  | { finished: true; deletedObjects: number; failures: DeletionFailures; lastError: string | null }
  /** The job's end wasn't seen (timeout, lost contact); it may still be running. */
  | { finished: false; message: string };

/** The job stopped with status FAILED. */
export class DeletionJobFailedError extends Error {
  failures: DeletionFailures;

  constructor(message: string, failures: DeletionFailures) {
    super(message);
    this.name = "DeletionJobFailedError";
    this.failures = failures;
  }
}

/** The gateway's message, with S3's error code when it adds something. */
function reasonOf({ code, message }: ObjectDeletionJobError): string {
  const text = message?.trim();
  if (!text) return code || "No reason given";
  return code && !text.includes(code) ? `${text} (${code})` : text;
}

function failuresOf(job: ObjectDeletionJob): DeletionFailures {
  return {
    listed: (job.errors ?? []).map((e) => ({
      key: e.key || "Unknown object",
      versionId: e.versionId,
      reason: reasonOf(e),
    })),
    failedObjects: failedCount(job),
  };
}

const lastErrorOf = (job: ObjectDeletionJob) => job.lastError?.trim() || null;

const objects = (n: number) => `${n.toLocaleString()} object${n === 1 ? "" : "s"}`;

/** "(120 of 4,000 objects deleted so far)", or "" before anything was counted. */
function soFar(job: ObjectDeletionJob | null): string {
  if (!job?.totalObjects) return "";
  const about = job.totalIsEstimate ? "about " : "";
  return ` (${(job.deletedObjects ?? 0).toLocaleString()} of ${about}${objects(job.totalObjects)} deleted so far)`;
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
        failures: failuresOf(job),
        lastError: lastErrorOf(job),
      };
    }
    case "failed": {
      const { job } = result;
      const failures = failuresOf(job);
      // lastError is why the job stopped; single objects' errors come second.
      const reason = (lastErrorOf(job) ?? failures.listed[0]?.reason ?? "no reason given").replace(/\.+$/, "");
      const deleted = job.deletedObjects ?? 0;
      const about = job.totalIsEstimate ? "about " : "";
      const partial =
        deleted > 0
          ? ` ${deleted.toLocaleString()} of ${about}${objects(job.totalObjects || deleted)} were deleted before it stopped.`
          : "";
      throw new DeletionJobFailedError(`The deletion job failed: ${reason}.${partial}`, failures);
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
