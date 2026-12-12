import { describe, expect, it } from 'vitest';
import {
  appendLineToSection,
  formatTaskLine,
  parseMarkdownTasks,
  parseSigilInput,
  replaceOrRemoveTaskLine,
} from '../src/index.js';

const OPTS = {
  today: '2026-12-09',
  defaultCoolDays: 3,
  knownWorkspaces: ['harness', 'thesis', 'sigil'],
};

describe('Sigil DSL v1.0 Acceptance Matrix (T1–T10)', () => {
  it('T1: plain text defaults to idea with 3d cooling in INBOX.md', () => {
    const r = parseSigilInput('加个语音转文字记录', OPTS);
    expect(r.isValid).toBe(true);
    expect(r.kind).toBe('idea');
    expect(r.coolUntil).toBe('2026-12-12');
    expect(r.targetFile).toBe('INBOX.md');
    expect(r.targetSection).toBe('## Ideas');
    expect(r.text).toBe('加个语音转文字记录');
  });

  it('T2: workspace + agent + bug + tags routes to harness/TODO.md ## Bugs', () => {
    const r = parseSigilInput('&harness @ds !bug #win #path 修复空格路径报错', OPTS);
    expect(r.workspace).toBe('harness');
    expect(r.to).toBe('ds');
    expect(r.kind).toBe('bug');
    expect(r.tags).toEqual(['win', 'path']);
    expect(r.coolUntil).toBeNull();
    expect(r.targetFile).toBe('harness/TODO.md');
    expect(r.targetSection).toBe('## Bugs');
    expect(r.text).toBe('修复空格路径报错');
  });

  it('T3: !todo normalizes to task with CJK tag', () => {
    const r = parseSigilInput('&thesis @ag !todo 补跑第三章消融实验 #第3章', OPTS);
    expect(r.workspace).toBe('thesis');
    expect(r.to).toBe('ag');
    expect(r.kind).toBe('task');
    expect(r.tags).toEqual(['第3章']);
    expect(r.targetFile).toBe('thesis/TODO.md');
    expect(r.targetSection).toBe('## Tasks');
  });

  it('T4: workspace + idea + ?5d buffers in INBOX.md with ws:harness', () => {
    const r = parseSigilInput('&harness !idea ?5d 重构事件总线 #架构', OPTS);
    expect(r.coolUntil).toBe('2026-12-14');
    expect(r.targetFile).toBe('INBOX.md');
    expect(r.writeWsMeta).toBe(true);
    expect(r.tags).toEqual(['架构']);
  });

  it('T5: ?0 cancels default cooling and routes directly to harness/TODO.md', () => {
    const r = parseSigilInput('&harness !idea ?0 马上要做的轻量重构', OPTS);
    expect(r.coolUntil).toBeNull();
    expect(r.targetFile).toBe('harness/TODO.md');
    expect(r.targetSection).toBe('## Ideas');
    expect(r.writeWsMeta).toBe(false);
  });

  it('T6: emails and URLs do not trigger sigils', () => {
    const r = parseSigilInput('联系 user@gmail.com 查看 https://a.com?x=1&y=2', OPTS);
    expect(r.workspace).toBeNull();
    expect(r.to).toBeNull();
    expect(r.kind).toBe('idea');
    expect(r.coolUntil).toBe('2026-12-12');
    expect(r.text).toBe('联系 user@gmail.com 查看 https://a.com?x=1&y=2');
  });

  it('T7: inline backtick code spans are shielded', () => {
    const r = parseSigilInput('修复 `@decorator` 和 `a ?? b` 的解析 &harness !fix', OPTS);
    expect(r.workspace).toBe('harness');
    expect(r.to).toBeNull();
    expect(r.kind).toBe('bug');
    expect(r.text).toBe('修复 `@decorator` 和 `a ?? b` 的解析');
  });

  it('T8: Chinese punctuation does not trigger sigils', () => {
    const r = parseSigilInput('为什么会报错？这个点子不错！', OPTS);
    expect(r.kind).toBe('idea');
    expect(r.coolUntil).toBe('2026-12-12');
    expect(r.text).toBe('为什么会报错？这个点子不错！');
  });

  it('T9: last-wins conflict resolution across repeated sigils', () => {
    const r = parseSigilInput('@ag @ds !idea !bug &thesis &harness 多符号覆盖测试', OPTS);
    expect(r.workspace).toBe('harness');
    expect(r.to).toBe('ds');
    expect(r.kind).toBe('bug');
    expect(r.targetFile).toBe('harness/TODO.md');
    expect(r.text).toBe('多符号覆盖测试');
  });

  it('T10: rejects empty cleaned text', () => {
    const r = parseSigilInput('&harness !bug', OPTS);
    expect(r.isValid).toBe(false);
    expect(r.text).toBe('');
  });

  it('?MM-DD rolls over to next year when date is earlier than today', () => {
    const nextYear = parseSigilInput('?01-05 新年后再评估这个功能', OPTS);
    expect(nextYear.coolUntil).toBe('2027-01-05');

    const sameYear = parseSigilInput('?12-20 年底前再看一眼', OPTS);
    expect(sameYear.coolUntil).toBe('2026-12-20');

    const leapDay = parseSigilInput('?02-29 闰年提醒', OPTS);
    expect(leapDay.coolUntil).toBe('2028-02-29');
  });
});

describe('Markdown Protocol Compatibility', () => {
  it('preserves CRLF endings, unknown metadata keys, comment-less tasks, and line-level edits', () => {
    const md = '# harness TODO\r\n\r\n## Bugs\r\n- [ ] 手写无注释任务\r\n- [ ] 修复路径 <!-- id:c3d4 at:2026-12-09 to:ds pr:12 -->\r\n';
    const tasks = parseMarkdownTasks('harness/TODO.md', md);
    expect(tasks).toHaveLength(2);
    expect(tasks[0].id).toBeNull();
    expect(tasks[1].extraMeta).toEqual(['pr:12']);
    expect(formatTaskLine(tasks[1])).toBe('- [ ] 修复路径 <!-- id:c3d4 at:2026-12-09 to:ds pr:12 -->');

    const appended = appendLineToSection(md, 'bug', '- [ ] 新缺陷 <!-- id:z9y8 at:2026-12-09 -->');
    expect(appended.includes('\r\n')).toBe(true);
    expect(appended.includes('- [ ] 新缺陷 <!-- id:z9y8 at:2026-12-09 -->')).toBe(true);

    const toggled = replaceOrRemoveTaskLine(
      appended,
      tasks[1],
      formatTaskLine({ ...tasks[1], done: true, doneAt: '2026-12-10' })
    );
    expect(toggled.includes('- [x] 修复路径 <!-- id:c3d4 at:2026-12-09 to:ds done:2026-12-10 pr:12 -->')).toBe(true);
    expect(toggled.includes('- [ ] 手写无注释任务')).toBe(true);
  });
});
