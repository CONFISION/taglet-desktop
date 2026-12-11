import { SECTION_HEADINGS, generateShortId } from './parser.js';
import type { SigilKind, TaskItem } from './types.js';

const HEADING_TO_KIND: Record<string, SigilKind> = {
  '## ideas': 'idea',
  '## tasks': 'task',
  '## bugs': 'bug',
  '## notes': 'note',
};

export function detectLineEnding(content: string): '\r\n' | '\n' {
  return content.includes('\r\n') ? '\r\n' : '\n';
}

export function formatTaskLine(task: TaskItem): string {
  const checkbox = task.done ? '[x]' : '[ ]';
  const meta: string[] = [];

  if (task.id) meta.push(`id:${task.id}`);
  if (task.at) meta.push(`at:${task.at}`);
  if (task.wsMeta) meta.push(`ws:${task.wsMeta}`);
  if (task.to) meta.push(`to:${task.to}`);
  if (task.cool) meta.push(`cool:${task.cool}`);
  if (task.tags.length > 0) meta.push(`tags:${task.tags.join(',')}`);
  if (task.done && task.doneAt) meta.push(`done:${task.doneAt}`);
  if (task.extraMeta.length > 0) meta.push(...task.extraMeta);

  if (meta.length === 0) {
    return `- ${checkbox} ${task.text}`;
  }
  return `- ${checkbox} ${task.text} <!-- ${meta.join(' ')} -->`;
}

export function parseMarkdownTasks(file: string, content: string): TaskItem[] {
  const lines = content.split(/\r?\n/);
  const tasks: TaskItem[] = [];
  let currentKind: SigilKind = 'idea';

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    const headingKind = HEADING_TO_KIND[trimmed.toLowerCase()];
    if (headingKind) {
      currentKind = headingKind;
      return;
    }

    const taskMatch = /^- \[([ xX])\] (.+)$/.exec(trimmed);
    if (!taskMatch) return;

    const done = taskMatch[1].toLowerCase() === 'x';
    let body = taskMatch[2];

    let id: string | null = null;
    let at: string | null = null;
    let wsMeta: string | null = null;
    let to: string | null = null;
    let cool: string | null = null;
    let tags: string[] = [];
    let doneAt: string | null = null;
    const extraMeta: string[] = [];

    const commentMatch = /^(.*?)\s*<!--\s*(.*?)\s*-->$/.exec(body);
    if (commentMatch) {
      body = commentMatch[1].trim();
      const tokens = commentMatch[2].split(/\s+/).filter(Boolean);
      for (const tok of tokens) {
        const colon = tok.indexOf(':');
        if (colon === -1) {
          extraMeta.push(tok);
          continue;
        }
        const k = tok.slice(0, colon);
        const v = tok.slice(colon + 1);
        switch (k) {
          case 'id': id = v; break;
          case 'at': at = v; break;
          case 'ws': wsMeta = v; break;
          case 'to': to = v; break;
          case 'cool': cool = v; break;
          case 'tags': tags = v ? v.split(',').filter(Boolean) : []; break;
          case 'done': doneAt = v; break;
          default: extraMeta.push(tok); break;
        }
      }
    }

    tasks.push({
      id,
      uid: id ?? `${file}#line-${idx}`,
      file,
      kind: currentKind,
      text: body,
      at,
      wsMeta,
      to,
      cool,
      tags,
      done,
      doneAt,
      extraMeta,
    });
  });

  return tasks;
}

export function appendLineToSection(
  existingContent: string,
  kind: SigilKind,
  formattedLine: string
): string {
  const eol = detectLineEnding(existingContent);
  const targetHeading = SECTION_HEADINGS[kind];

  if (!existingContent.trim()) {
    return `${targetHeading}${eol}${formattedLine}${eol}`;
  }

  const lines = existingContent.split(/\r?\n/);
  const headingIdx = lines.findIndex(
    (l) => l.trim().toLowerCase() === targetHeading.toLowerCase()
  );

  if (headingIdx === -1) {
    const base = existingContent.replace(/(?:\r?\n)+$/, '');
    return `${base}${eol}${eol}${targetHeading}${eol}${formattedLine}${eol}`;
  }

  let insertAt = lines.length;
  for (let i = headingIdx + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i].trim())) {
      insertAt = i;
      break;
    }
  }

  while (insertAt > headingIdx + 1 && lines[insertAt - 1].trim() === '') {
    insertAt--;
  }

  lines.splice(insertAt, 0, formattedLine);
  return lines.join(eol);
}

export function replaceOrRemoveTaskLine(
  existingContent: string,
  matchTask: TaskItem,
  replacementLine: string | null
): string {
  const eol = detectLineEnding(existingContent);
  const lines = existingContent.split(/\r?\n/);

  let targetIdx = -1;
  if (matchTask.id) {
    const idToken = `id:${matchTask.id}`;
    targetIdx = lines.findIndex((l) => l.includes(idToken));
  }
  if (targetIdx === -1) {
    const exactOld = formatTaskLine(matchTask);
    targetIdx = lines.findIndex((l) => l.trim() === exactOld.trim());
  }
  if (targetIdx === -1) {
    targetIdx = lines.findIndex(
      (l) => /^- \[[ xX]\] /.test(l.trim()) && l.includes(matchTask.text)
    );
  }
  if (targetIdx === -1) return existingContent;

  if (replacementLine === null) {
    lines.splice(targetIdx, 1);
  } else {
    lines[targetIdx] = replacementLine;
  }
  return lines.join(eol);
}

export function ensureTaskMetadataOnEdit(task: TaskItem, todayIso: string): TaskItem {
  return {
    ...task,
    id: task.id ?? generateShortId(4),
    at: task.at ?? todayIso,
  };
}
