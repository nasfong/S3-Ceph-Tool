"use client";

import { S3Credentials, S3Object, SelectionClickInfo } from "@/lib/types";
import { usePrefetchFolder } from "@/lib/s3-api";
import { formatSize, formatDate, getFileIcon } from "@/lib/format";
import { getFileName } from "@/lib/s3-prefix";

type FileRowProps = {
  file: S3Object;
  bucket: string;
  credentials?: S3Credentials;
  isSelected?: boolean;
  hasSelection?: boolean; // True if ANY items are selected globally
  onToggleSelect?: (info: SelectionClickInfo) => void;
  onFolderClick: (folder: S3Object) => void;
  onFileClick: (file: S3Object) => void;
};

export function FileRow({ 
  file, 
  bucket, 
  credentials, 
  isSelected = false,
  hasSelection = false,
  onToggleSelect,
  onFolderClick, 
  onFileClick,
}: FileRowProps) {
  const prefetch = usePrefetchFolder(bucket, credentials, file.Key);

  const handleClick = () => {
    if (file.isFolder) {
      prefetch.onOpen();
      onFolderClick(file);
    } else {
      onFileClick(file);
    }
  };

  // Use S3-aware filename extraction that properly handles prefixes and decoding
  const filename = getFileName(file.Key);

  const handleRowClick = (e: React.MouseEvent) => {
    // Don't navigate if clicking on the checkbox
    if ((e.target as HTMLElement).closest('input[type="checkbox"]') || 
        (e.target as HTMLElement).closest('button')) {
      return;
    }
    
    // If any items are selected, clicking toggles selection instead of navigating
    // (shift-click here also extends the range, same as the checkbox)
    if (hasSelection) {
      onToggleSelect?.({ shiftKey: e.shiftKey });
      return;
    }
    
    // Otherwise, navigate/open modal
    handleClick();
  };

  if (file.isFolder) {
    return (
      <div
        onClick={handleRowClick}
        // Load the folder's listing while the pointer rests on it.
        onMouseEnter={prefetch.onEnter}
        onMouseLeave={prefetch.onLeave}
        className={`grid grid-cols-12 items-center border-b border-hairline px-4 py-3 transition-all duration-150 cursor-pointer ${isSelected ? "bg-brand-500/10" : "hover:bg-fill-faint"}`}
      >
        <span className="col-span-1 flex items-center">
          <input
            type="checkbox"
            checked={isSelected}
            onChange={(e) => {
              e.stopPropagation();
              // React backs a checkbox's onChange with the native click event,
              // so shiftKey is genuinely available via nativeEvent here.
              onToggleSelect?.({ shiftKey: (e.nativeEvent as MouseEvent).shiftKey });
            }}
            className="h-4 w-4 rounded border-hairline cursor-pointer"
          />
        </span>
        <span className="col-span-1 text-base text-warning">
          📁
        </span>
        <div className="col-span-5 min-w-0">
          <p className="truncate font-mono text-sm text-primary">{filename}</p>
        </div>
        <p className="col-span-3 truncate font-mono text-xs text-muted">
          {file.LastModified ? formatDate(file.LastModified) : "—"}
        </p>
        {/* Folders have no size: S3 stores none for them. They're deleted by
            selecting them and using the bulk bar. */}
        <span className="col-span-2 text-right font-mono text-xs text-muted">—</span>
      </div>
    );
  }

  return (
    <div
      onClick={handleRowClick}
      className={`grid grid-cols-12 items-center border-b border-hairline px-4 py-3 transition-all duration-150 cursor-pointer ${isSelected ? "bg-brand-500/10" : "hover:bg-fill-faint"}`}
    >
      <span className="col-span-1 flex items-center">
        <input
          type="checkbox"
          checked={isSelected}
          onChange={(e) => {
            e.stopPropagation();
            // React backs a checkbox's onChange with the native click event,
            // so shiftKey is genuinely available via nativeEvent here.
            onToggleSelect?.({ shiftKey: (e.nativeEvent as MouseEvent).shiftKey });
          }}
          className="h-4 w-4 rounded border-hairline cursor-pointer"
        />
      </span>
      <span className="col-span-1 text-base">
        {getFileIcon(file.Key)}
      </span>
      <div className="col-span-5 min-w-0">
        <p className="truncate font-mono text-sm text-primary">{filename}</p>
      </div>
      <p className="col-span-3 truncate font-mono text-xs text-muted">
        {formatDate(file.LastModified)}
      </p>
      <span className="col-span-2 text-right font-mono text-xs text-muted">
        {formatSize(file.Size)}
      </span>
    </div>
  );
}
