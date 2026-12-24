"use client";

import { useState } from "react";
import { S3Bucket } from "@/lib/types";
import { useBucketsQuery, useSetBucketAclMutation } from "@/lib/s3-api";
import { Constants } from "@/constants/constants";
import { useAuth } from "@/context/AuthProvider";
import { Breadcrumbs } from "../components/layout/Breadcrumbs";
import { useNavigate } from "../components/layout/NavigationProgress";
import { BucketGrid } from "../components/buckets/BucketGrid";
import { CreateBucketModal } from "../components/buckets/CreateBucketModal";
import { DeleteBucketModal } from "../components/buckets/DeleteBucketModal";

export default function BucketsPage() {
  const navigate = useNavigate();
  const { credentials } = useAuth();
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [deletingBucket, setDeletingBucket] = useState<S3Bucket | null>(null);

  const bucketsQuery = useBucketsQuery(credentials);
  const buckets = bucketsQuery.data ?? [];
  const aclMutation = useSetBucketAclMutation(credentials);
  const updatingAcl = aclMutation.isPending ? aclMutation.variables.bucket : null;

  // A failed ACL change outranks the list error; dismissed by the next attempt.
  const error = aclMutation.error?.message ?? bucketsQuery.error?.message ?? null;

  const handleSelectBucket = (bucketName: string) => {
    navigate(`/buckets/${encodeURIComponent(bucketName)}`);
  };

  const handleBucketAclToggle = (bucketName: string) => {
    // One mutation instance: a second toggle would orphan the first's state.
    if (aclMutation.isPending) return;
    const bucket = buckets.find((b) => b.Name === bucketName);
    aclMutation.mutate({ bucket: bucketName, isPublic: !(bucket?.isPublic || false) });
  };

  const handleBucketCreated = () => {
    setShowCreateModal(false);
  };

  if (!credentials) return null;

  return (
    <>
      {error && (
        <div className="mb-5 rounded-lg border-l-[3px] border-[#ef4444] bg-red-500/10 px-4 py-3 text-sm text-danger">
          {error}
        </div>
      )}

      {/* Breadcrumb Navigation */}
      <div className="mb-6">
        <Breadcrumbs currentPage="buckets" showIcons={true} />
      </div>

      <div className="mb-6 flex items-center justify-between">
        <div>
          <p className="text-[11px] uppercase tracking-[0.08em] text-muted">Storage</p>
          <h1 className="text-3xl font-semibold text-primary">Buckets</h1>
        </div>
        {Constants.ENABLE_CREATE_BUCKET && (
          <div className="flex gap-2">
            <button
              onClick={() => setShowCreateModal(true)}
              className="rounded-lg border border-brand-400/30 bg-brand-500/10 px-4 py-2 text-sm font-medium text-accent transition-all duration-150 hover:border-brand-400/60 hover:bg-brand-500/20"
            >
              ➕ New Bucket
            </button>
          </div>
        )}
      </div>

      {bucketsQuery.isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <div
              key={`bucket-skeleton-${index}`}
              className="animate-pulse rounded-xl border border-hairline bg-surface p-5"
            >
              <div className="mb-4 h-4 w-2/3 rounded bg-fill-strong" />
              <div className="mb-6 h-3 w-1/2 rounded bg-fill" />
              <div className="h-px bg-fill-strong" />
              <div className="mt-3 flex items-center justify-between">
                <div className="h-5 w-16 rounded-full bg-fill-strong" />
                <div className="h-7 w-24 rounded-lg bg-fill-strong" />
              </div>
            </div>
          ))}
        </div>
      ) : buckets.length === 0 ? (
        <div className="rounded-xl border border-hairline bg-surface px-6 py-12 text-center">
          <p className="text-sm text-muted">
            {Constants.ENABLE_CREATE_BUCKET
              ? "No buckets yet. Create one to get started."
              : "No buckets available."}
          </p>
        </div>
      ) : (
        <BucketGrid
          buckets={buckets}
          updatingAcl={updatingAcl}
          onSelect={handleSelectBucket}
          onAclToggle={
            Constants.ENABLE_BUCKET_ACL_TOGGLE ? handleBucketAclToggle : undefined
          }
          onDelete={Constants.ENABLE_DELETE_BUCKET ? setDeletingBucket : undefined}
        />
      )}

      {Constants.ENABLE_CREATE_BUCKET && (
        <CreateBucketModal
          open={showCreateModal}
          onClose={() => setShowCreateModal(false)}
          onCreated={handleBucketCreated}
          credentials={credentials}
        />
      )}

      {deletingBucket && (
        <DeleteBucketModal
          open={true}
          bucket={deletingBucket}
          credentials={credentials}
          onClose={() => setDeletingBucket(null)}
          onDeleted={() => setDeletingBucket(null)}
        />
      )}
    </>
  );
}
