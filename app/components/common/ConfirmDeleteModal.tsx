"use client";

import { useEffect } from "react";

type ConfirmDeleteModalProps = {
  open: boolean;
  title: string;
  description: string;
  /** Shown as "N items will be deleted" when given. */
  itemCount?: number;
  pending: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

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
  error,
  onConfirm,
  onCancel,
}: ConfirmDeleteModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pending) {
        // Keep Escape from also closing a modal underneath.
        e.stopImmediatePropagation();
        onCancel();
      }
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
          {error && (
            <div className="mt-4 rounded-lg border-l-[3px] border-red-500 bg-red-500/10 px-3 py-2 text-left text-sm text-danger">
              {error}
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
