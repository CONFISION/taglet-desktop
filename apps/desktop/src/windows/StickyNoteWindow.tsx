import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Layers, Moon, Palette, Plus, Settings, Sun } from 'lucide-react';
import {
  DEFAULT_COOL_DAYS,
  addDays,
  appendLineToSection,
  ensureTaskMetadataOnEdit,
  formatIsoDate,
  formatTaskLine,
  parseMarkdownTasks,
  replaceOrRemoveTaskLine,
  type TaskItem,
} from '@sigil/core';
import { PromoteDropdown } from '../components/PromoteDropdown';
import { NoteContextMenu } from '../components/NoteContextMenu';
import type { HangTagAnchorGroup } from '../components/HangTagOverlay';
import { extractFileAttachments } from '../lib/fileRefs';
import {
  atomicWriteMarkdownFile,
  getCurrentWindowGeometry,
  listenEvent,
  loadUiState,
  listWorkspaceNames,
  openCaptureWithPrefix,
  openSettingsWindow,
  readSingleNoteFile,
  saveUiState,
  setCurrentWindowLogicalSize,
  setStickyLayerMode,
  startNativeResize,
  toggleGlobalTheme,
  type DisplayMode,
  type NoteColor,
} from '../lib/bridge';

// Lazy-loaded on demand: notes with 0 file attachments NEVER load or run the physics engine!
const LazyHangTagOverlay = React.lazy(() => import('../components/HangTagOverlay'));

const NOTE_COLORS: NoteColor[] = ['yellow', 'pink', 'blue', 'mint', 'lilac', 'paper'];
const MODE_CYCLE: DisplayMode[] = ['desktop', 'top', 'peek'];
const MODE_LABELS: Record<DisplayMode, string> = {
  desktop: '常驻桌面',
  top: '始终置顶',
  peek: '快捷键呼出',
};

interface StickyNoteWindowProps {
  file: string;
}

export const StickyNoteWindow: React.FC<StickyNoteWindowProps> = ({ file }) => {
  const [today] = useState(() => formatIsoDate(new Date()));
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [displayMode, setDisplayMode] = useState<DisplayMode>('top');
  const [defaultCoolDays, setDefaultCoolDays] = useState<number>(DEFAULT_COOL_DAYS);
  const [color, setColor] = useState<NoteColor>(file === 'INBOX.md' ? 'yellow' : 'blue');
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [rawContent, setRawContent] = useState<string>('');
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [promoteChoices, setPromoteChoices] = useState<Record<string, string>>({});
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    task: TaskItem | null;
    taskKey: string | null;
  } | null>(null);

  const cardRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [tagLayout, setTagLayout] = useState<{ cardRightX: number; groups: HangTagAnchorGroup[] }>({
    cardRightX: 0,
    groups: [],
  });

  const colorRef = useRef<NoteColor>(color);
  colorRef.current = color;

  const title = file === 'INBOX.md' ? 'INBOX.md' : `&${file.split('/')[0]}`;
  const wsPrefix = file === 'INBOX.md' ? '' : `&${file.split('/')[0]} `;

  const refreshFileOnly = useCallback(async () => {
    const content = await readSingleNoteFile(file);
    setRawContent(content);
    setTasks(parseMarkdownTasks(file, content));
    setInitialLoaded(true);
  }, [file]);

  const refreshUiOnly = useCallback(async () => {
    const ui = await loadUiState();
    setTheme(ui.theme);
    setDisplayMode(ui.displayMode);
    setDefaultCoolDays(ui.defaultCoolDays);
    document.documentElement.classList.toggle('dark', ui.theme === 'dark');
    if (ui.notes[file]?.color) {
      setColor(ui.notes[file].color);
    }
  }, [file]);

  const refreshWorkspacesList = useCallback(async () => {
    // 只取名字（read_dir），不拉全量快照，所以可以安全地被 ui-changed 高频触发
    setWorkspaces(await listWorkspaceNames());
  }, []);

  useEffect(() => {
    let cancelled = false;
    const unsubs: Array<() => void> = [];

    void Promise.all([refreshUiOnly(), refreshFileOnly()]);

    listenEvent<string | null>('sigil://files-changed', (changedRel) => {
      if (changedRel && changedRel !== '*' && changedRel !== file) {
        return;
      }
      void refreshFileOnly();
      if (changedRel === '*' || !changedRel) {
        void refreshWorkspacesList();
      }
    }).then((u) => {
      if (cancelled) u();
      else unsubs.push(u);
    });

    listenEvent<void>('sigil://ui-changed', () => {
      void refreshUiOnly();
      // 工作区的增删同样走 ui-changed；不刷新列表会让「转正」下拉停在旧数据
      void refreshWorkspacesList();
    }).then((u) => {
      if (cancelled) u();
      else unsubs.push(u);
    });

    return () => {
      cancelled = true;
      unsubs.forEach((u) => u());
    };
  }, [file, refreshFileOnly, refreshUiOnly, refreshWorkspacesList]);

  const handleCycleColor = async () => {
    const nextColor = NOTE_COLORS[(NOTE_COLORS.indexOf(color) + 1) % NOTE_COLORS.length];
    setColor(nextColor);
    const ui = await loadUiState();
    ui.notes[file] = { ...(ui.notes[file] ?? { color: nextColor }), color: nextColor };
    await saveUiState(ui);
  };

  const handleCycleMode = async () => {
    const nextMode = MODE_CYCLE[(MODE_CYCLE.indexOf(displayMode) + 1) % MODE_CYCLE.length];
    setDisplayMode(nextMode);
    await setStickyLayerMode(nextMode);
  };

  const handleToggleDone = async (target: TaskItem) => {
    const base = ensureTaskMetadataOnEdit(target, today);
    const done = !base.done;
    const updated: TaskItem = { ...base, done, doneAt: done ? today : null };
    const nextRaw = replaceOrRemoveTaskLine(rawContent, target, formatTaskLine(updated));
    setRawContent(nextRaw);
    setTasks(parseMarkdownTasks(file, nextRaw));
    await atomicWriteMarkdownFile(file, nextRaw);
  };

  const handlePromote = async (target: TaskItem, targetWs: string) => {
    const nextFile = targetWs ? `${targetWs}/TODO.md` : file;
    const updated: TaskItem = { ...target, cool: null, wsMeta: null, file: nextFile };

    if (nextFile === file) {
      const nextRaw = replaceOrRemoveTaskLine(rawContent, target, formatTaskLine(updated));
      setRawContent(nextRaw);
      setTasks(parseMarkdownTasks(file, nextRaw));
      await atomicWriteMarkdownFile(file, nextRaw);
    } else {
      const nextSrcRaw = replaceOrRemoveTaskLine(rawContent, target, null);
      setRawContent(nextSrcRaw);
      setTasks(parseMarkdownTasks(file, nextSrcRaw));
      await atomicWriteMarkdownFile(file, nextSrcRaw);

      const dstRaw = (await readSingleNoteFile(nextFile)) || `# ${targetWs} TODO\n`;
      await atomicWriteMarkdownFile(nextFile, appendLineToSection(dstRaw, updated.kind, formatTaskLine(updated)));
    }
  };

  const handleSnooze = async (target: TaskItem) => {
    const updated: TaskItem = { ...target, cool: addDays(today, defaultCoolDays) };
    const nextRaw = replaceOrRemoveTaskLine(rawContent, target, formatTaskLine(updated));
    setRawContent(nextRaw);
    setTasks(parseMarkdownTasks(file, nextRaw));
    await atomicWriteMarkdownFile(file, nextRaw);
  };

  const handleDrop = async (target: TaskItem) => {
    const nextRaw = replaceOrRemoveTaskLine(rawContent, target, null);
    setRawContent(nextRaw);
    setTasks(parseMarkdownTasks(file, nextRaw));
    await atomicWriteMarkdownFile(file, nextRaw);
  };

  const handleClearCompleted = async () => {
    const completed = tasks.filter((t) => t.done);
    if (completed.length === 0) return;
    let nextRaw = rawContent;
    for (const t of completed) {
      nextRaw = replaceOrRemoveTaskLine(nextRaw, t, null);
    }
    setRawContent(nextRaw);
    setTasks(parseMarkdownTasks(file, nextRaw));
    await atomicWriteMarkdownFile(file, nextRaw);
  };

  const openContextMenu = (
    e: React.MouseEvent,
    task: TaskItem | null = null,
    taskKey: string | null = null
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, task, taskKey });
  };

  const closeContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  const { dueTasks, normalTasks, openCount, completedCount, parsedMap, hasAnyAttachments } = useMemo(() => {
    const due: TaskItem[] = [];
    const normal: TaskItem[] = [];
    const map = new Map<string, ReturnType<typeof extractFileAttachments>>();
    let open = 0;
    let completed = 0;
    let anyAtt = false;

    for (const t of tasks) {
      const key = t.id ?? t.uid ?? t.text;
      const extracted = extractFileAttachments(t.text);
      map.set(key, extracted);
      if (extracted.attachments.length > 0) anyAtt = true;
      if (t.done) completed++;
      else open++;
      if (!t.done && t.cool && today >= t.cool) {
        due.push(t);
      } else {
        normal.push(t);
      }
    }
    return {
      dueTasks: due,
      normalTasks: normal,
      openCount: open,
      completedCount: completed,
      parsedMap: map,
      hasAnyAttachments: anyAtt,
    };
  }, [tasks, today]);

  useEffect(() => {
    if (dueTasks.length > 0 && workspaces.length === 0) {
      void refreshWorkspacesList();
    }
  }, [dueTasks.length, workspaces.length, refreshWorkspacesList]);

  const measureTagAnchors = useCallback(() => {
    if (!hasAnyAttachments || !cardRef.current) {
      setTagLayout({ cardRightX: 0, groups: [] });
      return;
    }
    const cardRect = cardRef.current.getBoundingClientRect();
    const groups: HangTagAnchorGroup[] = [];

    for (const t of normalTasks) {
      const key = t.id ?? t.uid ?? t.text;
      const info = parsedMap.get(key);
      if (!info || info.attachments.length === 0) continue;
      const rowEl = rowRefs.current[key];
      if (!rowEl) continue;
      const r = rowEl.getBoundingClientRect();
      // Only show eyelet if row is visible inside card body
      if (r.bottom < cardRect.top + 38 || r.top > cardRect.bottom - 6) continue;
      const anchorY = Math.max(cardRect.top + 44, Math.min(cardRect.bottom - 18, r.top + 14));
      groups.push({ taskKey: key, anchorY, attachments: info.attachments });
    }
    setTagLayout({ cardRightX: cardRect.right, groups });
  }, [hasAnyAttachments, normalTasks, parsedMap]);

  // Only auto-adjust window stage on real 0 <-> >0 attachment transitions AFTER initial load
  // so restarting the app preserves the user's exact saved size!
  const prevHasAttRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (!initialLoaded) return;
    const prev = prevHasAttRef.current;
    prevHasAttRef.current = hasAnyAttachments;
    if (prev === null) return;
    if (prev !== hasAnyAttachments) {
      void (async () => {
        const geom = await getCurrentWindowGeometry();
        if (!geom) return;
        const nextW = hasAnyAttachments
          ? Math.min(1200, geom.w + 150)
          : Math.max(240, geom.w - 150);
        const nextH = hasAnyAttachments
          ? Math.min(1000, geom.h + 92)
          : Math.max(200, geom.h - 92);
        await setCurrentWindowLogicalSize(nextW, nextH);
      })();
    }
  }, [initialLoaded, hasAnyAttachments]);

  useLayoutEffect(() => {
    if (!hasAnyAttachments) return;
    measureTagAnchors();
    window.addEventListener('resize', measureTagAnchors);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && cardRef.current) {
      ro = new ResizeObserver(() => measureTagAnchors());
      ro.observe(cardRef.current);
    }
    return () => {
      window.removeEventListener('resize', measureTagAnchors);
      ro?.disconnect();
    };
  }, [hasAnyAttachments, measureTagAnchors]);

  return (
    <div
      onContextMenu={(e) => {
        e.preventDefault();
        setContextMenu(null);
      }}
      className={`w-full h-full pl-2 ${hasAnyAttachments ? 'pt-[68px] pb-[40px] pr-[158px]' : 'py-2 pr-2'}`}
    >
      <div
        ref={cardRef}
        onContextMenu={(e) => openContextMenu(e, null, null)}
        className={`sticky-card note-${color}`}
      >
        {/* OS-Native Drag Region Header */}
        <div
          data-tauri-drag-region
          onDoubleClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          className="group px-3.5 py-2.5 flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing border-b border-black/[0.08] dark:border-white/[0.08]"
        >
          <div data-tauri-drag-region className="flex items-center gap-2 min-w-0">
            <span data-tauri-drag-region className="font-mono text-xs font-semibold tracking-tight truncate">
              {title}
            </span>
            <span data-tauri-drag-region className="font-mono text-[10.5px] opacity-55">
              {openCount}
            </span>
          </div>

          <div className="flex items-center gap-0.5 opacity-35 group-hover:opacity-100 snappy">
            <button
              type="button"
              onClick={() => void openCaptureWithPrefix(wsPrefix)}
              title="向此便签捕获"
              className="p-1 rounded-md hover:bg-black/[0.07] dark:hover:bg-white/[0.1]"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleCycleColor()}
              title="切换便签纸色"
              className="p-1 rounded-md hover:bg-black/[0.07] dark:hover:bg-white/[0.1]"
            >
              <Palette className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleCycleMode()}
              title={`当前模式：${MODE_LABELS[displayMode]}（点击切换）`}
              className="p-1 rounded-md hover:bg-black/[0.07] dark:hover:bg-white/[0.1]"
            >
              <Layers className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void toggleGlobalTheme()}
              title="切换浅色 / 深色"
              className="p-1 rounded-md hover:bg-black/[0.07] dark:hover:bg-white/[0.1]"
            >
              {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => void openSettingsWindow()}
              title="配置工作区 / 提及 / 标签"
              className="p-1 rounded-md hover:bg-black/[0.07] dark:hover:bg-white/[0.1]"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Scrollable Task List */}
        <div
          ref={scrollRef}
          onScroll={() => {
            if (contextMenu) setContextMenu(null);
            if (hasAnyAttachments) measureTagAnchors();
          }}
          className="flex-1 overflow-y-auto px-3 py-2 flex flex-col gap-1.5 select-text"
        >
          {dueTasks.length > 0 && (
            <div className="mb-1 rounded-xl bg-black/[0.05] dark:bg-white/[0.07] p-2 flex flex-col gap-2">
              <div className="flex items-center justify-between text-[10.5px] font-medium opacity-80">
                <span>冷静期已到期 · 待确认</span>
                <span className="font-mono">{dueTasks.length}</span>
              </div>
              {dueTasks.map((t) => {
                const key = t.id ?? t.uid ?? t.text;
                const target = key in promoteChoices ? promoteChoices[key] : (t.wsMeta ?? '');
                return (
                  <div
                    key={key}
                    onContextMenu={(e) => openContextMenu(e, t, key)}
                    className={`rounded-xl bg-white/75 dark:bg-black/25 p-2 flex flex-col gap-1.5 ${
                      contextMenu?.taskKey === key ? 'ring-1 ring-black/20 dark:ring-white/25' : ''
                    }`}
                  >
                    <p className="text-xs leading-snug break-words">{t.text}</p>
                    <div className="flex items-center gap-1 flex-wrap">
                      <PromoteDropdown
                        value={target}
                        workspaces={workspaces}
                        onChange={(val) => setPromoteChoices((prev) => ({ ...prev, [key]: val }))}
                      />
                      <button
                        type="button"
                        onClick={() => void handlePromote(t, target)}
                        className="snappy px-2 py-0.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900 text-[10.5px] font-medium"
                      >
                        转正
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSnooze(t)}
                        className="snappy px-1.5 py-0.5 rounded-lg bg-black/[0.07] hover:bg-black/[0.12] dark:bg-white/15 text-[10.5px]"
                      >
                        +{defaultCoolDays}d
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDrop(t)}
                        className="snappy px-1.5 py-0.5 rounded-lg text-rose-600 dark:text-rose-300 hover:bg-rose-500/15 text-[10.5px]"
                      >
                        丢弃
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {normalTasks.length === 0 && dueTasks.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-[11.5px] opacity-45 py-6">
              空白便签
            </div>
          ) : (
            normalTasks.map((t) => {
              const key = t.id ?? t.uid ?? t.text;
              const isCooling = !t.done && Boolean(t.cool);
              const extracted = parsedMap.get(key);
              const hasAtt = Boolean(extracted && extracted.attachments.length > 0);
              return (
                <div
                  key={key}
                  ref={(el) => {
                    rowRefs.current[key] = el;
                  }}
                  onContextMenu={(e) => openContextMenu(e, t, key)}
                  className={`rounded-lg px-1.5 py-1.5 flex items-start gap-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.05] snappy ${
                    contextMenu?.taskKey === key ? 'bg-black/[0.07] dark:bg-white/[0.1]' : ''
                  } ${t.done ? 'opacity-45' : ''} ${hasAtt ? 'pr-5' : ''}`}
                >
                  <button
                    type="button"
                    onClick={() => void handleToggleDone(t)}
                    className={`mt-[2px] w-4 h-4 rounded-[5px] border flex items-center justify-center shrink-0 snappy ${
                      t.done ? 'bg-current border-current' : 'note-checkbox'
                    }`}
                  >
                    {t.done && <Check className="w-2.5 h-2.5 text-white dark:text-slate-900" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className={`text-[13px] leading-snug break-words ${t.done ? 'line-through' : ''}`}>
                      {extracted ? extracted.displayText : t.text}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] font-mono opacity-60">
                      <span>{t.kind}</span>
                      {t.wsMeta && <span>ws:{t.wsMeta}</span>}
                      {t.to && <span>@{t.to}</span>}
                      {isCooling && t.cool && <span>冷静至 {t.cool.slice(5)}</span>}
                      {t.tags.map((tag) => (
                        <span key={tag}>#{tag}</span>
                      ))}
                      {!t.id && <span className="italic">无注释</span>}
                      {t.extraMeta.map((m) => (
                        <span key={m}>{m}</span>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Native OS Multi-Edge & Corner Resize Handles (left/bottom/SW never blocked by hang-tags!) */}
        <div
          onPointerDown={() => void startNativeResize('West')}
          className="absolute left-0 top-3 bottom-3 w-1.5 cursor-ew-resize"
          title="拖拽左边缘调整宽度"
        />
        <div
          onPointerDown={() => void startNativeResize('East')}
          className="absolute right-0 top-3 bottom-3 w-1.5 cursor-ew-resize"
          title="拖拽右边缘调整宽度"
        />
        <div
          onPointerDown={() => void startNativeResize('South')}
          className="absolute bottom-0 left-3 right-3 h-1.5 cursor-ns-resize"
          title="拖拽底边缘调整高度"
        />
        <div
          onPointerDown={() => void startNativeResize('SouthWest')}
          className="absolute left-0 bottom-0 w-4 h-4 cursor-nesw-resize flex items-end justify-start p-1 opacity-25 hover:opacity-80 snappy"
          title="拖拽左下角调整大小"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <path d="M1 1L9 9M1 5L5 9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </div>
        <div
          onPointerDown={() => void startNativeResize('SouthEast')}
          className="absolute right-0 bottom-0 w-4 h-4 cursor-nwse-resize flex items-end justify-end p-1 opacity-35 hover:opacity-80 snappy"
          title="拖拽右下角调整大小"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <path d="M9 1L1 9M9 5L5 9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </div>
      </div>

      {/* Custom Native-Style Context Menu */}
      {contextMenu && (
        <NoteContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          boundsRef={cardRef}
          targetTask={contextMenu.task}
          completedCount={completedCount}
          onToggleDone={(t) => void handleToggleDone(t)}
          onDeleteTask={(t) => void handleDrop(t)}
          onClearCompleted={() => void handleClearCompleted()}
          onQuickCapture={() => void openCaptureWithPrefix(wsPrefix)}
          onClose={closeContextMenu}
        />
      )}

      {/* On-Demand Lazy Physics Hang-Tag System (only loaded & mounted when note has attachments) */}
      {hasAnyAttachments && tagLayout.groups.length > 0 && (
        <Suspense fallback={null}>
          <LazyHangTagOverlay
            workspaceFile={file}
            cardRightX={tagLayout.cardRightX}
            groups={tagLayout.groups}
          />
        </Suspense>
      )}
    </div>
  );
};
