import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Page not found | S3 Browser",
};

// Rendered by Next.js for any URL that matches no route (and for notFound()).
// Server component on purpose: it needs no auth or storage, so it is safe to
// show to signed-out visitors too.
export default function NotFound() {
  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-app px-6 py-12 text-primary">
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(rgba(28,117,188,0.25)_1px,transparent_1px),linear-gradient(90deg,rgba(28,117,188,0.25)_1px,transparent_1px)] bg-size-[36px_36px] opacity-20 mask-[radial-gradient(ellipse_at_center,black_20%,transparent_70%)]" />

      <div className="relative z-10 w-full max-w-lg rounded-2xl border border-hairline bg-surface/90 p-8 text-center shadow-[0_24px_80px_-32px_rgba(28,117,188,0.55)] sm:p-10">
        <div className="mx-auto mb-6 flex h-12 w-12 items-center justify-center rounded-xl border border-brand-400/30 bg-brand-500/10">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/favicon.svg" alt="S3 Browser logo" className="h-7 w-7" />
        </div>

        <p className="font-mono text-xs uppercase tracking-[0.12em] text-muted">Error 404</p>
        <h1 className="mt-2 bg-linear-to-r from-brand-400 to-brand-600 bg-clip-text text-7xl font-semibold tracking-tight text-transparent sm:text-8xl">
          404
        </h1>
        <h2 className="mt-4 text-2xl font-semibold tracking-tight text-primary">Page not found</h2>
        <p className="mx-auto mt-2 max-w-sm text-sm text-muted">
          The page you are looking for doesn&apos;t exist, was moved, or the link is incorrect.
        </p>

        <Link
          href="/"
          className="mt-8 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-linear-to-br from-[#1c75bc] to-[#3d93d6] px-4 py-2.5 text-sm font-semibold text-white transition-all duration-150 hover:-translate-y-px hover:brightness-110 sm:w-auto sm:px-8"
        >
          Back to home
        </Link>
      </div>
    </main>
  );
}
