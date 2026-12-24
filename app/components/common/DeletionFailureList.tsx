import type { DeletionFailures } from "@/lib/deletion-job";

/**
 * Which objects a deletion job couldn't delete, and why. The gateway lists only
 * the first failures, so it says how many of the total are shown.
 */
export function DeletionFailureList({ listed, failedObjects }: DeletionFailures) {
  if (listed.length === 0) return null;

  return (
    <details className="mt-2 text-left text-xs">
      <summary className="cursor-pointer font-medium text-danger">
        {failedObjects > listed.length
          ? `Show the first ${listed.length.toLocaleString()} of ${failedObjects.toLocaleString()} failed objects`
          : `Show failed objects (${listed.length.toLocaleString()})`}
      </summary>
      <ul className="mt-2 max-h-48 space-y-2 overflow-y-auto">
        {listed.map((failure, i) => (
          <li key={i} className="wrap-anywhere">
            <span className="font-mono text-primary">{failure.key}</span>
            {failure.versionId && (
              <span className="font-mono text-muted"> (version {failure.versionId})</span>
            )}
            <span className="block text-secondary">{failure.reason}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
