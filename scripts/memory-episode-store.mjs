#!/usr/bin/env node
/**
 * 原句留存（episode）—— 薄 CLI（库实现在 src/memory-episode-store.mjs，2026-12-18 搬）。
 * 用法不变：
 *   node scripts/memory-episode-store.mjs --add "原句文本" --source=manual [--dir=tmp/ep]
 *   node scripts/memory-episode-store.mjs --search "当时怎么说的" --top=5
 *   node scripts/memory-episode-store.mjs --stats
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  appendEpisode, loadEpisodes, searchEpisodes, episodeStats, shadowStats, pruneEpisodes,
  saveEpisodes, withWriteLock, sentencesOf, fileOf, MAX_ITEMS, RETENTION_DAYS,
} from '../src/memory/memory-episode-store.mjs';

// 转发壳：scripts 下的既有 import（./memory-episode-store.mjs）照旧可用
export * from '../src/memory/memory-episode-store.mjs';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..');

// ── CLI ───────────────────────────────────────────────
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(HERE, 'memory-episode-store.mjs');
if (isMain) {
  const argv = process.argv.slice(2);
  const flag = (n, d = '') => {
    const i = argv.findIndex((a) => a === `--${n}` || a.startsWith(`--${n}=`));
    if (i < 0) return d;
    const v = argv[i];
    if (v.includes('=')) return v.slice(v.indexOf('=') + 1);
    const next = argv[i + 1];
    return next && !next.startsWith('--') ? next : d;
  };
  const has = (n) => argv.some((a) => a === `--${n}` || a.startsWith(`--${n}=`));
  const dir = path.resolve(ROOT, flag('dir', 'state/experience'));

  if (has('add')) {
    const text = flag('add', '');
    if (!text) { console.error('缺少 --add 文本'); process.exit(1); }
    const { row, dedup } = appendEpisode(dir, { text, source: flag('source', 'manual'), key: flag('key', '') });
    if (dedup) console.log('同 key 同文本 10 分钟内已落过，跳过（去重）');
    else console.log(`已追加 episode ${row.id} · 句子 ${row.n} 条（上限 ${MAX_ITEMS} · TTL ${RETENTION_DAYS} 天，条数以 --stats 为准）`);
  } else if (has('search')) {
    const hits = searchEpisodes(dir, flag('search', ''), { top: Math.max(1, Number(flag('top', 5)) || 5) });
    if (!hits.length) console.log('无命中');
    for (const h of hits) console.log(`  ${h.score} · [${h.id}] 「${h.sentence.slice(0, 46)}」`);
  } else if (has('reindex')) {
    // 切句规则变了（12-14 加了逗号子句）之后，老行的 sentences 还是旧粒度；
    // 重算一次但不改正文、不改时间，让影子/检索立刻受益。
    const { touched, kept } = withWriteLock(dir, () => {
      const rows = loadEpisodes(dir);
      let t = 0;
      for (const r of rows) {
        const ss = sentencesOf(r.text || '');
        if (JSON.stringify(ss) !== JSON.stringify(r.sentences || [])) {
          r.sentences = ss;
          r.n = ss.length;
          t += 1;
        }
      }
      const s = saveEpisodes(dir, rows);
      return { touched: t, kept: s.kept, archived: s.archived };
    });
    console.log(`已重算句子索引：改动 ${touched} 条 / 现存 ${kept} 条（正文与时间未动）`);
  } else if (has('prune')) {
    const r = pruneEpisodes(dir);
    console.log(`已裁剪 episode：${r.before} → ${r.after}（上限 ${MAX_ITEMS} · TTL ${RETENTION_DAYS} 天）· 归档 ${r.archived} 条到 episodes-archive.jsonl`);
  } else if (has('shadow-stats')) {
    const s = shadowStats(dir);
    if (!s.withField) console.log('影子：还没有带 epShadow 的账本行（EPISODE_INJECT=shadow / config.experience.episodeInject 打开后才会写）');
    else console.log(`影子（真流量）：${s.withField} 轮 · 命中 ${s.hit}（${s.hitRate}%）· 均分 ${s.avgScore} · 最高 ${s.maxScore} · 强命中(≥0.15) ${s.strong} 轮 · 窗口 ${s.lines} 行`);
  } else if (has('stats')) {
    const s = episodeStats(dir);
    const bad = s.corrupt ? ` · 坏行 ${s.corrupt} 条已跳过（跑 --doctor 清理）` : '';
    console.log(`episode：${s.items}/${MAX_ITEMS} 条 · 句子 ${s.sentences} · 最老 ${s.oldestDays} 天（TTL ${RETENTION_DAYS} 天）· 来源 ${JSON.stringify(s.bySource)} · ${path.relative(ROOT, s.file)}${bad}`);
  } else if (has('doctor')) {
    // 把坏行摘出来：重写一遍库，只留能 parse 的行；坏行原文备份成 .corrupt-<时间戳>
    const file = fileOf(dir);
    const res = withWriteLock(dir, () => {
      let raw;
      try { raw = fs.readFileSync(file, 'utf8'); } catch { return { missing: true }; }
      const good = [];
      const bad = [];
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try { good.push(JSON.parse(line)); } catch { bad.push(line); }
      }
      if (!bad.length) return { good: good.length, bad: 0 };
      fs.writeFileSync(`${file}.corrupt-${Date.now()}`, bad.join('\n') + '\n', 'utf8');
      fs.writeFileSync(file, good.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
      return { good: good.length, bad: bad.length };
    });
    if (res.missing) { console.log('库文件不存在，无需清理'); process.exit(0); }
    if (!res.bad) { console.log(`无坏行（现存 ${res.good} 条）`); process.exit(0); }
    console.log(`已摘出坏行 ${res.bad} 条（原文备份为 .corrupt-<时间戳>）· 现存 ${res.good} 条`);
  } else {
    console.log('用法：--add "<text>" [--source=x] [--key=y] | --search "<q>" --top=5 | --stats [--dir=...]');
  }
}
