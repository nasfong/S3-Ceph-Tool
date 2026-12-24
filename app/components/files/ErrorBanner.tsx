"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { XIcon } from "../icons/BucketPageIcons";

export function ErrorBanner({
  message,
  children,
  onDismiss,
}: {
  message: string;
  /** More about the error, under the message. */
  children?: ReactNode;
  onDismiss: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  // The banner is at the top of the page; an action far down a long listing
  // can cause it, so bring it into view.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "center" });
  }, [message]);

  return (
    <div
      ref={ref}
      role="alert"
      className="mb-5 flex items-start gap-3 rounded-lg border-l-[3px] border-red-500 bg-red-500/10 px-4 py-3"
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm text-danger wrap-anywhere">{message}</p>
        {children}
      </div>
      <button
        onClick={onDismiss}
        aria-label="Dismiss"
        className="mt-0.5 text-danger/60 hover:text-danger transition-colors"
      >
        <XIcon />
      </button>
    </div>
  );
}
