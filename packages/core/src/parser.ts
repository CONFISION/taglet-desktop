import type { ParseOptions, ParsedSigil, SigilKind } from './types.js';

export const DEFAULT_COOL_DAYS = 3;

export const KIND_MAP: Record<string, SigilKind> = {
  idea: 'idea',
  task: 'task',
  todo: 'task',
  bug: 'bug',
  fix: 'bug',
  note: 'note',
};

export const SECTION_HEADINGS: Record<SigilKind, string> = {
  idea: '## Ideas',
  task: '## Tasks',
  bug: '## Bugs',
  note: '## Notes',
};

export const FULLWIDTH_MAP: Record<string, string> = {
  '＆': '&',
  '＠': '@',
  '＃': '#',
  '！': '!',
  '？': '?',
};

export function formatIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseIsoDate(str: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) {
    return null;
  }
  return dt;
}

export function addDays(isoDate: string, days: number): string {
  const dt = parseIsoDate(isoDate);
  if (!dt) return isoDate;
  dt.setDate(dt.getDate() + days);
  return formatIsoDate(dt);
}

export function addMonths(isoDate: string, months: number): string {
  const dt = parseIsoDate(isoDate);
  if (!dt) return isoDate;
  const origDay = dt.getDate();
  dt.setDate(1);
  dt.setMonth(dt.getMonth() + months);
  const lastDay = new Date(dt.getFullYear(), dt.getMonth() + 1, 0).getDate();
  dt.setDate(Math.min(origDay, lastDay));
  return formatIsoDate(dt);
}

export function addYears(isoDate: string, years: number): string {
  return addMonths(isoDate, years * 12);
}

export function generateShortId(length = 4): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function findShieldedSpans(input: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const n = input.length;
  let i = 0;

  while (i < n) {
    const ch = input[i];
    if (ch === '`') {
      const close = input.indexOf('`', i + 1);
      if (close !== -1) {
        spans.push([i, close + 1]);
        i = close + 1;
        continue;
      }
    }
    if (ch === '"') {
      const close = input.indexOf('"', i + 1);
      if (close !== -1) {
        spans.push([i, close + 1]);
        i = close + 1;
        continue;
      }
    }
    if (
      input.startsWith('http://', i) ||
      input.startsWith('https://', i) ||
      input.startsWith('file:///', i)
    ) {
      let end = i;
      while (end < n && !/\s/.test(input[end])) end++;
      spans.push([i, end]);
      i = end;
      continue;
    }
    i++;
  }
  return spans;
}

function isInsideShielded(pos: number, spans: Array<[number, number]>): boolean {
  for (const [s, e] of spans) {
    if (pos >= s && pos < e) return true;
  }
  return false;
}

function parseCoolExpression(
  rawBody: string,
  todayIso: string,
  defaultCoolDays: number
): { valid: boolean; coolUntil: string | null; explicitNone: boolean } {
  if (rawBody === '') {
    return { valid: true, coolUntil: addDays(todayIso, defaultCoolDays), explicitNone: false };
  }
  const lower = rawBody.toLowerCase();
  if (lower === '0' || lower === 'none') {
    return { valid: true, coolUntil: null, explicitNone: true };
  }
  const dayMatch = /^(\d+)d$/i.exec(rawBody);
  if (dayMatch) {
    const days = parseInt(dayMatch[1], 10);
    return days === 0
      ? { valid: true, coolUntil: null, explicitNone: true }
      : { valid: true, coolUntil: addDays(todayIso, days), explicitNone: false };
  }
  const weekMatch = /^(\d+)w$/i.exec(rawBody);
  if (weekMatch) {
    const weeks = parseInt(weekMatch[1], 10);
    return weeks === 0
      ? { valid: true, coolUntil: null, explicitNone: true }
      : { valid: true, coolUntil: addDays(todayIso, weeks * 7), explicitNone: false };
  }
  const monthMatch = /^(\d+)m$/i.exec(rawBody);
  if (monthMatch) {
    const months = parseInt(monthMatch[1], 10);
    return months === 0
      ? { valid: true, coolUntil: null, explicitNone: true }
      : { valid: true, coolUntil: addMonths(todayIso, months), explicitNone: false };
  }
  const yearMatch = /^(\d+)y$/i.exec(rawBody);
  if (yearMatch) {
    const years = parseInt(yearMatch[1], 10);
    return years === 0
      ? { valid: true, coolUntil: null, explicitNone: true }
      : { valid: true, coolUntil: addYears(todayIso, years), explicitNone: false };
  }
  const mdMatch = /^(\d{1,2})-(\d{1,2})$/.exec(rawBody);
  if (mdMatch) {
    const mm = mdMatch[1].padStart(2, '0');
    const dd = mdMatch[2].padStart(2, '0');
    const baseYear = parseInt(todayIso.slice(0, 4), 10);
    const thisYearIso = `${baseYear}-${mm}-${dd}`;

    if (parseIsoDate(thisYearIso)) {
      if (thisYearIso >= todayIso) {
        return { valid: true, coolUntil: thisYearIso, explicitNone: false };
      }
      // Already passed this year → roll forward to next year (skip non-leap years for 02-29)
      for (let offset = 1; offset <= 4; offset++) {
        const nextIso = `${baseYear + offset}-${mm}-${dd}`;
        if (parseIsoDate(nextIso)) {
          return { valid: true, coolUntil: nextIso, explicitNone: false };
        }
      }
    } else if (mm === '02' && dd === '29') {
      // Non-leap current year with explicit ?02-29 → roll to next leap year
      for (let offset = 1; offset <= 4; offset++) {
        const nextIso = `${baseYear + offset}-02-29`;
        if (parseIsoDate(nextIso)) {
          return { valid: true, coolUntil: nextIso, explicitNone: false };
        }
      }
    }
    return { valid: false, coolUntil: null, explicitNone: false };
  }
  if (/^(\d{4})-(\d{2})-(\d{2})$/.test(rawBody) && parseIsoDate(rawBody)) {
    return { valid: true, coolUntil: rawBody, explicitNone: false };
  }
  return { valid: false, coolUntil: null, explicitNone: false };
}

export function parseSigilInput(rawInput: string, options: ParseOptions = {}): ParsedSigil {
  const today = options.today ?? formatIsoDate(new Date());
  const defaultCoolDays = options.defaultCoolDays ?? DEFAULT_COOL_DAYS;
  const knownWorkspaces = options.knownWorkspaces ?? [];

  const spans = findShieldedSpans(rawInput);
  const removals: Array<[number, number]> = [];

  let workspace: string | null = null;
  let to: string | null = null;
  let kind: SigilKind | null = null;
  const tags: string[] = [];
  const tagSet = new Set<string>();
  let coolExplicitSet = false;
  let coolUntil: string | null = null;
  let coolExplicitNone = false;

  const n = rawInput.length;
  let idx = 0;

  while (idx < n) {
    if (/\s/.test(rawInput[idx])) {
      idx++;
      continue;
    }
    const start = idx;
    while (idx < n && !/\s/.test(rawInput[idx])) {
      idx++;
    }
    const end = idx;

    if (isInsideShielded(start, spans)) continue;

    const segment = rawInput.slice(start, end);
    let firstChar = segment[0];
    const rest = segment.slice(1);

    if (Object.prototype.hasOwnProperty.call(FULLWIDTH_MAP, firstChar)) {
      if (firstChar === '？' && rest === '') {
        firstChar = '?';
      } else if (rest.length > 0 && /^[a-zA-Z0-9]/.test(rest)) {
        firstChar = FULLWIDTH_MAP[firstChar];
      } else {
        continue;
      }
    }

    if (firstChar === '&' && rest.length > 0 && /^[\p{L}\p{N}_-]+$/u.test(rest)) {
      workspace = rest;
      removals.push([start, end]);
    } else if (firstChar === '@' && rest.length > 0 && /^[\p{L}\p{N}_-]+$/u.test(rest)) {
      to = rest;
      removals.push([start, end]);
    } else if (firstChar === '!' && Object.prototype.hasOwnProperty.call(KIND_MAP, rest.toLowerCase())) {
      kind = KIND_MAP[rest.toLowerCase()];
      removals.push([start, end]);
    } else if (firstChar === '#' && rest.length > 0 && /^[\p{L}\p{N}_-]+$/u.test(rest)) {
      if (!tagSet.has(rest)) {
        tagSet.add(rest);
        tags.push(rest);
      }
      removals.push([start, end]);
    } else if (firstChar === '?') {
      const coolRes = parseCoolExpression(rest, today, defaultCoolDays);
      if (coolRes.valid) {
        coolExplicitSet = true;
        coolUntil = coolRes.coolUntil;
        coolExplicitNone = coolRes.explicitNone;
        removals.push([start, end]);
      }
    }
  }

  let cleaned = '';
  let cursor = 0;
  for (const [s, e] of removals) {
    cleaned += rawInput.slice(cursor, s);
    cursor = e;
  }
  cleaned += rawInput.slice(cursor);
  cleaned = cleaned.replace(/\s+/g, ' ').trim();

  const finalKind: SigilKind = kind ?? 'idea';
  if (!coolExplicitSet) {
    coolUntil = finalKind === 'idea' ? addDays(today, defaultCoolDays) : null;
  } else if (coolExplicitNone) {
    coolUntil = null;
  }

  const hasCool = coolUntil !== null;
  const hasWs = workspace !== null;
  const targetFile = !hasCool && hasWs ? `${workspace}/TODO.md` : 'INBOX.md';
  const writeWsMeta = hasCool && hasWs;
  const targetSection = SECTION_HEADINGS[finalKind];

  const isUnknownWorkspace =
    hasWs && knownWorkspaces.length > 0 && !knownWorkspaces.includes(workspace!);
  const isValid = cleaned.length > 0;

  return {
    raw: rawInput,
    text: cleaned,
    workspace,
    to,
    kind: finalKind,
    tags,
    coolUntil,
    targetFile,
    targetSection,
    writeWsMeta,
    isUnknownWorkspace,
    isValid,
    error: isValid ? null : '正文不能为空，请补充具体内容后再写入。',
  };
}
