"use client";

import { useEffect } from "react";
import {
  progressText,
  timeLeftText,
  type DeletionFailures,
  type DeletionProgress,
} from "@/lib/deletion-job";
import { DeletionFailureList } from "./DeletionFailureList";

type ConfirmDeleteModalProps = {
  open: boolean;
  title: string;
  description: string;
  /** Shown as "N items will be deleted" when given. */
  itemCount?: number;
  pending: boolean;
  /** While pending: how far a deletion job has got. */
  progress?: DeletionProgress | null;
  /** While pending: a line under the progress, e.g. why it may take a while. */
  pendingNote?: string;
  error?: string | null;
  /** With `error`: the objects that couldn't be deleted. */
  failures?: DeletionFailures | null;
  onConfirm: () => void;
  onCancel: () => void;
};

function DeletionProgressPanel({ progress, note }: { progress: DeletionProgress; note?: string }) {
  const { percent, secondsLeft, retryReason, failedObjects } = progress;

  return (
    <div className="mt-5 text-left" role="status" aria-live="polite">
      <div className="flex items-baseline justify-between gap-3 font-mono text-[11px]">
        <span className="text-secondary">{progressText(progress)}</span>
        {percent !== null && <span className="text-accent">{Math.floor(percent)}%</span>}
      </div>
      <div
        className="mt-2 h-1.5 overflow-hidden rounded-full bg-fill-strong"
        role="progressbar"
        aria-label="Deletion progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent === null ? undefined : Math.floor(percent)}
      >
        {percent === null ? (
          // Nothing deleted yet: an indeterminate, pulsing bar. The keys keep
          // React from reusing it, which would animate the real bar down from full.
          <div key="indeterminate" className="h-full w-full animate-pulse rounded-full bg-linear-to-r from-brand-500/40 via-brand-400/70 to-brand-500/40" />
        ) : (
          <div
            key="determinate"
            className="h-full rounded-full bg-linear-to-r from-brand-500 to-brand-300 transition-all duration-500"
            style={{ width: `${percent}%` }}
          />
        )}
      </div>
      {secondsLeft !== null && (
        <p className="mt-2 font-mono text-[11px] text-muted">{timeLeftText(secondsLeft)}</p>
      )}
      {retryReason && (
        <p className="mt-2 text-xs text-warning wrap-anywhere">Temporary error: {retryReason}</p>
      )}
      {failedObjects > 0 && (
        <p className="mt-2 font-mono text-[11px] text-danger">
          {failedObjects.toLocaleString()} failed so far
        </p>
      )}
      {note && <p className="mt-2 text-xs text-muted">{note}</p>}
    </div>
  );
}

/**
 * The one confirmation used for every delete. Drawn above other modals
 * (z-60), so it can open from the file detail modal.
 */
export function ConfirmDeleteModal({
  open,
  title,
  description,
  itemCount,
  pending,
  progress,
  pendingNote,
  error,
  failures,
  onConfirm,
  onCancel,
}: ConfirmDeleteModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Keep Escape from also closing a modal underneath. While pending too:
      // that would unmount this one, and a failed delete would go unreported.
      e.stopImmediatePropagation();
      if (!pending) onCancel();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, pending, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-60 flex items-center justify-center bg-backdrop backdrop-blur-sm p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !pending) onCancel();
      }}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-delete-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-hairline-strong bg-surface shadow-2xl">
        <div className="px-6 py-8 text-center">
          <i className="ti ti-trash text-4xl text-red-500 mb-4 block" aria-hidden />
          <h2 id="confirm-delete-title" className="text-xl font-semibold text-primary mb-2 wrap-break-word">
            {title}
          </h2>
          <p className="text-sm text-muted">{description}</p>
          {itemCount !== undefined && (
            <p className="mt-3 text-xs font-mono text-secondary">
              {itemCount} item{itemCount !== 1 ? "s" : ""} will be deleted
            </p>
          )}
          {pending && progress && <DeletionProgressPanel progress={progress} note={pendingNote} />}
          {error && (
            <div
              role="alert"
              className="mt-4 rounded-lg border-l-[3px] border-red-500 bg-red-500/10 px-3 py-2 text-left text-sm text-danger wrap-anywhere"
            >
              {error}
              {failures && <DeletionFailureList {...failures} />}
            </div>
          )}
        </div>

        <div className="flex gap-3 border-t border-hairline px-6 py-4">
          <button
            onClick={onCancel}
            disabled={pending}
            className="flex-1 rounded-lg border border-hairline-strong bg-fill px-4 py-2 text-sm font-medium text-primary hover:bg-fill-strong transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={pending}
            autoFocus
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-50 disabled:cursor-not-allowed px-4 py-2 text-sm font-medium text-white transition-colors"
          >
            {pending && (
              <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />
            )}
            {pending ? "Deleting…" : "Delete"}
          </button>
        </div>
      </div>
    </div>
  );
}
