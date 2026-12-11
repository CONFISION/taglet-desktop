export type SigilKind = 'idea' | 'task' | 'bug' | 'note';

export interface ParseOptions {
  today?: string;
  defaultCoolDays?: number;
  knownWorkspaces?: string[];
}

export interface ParsedSigil {
  raw: string;
  text: string;
  workspace: string | null;
  to: string | null;
  kind: SigilKind;
  tags: string[];
  coolUntil: string | null;
  targetFile: string;
  targetSection: string;
  writeWsMeta: boolean;
  isUnknownWorkspace: boolean;
  isValid: boolean;
  error: string | null;
}

export interface TaskItem {
  id: string | null;
  uid?: string;
  file: string;
  kind: SigilKind;
  text: string;
  at: string | null;
  wsMeta: string | null;
  to: string | null;
  cool: string | null;
  tags: string[];
  done: boolean;
  doneAt: string | null;
  extraMeta: string[];
}
