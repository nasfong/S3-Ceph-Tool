"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { useIsFetching, type Query } from "@tanstack/react-query";

const NavigateContext = createContext<((href: string) => void) | null>(null);

/** router.push that shows the loading bar from the click on. */
export function useNavigate() {
  const navigate = useContext(NavigateContext);
  if (!navigate) throw new Error("useNavigate must be used within a NavigationProgress");
  return navigate;
}

/**
 * The page on screen is loading its bucket or file list for the first time.
 * Background refreshes don't count (there is data to show), nor do folders
 * prefetched on hover (nothing on screen uses them yet).
 */
const isFirstPageLoad = (query: Query) =>
  (query.queryKey[0] === "list" || query.queryKey[0] === "buckets") &&
  query.state.status === "pending" &&
  query.getObserversCount() > 0;

/** Provides useNavigate, and draws the loading bar at the top of the screen. */
export function NavigationProgress({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [changingRoute, startTransition] = useTransition();
  const loadingData = useIsFetching({ predicate: isFirstPageLoad }) > 0;

  const navigate = useCallback(
    (href: string) => startTransition(() => router.push(href)),
    [router]
  );

  return (
    <NavigateContext.Provider value={navigate}>
      <LoadingBar loading={changingRoute || loadingData} />
      {children}
    </NavigateContext.Provider>
  );
}

/**
 * A new page asks for its data just after the route has changed. Waiting this
 * long before finishing keeps that gap from splitting one load into two.
 */
const FINISH_DELAY_MS = 100;

/**
 * Creeps towards 90% while loading, since the real progress isn't known, then
 * fills up and fades out.
 */
function LoadingBar({ loading }: { loading: boolean }) {
  const [active, setActive] = useState(false);
  // Remounts the bar for each run, so it starts from the left again.
  const [run, setRun] = useState(0);
  if (loading && !active) {
    setActive(true);
    setRun(run + 1);
  }

  useEffect(() => {
    if (loading || !active) return;
    const timer = setTimeout(() => setActive(false), FINISH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [loading, active]);

  if (run === 0) return null;

  return (
    <div
      key={run}
      role="progressbar"
      aria-label="Loading page"
      aria-hidden={!active}
      className={`pointer-events-none fixed inset-x-0 top-0 z-50 h-0.75 origin-left bg-linear-to-r from-brand-500 to-brand-300 starting:scale-x-0 ${
        active
          ? "scale-x-90 transition-[scale] duration-[10s] ease-[cubic-bezier(0,0.8,0.2,1)]"
          : "scale-x-100 opacity-0 [transition:scale_200ms_ease-out,opacity_300ms_ease-out_200ms]"
      }`}
    />
  );
}
