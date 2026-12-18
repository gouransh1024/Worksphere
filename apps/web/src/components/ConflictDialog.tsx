'use client';

import { useEffect, useRef } from 'react';
import type { TaskItem } from '@/lib/types';

interface ConflictDialogProps {
  conflict: {
    expectedVersion: number;
    latestTask: TaskItem;
  } | null;
  onReloadLatest: (latest: TaskItem) => void;
  onDismiss: () => void;
}

export function ConflictDialog({
  conflict,
  onReloadLatest,
  onDismiss,
}: ConflictDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (conflict && !el.open) {
      el.showModal();
    } else if (!conflict && el.open) {
      el.close();
    }
  }, [conflict]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="conflict-dialog-title"
      onCancel={onDismiss}
      className="w-full max-w-md rounded-xl border border-amber-300 bg-white p-6 shadow-xl"
    >
      <h1 id="conflict-dialog-title" className="text-lg font-bold text-slate-900">
        Concurrent Edit Conflict (HTTP 409)
      </h1>
      {conflict && (
        <div className="mt-3 space-y-3 text-sm text-slate-700">
          <p>
            Your edit targeted <strong>version {conflict.expectedVersion}</strong>, but another teammate already updated this task to{' '}
            <strong>version {conflict.latestTask.version}</strong>.
          </p>
          <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs">
            <p className="font-semibold text-slate-900">Latest Server State:</p>
            <p className="mt-1">Title: {conflict.latestTask.title}</p>
            <p>Status: {conflict.latestTask.status}</p>
            <p>Priority: {conflict.latestTask.priority}</p>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onDismiss}
              className="rounded-md border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => onReloadLatest(conflict.latestTask)}
              className="rounded-md bg-blue-700 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-800"
            >
              Reload Latest State (v{conflict.latestTask.version})
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
