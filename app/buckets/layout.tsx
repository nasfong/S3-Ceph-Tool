"use client";

import { Navbar } from "../components/layout/Navbar";
import { AuthGate, useAuth } from "@/context/AuthProvider";

export default function BucketsLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthGate>
      <BucketsShell>{children}</BucketsShell>
    </AuthGate>
  );
}

function BucketsShell({ children }: { children: React.ReactNode }) {
  const { credentials, logout } = useAuth();

  return (
    <div className="flex flex-col min-h-screen bg-app">
      <Navbar credentials={credentials} onLogout={logout} />
      <main className="flex-1 w-full px-6 py-8 sm:px-8 lg:px-12 mt-20">
        <div className="mx-auto max-w-7xl">
          {children}
        </div>
      </main>
    </div>
  );
}
