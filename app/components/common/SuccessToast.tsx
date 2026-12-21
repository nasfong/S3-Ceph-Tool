"use client";

import { useEffect } from "react";
import { XIcon } from "../icons/BucketPageIcons";

/**
 * A short confirmation at the bottom of the screen, where the bulk action bar
 * sits. Hides itself after `durationMs`; pass a stable `onDismiss`, or every
 * re-render restarts the timer.
 */
export function SuccessToast({
  message,
  onDismiss,
  durationMs = 5000,
}: {
  message: string;
  onDismiss: () => void;
  durationMs?: number;
}) {
  useEffect(() => {
    const timer = setTimeout(onDismiss, durationMs);
    return () => clearTimeout(timer);
  }, [message, onDismiss, durationMs]);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4">
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-auto flex items-center gap-3 rounded-xl border border-success/30 bg-surface/95 px-4 py-3 shadow-[0_12px_40px_-8px_rgba(0,0,0,0.5)] backdrop-blur-md"
      >
        <i className="ti ti-circle-check text-lg text-success" aria-hidden />
        <span className="text-sm text-secondary">{message}</span>
        <button
          onClick={onDismiss}
          className="ml-1 text-muted transition-colors hover:text-secondary"
          aria-label="Dismiss"
        >
          <XIcon />
        </button>
      </div>
    </div>
  );
}
