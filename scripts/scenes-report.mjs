// 场景清单体检（2026-12-13）
// 只读：读 state/scenes.json，检查每个场景的落点是否还存在、身份真源是否齐全，输出一行 + 写 status。
// 用途：把"一个主体、多个场景"从口号变成可查清单——场景没了能立刻看见，而不是等她"不见了"才发现。

import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'D:/qq-bridge';
const CFG = path.join(ROOT, 'state', 'scenes.json');
const OUT = path.join(ROOT, 'state', 'scenes-status.json');

let cfg;
try { cfg = JSON.parse(fs.readFileSync(CFG, 'utf8')); }
catch (e) { console.log(`【场景】scenes.json 读不了：${e.message}`); process.exit(0); }

const exists = (p) => {
  try { return fs.existsSync(p); } catch { return false; }
};

const identity = Object.entries(cfg.identity || {}).map(([k, v]) => ({ k, ok: exists(v), path: v }));
const missingIdentity = identity.filter(i => !i.ok);

const scenes = (cfg.scenes || []).map(s => {
  // where 可能带会话 id 或一句描述；只对看起来像路径的部分做存在性检查
  const raw = String(s.where || '');
  const looksPath = /^[A-Za-z]:[\\/]|^\//.test(raw);
  return {
    id: s.id, name: s.name,
    whereOk: looksPath ? exists(raw) : true,
    outlet: s.outlet,
    tools: s.tools,
  };
});

const gone = scenes.filter(s => !s.whereOk);
const status = {
  at: new Date().toISOString(),
  subject: cfg.subject,
  scenes: scenes.length,
  missingIdentity: missingIdentity.map(i => i.k),
  goneScenes: gone.map(s => s.id),
  detail: scenes,
};
fs.writeFileSync(OUT, JSON.stringify(status, null, 2) + '\n', 'utf8');

const head = `【场景】${cfg.subject}：${scenes.length} 个场景`;
const idPart = missingIdentity.length ? `身份真源缺 ${missingIdentity.length} 处（${missingIdentity.map(i => i.k).join('、')}）` : '身份真源齐全';
const scenePart = gone.length ? `场景落点缺失：${gone.map(s => s.name).join('、')}` : '场景落点齐全';
console.log(`${head}｜${idPart}｜${scenePart}｜出口：${[...new Set(scenes.map(s => s.outlet))].join(' / ')}`);