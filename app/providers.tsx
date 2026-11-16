"use client";

import { useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { listenForOtherTabs } from "@/lib/cross-tab";

export function QueryProvider({ children }: { children: ReactNode }) {
  // One client per browser session; useState keeps it stable across renders.
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000,
            refetchOnWindowFocus: false,
            retry: 1,
          },
        },
      })
  );

  // A mutation in another tab (upload, delete, new folder, bucket change)
  // invalidates the same queries here, so the cache never outlives the change.
  useEffect(() => listenForOtherTabs(client), [client]);

  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
