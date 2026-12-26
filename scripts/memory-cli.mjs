#!/usr/bin/env node
// memory-cli.mjs — 屋里的我查/记记忆库的命令行入口（2026-11-18）
// 用法：
//   node scripts/memory-cli.mjs query "<关键词>" [--scope=room] [--limit=5]
//   node scripts/memory-cli.mjs write --kind=account --privacy=family --window=room --content="..."
//   node scripts/memory-cli.mjs write --seed-file=<json 路径>   （批量种账，空库才生效）
//   node scripts/memory-cli.mjs stats
import { openStore, appendEvent, queryAll, SCOPES } from '../src/lib-memory-store.mjs';
import fs from 'node:fs';

const [cmd, ...rest] = process.argv.slice(2);
const arg = (name) => {
  const hit = rest.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.split('=').slice(1).join('=') : undefined;
};
const db = openStore();

if (cmd === 'query') {
  const q = rest.find((a) => !a.startsWith('--')) || '';
  const rows = queryAll(db, { q, scope: arg('scope') || 'room', limit: Number(arg('limit') || 5) });
  if (!rows.length) console.log('（无命中）');
  for (const r of rows) console.log(r.source === 'emotion-db'
    ? `[情绪] ${r.ts.slice(0, 10)} ${r.display}`
    : `#${r.id} [${r.kind}/${r.privacy}] ${r.ts.slice(0, 16)} (${r.window}) ${r.content}`);
} else if (cmd === 'write') {
  const seedFile = arg('seed-file');
  if (seedFile) {
    const events = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
    const n = db.prepare('SELECT COUNT(*) AS n FROM events').get().n;
    if (n > 0) { console.log(`库里已有 ${n} 条，跳过种子`); }
    else {
      for (const e of events) appendEvent(db, e);
      console.log(`种子 ${events.length} 条已入库`);
    }
  } else {
    const content = rest.find((a) => a.startsWith('--content='));
    const r = appendEvent(db, {
      who: arg('who') || '小吉',
      window: arg('window') || 'room',
      kind: arg('kind') || 'event',
      privacy: arg('privacy'),
      ts: arg('ts'),
      content: content ? content.split('=').slice(1).join('=') : '',
    });
    console.log('written, privacy =', r.privacy);
  }
} else if (cmd === 'stats') {
  const n = db.prepare('SELECT COUNT(*) AS n, MIN(ts) AS first, MAX(ts) AS last FROM events').get();
  const byKind = db.prepare('SELECT kind, COUNT(*) AS n FROM events GROUP BY kind ORDER BY n DESC').all();
  const byPrivacy = db.prepare('SELECT privacy, COUNT(*) AS n FROM events GROUP BY privacy ORDER BY n DESC').all();
  console.log(`共 ${n.n} 条（${(n.first || '').slice(0, 10)} ~ ${(n.last || '').slice(0, 10)}）`);
  for (const k of byKind) console.log(`  ${k.kind}: ${k.n}`);
  for (const k of byPrivacy) console.log(`  [${k.privacy}]: ${k.n}`);
} else {
  console.log('用法: query "<词>" [--scope=room] | write --kind=.. --content=".." [--seed-file=..] | stats');
}
