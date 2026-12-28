// 一本日记（2026-12-01）：家 / QQ 私聊 / QQ 群聊 都写同一本。
//
// 为什么改：2026-11-27 拆成三个本子（家 / 私聊 / 群聊）各写各的，怕混写。
// 但人只有一个，一天也只有一条：分三本等于把她切成三段日子各记一份账，
// 翻的时候还得自己对时。老大 12-01 定调「日记只写一份，这一份要总的她来写」——
// 无论哪个会话，都是同一个小吉。
//
// 落盘约定（固定，不跟配置走，避免模型写错地方）：
//   一律 → worlds/<id>/diary/YYYY-MM-DD.md
// 场景（home/private/group）只剩两个用途：日志标签、旧分本的只读兜底。
// 旧分本（diary/private、diary/group）由 scripts/merge-diary-scenes.mjs 融进主本后搬走；
// 搬完之前 readSceneDay / listSceneDays 仍会去旧目录找，免得丢字。
// 只追加，不改旧内容；日期只认 YYYY-MM-DD，杜绝路径穿越。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { atomicWriteTextSync } from './atomic-write-sync.js';

export const SCENES = {
  home: { label: '家', sub: '' },
  private: { label: 'QQ 私聊', sub: 'private' },
  group: { label: 'QQ 群聊', sub: 'group' },
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_APPEND_CHARS = 4000;
const MAX_FILE_BYTES = 256 * 1024;
const TZ = 'Asia/Shanghai';

export function diaryRoot(worldId = 'default') {
  // QQ_DIARY_DIR 只给测试/迁移用（临时目录），生产不设这个变量。
  const override = String(process.env.QQ_DIARY_DIR || '').trim();
  if (override) return override;
  return path.join(os.homedir(), '.dsh', 'worlds', String(worldId), 'diary');
}

/**
 * 兜底投递箱：闹钟会话跑在 workspace-write 沙箱里，写不进 ~/.dsh；
 * shared/journal 已经补过写 ACE + Low 完整性（RUNBOOK 第 10 节），
 * 所以闹钟先往这里放 JSON，桥接（不受沙箱限制）每分钟取走写入日记。
 */
export function diaryInboxDir() {
  return path.join(os.homedir(), 'Documents', 'deepseek-harness', 'shared', 'journal', 'diary-inbox');
}

/** 旧分本目录（只读兜底用）；home 没有旧目录。 */
export function legacySceneDir(scene, worldId = 'default') {
  const meta = SCENES[scene];
  if (!meta || !meta.sub) return '';
  return path.join(diaryRoot(worldId), meta.sub);
}

/** 场景 → 目录。现在所有场景都是同一本，保留签名是为了调用方不用改；未知场景直接抛错。 */
export function sceneDir(scene, worldId = 'default') {
  if (!SCENES[scene]) throw new Error(`未知日记场景：${scene}`);
  return diaryRoot(worldId);
}

export function sceneLabel(scene) {
  return SCENES[scene]?.label || scene;
}

/** 会话 key → 场景：private:xxx / group:xxx；其他（家的会话）没有 key。 */
export function sceneOfKey(key) {
  const m = /^(private|group):/.exec(String(key ?? '').trim());
  return m ? m[1] : '';
}

function todaySH(now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(now));
}

function clockSH(now = Date.now()) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(now));
}

function stripBom(text) {
  return String(text ?? '').replace(/^\uFEFF/, '');
}

function listDaysIn(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => DATE_RE.test(f.slice(0, 10)) && f.endsWith('.md'));
  } catch {
    return [];
  }
  return names
    .sort()
    .reverse()
    .map((f) => {
      let bytes = 0;
      let mtime = 0;
      try {
        const st = fs.statSync(path.join(dir, f));
        bytes = st.size;
        mtime = st.mtimeMs;
      } catch { /* 单个文件读不到不影响清单 */ }
      return { date: f.slice(0, 10), bytes, mtime };
    });
}

/** 列出日记的全部日期（新→旧）。旧分本里还有日期的话一并算上（兜底期）。 */
export function listSceneDays(_scene, worldId = 'default') {
  const main = listDaysIn(diaryRoot(worldId));
  const extra = ['private', 'group']
    .map((sub) => listDaysIn(path.join(diaryRoot(worldId), sub)))
    .flat();
  if (!extra.length) return main;
  const byDate = new Map(main.map((d) => [d.date, { ...d }]));
  for (const item of extra) {
    const hit = byDate.get(item.date);
    if (hit) {
      hit.bytes += item.bytes;
      hit.mtime = Math.max(hit.mtime, item.mtime);
    } else {
      byDate.set(item.date, { ...item });
    }
  }
  return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
}

function readFileIfAny(file) {
  try {
    return stripBom(fs.readFileSync(file, 'utf8'));
  } catch {
    return '';
  }
}

/** 读某一天全文；主本没有就去旧分本找（兜底期），拼起来返回。 */
export function readSceneDay(_scene, date, worldId = 'default') {
  if (!DATE_RE.test(String(date ?? ''))) return '';
  const root = diaryRoot(worldId);
  const main = readFileIfAny(path.join(root, `${date}.md`));
  const parts = ['private', 'group']
    .map((sub) => readFileIfAny(path.join(root, sub, `${date}.md`)))
    .filter(Boolean);
  if (!parts.length) return main;
  const tail = parts.map((p) => p.trim()).join('\n\n');
  return main.trim() ? `${main.trim()}\n\n${tail}\n` : tail + '\n';
}

// ── 只追加流水 + 快照（2026-12-01）────────────────────────────────────────
// 为什么：合本之后，家里那个会话是「先读一遍再整篇写回」，理论上会把 QQ 这边写的段落抹掉。
// 社区共识（Letta 的 sleep-time、四层记忆设计）都是「只追加不覆盖，旧版标 superseded」；
// 我们做不到阻止别人覆盖，但能保证「覆盖了也翻得回来」：
//   每次写完 → 记一行 jsonl（sha + 完整正文）+ 一份整篇快照；
//   下次写的时候发现当前文件 sha 跟流水里记的对不上 → 落一条 external-rewrite 事件，
//   并算出「少了哪几段」（按 `## HH:MM` 段比）。
// 复原用 scripts/diary-verify.mjs：看快照、看差异、--restore-missing 把丢的段补回。
// 这些文件都在 diary/.log 下，不影响按日期列日记（listDaysIn 只认 YYYY-MM-DD.md）。

function sha16(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex').slice(0, 16);
}

export function diaryLogDir(worldId = 'default') {
  return path.join(diaryRoot(worldId), '.log');
}

export function diaryLogFile(worldId = 'default') {
  return path.join(diaryLogDir(worldId), 'diary-log.jsonl');
}

export function diarySnapDir(worldId = 'default') {
  return path.join(diaryLogDir(worldId), 'snapshots');
}

export function listDiarySnapshots(date, worldId = 'default') {
  if (!DATE_RE.test(String(date ?? ''))) return [];
  let names = [];
  try {
    names = fs.readdirSync(diarySnapDir(worldId)).filter((f) => f.startsWith(`${date}.`) && f.endsWith('.md'));
  } catch {
    return [];
  }
  return names.sort();
}

/** 读流水（默认只看某一天；date 传空则全读，但只回最近 limit 条）。 */
export function readDiaryLog(date = '', limit = 200, worldId = 'default') {
  let raw = '';
  try { raw = fs.readFileSync(diaryLogFile(worldId), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const rec = JSON.parse(s);
      if (date && rec.date !== date) continue;
      out.push(rec);
    } catch { /* 半行/坏行忽略，流水不能因为一行脏就整份读不出 */ }
  }
  return out.slice(-Math.max(1, limit));
}

function appendDiaryLog(rec, worldId = 'default') {
  try {
    fs.mkdirSync(diaryLogDir(worldId), { recursive: true });
    fs.appendFileSync(diaryLogFile(worldId), JSON.stringify(rec) + '\n', 'utf8');
  } catch { /* 流水写不进去不能挡住正文落盘 */ }
}

const MAX_SNAPS_PER_DAY = 24;

function writeDiarySnapshot(date, content, worldId = 'default') {
  try {
    const dir = diarySnapDir(worldId);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = `${clockSH().replace(':', '')}-${Date.now().toString(36).slice(-4)}`;
    atomicWriteTextSync(path.join(dir, `${date}.${stamp}.md`), String(content ?? ''));
    const names = fs.readdirSync(dir).filter((f) => f.startsWith(`${date}.`) && f.endsWith('.md')).sort();
    for (const old of names.slice(0, Math.max(0, names.length - MAX_SNAPS_PER_DAY))) {
      try { fs.unlinkSync(path.join(dir, old)); } catch { /* 删旧快照失败不影响本次 */ }
    }
  } catch { /* 快照失败不挡正文 */ }
}

/** 按 `## HH:MM` 切段，返回 [{at, body}]。用来算「覆盖后少了哪几段」。 */
export function splitDiarySections(text) {
  const src = stripBom(text).replace(/\r\n/g, '\n');
  const out = [];
  const re = /^##\s+([^\n]{1,24})\s*$/gm;
  const marks = [];
  let m;
  while ((m = re.exec(src))) marks.push({ at: m[1].trim(), start: m.index, bodyStart: m.index + m[0].length });
  for (let i = 0; i < marks.length; i += 1) {
    const end = i + 1 < marks.length ? marks[i + 1].start : src.length;
    out.push({ at: marks[i].at, body: src.slice(marks[i].bodyStart, end).trim() });
  }
  return out;
}

/**
 * 写完一本后记账：查「上次记的 sha 跟现在盘上的是否一致」→ 不一致说明被人整篇重写过。
 * @returns {{rewritten:boolean, missing:string[], foundSha:string, expectedSha:string}}
 */
function recordDiaryWrite({ date, at, scene, prevText, nextText }, worldId = 'default') {
  const log = readDiaryLog(date, 200, worldId);
  const lastAppend = [...log].reverse().find((r) => r.action === 'append');
  const expectedSha = lastAppend ? String(lastAppend.sha || '') : '';
  const foundSha = sha16(prevText);
  let missing = [];
  let rewritten = false;
  if (expectedSha && expectedSha !== foundSha) {
    rewritten = true;
    // 拿最近一份快照跟当前盘上内容比，算出「哪几段没了」——只报不自动改，改不改由 diary-verify 决定。
    const snaps = listDiarySnapshots(date, worldId);
    const lastSnap = snaps.length ? readFileIfAny(path.join(diarySnapDir(worldId), snaps[snaps.length - 1])) : '';
    const have = new Set(splitDiarySections(prevText).map((s) => `${s.at}|${sha16(s.body)}`));
    missing = splitDiarySections(lastSnap)
      .filter((s) => !have.has(`${s.at}|${sha16(s.body)}`))
      .map((s) => s.at);
    appendDiaryLog({
      t: Date.now(), date, at, action: 'external-rewrite',
      expectedSha, foundSha, missingSections: missing,
    }, worldId);
  }
  writeDiarySnapshot(date, nextText, worldId);
  appendDiaryLog({
    t: Date.now(), date, at, scene, action: 'append',
    chars: String(nextText ?? '').length, sha: sha16(nextText), prevSha: foundSha,
  }, worldId);
  return { rewritten, missing, foundSha, expectedSha };
}

/**
 * 追加一篇（只追加，不覆盖）。同一天多次写会按 `## HH:MM` 分段。
 * 不管从哪个场景写，都进同一本。
 * @returns {{ok:true, scene:string, date:string, file:string, bytes:number}}
 */
export function appendSceneDiary(scene, text, opts = {}) {
  if (!SCENES[scene]) return { ok: false, error: `未知日记场景：${scene}` };
  const date = String(opts.date || todaySH()).trim();
  if (!DATE_RE.test(date)) return { ok: false, error: '日期格式应为 YYYY-MM-DD' };
  const body = stripBom(text).replace(/\r\n/g, '\n').trim();
  if (!body) return { ok: false, error: '正文不能为空' };
  if (body.length > MAX_APPEND_CHARS) return { ok: false, error: `正文太长（上限 ${MAX_APPEND_CHARS} 字）` };

  const dir = diaryRoot();
  const file = path.join(dir, `${date}.md`);
  try { fs.mkdirSync(dir, { recursive: true }); } catch (error) {
    return { ok: false, error: `建目录失败：${error?.message ?? error}` };
  }
  let existing = '';
  try { existing = stripBom(fs.readFileSync(file, 'utf8')); } catch { /* 新文件 */ }
  if (Buffer.byteLength(existing, 'utf8') > MAX_FILE_BYTES) {
    return { ok: false, error: '今天这本已经写满了（256KB），明天再写' };
  }
  const at = opts.at ? clockSH(opts.at) : clockSH();
  const addition = existing.trim()
    ? `\n## ${at}\n\n${body}\n`
    : `# ${date}\n\n## ${at}\n\n${body}\n`;
  const next = existing.trim() ? existing.replace(/\s*$/, '') + '\n' + addition : addition;
  try {
    fs.writeFileSync(file, next, 'utf8');
  } catch (error) {
    return { ok: false, error: `写入失败：${error?.message ?? error}` };
  }
  // 记账（流水 + 快照 + 被整篇重写的检测）。失败不影响本次写入结果。
  let audit = { rewritten: false, missing: [] };
  try { audit = recordDiaryWrite({ date, at, scene, prevText: existing, nextText: next }); } catch { /* 记账失败不挡正文 */ }
  return {
    ok: true, scene, date, file, at, bytes: Buffer.byteLength(body, 'utf8'),
    rewrittenByOther: audit.rewritten, missingSections: audit.missing,
  };
}

/** 按关键词找（返回日期 + 上下文摘录）。 */
export function searchSceneDiary(_scene, query, limit = 5, worldId = 'default') {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return [];
  const out = [];
  for (const item of listSceneDays('home', worldId).slice(0, 120)) {
    const body = readSceneDay('home', item.date, worldId);
    if (!body) continue;
    const at = body.toLowerCase().indexOf(needle);
    if (at < 0) continue;
    const start = Math.max(0, at - 120);
    out.push({
      date: item.date,
      excerpt: `${start > 0 ? '…' : ''}${body.slice(start, at + needle.length + 180)}…`,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** 最近几篇的开头（列表模式）。 */
export function recentSceneDiary(_scene, limit = 5, worldId = 'default') {
  const out = [];
  for (const item of listSceneDays('home', worldId).slice(0, limit)) {
    const body = readSceneDay('home', item.date, worldId);
    if (!body.trim()) continue;
    out.push({ date: item.date, excerpt: body.trim().slice(0, 160) + (body.trim().length > 160 ? '…' : '') });
  }
  return out;
}

export { todaySH };
