import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { LogicalSize } from '@tauri-apps/api/dpi';
import { getCurrentWindow } from '@tauri-apps/api/window';

export type DisplayMode = 'desktop' | 'top' | 'peek';
export type NoteColor = 'yellow' | 'pink' | 'blue' | 'mint' | 'lilac' | 'paper';

export interface AgentConfig {
  id: string;
  label: string;
}

export const DEFAULT_AGENTS: AgentConfig[] = [
  { id: 'ag', label: 'Antigravity' },
  { id: 'ds', label: 'DeepSeek Harness' },
  { id: 'me', label: '我自己' },
];

export const DEFAULT_TAGS: string[] = ['ui', 'win', 'path', 'perf', '架构'];

export interface WorkspaceSnapshot {
  workspaces: string[];
  files: Record<string, string>;
  workspacePaths: Record<string, string>;
}

export interface NoteWindowPref {
  color: NoteColor;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export interface PersistedUiState {
  theme: 'light' | 'dark';
  displayMode: DisplayMode;
  defaultCoolDays: number;
  settingsColor: NoteColor;
  notes: Record<string, NoteWindowPref>;
  agents: AgentConfig[];
  tags: string[];
  workspacePaths: Record<string, string>;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function loadWorkspaceSnapshot(): Promise<WorkspaceSnapshot> {
  if (!isTauriRuntime()) {
    return {
      workspaces: ['harness', 'thesis', 'sigil'],
      files: {
        'INBOX.md': '# Global INBOX\n\n## Ideas\n- [ ] 加个语音转文字记录 <!-- id:a1b2 at:2026-12-09 cool:2026-12-12 -->\n',
        'harness/TODO.md': '# harness TODO\n\n## Bugs\n- [ ] 修复 Windows 空格路径报错 <!-- id:c3d4 at:2026-12-09 to:ds tags:win,path pr:12 -->\n',
      },
      workspacePaths: {
        harness: '~/.sigil-workspace/harness/TODO.md',
        thesis: '~/.sigil-workspace/thesis/TODO.md',
        sigil: '~/.sigil-workspace/sigil/TODO.md',
      },
    };
  }
  return invoke<WorkspaceSnapshot>('list_and_read_workspace_files');
}

/** 轻量接口：只取工作区名字，不读任何 TODO.md 正文 */
export async function listWorkspaceNames(): Promise<string[]> {
  if (!isTauriRuntime()) {
    return ['harness', 'thesis', 'sigil'];
  }
  return invoke<string[]>('list_workspace_names');
}

export async function readSingleNoteFile(relPath: string): Promise<string> {
  if (!isTauriRuntime()) {
    const snap = await loadWorkspaceSnapshot();
    return snap.files[relPath] ?? '';
  }
  return invoke<string>('read_single_note_file', { relPath });
}

export async function atomicWriteMarkdownFile(relPath: string, content: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('atomic_write_markdown_file', { relPath, content });
}

export async function loadUiState(): Promise<PersistedUiState> {
  const fallback: PersistedUiState = {
    theme: 'light',
    displayMode: 'top',
    defaultCoolDays: 3,
    settingsColor: 'paper',
    notes: {},
    agents: DEFAULT_AGENTS,
    tags: DEFAULT_TAGS,
    workspacePaths: {},
  };
  if (!isTauriRuntime()) return fallback;
  try {
    const raw = await invoke<string | null>('read_ui_state');
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedUiState>;
    return {
      theme: parsed.theme === 'dark' ? 'dark' : 'light',
      displayMode: parsed.displayMode ?? 'top',
      defaultCoolDays:
        typeof parsed.defaultCoolDays === 'number' && parsed.defaultCoolDays >= 0
          ? parsed.defaultCoolDays
          : 3,
      settingsColor: parsed.settingsColor ?? 'paper',
      notes: parsed.notes ?? {},
      agents: Array.isArray(parsed.agents) && parsed.agents.length > 0 ? parsed.agents : DEFAULT_AGENTS,
      tags: Array.isArray(parsed.tags) && parsed.tags.length > 0 ? parsed.tags : DEFAULT_TAGS,
      workspacePaths: parsed.workspacePaths ?? {},
    };
  } catch {
    return fallback;
  }
}

export async function saveUiState(state: PersistedUiState): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('write_ui_state', { content: JSON.stringify(state, null, 2) });
}

export async function registerWorkspaceWindow(workspace: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('ensure_note_window', { relPath: `${workspace}/TODO.md` });
}

export async function upsertWorkspace(name: string, customPath?: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('upsert_workspace', {
    name,
    customPath: customPath && customPath.trim().length > 0 ? customPath.trim() : null,
  });
}

export async function deleteWorkspace(name: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('delete_workspace', { name });
}

export async function pickFolderDialog(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke<string | null>('pick_folder_dialog');
}

export async function closeNoteWindow(relPath: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('close_note_window', { relPath });
}

export async function openSettingsWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('open_settings_window');
}

export async function openWorkspaceFolder(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('open_workspace_folder');
}

export async function openCaptureWithPrefix(prefix: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('open_capture_with_prefix', { prefix });
}

export async function hideCaptureWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().hide();
}

export async function focusCaptureWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().setFocus();
}

export async function hideCurrentWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().hide();
}

export async function setStickyLayerMode(mode: DisplayMode): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('set_sticky_layer_mode', { mode });
}

export async function toggleGlobalTheme(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('toggle_global_theme');
}

export async function getAutostartEnabled(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>('get_autostart_enabled');
  } catch {
    return false;
  }
}

export async function setAutostartEnabled(enabled: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>('set_autostart_enabled', { enabled });
}

export type ResizeDirection =
  | 'East'
  | 'North'
  | 'NorthEast'
  | 'NorthWest'
  | 'South'
  | 'SouthEast'
  | 'SouthWest'
  | 'West';

export async function startNativeResize(direction: ResizeDirection): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().startResizeDragging(direction);
}

export async function startNativeResizeSE(): Promise<void> {
  await startNativeResize('SouthEast');
}

export async function setCurrentWindowLogicalSize(w: number, h: number): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().setSize(new LogicalSize(Math.round(w), Math.round(h)));
  } catch {
    // ignore if window is closing
  }
}

export async function getCurrentWindowGeometry(): Promise<{ x: number; y: number; w: number; h: number } | null> {
  if (!isTauriRuntime()) return null;
  try {
    const win = getCurrentWindow();
    const factor = await win.scaleFactor();
    const pos = await win.outerPosition();
    const size = await win.outerSize();
    return {
      x: Math.round(pos.x / factor),
      y: Math.round(pos.y / factor),
      w: Math.round(size.width / factor),
      h: Math.round(size.height / factor),
    };
  } catch {
    return null;
  }
}

export async function formatFileReference(
  filePath: string,
  workspace?: string | null
): Promise<string> {
  if (!isTauriRuntime()) {
    const name = filePath.split(/[\/]/).pop() ?? filePath;
    return `[${name}](file:///${filePath.replace(/\\/g, '/')})`;
  }
  return invoke<string>('format_file_reference', {
    filePath,
    workspace: workspace ?? null,
  });
}

export async function openFileReference(
  workspaceFile: string,
  target: string,
  reveal = false
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('open_file_reference', { workspaceFile, target, reveal });
}

export async function listenWindowMoved(
  handler: (pos: { x: number; y: number }) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return getCurrentWindow().onMoved(({ payload }) => {
    handler({ x: payload.x, y: payload.y });
  });
}

export async function listenFileDragDrop(
  onHoverChange: (over: boolean) => void,
  onDropPaths: (paths: string[]) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return getCurrentWindow().onDragDropEvent((event) => {
    const p = event.payload;
    if (p.type === 'enter' || p.type === 'over') {
      onHoverChange(true);
    } else if (p.type === 'leave') {
      onHoverChange(false);
    } else if (p.type === 'drop') {
      onHoverChange(false);
      if (Array.isArray(p.paths) && p.paths.length > 0) {
        onDropPaths(p.paths);
      }
    }
  });
}

export async function listenEvent<T>(name: string, handler: (payload: T) => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<T>(name, (ev) => handler(ev.payload));
}
