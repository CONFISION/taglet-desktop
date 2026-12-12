import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Eraser, Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { TaskItem } from '@sigil/core';

interface NoteContextMenuProps {
  x: number;
  y: number;
  boundsRef: React.RefObject<HTMLElement>;
  targetTask: TaskItem | null;
  completedCount: number;
  onToggleDone: (task: TaskItem) => void;
  onDeleteTask: (task: TaskItem) => void;
  onClearCompleted: () => void;
  onQuickCapture: () => void;
  onClose: () => void;
}

export const NoteContextMenu: React.FC<NoteContextMenuProps> = ({
  x,
  y,
  boundsRef,
  targetTask,
  completedCount,
  onToggleDone,
  onDeleteTask,
  onClearCompleted,
  onQuickCapture,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: x, top: y });

  useLayoutEffect(() => {
    const menuEl = menuRef.current;
    if (!menuEl) return;

    const menuW = menuEl.offsetWidth;
    const menuH = menuEl.offsetHeight;
    const pad = 8;

    const bounds = boundsRef.current?.getBoundingClientRect();
    const minX = (bounds ? bounds.left : 0) + pad;
    const minY = (bounds ? bounds.top : 0) + pad;
    const maxX = Math.max(minX, (bounds ? bounds.right : window.innerWidth) - menuW - pad);
    const maxY = Math.max(minY, (bounds ? bounds.bottom : window.innerHeight) - menuH - pad);

    setPos({
      left: Math.min(Math.max(x, minX), maxX),
      top: Math.min(Math.max(y, minY), maxY),
    });
  }, [x, y, boundsRef, targetTask, completedCount]);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onBlur = () => onClose();

    document.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      role="menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      className="frosted-panel fixed z-50 min-w-[152px] rounded-xl p-1 flex flex-col gap-0.5 text-[11.5px] text-slate-700 dark:text-slate-200 select-none"
    >
      {targetTask ? (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onToggleDone(targetTask);
              onClose();
            }}
            className="snappy w-full text-left px-2.5 py-1.5 rounded-lg flex items-center gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09]"
          >
            {targetTask.done ? (
              <>
                <RotateCcw className="w-3.5 h-3.5 opacity-70 shrink-0" />
                <span>恢复为未完成</span>
              </>
            ) : (
              <>
                <Check className="w-3.5 h-3.5 opacity-70 shrink-0" />
                <span>标记为已完成</span>
              </>
            )}
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onDeleteTask(targetTask);
              onClose();
            }}
            className="snappy w-full text-left px-2.5 py-1.5 rounded-lg flex items-center gap-2 text-rose-600 dark:text-rose-300 hover:bg-rose-500/15"
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" />
            <span>删除此条目</span>
          </button>

          {completedCount > 0 && (
            <>
              <div className="my-0.5 h-px bg-black/[0.07] dark:bg-white/[0.09]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onClearCompleted();
                  onClose();
                }}
                className="snappy w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-rose-600 dark:text-rose-300 hover:bg-rose-500/15"
              >
                <span className="flex items-center gap-2">
                  <Eraser className="w-3.5 h-3.5 shrink-0" />
                  <span>清理已完成</span>
                </span>
                <span className="font-mono text-[10.5px] opacity-75">{completedCount}</span>
              </button>
            </>
          )}
        </>
      ) : (
        <>
          {completedCount > 0 ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onClearCompleted();
                onClose();
              }}
              className="snappy w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-rose-600 dark:text-rose-300 hover:bg-rose-500/15"
            >
              <span className="flex items-center gap-2">
                <Eraser className="w-3.5 h-3.5 shrink-0" />
                <span>清理已完成</span>
              </span>
              <span className="font-mono text-[10.5px] opacity-75">{completedCount}</span>
            </button>
          ) : (
            <div className="px-2.5 py-1.5 rounded-lg flex items-center gap-2 opacity-45 cursor-default">
              <Eraser className="w-3.5 h-3.5 shrink-0" />
              <span>暂无已完成条目</span>
            </div>
          )}

          <div className="my-0.5 h-px bg-black/[0.07] dark:bg-white/[0.09]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onQuickCapture();
              onClose();
            }}
            className="snappy w-full text-left px-2.5 py-1.5 rounded-lg flex items-center gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09]"
          >
            <Plus className="w-3.5 h-3.5 opacity-70 shrink-0" />
            <span>向此便签捕获</span>
          </button>
        </>
      )}
    </div>
  );
};
