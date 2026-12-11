import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, X } from 'lucide-react';
import {
  DEFAULT_COOL_DAYS,
  FULLWIDTH_MAP,
  addDays,
  addMonths,
  addYears,
  appendLineToSection,
  formatIsoDate,
  formatTaskLine,
  generateShortId,
  parseMarkdownTasks,
  parseSigilInput,
} from '@sigil/core';
import {
  DEFAULT_AGENTS,
  DEFAULT_TAGS,
  atomicWriteMarkdownFile,
  focusCaptureWindow,
  formatFileReference,
  hideCaptureWindow,
  listenEvent,
  listenFileDragDrop,
  loadUiState,
  loadWorkspaceSnapshot,
  registerWorkspaceWindow,
  type AgentConfig,
} from '../lib/bridge';

interface AutocompleteCandidate {
  insert: string;
  label: string;
  desc: string;
}

export const CaptureWindow: React.FC = () => {
  const [value, setValue] = useState('');
  const [today] = useState(() => formatIsoDate(new Date()));
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [rawFiles, setRawFiles] = useState<Record<string, string>>({});
  const [agents, setAgents] = useState<AgentConfig[]>(DEFAULT_AGENTS);
  const [existingTags, setExistingTags] = useState<string[]>(DEFAULT_TAGS);
  const [defaultCoolDays, setDefaultCoolDays] = useState<number>(DEFAULT_COOL_DAYS);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [caretPos, setCaretPos] = useState(0);
  const [acIndex, setAcIndex] = useState(0);
  const [acDismissed, setAcDismissed] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const workspacesRef = useRef<string[]>([]);

  const refreshData = useCallback(async () => {
    const [snap, ui] = await Promise.all([loadWorkspaceSnapshot(), loadUiState()]);
    document.documentElement.classList.toggle('dark', ui.theme === 'dark');
    workspacesRef.current = snap.workspaces;
    setWorkspaces(snap.workspaces);
    setRawFiles(snap.files);
    setAgents(ui.agents);
    setDefaultCoolDays(ui.defaultCoolDays);

    const tagSet = new Set<string>(ui.tags);
    for (const [f, content] of Object.entries(snap.files)) {
      parseMarkdownTasks(f, content).forEach((t) => t.tags.forEach((tag) => tagSet.add(tag)));
    }
    setExistingTags(Array.from(tagSet));
  }, []);

  useEffect(() => {
    let cancelled = false;
    let dirty = false;
    const unsubs: Array<() => void> = [];

    void refreshData();

    listenEvent<string | null>('sigil://files-changed', () => {
      if (document.hasFocus()) {
        void refreshData();
      } else {
        dirty = true;
      }
    }).then((u) => {
      if (cancelled) u();
      else unsubs.push(u);
    });

    listenEvent<void>('sigil://ui-changed', () => {
      if (document.hasFocus()) {
        void refreshData();
      } else {
        dirty = true;
      }
    }).then((u) => {
      if (cancelled) u();
      else unsubs.push(u);
    });

    listenEvent<string>('sigil://capture-focus', (prefix) => {
      if (dirty) {
        dirty = false;
        void refreshData();
      }
      if (typeof prefix === 'string' && prefix.length > 0) {
        setValue(prefix);
        setCaretPos(prefix.length);
      }
      requestAnimationFrame(() => inputRef.current?.focus());
    }).then((u) => {
      if (cancelled) u();
      else unsubs.push(u);
    });

    listenFileDragDrop(
      (over) => setIsDragOver(over),
      (paths) => {
        void (async () => {
          const currentWs = parseSigilInput(inputRef.current?.value ?? '', {
            knownWorkspaces: workspacesRef.current,
          }).workspace;
          const refs = await Promise.all(paths.map((p) => formatFileReference(p, currentWs)));
          const joined = refs.join(' ');
          setValue((prev) => {
            const sep = prev.length > 0 && !prev.endsWith(' ') ? ' ' : '';
            const next = `${prev}${sep}${joined} `;
            setCaretPos(next.length);
            return next;
          });
          await focusCaptureWindow();
          requestAnimationFrame(() => inputRef.current?.focus());
        })();
      }
    ).then((u) => {
      if (cancelled) u();
      else unsubs.push(u);
    });

    return () => {
      cancelled = true;
      unsubs.forEach((u) => u());
    };
  }, [refreshData]);

  const parsed = useMemo(
    () =>
      parseSigilInput(value, {
        today,
        defaultCoolDays,
        knownWorkspaces: workspaces,
      }),
    [value, today, workspaces, defaultCoolDays]
  );

  const acState = useMemo(() => {
    if (acDismissed) return null;
    const left = value.slice(0, caretPos);
    const wsIdx = Math.max(left.lastIndexOf(' '), left.lastIndexOf('\t'));
    const tokenStart = wsIdx + 1;
    const token = left.slice(tokenStart);
    if (!token) return null;

    const first = FULLWIDTH_MAP[token[0]] ?? token[0];
    const query = token.slice(1).toLowerCase();
    let title = '';
    let items: AutocompleteCandidate[] = [];

    if (first === '&') {
      title = '工作区';
      items = workspaces
        .filter((w) => w.toLowerCase().includes(query))
        .map((w) => ({ insert: `&${w}`, label: `&${w}`, desc: `${w}/TODO.md` }));
    } else if (first === '@') {
      title = '提及对象';
      items = agents
        .filter((a) => a.id.toLowerCase().includes(query) || a.label.toLowerCase().includes(query))
        .map((a) => ({ insert: `@${a.id}`, label: `@${a.id}`, desc: a.label }));
    } else if (first === '!') {
      title = '类型';
      const kinds = [
        { k: 'idea', desc: 'Ideas（默认 3d 冷静）' },
        { k: 'task', desc: 'Tasks' },
        { k: 'todo', desc: 'Tasks' },
        { k: 'bug', desc: 'Bugs' },
        { k: 'fix', desc: 'Bugs' },
        { k: 'note', desc: 'Notes' },
      ];
      items = kinds
        .filter((x) => x.k.includes(query))
        .map((x) => ({ insert: `!${x.k}`, label: `!${x.k}`, desc: x.desc }));
    } else if (first === '?') {
      title = '冷静期';
      const numMatch = /^(\d+)([dwmy]?)$/i.exec(query);
      if (numMatch) {
        const num = parseInt(numMatch[1], 10);
        const unitPrefix = (numMatch[2] ?? '').toLowerCase();
        if (num === 0) {
          items = [{ insert: '?0', label: '?0', desc: '取消冷静期（直落项目）' }];
        } else {
          const dynamicUnits: Array<{ unit: string; desc: string }> = [
            { unit: 'd', desc: `${addDays(today, num)}（${num} 天后）` },
            { unit: 'w', desc: `${addDays(today, num * 7)}（${num} 周后）` },
            { unit: 'm', desc: `${addMonths(today, num)}（${num} 个月后）` },
            { unit: 'y', desc: `${addYears(today, num)}（${num} 年后）` },
          ];
          items = dynamicUnits
            .filter((u) => !unitPrefix || u.unit === unitPrefix)
            .map((u) => ({
              insert: `?${num}${u.unit}`,
              label: `?${num}${u.unit}`,
              desc: u.desc,
            }));
        }
      } else {
        const presets = [
          { v: '?', desc: `默认 +3d (${addDays(today, 3)})` },
          { v: '?3d', desc: `${addDays(today, 3)}（3 天后）` },
          { v: '?1w', desc: `${addDays(today, 7)}（1 周后）` },
          { v: '?1m', desc: `${addMonths(today, 1)}（1 个月后）` },
          { v: '?0', desc: '取消冷静期（直落项目）' },
        ];
        items = presets
          .filter((x) => x.v.toLowerCase().includes(`?${query}`))
          .map((x) => ({ insert: x.v, label: x.v, desc: x.desc }));
      }
    } else if (first === '#') {
      title = '标签';
      items = existingTags
        .filter((t) => t.toLowerCase().includes(query))
        .map((t) => ({ insert: `#${t}`, label: `#${t}`, desc: '已有标签' }));
    } else {
      return null;
    }

    if (items.length === 0) return null;
    return { title, items, tokenStart, tokenEnd: caretPos };
  }, [value, caretPos, workspaces, agents, existingTags, today, acDismissed]);

  useEffect(() => setAcIndex(0), [acState?.items.length, acState?.title]);

  const applyCandidate = (cand: AutocompleteCandidate) => {
    if (!acState) return;
    const before = value.slice(0, acState.tokenStart);
    const after = value.slice(acState.tokenEnd);
    const suffix = after.startsWith(' ') ? '' : ' ';
    const nextVal = before + cand.insert + suffix + after;
    const nextCaret = before.length + cand.insert.length + suffix.length;
    setValue(nextVal);
    setCaretPos(nextCaret);
    setAcDismissed(true);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const handleRegister = async (ws: string) => {
    const file = `${ws}/TODO.md`;
    await atomicWriteMarkdownFile(file, `# ${ws} TODO\n`);
    await registerWorkspaceWindow(ws);
    await refreshData();
    setErrorMsg(null);
    inputRef.current?.focus();
  };

  const handleSubmit = async () => {
    if (!parsed.isValid) {
      setErrorMsg(parsed.error);
      return;
    }
    if (parsed.isUnknownWorkspace) {
      setErrorMsg(`请先注册工作区 "&${parsed.workspace}" 或检查拼写`);
      return;
    }

    const line = formatTaskLine({
      id: generateShortId(4),
      file: parsed.targetFile,
      kind: parsed.kind,
      text: parsed.text,
      at: today,
      wsMeta: parsed.writeWsMeta ? parsed.workspace : null,
      to: parsed.to,
      cool: parsed.coolUntil,
      tags: parsed.tags,
      done: false,
      doneAt: null,
      extraMeta: [],
    });

    const existing =
      rawFiles[parsed.targetFile] ??
      (parsed.targetFile === 'INBOX.md'
        ? '# Global INBOX\n'
        : `# ${parsed.targetFile.split('/')[0]} TODO\n`);
    const nextContent = appendLineToSection(existing, parsed.kind, line);

    await atomicWriteMarkdownFile(parsed.targetFile, nextContent);
    setValue('');
    setErrorMsg(null);
    await hideCaptureWindow();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (acState && acState.items.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setAcIndex((i) => (i + 1) % acState.items.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setAcIndex((i) => (i - 1 + acState.items.length) % acState.items.length);
        return;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault();
        applyCandidate(acState.items[acIndex] ?? acState.items[0]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setAcDismissed(true);
        return;
      }
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      void hideCaptureWindow();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const hasText = value.trim().length > 0;

  return (
    <div className="w-full h-full px-3 pt-2.5 flex flex-col">
      <div className={`spotlight-pill snappy rounded-full h-[48px] px-4 flex items-center gap-3 ${isDragOver ? 'ring-2 ring-indigo-500/60' : ''}`}>
        <Pencil
          data-tauri-drag-region
          className="w-[17px] h-[17px] text-slate-400 dark:text-slate-500 shrink-0 stroke-[1.75] cursor-grab"
        />
        <input
          ref={inputRef}
          type="text"
          autoFocus
          value={value}
          onChange={(e) => {
            setErrorMsg(null);
            setAcDismissed(false);
            setValue(e.target.value);
            setCaretPos(e.target.selectionStart ?? e.target.value.length);
          }}
          onClick={(e) => setCaretPos((e.target as HTMLInputElement).selectionStart ?? value.length)}
          onKeyUp={(e) => setCaretPos((e.target as HTMLInputElement).selectionStart ?? value.length)}
          onKeyDown={handleKeyDown}
          onPaste={(e) => {
            const raw = e.clipboardData.getData('text').trim();
            if (!raw) return;
            const lines = raw
              .split(/\r?\n/)
              .map((l) => l.trim().replace(/^"(.*)"$/, '$1'))
              .filter(Boolean);
            const isAllWinPaths =
              lines.length > 0 &&
              lines.every((l) => /^[a-zA-Z]:[\\/][^<>|?*]+$/.test(l));
            if (isAllWinPaths) {
              e.preventDefault();
              void (async () => {
                const refs = await Promise.all(
                  lines.map((l) => formatFileReference(l, parsed.workspace))
                );
                const joined = refs.join(' ');
                const start = inputRef.current?.selectionStart ?? value.length;
                const end = inputRef.current?.selectionEnd ?? value.length;
                const next = `${value.slice(0, start)}${joined} ${value.slice(end)}`;
                setValue(next);
                setCaretPos(start + joined.length + 1);
              })();
            }
          }}
          autoComplete="off"
          spellCheck={false}
          placeholder="Taglet 捕获…  &项目  @Agent  !类型  ?冷静期  #标签"
          className="w-full bg-transparent text-[15px] text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none select-text"
        />
        {value.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setValue('');
              setAcDismissed(true);
            }}
            className="snappy p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
        {hasText && (
          <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500 shrink-0">
            ↵
          </span>
        )}
      </div>

      {acState && (
        <div className="frosted-panel mt-2 rounded-2xl py-1.5 text-xs overflow-hidden">
          <div className="px-3.5 py-1 text-[10.5px] font-medium text-slate-400 dark:text-slate-500 border-b border-slate-200/60 dark:border-white/[0.07] flex items-center justify-between">
            <span>{acState.title}</span>
            <span className="font-mono">↑↓ · Tab</span>
          </div>
          <div className="max-h-52 overflow-y-auto p-1 flex flex-col gap-0.5">
            {acState.items.map((item, idx) => (
              <button
                key={item.insert}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyCandidate(item);
                }}
                className={`w-full text-left px-3 py-1.5 rounded-xl flex items-center justify-between gap-3 snappy ${
                  idx === acIndex
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.06]'
                }`}
              >
                <span className="font-mono font-medium">{item.label}</span>
                <span className="text-[11px] opacity-65 truncate">{item.desc}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {hasText && !acState && (
        <div className="frosted-panel mt-2 rounded-2xl px-3.5 py-2.5 flex flex-col gap-1.5 text-xs text-slate-800 dark:text-slate-100">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="px-2 py-0.5 rounded-full bg-slate-900/10 dark:bg-white/10 font-mono">
                {parsed.kind}
              </span>
              {parsed.workspace && (
                <span
                  className={`px-2 py-0.5 rounded-full font-mono ${
                    parsed.isUnknownWorkspace
                      ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                      : 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                  }`}
                >
                  &amp;{parsed.workspace}
                  {parsed.writeWsMeta ? ' · 缓冲' : ''}
                </span>
              )}
              {parsed.to && (
                <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 font-mono">
                  @{parsed.to}
                </span>
              )}
              {parsed.coolUntil && (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 font-mono">
                  冷静至 {parsed.coolUntil}
                </span>
              )}
              {parsed.tags.map((tag) => (
                <span
                  key={tag}
                  className="px-1.5 py-0.5 rounded-full bg-slate-200/70 dark:bg-white/10 font-mono"
                >
                  #{tag}
                </span>
              ))}
            </div>
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
              → {parsed.targetFile}
            </span>
          </div>

          {parsed.isUnknownWorkspace && parsed.workspace && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-200">
              <span className="truncate">未注册工作区 &quot;&amp;{parsed.workspace}&quot;</span>
              <button
                type="button"
                onClick={() => void handleRegister(parsed.workspace!)}
                className="snappy shrink-0 px-2 py-0.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-medium"
              >
                + 注册并新建便签
              </button>
            </div>
          )}

          {errorMsg && (
            <div className="text-xs text-amber-700 dark:text-amber-300 px-1">{errorMsg}</div>
          )}

          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-200/60 dark:border-white/[0.07] overflow-x-auto whitespace-nowrap">
            {parsed.isValid
              ? formatTaskLine({
                  id: 'xxxx',
                  file: parsed.targetFile,
                  kind: parsed.kind,
                  text: parsed.text,
                  at: today,
                  wsMeta: parsed.writeWsMeta ? parsed.workspace : null,
                  to: parsed.to,
                  cool: parsed.coolUntil,
                  tags: parsed.tags,
                  done: false,
                  doneAt: null,
                  extraMeta: [],
                })
              : '⚠ 正文为空，补充内容后按 Enter 写入'}
          </div>
        </div>
      )}
    </div>
  );
};
