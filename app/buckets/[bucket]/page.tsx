"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams, useParams } from "next/navigation";
import { S3Object, SelectionClickInfo } from "@/lib/types";
import {
  useAclQuery,
  useDeleteObjectsMutation,
  useMarkFolderChanged,
} from "@/lib/s3-api";
import { normalizePrefix, toPagePrefix } from "@/lib/s3-prefix";
import { Breadcrumbs } from "../../components/layout/Breadcrumbs";
import { FileTable } from "../../components/files/FileTable";
import { FileDetailModal } from "../../components/files/FileDetailModal";
import { UploadModal } from "../../components/files/UploadModal";
import { CreateFolderModal } from "../../components/files/CreateFolderModal";
import { useAuth } from "@/context/AuthProvider";
import { useFileList } from "../../hook/useFileList";
import { ErrorBanner } from "../../components/files/ErrorBanner";
import { AclBadge } from "../../components/files/AclBadge";
import { BulkDeleteBar } from "../../components/files/BulkDeleteBar";
import { ConfirmDeleteModal } from "../../components/common/ConfirmDeleteModal";
import { SuccessToast } from "../../components/common/SuccessToast";
import { FolderPlusIcon, UploadIcon } from "../../components/icons/BucketPageIcons";

/** Rows waiting for the user to confirm their deletion. */
type PendingDelete = { keys: string[]; title: string };

const items = (n: number) => `${n.toLocaleString()} selected item${n !== 1 ? "s" : ""}`;
const objects = (n: number) => `${n.toLocaleString()} object${n !== 1 ? "s" : ""}`;

/** `selected` without the keys `files` no longer lists (the same Set if none). */
function keepListed(selected: Set<string>, files: S3Object[]): Set<string> {
  if (selected.size === 0) return selected;
  const listed = new Set(files.map((f) => f.Key));
  const kept = new Set([...selected].filter((key) => listed.has(key)));
  return kept.size === selected.size ? selected : kept;
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function BucketPage() {
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();

  const bucket = typeof params.bucket === "string" ? decodeURIComponent(params.bucket) : "";
  // Also the file-list query key; prefetching builds it the same way.
  const prefix = toPagePrefix(searchParams.get("prefix"));

  const { credentials, mode } = useAuth();
  const { files, loading, error, setError } = useFileList(bucket, prefix, credentials);
  // Usually already cached from the buckets page, so this makes no request.
  const { data: acl } = useAclQuery(bucket, credentials);
  const deleteObjects = useDeleteObjectsMutation(credentials, mode, bucket, prefix);
  const markFolderChanged = useMarkFolderChanged(bucket, prefix);

  const [selectedFile, setSelectedFile] = useState<S3Object | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [showCreateFolderModal, setShowCreateFolderModal] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const dismissNotice = useCallback(() => setNotice(null), []);
  // Anchor for shift-click range select — the index of the last row clicked
  // without shift held.
  const lastSelectedIndexRef = useRef<number | null>(null);

  // Only listed rows can be selected. When a refreshed listing drops rows (a
  // delete here or in another tab), they leave the selection: after Delete
  // Selected, what stays selected is what S3 didn't delete. Adjusted during
  // render, React's pattern for state that follows other values.
  const [listedFiles, setListedFiles] = useState(files);
  if (listedFiles !== files) {
    setListedFiles(files);
    setSelectedKeys((prev) => keepListed(prev, files));
  }

  // A new file list (folder navigation, refresh) invalidates the shift-click
  // anchor — its index would point at a different row than the one clicked.
  useEffect(() => {
    lastSelectedIndexRef.current = null;
  }, [files]);

  // ── Handlers ────────────────────────────────────────────────────────────────

  const handleFolderClick = (folder: S3Object) => {
    const folderPrefix = folder.Key.endsWith("/") ? folder.Key : `${folder.Key}/`;
    const normalized = normalizePrefix(folderPrefix);
    router.push(`/buckets/${encodeURIComponent(bucket)}?prefix=${encodeURIComponent(normalized)}`);
  };

  // The delete mutations refresh the listing themselves.
  const handleFileDeleted = () => {
    setSelectedFile(null);
  };

  const toggleSelectFile = (key: string, info?: SelectionClickInfo) => {
    const index = files.findIndex((f) => f.Key === key);

    // Shift-click extends the selection from the last clicked row to this one,
    // Finder/Explorer-style — additive, so it doesn't clear an existing selection.
    if (info?.shiftKey && lastSelectedIndexRef.current !== null && index !== -1) {
      const [start, end] = [lastSelectedIndexRef.current, index].sort((a, b) => a - b);
      const rangeKeys = files.slice(start, end + 1).map((f) => f.Key);
      setSelectedKeys((prev) => new Set([...prev, ...rangeKeys]));
      lastSelectedIndexRef.current = index;
      return;
    }

    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
    if (index !== -1) lastSelectedIndexRef.current = index;
  };

  const toggleSelectAll = () => {
    setSelectedKeys(
      selectedKeys.size === files.length ? new Set() : new Set(files.map((f: S3Object) => f.Key))
    );
  };

  // ── Deleting: select rows (files and/or folders), then the bulk bar ─────────

  const requestBulkDelete = () => {
    if (selectedKeys.size === 0) return;
    const count = selectedKeys.size;
    setPendingDelete({
      keys: Array.from(selectedKeys),
      title: `Delete ${count} selected item${count !== 1 ? "s" : ""}?`,
    });
  };

  const cancelDelete = () => {
    setPendingDelete(null);
    deleteObjects.reset();
  };

  const confirmDelete = async () => {
    if (!pendingDelete || deleteObjects.isPending) return;
    const { keys } = pendingDelete;
    setError(null);
    setNotice(null);
    try {
      // Resolves once the deletion has ended and the listing shows what S3
      // now holds; the rows that are gone have left the selection with it.
      const outcome = await deleteObjects.mutateAsync(keys);
      setPendingDelete(null);

      if (!outcome.finished) {
        // Timed out or lost contact: the job may still be running.
        setError(outcome.message);
      } else if (outcome.failedObjects > 0) {
        const { deletedObjects, failedObjects, failureDetail } = outcome;
        setError(
          `Failed to delete ${failedObjects.toLocaleString()} of ${objects(deletedObjects + failedObjects)}` +
            (failureDetail ? ` — ${failureDetail}` : "")
        );
      } else {
        const { deletedObjects } = outcome;
        setNotice(
          `Deleted ${items(keys.length)}` +
            (deletedObjects > keys.length ? ` (${objects(deletedObjects)})` : "")
        );
      }
    } catch {
      // Couldn't start, or the job failed: shown in the modal, which stays
      // open so the delete can be retried. The listing was still refreshed.
    }
  };

  const deletesFolder = pendingDelete?.keys.some((k) => k.endsWith("/")) ?? false;

  if (!credentials) return null;

  return (
    <>
      {/* Error banner */}
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {/* Page header */}
      <div className="mb-6">
        <p className="text-[11px] uppercase tracking-[0.08em] text-muted font-mono">{bucket}</p>
        <h1 className="text-2xl font-semibold text-primary mt-0.5">Files</h1>
      </div>

      {/* Toolbar */}
      <div className="mb-6 flex items-center justify-between gap-4 rounded-xl border border-hairline bg-surface px-4 py-3">
        <Breadcrumbs bucket={bucket} prefix={prefix} currentPage="bucket-details" showIcons />

        <div className="flex items-center gap-2 ml-auto">
          {/* ACL badge */}
          {acl && <AclBadge isPublic={acl.isPublic ?? false} />}

          <div className="mx-1 h-4 w-px bg-fill-strong" />

          {/* New folder */}
          <button
            onClick={() => setShowCreateFolderModal(true)}
            className="flex items-center gap-1.5 rounded-lg border border-warning/20 bg-warning/8 px-3 py-1.5 text-xs font-medium text-warning transition-all duration-150 hover:border-warning/40 hover:bg-warning/15"
          >
            <FolderPlusIcon />
            New Folder
          </button>

          {/* Upload */}
          <button
            onClick={() => setShowUploadModal(true)}
            className="flex items-center gap-1.5 rounded-lg border border-brand-400/20 bg-brand-500/8 px-3 py-1.5 text-xs font-medium text-accent transition-all duration-150 hover:border-brand-400/40 hover:bg-brand-500/15"
          >
            <UploadIcon />
            Upload
          </button>
        </div>
      </div>

      {/* File table */}
      <FileTable
        files={files}
        loading={loading}
        bucket={bucket}
        credentials={credentials ?? undefined}
        selectedKeys={selectedKeys}
        onToggleSelect={toggleSelectFile}
        onToggleSelectAll={toggleSelectAll}
        onFolderClick={handleFolderClick}
        onFileClick={setSelectedFile}
      />

      {/* Bulk delete bar — fixed to the viewport, so reserve room beneath the
          table for it rather than letting it cover the last rows. */}
      {selectedKeys.size > 0 && (
        <>
          <div className="h-20" aria-hidden />
          <BulkDeleteBar
            count={selectedKeys.size}
            loading={deleteObjects.isPending}
            onDelete={requestBulkDelete}
            onClear={() => setSelectedKeys(new Set())}
          />
        </>
      )}

      <ConfirmDeleteModal
        open={pendingDelete !== null}
        title={
          deleteObjects.isPending && pendingDelete
            ? `Deleting ${items(pendingDelete.keys.length)}…`
            : pendingDelete?.title ?? ""
        }
        description={
          deletesFolder
            ? "Folders are deleted with everything inside them. This can't be undone."
            : "This can't be undone."
        }
        itemCount={pendingDelete?.keys.length}
        pending={deleteObjects.isPending}
        progress={deleteObjects.progress}
        pendingNote={
          deletesFolder ? "Folders can hold many objects, so this may take a while." : undefined
        }
        error={deleteObjects.error?.message}
        onConfirm={confirmDelete}
        onCancel={cancelDelete}
      />

      {notice && <SuccessToast message={notice} onDismiss={dismissNotice} />}

      {/* File detail modal */}
      {selectedFile && (
        <FileDetailModal
          file={selectedFile}
          bucket={bucket}
          credentials={credentials}
          onClose={() => setSelectedFile(null)}
          onDeleted={handleFileDeleted}
        />
      )}

      {/* Upload modal */}
      <UploadModal
        open={showUploadModal}
        bucket={bucket}
        prefix={prefix}
        credentials={credentials}
        onClose={() => setShowUploadModal(false)}
        onUploaded={markFolderChanged}
      />

      {/* Create folder modal */}
      <CreateFolderModal
        open={showCreateFolderModal}
        bucket={bucket}
        prefix={prefix}
        credentials={credentials}
        onClose={() => setShowCreateFolderModal(false)}
      />
    </>
  );
}