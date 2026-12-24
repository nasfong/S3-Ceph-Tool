"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams, useParams } from "next/navigation";
import { S3Object, SelectionClickInfo } from "@/lib/types";
import {
  useAclQuery,
  useDeleteObjectsMutation,
  useMarkFolderChanged,
} from "@/lib/s3-api";
import { DeletionJobFailedError, type DeletionFailures } from "@/lib/deletion-job";
import { normalizePrefix, toPagePrefix } from "@/lib/s3-prefix";
import { Breadcrumbs } from "../../components/layout/Breadcrumbs";
import { useNavigate } from "../../components/layout/NavigationProgress";
import { FileTable } from "../../components/files/FileTable";
import { FilePagination } from "../../components/files/FilePagination";
import { FileDetailModal } from "../../components/files/FileDetailModal";
import { UploadModal } from "../../components/files/UploadModal";
import { CreateFolderModal } from "../../components/files/CreateFolderModal";
import { useAuth } from "@/context/AuthProvider";
import { useFileList } from "../../hook/useFileList";
import { ErrorBanner } from "../../components/files/ErrorBanner";
import { AclBadge } from "../../components/files/AclBadge";
import { BulkDeleteBar } from "../../components/files/BulkDeleteBar";
import { ConfirmDeleteModal } from "../../components/common/ConfirmDeleteModal";
import { DeletionFailureList } from "../../components/common/DeletionFailureList";
import { SuccessToast } from "../../components/common/SuccessToast";
import { FolderPlusIcon, UploadIcon } from "../../components/icons/BucketPageIcons";

/** Rows waiting for the user to confirm their deletion. */
type PendingDelete = {
  keys: string[];
  title: string;
  /** How many of them are on other pages, out of sight. */
  otherPagesCount: number;
};

const items = (n: number) => `${n.toLocaleString()} selected item${n !== 1 ? "s" : ""}`;
const objects = (n: number) => `${n.toLocaleString()} object${n !== 1 ? "s" : ""}`;

/** `selected` without the keys that match `gone` (the same Set if none do). */
function without(selected: Set<string>, gone: (key: string) => boolean): Set<string> {
  const kept = new Set([...selected].filter((key) => !gone(key)));
  return kept.size === selected.size ? selected : kept;
}

/**
 * The rows a finished job didn't delete: a file that failed, or a folder
 * holding an object that did. All of them when that can't be told, because the
 * gateway lists only the first failures.
 */
function notDeleted(keys: string[], { listed, failedObjects }: DeletionFailures): string[] {
  if (failedObjects === 0) return [];
  const rowOf = (failed: string) =>
    keys.find((key) => (key.endsWith("/") ? failed.startsWith(key) : failed === key));
  const rows = listed.map(({ key }) => rowOf(key));
  if (listed.length < failedObjects || rows.includes(undefined)) return keys;
  return keys.filter((key) => rows.includes(key));
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function BucketPage() {
  const navigate = useNavigate();
  const params = useParams();
  const searchParams = useSearchParams();

  const bucket = typeof params.bucket === "string" ? decodeURIComponent(params.bucket) : "";
  // Also the file-list query key; prefetching builds it the same way.
  const prefix = toPagePrefix(searchParams.get("prefix"));

  const { credentials } = useAuth();
  const {
    files,
    loading,
    error,
    setError,
    page,
    changingPage,
    hasNextPage,
    nextPage,
    previousPage,
    listing,
    isGone,
    forgetPage,
  } = useFileList(bucket, prefix, credentials);
  // Usually already cached from the buckets page, so this makes no request.
  const { data: acl } = useAclQuery(bucket, credentials);
  const deleteObjects = useDeleteObjectsMutation(credentials, bucket);
  const markFolderChanged = useMarkFolderChanged(bucket, prefix);

  const [selectedFile, setSelectedFile] = useState<S3Object | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [showCreateFolderModal, setShowCreateFolderModal] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  /** Listed in the error banner after a delete that only partly worked. */
  const [deleteFailures, setDeleteFailures] = useState<DeletionFailures | null>(null);
  // Opening another folder drops the failures, with their error (see
  // useFileList), and the selection, which is of one folder's rows.
  const [openPrefix, setOpenPrefix] = useState(prefix);
  if (openPrefix !== prefix) {
    setOpenPrefix(prefix);
    setDeleteFailures(null);
    setSelectedKeys(new Set());
  }
  const [notice, setNotice] = useState<string | null>(null);
  const dismissNotice = useCallback(() => setNotice(null), []);
  // Anchor for shift-click range select — the index of the last row clicked
  // without shift held.
  const lastSelectedIndexRef = useRef<number | null>(null);

  // The selection spans the folder's pages. When a listing shows that selected
  // rows no longer exist (a delete here or in another tab), they leave it.
  // Adjusted during render, React's pattern for state that follows other values.
  const [checkedListing, setCheckedListing] = useState(listing);
  if (checkedListing !== listing) {
    setCheckedListing(listing);
    setSelectedKeys((prev) => without(prev, isGone));
  }
  const selectedHere = files.filter((f) => selectedKeys.has(f.Key)).length;
  const selectedElsewhere = selectedKeys.size - selectedHere;

  // A new file list (folder navigation, refresh) invalidates the shift-click
  // anchor — its index would point at a different row than the one clicked.
  useEffect(() => {
    lastSelectedIndexRef.current = null;
  }, [files]);

  // ── Handlers ────────────────────────────────────────────────────────────────

  const handleFolderClick = (folder: S3Object) => {
    const folderPrefix = folder.Key.endsWith("/") ? folder.Key : `${folder.Key}/`;
    const normalized = normalizePrefix(folderPrefix);
    forgetPage(toPagePrefix(normalized));
    navigate(`/buckets/${encodeURIComponent(bucket)}?prefix=${encodeURIComponent(normalized)}`);
  };

  const turnPage = (turn: () => void) => {
    // An old delete error would hide the new page's own error.
    dismissError();
    turn();
    // The buttons sit below the list; the new page starts at its top.
    window.scrollTo({ top: 0 });
  };

  // The new row shows up by itself, unless its place is on another page.
  const handleFolderCreated = () => {
    if (page > 1 || hasNextPage) {
      setNotice("Folder created. Items are listed by name, so it may be on another page.");
    }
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

  /** Only this page's rows; those selected on other pages stay as they are. */
  const toggleSelectAll = () => {
    const pageKeys = new Set(files.map((f) => f.Key));
    setSelectedKeys((prev) =>
      selectedHere === files.length
        ? without(prev, (key) => pageKeys.has(key))
        : new Set([...prev, ...pageKeys])
    );
  };

  // ── Deleting: select rows (files and/or folders), then the bulk bar ─────────

  const requestBulkDelete = () => {
    if (selectedKeys.size === 0) return;
    const count = selectedKeys.size;
    setPendingDelete({
      keys: Array.from(selectedKeys),
      title: `Delete ${count} selected item${count !== 1 ? "s" : ""}?`,
      otherPagesCount: selectedElsewhere,
    });
  };

  const dismissError = () => {
    setError(null);
    setDeleteFailures(null);
  };

  const cancelDelete = () => {
    setPendingDelete(null);
    deleteObjects.reset();
  };

  // confirmDelete carries on, and reports the result once the list is fresh.
  const closeDoneDelete = () => {
    setPendingDelete(null);
    deleteObjects.skipDoneWait();
  };

  // The modal was closed from "Done" before the list had refreshed.
  const refreshingAfterDelete = deleteObjects.isPending && pendingDelete === null;
  const tableBusy = changingPage || refreshingAfterDelete;

  const confirmDelete = async () => {
    if (!pendingDelete || deleteObjects.isPending) return;
    const { keys } = pendingDelete;
    dismissError();
    setNotice(null);
    try {
      // Resolves once the deletion has ended and the listing shows what S3
      // now holds.
      const outcome = await deleteObjects.mutateAsync({ keys, prefix });
      setPendingDelete(null);

      if (outcome.finished) {
        // What stays selected is what S3 didn't delete. The listing can't tell
        // for rows on other pages.
        const deleted = new Set(keys);
        for (const key of notDeleted(keys, outcome.failures)) deleted.delete(key);
        setSelectedKeys((prev) => without(prev, (key) => deleted.has(key)));
      }

      if (!outcome.finished) {
        // Timed out or lost contact: the job may still be running.
        setError(outcome.message);
      } else if (outcome.failures.failedObjects > 0) {
        const { deletedObjects, failures, lastError } = outcome;
        const { failedObjects } = failures;
        setError(
          `Failed to delete ${failedObjects.toLocaleString()} of ${objects(deletedObjects + failedObjects)}` +
            (lastError ? `: ${lastError}` : "")
        );
        setDeleteFailures(failures);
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
      {error && (
        <ErrorBanner message={error} onDismiss={dismissError}>
          {deleteFailures && <DeletionFailureList {...deleteFailures} />}
        </ErrorBanner>
      )}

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

      {/* File table — old rows can't be used while the next page loads, or while
          the list refreshes after a delete. */}
      <div
        inert={tableBusy}
        aria-busy={tableBusy}
        className={`transition-opacity duration-150 ${tableBusy ? "opacity-50" : ""}`}
      >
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
      </div>

      {!loading && (
        <FilePagination
          page={page}
          itemCount={files.length}
          hasNext={hasNextPage}
          loading={changingPage}
          onPrevious={() => turnPage(previousPage)}
          onNext={() => turnPage(nextPage)}
        />
      )}

      {/* Bulk delete bar — fixed to the viewport, so reserve room beneath the
          table for it rather than letting it cover the last rows. */}
      {selectedKeys.size > 0 && !refreshingAfterDelete && (
        <>
          <div className="h-20" aria-hidden />
          <BulkDeleteBar
            count={selectedKeys.size}
            otherPagesCount={selectedElsewhere}
            // Which rows are out of sight isn't settled until the page has loaded.
            disabled={changingPage}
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
        description={[
          pendingDelete?.otherPagesCount
            ? `Includes ${pendingDelete.otherPagesCount.toLocaleString()} on other pages.`
            : "",
          deletesFolder ? "Folders are deleted with everything inside them." : "",
          "This can't be undone.",
        ]
          .filter(Boolean)
          .join(" ")}
        itemCount={pendingDelete?.keys.length}
        pending={deleteObjects.isPending}
        progress={deleteObjects.progress}
        pendingNote={
          deletesFolder
            ? "Large folders may take a while. Once deletion has started, it continues on the server even if you close this page."
            : undefined
        }
        error={deleteObjects.error?.message}
        failures={
          deleteObjects.error instanceof DeletionJobFailedError ? deleteObjects.error.failures : null
        }
        onConfirm={confirmDelete}
        onCancel={cancelDelete}
        onDone={closeDoneDelete}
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
        onCreated={handleFolderCreated}
      />
    </>
  );
}