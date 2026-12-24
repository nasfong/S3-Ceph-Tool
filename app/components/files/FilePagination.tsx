type FilePaginationProps = {
  page: number;
  itemCount: number;
  hasNext: boolean;
  /** The page asked for is still loading. */
  loading: boolean;
  onPrevious: () => void;
  onNext: () => void;
};

const buttonClass =
  "rounded-lg border border-hairline px-3 py-1.5 text-xs font-medium text-secondary transition-all duration-150 hover:border-hairline-strong hover:text-primary disabled:cursor-not-allowed disabled:opacity-50";

/**
 * Previous/Next for a folder's listing. There are no page numbers to jump to
 * and no total: S3 only gives the way to the next page.
 */
export function FilePagination({
  page,
  itemCount,
  hasNext,
  loading,
  onPrevious,
  onNext,
}: FilePaginationProps) {
  // Everything fits on one page.
  if (page === 1 && !hasNext && !loading) return null;

  return (
    <nav aria-label="File list pages" className="mt-4 flex items-center justify-between gap-4">
      <p className="font-mono text-xs text-muted" aria-live="polite">
        Page {page.toLocaleString()} ·{" "}
        {loading ? "Loading…" : `${itemCount} item${itemCount !== 1 ? "s" : ""}`}
      </p>
      <div className="flex items-center gap-2">
        <button type="button" onClick={onPrevious} disabled={page === 1} className={buttonClass}>
          Previous
        </button>
        <button type="button" onClick={onNext} disabled={!hasNext} className={buttonClass}>
          Next
        </button>
      </div>
    </nav>
  );
}
