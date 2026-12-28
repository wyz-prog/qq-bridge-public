// 插件更新活跃度普查：本地版本 vs npm 最新版 vs 最近发布时间 vs 是否声明支持 0.3
// 用法：node plugin-freshness.mjs
// 口径：距今天数 > 60 = 长期未更新；> 120 = 实质停更（值得考虑自研/接管）

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const NM = '/srv/\agent-data\\.dsh\\profiles\\desktop\\node_modules';

function listPkgs() {
  const out = [];
  if (!existsSync(NM)) return out;
  for (const name of readdirSync(NM)) {
    if (name.startsWith('.')) continue;
    const full = join(NM, name);
    if (name.startsWith('@')) {
      for (const sub of readdirSync(full)) out.push(join(full, sub));
      continue;
    }
    out.push(full);
  }
  return out.filter(dir => existsSync(join(dir, 'package.json')))
    .filter(dir => /dsh|deepseek/i.test(dir));
}

function readLocal(dir) {
  try {
    const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return { name: p.name, version: p.version };
  } catch { return null; }
}

async function registry(name) {
  const url = 'https://registry.npmjs.org/' + name.replace('/', '%2F');
  try {
    const r = await fetch(url, { headers: { accept: 'application/json' } });
    if (!r.ok) return { error: `HTTP ${r.status}` };
    const j = await r.json();
    const latest = j['dist-tags']?.latest;
    const t = latest ? j.time?.[latest] : null;
    return {
      latest,
      publishedAt: t ?? null,
      days: t ? Math.floor((Date.now() - new Date(t).getTime()) / 86400000) : null,
      latestEngines: latest ? (j.versions?.[latest]?.engines?.dsh ?? '') : '',
    };
  } catch (e) {
    return { error: e.message };
  }
}

const rows = [];
for (const dir of listPkgs()) {
  const l = readLocal(dir);
  if (!l?.name) continue;
  const r = await registry(l.name);
  rows.push({ ...l, ...r });
}

rows.sort((a, b) => (b.days ?? -1) - (a.days ?? -1));

const pad = (s, n) => {
  const str = String(s ?? '');
  let w = 0;
  for (const ch of str) w += ch.charCodeAt(0) > 255 ? 2 : 1;
  return str + ' '.repeat(Math.max(0, n - w));
};

console.log(pad('包名', 36) + pad('本地', 14) + pad('最新', 14) + pad('发布', 12) + pad('天', 6) + '新版支持0.3');
console.log('-'.repeat(94));
for (const r of rows) {
  const sup = r.error ? `ERR ${r.error}` : (/0\.3/.test(r.latestEngines ?? '') ? '是' : (r.latestEngines ? '否' : '未声明'));
  console.log(pad(r.name, 36) + pad(r.version, 14) + pad(r.latest ?? '-', 14) +
    pad(r.publishedAt ? r.publishedAt.slice(0, 10) : '-', 12) + pad(r.days ?? '-', 6) + sup);
}