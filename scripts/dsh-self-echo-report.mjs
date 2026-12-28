// 自我回声体检（2026-12-13）
// 只读：算一次"她进 QQ 时被注入的那段自己"，报告覆盖率与截断量，写 state/self/identity-echo-status.json。
// 用途：观察"家里那份我"与"QQ 里那份我"的漂移，不改任何文件、不发消息。
//
// 对照 dsh-world 0.8.9：它的 renderSelf 有明确上限并告知被截字数；这里把同一口径做成可观测指标。

import fs from 'node:fs';
import path from 'node:path';
import { buildIdentityEchoDetailed, parseSections } from '../src/identity/identity-echo.js';

const ROOT = 'D:/qq-bridge';
const SELF_HOME = '/home/user/.dsh/worlds/default/room/我是谁.md';
const SELF_QQ = 'D:/qq-bridge/state/self/self.md';
const OUT = path.join(ROOT, 'state', 'self', 'identity-echo-status.json');

function sectionsOf(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return { ok: true, bytes: Buffer.byteLength(text), names: [...parseSections(text).keys()] };
  } catch {
    return { ok: false, bytes: 0, names: [] };
  }
}

const echo = buildIdentityEchoDetailed({});
const home = sectionsOf(SELF_HOME);
const qq = sectionsOf(SELF_QQ);
const used = (echo.meta.sections || []).map(s => s.name);

const status = {
  at: new Date().toISOString(),
  chars: echo.text.length,
  rest: echo.meta.rest || 0,
  projected: used,
  home: { bytes: home.bytes, sections: home.names },
  qqSelf: { bytes: qq.bytes, sections: qq.names },
  notProjected: home.names.filter(n => !used.includes(n)),
  reason: echo.meta.reason || null,
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(status, null, 2) + '\n', 'utf8');

const line = `自我回声 ${status.chars} 字｜投影 ${used.length} 节（${used.join('、') || '无'}）｜未读 ${status.rest} 字｜家里 ${home.names.length} 节 / QQ 自述 ${qq.names.length} 节｜未投影：${status.notProjected.join('、') || '无'}`;
console.log(line);