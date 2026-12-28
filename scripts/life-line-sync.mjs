// life-line-sync — 让她的生平线自己长（2026-12-19）
//
// 为什么要这个：日记天天在写，`state/life-line/store.json` 却停在上次手动跑的那天
// （builtAt 12-18，最新一条还停在 12-15）。也就是说她"日子在过，线不长"——
// 唤醒里念来念去还是那几条旧事。extractFromDiaries 一直只在测试里被调用，没人按点跑。
//
// 做法（对齐成熟记忆系统的三条纪律）：
//   · 确定性重建：同一批日记跑两遍得同样的条目（抽取器本身纯规则、无随机）；
//   · 原件永不被改：只读 diary/，只写 store.json（先写 .tmp 再 rename）；
//   · 历史不丢：日记如果被归档/删掉，早于现存最早日记的旧条目原样保留；
//   · 抽不到就承认抽不到：结果为空时不动原账，只记一行日志，绝不清空。
//
// 用法：
//   node scripts/life-line-sync.mjs            # 跑一轮就退出
//   node scripts/life-line-sync.mjs --dry      # 只算，不写盘
//   node scripts/life-line-sync.mjs --interval=360   # 常驻，360 分钟一轮（给 daemon-host 托管）
//   node scripts/life-line-sync.mjs --diary=D:/path/to/diary
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const stateDir = process.env.LIFE_STATE_DIR || path.join(ROOT, 'state');
const LOG = path.join(stateDir, 'life-line-sync.log');

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const has = (name) => process.argv.includes(`--${name}`);
const dry = has('dry');
const intervalMin = Math.max(5, Number(arg('interval')) || 0);

const mod = await import(pathToFileURL(path.join(ROOT, 'src/life/life-line-extract.js')).href);
const store = await import(pathToFileURL(path.join(ROOT, 'src/life/life-line-store.js')).href);
const { extractFromDiaries } = mod;
const { diaryDir, loadLife, saveLife, resolveLifeConfig } = store;

const diaryPath = arg('diary') || process.env.LIFE_DIARY_DIR || diaryDir({ worldId: 'default' });

function log(line) {
  const text = `${new Date().toISOString()} ${line}\n`;
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, text, 'utf8');
  } catch { /* 日志写不进去不能挡住同步 */ }
}

function syncOnce() {
  const lcfg = resolveLifeConfig({});
  const prev = loadLife(stateDir);
  const res = extractFromDiaries(diaryPath, { lcfg });

  if (!res || !Array.isArray(res.episodes) || res.episodes.length === 0) {
    const msg = `抽到 0 条（日记目录 ${diaryPath}，文件 ${res?.files?.length ?? 0} 篇），保持原账 ${prev.episodes.length} 条`;
    log(msg);
    return { ok: true, changed: false, msg };
  }

  // 历史保护：抽出来的只覆盖现有日记，早于最早那篇的旧条目要留着
  const earliest = res.files?.length ? String(res.files[0]).slice(0, 10) : '';
  const keptOlder = (prev.episodes || []).filter((e) => !earliest || String(e.when || '') < earliest);

  const seen = new Set();
  const merged = [];
  for (const e of [...keptOlder, ...res.episodes]) {
    const id = String(e.id || `${e.when}|${e.title}|${e.sourceFile}:${e.sourceLine}`);
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(e);
  }
  merged.sort((a, b) => String(a.when).localeCompare(String(b.when)));

  const before = (prev.episodes || []).length;
  const added = merged.length - before;
  const latest = merged[merged.length - 1];

  const next = {
    version: 1,
    builtAt: new Date().toISOString(),
    episodes: merged.slice(-lcfg.maxEpisodes),
    chapters: Array.isArray(res.chapters) ? res.chapters : prev.chapters,
    overview: typeof res.overview === 'string' && res.overview ? res.overview : prev.overview,
    history: prev.history,
    recent: prev.recent
  };

  if (!dry) saveLife(stateDir, next);
  const msg = `${dry ? '[dry] ' : ''}条目 ${before} → ${merged.length}（新增 ${added}），章节 ${next.chapters.length}，最新 ${latest?.when} ${latest?.title}`;
  log(msg);
  return { ok: true, changed: added !== 0, msg, added };
}

if (intervalMin > 0) {
  const run = () => {
    try { console.log(syncOnce().msg); } catch (error) { log(`失败：${error?.message ?? error}`); console.error(error); }
  };
  run();
  setInterval(run, intervalMin * 60 * 1000);
} else {
  const r = syncOnce();
  console.log(r.msg);
  // 抽取器 import 时可能挂住句柄，一次性跑完要显式退出，否则 daemon 那侧永远等不到结束
  process.exit(r.ok ? 0 : 1);
}
