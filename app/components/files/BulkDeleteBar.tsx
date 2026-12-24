import { XIcon, TrashIcon, SpinnerIcon } from "../icons/BucketPageIcons";

export function BulkDeleteBar({
  count,
  otherPagesCount,
  disabled,
  loading,
  onDelete,
  onClear,
}: {
  count: number;
  /** How many of them are on other pages, out of sight. */
  otherPagesCount: number;
  /** Delete can't be used right now. */
  disabled: boolean;
  /** A delete is running. */
  loading: boolean;
  onDelete: () => void;
  onClear: () => void;
}) {
  return (
    // Fixed to the viewport, not the document flow — with a long file list the
    // table can be many screens tall, and a bar placed after it in normal flow
    // would sit off-screen until the user scrolled all the way down.
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4">
      <div className="pointer-events-auto flex items-center gap-3 rounded-xl border border-brand-500/20 bg-surface/95 px-4 py-3 shadow-[0_12px_40px_-8px_rgba(0,0,0,0.5)] backdrop-blur-md">
        {/* count pill */}
        <span className="inline-flex items-center rounded-full border border-brand-400/20 bg-brand-500/15 px-2.5 py-0.5 font-mono text-xs font-semibold text-accent">
          {count}
        </span>
        <span className="text-sm text-secondary">
          item{count !== 1 ? "s" : ""} selected
          {otherPagesCount > 0 && (
            <span className="text-muted"> · {otherPagesCount.toLocaleString()} on other pages</span>
          )}
        </span>

        <div className="ml-2 flex items-center gap-2">
          <button
            onClick={onClear}
            className="flex items-center gap-1.5 rounded-lg border border-hairline px-3 py-1.5 text-xs font-medium text-secondary transition-all duration-150 hover:border-hairline-strong hover:text-secondary"
          >
            <XIcon />
            Clear
          </button>
          <button
            onClick={onDelete}
            disabled={disabled || loading}
            className="flex items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-danger transition-all duration-150 hover:border-red-400/50 hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? (
              <>
                <SpinnerIcon className="h-3.5 w-3.5" />
                Deleting…
              </>
            ) : (
              <>
                <TrashIcon />
                Delete Selected
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
