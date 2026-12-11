import React, { useCallback, useEffect, useState } from 'react';
import {
  AtSign,
  Check,
  Eye,
  EyeOff,
  FolderKanban,
  FolderOpen,
  Hash,
  Keyboard,
  Moon,
  Palette,
  Pencil,
  Plus,
  SlidersHorizontal,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { parseMarkdownTasks } from '@sigil/core';
import {
  closeNoteWindow,
  deleteWorkspace,
  getAutostartEnabled,
  hideCurrentWindow,
  listenEvent,
  loadUiState,
  loadWorkspaceSnapshot,
  openWorkspaceFolder,
  pickFolderDialog,
  registerWorkspaceWindow,
  saveUiState,
  setAutostartEnabled,
  setStickyLayerMode,
  startNativeResizeSE,
  toggleGlobalTheme,
  upsertWorkspace,
  type AgentConfig,
  type DisplayMode,
  type NoteColor,
  type PersistedUiState,
} from '../lib/bridge';

type TabKey = 'general' | 'workspaces' | 'agents' | 'tags' | 'shortcuts';

const NOTE_COLORS: NoteColor[] = ['paper', 'yellow', 'blue', 'pink', 'mint', 'lilac'];

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { key: 'general', label: '常规与外观', icon: SlidersHorizontal },
  { key: 'workspaces', label: '工作区 (&)', icon: FolderKanban },
  { key: 'agents', label: '提及对象 (@)', icon: AtSign },
  { key: 'tags', label: '标签 (#)', icon: Hash },
  { key: 'shortcuts', label: '快捷键', icon: Keyboard },
];

export const SettingsWindow: React.FC = () => {
  const [tab, setTab] = useState<TabKey>('general');
  const [uiState, setUiState] = useState<PersistedUiState | null>(null);
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [resolvedPaths, setResolvedPaths] = useState<Record<string, string>>({});
  const [discoveredTags, setDiscoveredTags] = useState<string[]>([]);

  const [newWs, setNewWs] = useState('');
  const [newWsPath, setNewWsPath] = useState('');
  const [editingWs, setEditingWs] = useState<string | null>(null);
  const [editingPath, setEditingPath] = useState('');

  const [newAgentId, setNewAgentId] = useState('');
  const [newAgentLabel, setNewAgentLabel] = useState('');
  const [newTag, setNewTag] = useState('');
  const [autostart, setAutostart] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2600);
  };

  const refresh = useCallback(async () => {
    const [snap, ui, auto] = await Promise.all([
      loadWorkspaceSnapshot(),
      loadUiState(),
      getAutostartEnabled(),
    ]);
    document.documentElement.classList.toggle('dark', ui.theme === 'dark');
    setUiState(ui);
    setAutostart(auto);
    setWorkspaces(snap.workspaces);
    setResolvedPaths(snap.workspacePaths ?? {});

    const found = new Set<string>();
    for (const [f, content] of Object.entries(snap.files)) {
      parseMarkdownTasks(f, content).forEach((t) => t.tags.forEach((tag) => found.add(tag)));
    }
    setDiscoveredTags(Array.from(found).filter((t) => !ui.tags.includes(t)));
  }, []);

  useEffect(() => {
    void refresh();
    const unsubs: Array<() => void> = [];
    listenEvent<void>('sigil://files-changed', () => void refresh()).then((u) => unsubs.push(u));
    listenEvent<void>('sigil://ui-changed', () => void refresh()).then((u) => unsubs.push(u));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editingWs) {
          setEditingWs(null);
        } else {
          void hideCurrentWindow();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      unsubs.forEach((u) => u());
    };
  }, [refresh, editingWs]);

  const updateUi = async (patch: Partial<PersistedUiState>, toast?: string) => {
    if (!uiState) return;
    const next: PersistedUiState = { ...uiState, ...patch };
    setUiState(next);
    await saveUiState(next);
    if (toast) flash(toast);
  };

  const handleCycleColor = async () => {
    if (!uiState) return;
    const idx = NOTE_COLORS.indexOf(uiState.settingsColor);
    const nextColor = NOTE_COLORS[(idx + 1) % NOTE_COLORS.length];
    await updateUi({ settingsColor: nextColor });
  };

  const handleSetMode = async (mode: DisplayMode) => {
    if (!uiState) return;
    setUiState({ ...uiState, displayMode: mode });
    await setStickyLayerMode(mode);
    flash(
      mode === 'desktop'
        ? '已切换为：常驻桌面'
        : mode === 'top'
        ? '已切换为：始终置顶'
        : '已切换为：快捷键呼出'
    );
  };

  const handleBrowseNewPath = async () => {
    const picked = await pickFolderDialog();
    if (picked) setNewWsPath(picked);
  };

  const handleBrowseEditPath = async () => {
    const picked = await pickFolderDialog();
    if (picked) setEditingPath(picked);
  };

  const handleAddWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newWs.trim().replace(/^&+/, '');
    if (!clean || !/^[\p{L}\p{N}_-]+$/u.test(clean)) {
      flash('工作区名仅支持字母、数字、中文、下划线或短横线');
      return;
    }
    try {
      await upsertWorkspace(clean, newWsPath);
      setNewWs('');
      setNewWsPath('');
      await refresh();
      flash(`已保存工作区 &${clean} 并打开便签`);
    } catch (err) {
      flash(`保存失败：${String(err)}`);
    }
  };

  const handleStartEditPath = (ws: string) => {
    setEditingWs(ws);
    setEditingPath(uiState?.workspacePaths?.[ws] ?? '');
  };

  const handleSaveEditPath = async (ws: string) => {
    try {
      await upsertWorkspace(ws, editingPath);
      setEditingWs(null);
      setEditingPath('');
      await refresh();
      flash(`已更新 &${ws} 路径`);
    } catch (err) {
      flash(`更新路径失败：${String(err)}`);
    }
  };

  const handleDeleteWorkspace = async (ws: string) => {
    try {
      const hasCustom = Boolean(uiState?.workspacePaths?.[ws]);
      await deleteWorkspace(ws);
      if (editingWs === ws) setEditingWs(null);
      await refresh();
      flash(
        hasCustom
          ? `已移除 &${ws}（外部项目文件已保留）`
          : `已删除工作区 &${ws}`
      );
    } catch (err) {
      flash(`删除失败：${String(err)}`);
    }
  };

  const handleAddAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uiState) return;
    const id = newAgentId.trim().replace(/^@+/, '');
    const label = newAgentLabel.trim() || id;
    if (!id || !/^[\p{L}\p{N}_-]+$/u.test(id)) {
      flash('提及 ID 仅支持字母、数字、中文、下划线或短横线');
      return;
    }
    const nextAgents: AgentConfig[] = [
      ...uiState.agents.filter((a) => a.id.toLowerCase() !== id.toLowerCase()),
      { id, label },
    ];
    await updateUi({ agents: nextAgents }, `已保存 @${id}`);
    setNewAgentId('');
    setNewAgentLabel('');
  };

  const handleRemoveAgent = async (id: string) => {
    if (!uiState) return;
    await updateUi({ agents: uiState.agents.filter((a) => a.id !== id) });
  };

  const handleAddTag = async (rawTag: string) => {
    if (!uiState) return;
    const clean = rawTag.trim().replace(/^#+/, '');
    if (!clean || !/^[\p{L}\p{N}_-]+$/u.test(clean)) {
      flash('标签仅支持字母、数字、中文、下划线或短横线');
      return;
    }
    if (uiState.tags.includes(clean)) {
      setNewTag('');
      return;
    }
    await updateUi({ tags: [...uiState.tags, clean] }, `已添加 #${clean}`);
    setNewTag('');
    await refresh();
  };

  const handleRemoveTag = async (tag: string) => {
    if (!uiState) return;
    await updateUi({ tags: uiState.tags.filter((t) => t !== tag) });
    await refresh();
  };

  const cardColor: NoteColor = uiState?.settingsColor ?? 'paper';

  return (
    <div className="w-full h-full p-2">
      <div className={`sticky-card note-${cardColor}`}>
        {/* Sticky-Note Style Native Drag Header */}
        <div
          data-tauri-drag-region
          className="px-3.5 py-2.5 flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing border-b border-black/[0.08] dark:border-white/[0.08]"
        >
          <div data-tauri-drag-region className="flex items-center gap-2 min-w-0">
            <span data-tauri-drag-region className="font-mono text-xs font-semibold tracking-tight">
              Taglet.config
            </span>
            <span data-tauri-drag-region className="text-[11px] opacity-55 truncate">
              {notice ?? '桌面小工具配置'}
            </span>
          </div>

          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => void handleCycleColor()}
              title="切换配置便签纸色"
              className="snappy p-1 rounded-md opacity-60 hover:opacity-100 hover:bg-black/[0.07] dark:hover:bg-white/[0.1]"
            >
              <Palette className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void toggleGlobalTheme()}
              title="切换浅色 / 深色"
              className="snappy p-1 rounded-md opacity-60 hover:opacity-100 hover:bg-black/[0.07] dark:hover:bg-white/[0.1]"
            >
              {uiState?.theme === 'dark' ? (
                <Sun className="w-3.5 h-3.5" />
              ) : (
                <Moon className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() => void hideCurrentWindow()}
              title="关闭配置便签 (Esc)"
              className="snappy p-1 rounded-md opacity-60 hover:opacity-100 hover:bg-black/[0.07] dark:hover:bg-white/[0.1]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Left Sidebar + Right Content Body */}
        <div className="flex-1 min-h-0 flex">
          <aside className="w-[148px] shrink-0 p-2 border-r border-black/[0.07] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.02] flex flex-col gap-1">
            {NAV_ITEMS.map(({ key, label, icon: Icon }) => {
              const active = tab === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={`snappy w-full text-left px-2.5 py-2 rounded-xl text-xs font-medium flex items-center gap-2 ${
                    active
                      ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 shadow-sm'
                      : 'opacity-75 hover:opacity-100 hover:bg-black/[0.05] dark:hover:bg-white/[0.07]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{label}</span>
                </button>
              );
            })}
          </aside>

          <main className="flex-1 min-w-0 overflow-y-auto p-4 select-text">
            {tab === 'general' && uiState && (
              <div className="flex flex-col gap-4">
                <div>
                  <h3 className="text-xs font-semibold mb-1.5">便签窗口层级</h3>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'desktop', label: '常驻桌面', sub: '贴在壁纸层' },
                        { id: 'top', label: '始终置顶', sub: '浮在窗口上' },
                        { id: 'peek', label: '快捷键呼出', sub: '默认隐藏' },
                      ] as const
                    ).map((m) => {
                      const active = uiState.displayMode === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => void handleSetMode(m.id)}
                          className={`snappy px-2.5 py-2 rounded-xl text-left border ${
                            active
                              ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 border-transparent'
                              : 'bg-black/[0.03] dark:bg-white/[0.05] border-black/[0.08] dark:border-white/[0.08] hover:bg-black/[0.06] dark:hover:bg-white/[0.1]'
                          }`}
                        >
                          <div className="text-xs font-medium">{m.label}</div>
                          <div className="text-[10.5px] opacity-65 mt-0.5">{m.sub}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <h3 className="text-xs font-semibold mb-1.5">外观主题</h3>
                  <div className="inline-flex p-1 rounded-xl bg-black/[0.05] dark:bg-white/[0.07] gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        if (uiState.theme !== 'light') void toggleGlobalTheme();
                      }}
                      className={`snappy px-3 py-1 rounded-lg text-xs inline-flex items-center gap-1.5 ${
                        uiState.theme === 'light'
                          ? 'bg-slate-900 text-white shadow-sm'
                          : 'opacity-70 hover:opacity-100'
                      }`}
                    >
                      <Sun className="w-3.5 h-3.5" />
                      <span>浅色</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (uiState.theme !== 'dark') void toggleGlobalTheme();
                      }}
                      className={`snappy px-3 py-1 rounded-lg text-xs inline-flex items-center gap-1.5 ${
                        uiState.theme === 'dark'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'opacity-70 hover:opacity-100'
                      }`}
                    >
                      <Moon className="w-3.5 h-3.5" />
                      <span>深色</span>
                    </button>
                  </div>
                </div>

                <div>
                  <h3 className="text-xs font-semibold mb-1">
                    默认冷静期（<code className="font-mono">!idea</code> 无 <code className="font-mono">?</code> 时）
                  </h3>
                  <div className="flex items-center gap-1.5">
                    {[1, 3, 5, 7].map((days) => {
                      const active = uiState.defaultCoolDays === days;
                      return (
                        <button
                          key={days}
                          type="button"
                          onClick={() =>
                            void updateUi({ defaultCoolDays: days }, `默认冷静期已设为 ${days} 天`)
                          }
                          className={`snappy px-3 py-1 rounded-lg font-mono text-xs ${
                            active
                              ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                              : 'bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.1] dark:hover:bg-white/[0.14]'
                          }`}
                        >
                          {days}d
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="pt-2 border-t border-black/[0.07] dark:border-white/[0.08] flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">随 Windows 开机自启</div>
                    <div className="text-[11px] opacity-60">
                      开机自动静默驻留系统托盘，不弹出窗口
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autostart}
                    onClick={() => {
                      void (async () => {
                        try {
                          const next = await setAutostartEnabled(!autostart);
                          setAutostart(next);
                          flash(next ? '已开启随 Windows 开机自启' : '已关闭开机自启');
                        } catch (e) {
                          flash(`设置失败：${String(e)}`);
                        }
                      })();
                    }}
                    className={`snappy relative w-10 h-5 rounded-full shrink-0 transition-colors ${
                      autostart
                        ? 'bg-slate-900 dark:bg-white'
                        : 'bg-black/[0.14] dark:bg-white/20'
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-white dark:bg-slate-900 shadow-sm transition-transform ${
                        autostart ? 'translate-x-[22px]' : 'translate-x-[2px]'
                      }`}
                    />
                  </button>
                </div>

                <div className="pt-2 border-t border-black/[0.07] dark:border-white/[0.08] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">默认 Markdown 数据目录</div>
                    <div className="font-mono text-[11px] opacity-60 truncate">
                      ~/.sigil-workspace/
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void openWorkspaceFolder()}
                    className="snappy px-3 py-1.5 rounded-xl bg-black/[0.06] hover:bg-black/[0.11] dark:bg-white/10 dark:hover:bg-white/15 text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>打开目录</span>
                  </button>
                </div>
              </div>
            )}

            {tab === 'workspaces' && (
              <div className="flex flex-col gap-3">
                <form
                  onSubmit={(e) => void handleAddWorkspace(e)}
                  className="p-2.5 rounded-xl bg-black/[0.03] dark:bg-white/[0.04] border border-black/[0.07] dark:border-white/[0.08] flex flex-col gap-2"
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={newWs}
                      onChange={(e) => setNewWs(e.target.value)}
                      placeholder="工作区名，例如 thesis / harness"
                      className="flex-1 px-3 py-1.5 rounded-xl text-xs font-mono bg-white/70 dark:bg-black/25 border border-black/10 dark:border-white/10 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                    />
                    <button
                      type="submit"
                      className="snappy px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-medium inline-flex items-center gap-1 shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>添加</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newWsPath}
                      onChange={(e) => setNewWsPath(e.target.value)}
                      placeholder="可选：绑定本地路径（如 D:\Projects\harness），留空使用默认目录"
                      className="flex-1 px-2.5 py-1 rounded-lg text-[11px] font-mono bg-white/60 dark:bg-black/20 border border-black/10 dark:border-white/10 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                    />
                    <button
                      type="button"
                      onClick={() => void handleBrowseNewPath()}
                      className="snappy px-2.5 py-1 rounded-lg bg-black/[0.06] hover:bg-black/[0.11] dark:bg-white/10 dark:hover:bg-white/15 text-[11px] inline-flex items-center gap-1 shrink-0"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>浏览…</span>
                    </button>
                  </div>
                </form>

                <div className="flex flex-col gap-1.5">
                  <div className="px-3 py-2 rounded-xl bg-black/[0.03] dark:bg-white/[0.05] flex items-center justify-between text-xs">
                    <div className="min-w-0">
                      <span className="font-mono font-semibold">INBOX.md</span>
                      <span className="ml-2 text-[11px] opacity-55">全局默认收件箱</span>
                    </div>
                    <span className="font-mono text-[10.5px] opacity-50 shrink-0">内置</span>
                  </div>

                  {workspaces.length === 0 ? (
                    <div className="text-center text-xs opacity-50 py-6">
                      还没有自定义工作区，添加后会立即生成独立便签
                    </div>
                  ) : (
                    workspaces.map((ws) => {
                      const isEditing = editingWs === ws;
                      const displayPath = resolvedPaths[ws] ?? `${ws}/TODO.md`;
                      const isCustom = Boolean(uiState?.workspacePaths?.[ws]);

                      return (
                        <div
                          key={ws}
                          className="px-3 py-2 rounded-xl bg-black/[0.03] dark:bg-white/[0.05] flex flex-col gap-1.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono font-semibold">&amp;{ws}</span>
                                {isCustom && (
                                  <span className="px-1.5 py-0.2 rounded bg-sky-500/15 text-sky-700 dark:text-sky-300 text-[10px]">
                                    自定义路径
                                  </span>
                                )}
                              </div>
                              <div
                                className="font-mono text-[10.5px] opacity-55 truncate mt-0.5"
                                title={displayPath}
                              >
                                {displayPath}
                              </div>
                            </div>

                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  isEditing ? setEditingWs(null) : handleStartEditPath(ws)
                                }
                                title="配置本地路径"
                                className="snappy p-1.5 rounded-lg hover:bg-black/[0.08] dark:hover:bg-white/15 opacity-75 hover:opacity-100"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void registerWorkspaceWindow(ws)}
                                title="显示此便签"
                                className="snappy p-1.5 rounded-lg hover:bg-black/[0.08] dark:hover:bg-white/15 opacity-75 hover:opacity-100"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void closeNoteWindow(`${ws}/TODO.md`)}
                                title="仅隐藏便签窗口"
                                className="snappy p-1.5 rounded-lg hover:bg-black/[0.08] dark:hover:bg-white/15 opacity-75 hover:opacity-100"
                              >
                                <EyeOff className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteWorkspace(ws)}
                                title={
                                  isCustom
                                    ? '移除工作区映射（保留外部项目文件）'
                                    : '删除此工作区及其默认目录'
                                }
                                className="snappy p-1.5 rounded-lg text-rose-600 dark:text-rose-300 hover:bg-rose-500/15"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {isEditing && (
                            <div className="pt-1.5 border-t border-black/[0.07] dark:border-white/[0.08] flex items-center gap-1.5">
                              <input
                                type="text"
                                value={editingPath}
                                onChange={(e) => setEditingPath(e.target.value)}
                                placeholder="输入目录或 .md 路径（留空恢复默认目录）"
                                className="flex-1 px-2.5 py-1 rounded-lg text-[11px] font-mono bg-white/75 dark:bg-black/25 border border-black/10 dark:border-white/10 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                              />
                              <button
                                type="button"
                                onClick={() => void handleBrowseEditPath()}
                                className="snappy px-2 py-1 rounded-lg bg-black/[0.06] hover:bg-black/[0.12] dark:bg-white/10 text-[11px]"
                              >
                                浏览
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSaveEditPath(ws)}
                                className="snappy p-1 rounded-lg bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                                title="保存路径"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingWs(null)}
                                className="snappy p-1 rounded-lg hover:bg-black/[0.08] dark:hover:bg-white/10"
                                title="取消"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {tab === 'agents' && uiState && (
              <div className="flex flex-col gap-3">
                <form onSubmit={(e) => void handleAddAgent(e)} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newAgentId}
                    onChange={(e) => setNewAgentId(e.target.value)}
                    placeholder="@ID（如 claude）"
                    className="w-28 px-2.5 py-1.5 rounded-xl text-xs font-mono bg-black/[0.04] dark:bg-white/[0.07] border border-black/10 dark:border-white/10 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                  />
                  <input
                    type="text"
                    value={newAgentLabel}
                    onChange={(e) => setNewAgentLabel(e.target.value)}
                    placeholder="备注名称（如 Claude Code）"
                    className="flex-1 px-2.5 py-1.5 rounded-xl text-xs bg-black/[0.04] dark:bg-white/[0.07] border border-black/10 dark:border-white/10 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                  />
                  <button
                    type="submit"
                    className="snappy px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-medium inline-flex items-center gap-1 shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>添加</span>
                  </button>
                </form>

                <div className="flex flex-col gap-1.5">
                  {uiState.agents.map((a) => (
                    <div
                      key={a.id}
                      className="px-3 py-2 rounded-xl bg-black/[0.03] dark:bg-white/[0.05] flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="font-mono font-semibold">@{a.id}</span>
                        <span className="opacity-65 truncate">{a.label}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRemoveAgent(a.id)}
                        title="删除"
                        className="snappy p-1 rounded-lg text-rose-600 dark:text-rose-300 hover:bg-rose-500/15"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tab === 'tags' && uiState && (
              <div className="flex flex-col gap-3">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAddTag(newTag);
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    placeholder="输入标签名，例如 urgent / 论文"
                    className="flex-1 px-3 py-1.5 rounded-xl text-xs font-mono bg-black/[0.04] dark:bg-white/[0.07] border border-black/10 dark:border-white/10 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                  />
                  <button
                    type="submit"
                    className="snappy px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-medium inline-flex items-center gap-1 shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>添加</span>
                  </button>
                </form>

                <div className="flex flex-wrap gap-1.5">
                  {uiState.tags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/[0.06] dark:bg-white/[0.1] font-mono text-xs"
                    >
                      <span>#{tag}</span>
                      <button
                        type="button"
                        onClick={() => void handleRemoveTag(tag)}
                        className="snappy rounded-full p-0.5 hover:bg-rose-500/20 hover:text-rose-600 dark:hover:text-rose-300"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>

                {discoveredTags.length > 0 && (
                  <div className="pt-2 border-t border-black/[0.07] dark:border-white/[0.08] flex flex-col gap-1.5">
                    <span className="text-[11px] opacity-60">从现有便签自动发现（点击固定到预设）：</span>
                    <div className="flex flex-wrap gap-1.5">
                      {discoveredTags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => void handleAddTag(tag)}
                          className="snappy inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-dashed border-black/25 dark:border-white/25 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] font-mono text-[11px]"
                        >
                          <Plus className="w-2.5 h-2.5" />
                          <span>#{tag}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {tab === 'shortcuts' && (
              <div className="flex flex-col gap-2 text-xs">
                {[
                  { key: 'Alt + Space', desc: '仅呼出 / 收回 Spotlight 捕获条' },
                  { key: 'Alt + N', desc: '仅呼出 / 收回全部桌面便签' },
                  { key: 'Alt + B', desc: '一键全部呼出 / 全部收回' },
                  { key: 'Tab / ↑↓', desc: '捕获条内快速补全 & / @ / ! / ? / #' },
                  { key: '?7 → Tab', desc: '动态补全 ?7d / ?7w / ?7m / ?7y 冷静期' },
                  { key: 'Esc', desc: '隐藏当前捕获条或配置便签' },
                ].map((item) => (
                  <div
                    key={item.key}
                    className="px-3 py-2 rounded-xl bg-black/[0.03] dark:bg-white/[0.05] flex items-center justify-between gap-3"
                  >
                    <span className="opacity-80">{item.desc}</span>
                    <kbd className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-black/[0.07] dark:bg-white/[0.12] shrink-0">
                      {item.key}
                    </kbd>
                  </div>
                ))}
              </div>
            )}
          </main>
        </div>

        {/* Native OS Southeast Resize Grip */}
        <div
          onPointerDown={() => void startNativeResizeSE()}
          className="absolute right-0 bottom-0 w-4 h-4 cursor-nwse-resize flex items-end justify-end p-1 opacity-35 hover:opacity-80"
          title="拖拽调整配置便签大小"
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <path d="M9 1L1 9M9 5L5 9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </div>
      </div>
    </div>
  );
};
