export interface FileAttachment {
  id: string;
  label: string;
  target: string;
  ext: string;
  color: string;
}

const EXT_COLORS: Record<string, string> = {
  ts: '#38bdf8',
  tsx: '#38bdf8',
  js: '#eab308',
  jsx: '#eab308',
  rs: '#f97316',
  py: '#22c55e',
  md: '#f59e0b',
  pdf: '#f43f5e',
  doc: '#3b82f6',
  docx: '#3b82f6',
  xls: '#10b981',
  xlsx: '#10b981',
  png: '#a855f7',
  jpg: '#a855f7',
  jpeg: '#a855f7',
  svg: '#a855f7',
  json: '#14b8a6',
  url: '#6366f1',
};

function guessExtAndColor(label: string, target: string): { ext: string; color: string } {
  if (/^https?:\/\//i.test(target)) {
    return { ext: 'URL', color: EXT_COLORS.url };
  }
  const cleanTarget = target.replace(/:\d+(:\d+)?$/, '');
  const m = /\.([a-zA-Z0-9]{1,6})$/.exec(cleanTarget) ?? /\.([a-zA-Z0-9]{1,6})$/.exec(label);
  const ext = (m ? m[1] : 'FILE').toLowerCase();
  return { ext: ext.toUpperCase(), color: EXT_COLORS[ext] ?? '#64748b' };
}

function shortLabelFromTarget(target: string): string {
  if (/^https?:\/\//i.test(target)) {
    try {
      const u = new URL(target);
      return u.hostname.replace(/^www\./, '');
    } catch {
      return target.slice(0, 18);
    }
  }
  const normalized = target.replace(/^file:\/\/\/?/i, '').replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  const last = parts[parts.length - 1] ?? target;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

export function extractFileAttachments(text: string): {
  displayText: string;
  attachments: FileAttachment[];
} {
  const attachments: FileAttachment[] = [];
  const seen = new Set<string>();
  let displayText = text;

  // 1. Markdown links: [label](target)
  const mdLinkRe = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  displayText = displayText.replace(mdLinkRe, (full, rawLabel: string, rawTarget: string) => {
    const isFileOrUrl =
      /^file:\/\/\//i.test(rawTarget) ||
      /^https?:\/\//i.test(rawTarget) ||
      /^\.{1,2}\//.test(rawTarget) ||
      /^[a-zA-Z]:[\\/]/.test(rawTarget) ||
      /\.[a-zA-Z0-9]{1,6}(:\d+)?$/.test(rawTarget);

    if (!isFileOrUrl) return full;
    if (!seen.has(rawTarget)) {
      seen.add(rawTarget);
      const label = rawLabel.trim() || shortLabelFromTarget(rawTarget);
      const { ext, color } = guessExtAndColor(label, rawTarget);
      attachments.push({ id: `md:${rawTarget}`, label, target: rawTarget, ext, color });
    }
    return '';
  });

  // 2. Backticked code/file paths: `src/parser.ts:42`, `./docs/spec.md`
  const codePathRe = /`([^`\s]+)`/g;
  let m: RegExpExecArray | null;
  while ((m = codePathRe.exec(displayText)) !== null) {
    const candidate = m[1];
    const looksLikePath =
      (/[\\/]/.test(candidate) && /\.[a-zA-Z0-9]{1,6}(:\d+)?$/.test(candidate)) ||
      /^(file:\/\/\/|[a-zA-Z]:[\\/])/.test(candidate) ||
      /\.(ts|tsx|js|jsx|rs|py|md|pdf|png|jpg|jpeg|svg|json|toml|yaml|yml|docx|xlsx|pptx|html|css|txt)(:\d+)?$/i.test(
        candidate
      );
    if (looksLikePath && !seen.has(candidate)) {
      seen.add(candidate);
      const label = shortLabelFromTarget(candidate);
      const { ext, color } = guessExtAndColor(label, candidate);
      attachments.push({ id: `code:${candidate}`, label, target: candidate, ext, color });
    }
  }

  // 3. Bare file:/// links
  const bareFileRe = /(file:\/\/\/[^\s]+)/gi;
  displayText = displayText.replace(bareFileRe, (rawTarget: string) => {
    if (!seen.has(rawTarget)) {
      seen.add(rawTarget);
      const label = shortLabelFromTarget(rawTarget);
      const { ext, color } = guessExtAndColor(label, rawTarget);
      attachments.push({ id: `bare:${rawTarget}`, label, target: rawTarget, ext, color });
    }
    return '';
  });

  displayText = displayText.replace(/\s+/g, ' ').trim();
  if (!displayText && attachments.length > 0) {
    displayText = attachments.map((a) => a.label).join(' · ');
  }

  return { displayText, attachments };
}
