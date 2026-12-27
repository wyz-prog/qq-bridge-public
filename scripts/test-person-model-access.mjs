#!/usr/bin/env node
// test-person-model-access.mjs — 家人级画像的鉴权（2026-12-01 老大同意放给私聊的她）
//
// 守的是什么：**权限跟着会话身份走，不跟着 token 走**。
// 群里那几轮 prompt 里没有 window 的值，所以她在群里调 person_model_owner 必须失败；
// 只有在 private:<ownerQQ> 这个窗口调的才放行。这条破了，等于把老大的作息档案摊到群里。
//
// 隔离：用 PERSON_MODEL_DIR 指到临时目录，拷一份真画像进去跑——不污染线上 access.jsonl。

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BRIDGE = 'D:/qq-bridge';
const OWNER = String(JSON.parse(fs.readFileSync(path.join(BRIDGE, 'config.json'), 'utf8').replace(/^\uFEFF/, '')).ownerQQ || '');
const REAL_DIR = path.join(BRIDGE, 'state/person-model');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-access-'));

let pass = 0;
const fail = [];
const ok = (cond, name) => { if (cond) pass++; else fail.push(name); };

// 造一份最小画像（节律 + 一条够格的稳定印象），不依赖线上数据
fs.writeFileSync(path.join(TMP_DIR, `${OWNER}.json`), JSON.stringify({
  qq: OWNER,
  circle: 'family',
  rhythm: { sampleDays: 30, nightRate: 0.6, peakWindows: ['00-01时'], trend: '稳定', empty: false },
  stable: [{ key: '称呼', text: '叫他「老大」', evidence: 3, confidence: 0.6 }],
  recent: [],
}, null, 1));

const call = (args) => new Promise((resolve, reject) => {
  const p = spawn(process.execPath, [path.join(BRIDGE, 'src/mcp/mcp-memory.js')], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...process.env, PERSON_MODEL_DIR: TMP_DIR },
  });
  let buf = '';
  const timer = setTimeout(() => { p.kill(); reject(new Error('超时')); }, 12000);
  p.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (j.id === 9) {
        clearTimeout(timer); p.kill();
        const r = j.result || {};
        resolve({ isError: Boolean(r.isError), text: (r.content || []).map((x) => x.text).join(' ') });
        return;
      }
    }
  });
  const send = (o) => p.stdin.write(JSON.stringify(o) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  setTimeout(() => {
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'person_model_owner', arguments: args } });
  }, 250);
});

const run = async () => {
  // 1) 老大私聊窗口 → 开，且内容里有画像
  const own = await call({ window: `private:${OWNER}` });
  ok(!own.isError, '私聊窗口应放行');
  ok(/老大|作息|记得/.test(own.text), '放行时应返回画像正文：' + own.text.slice(0, 40));

  // 2) 群窗口 → 拒
  const grp = await call({ window: 'group:<group-id>' });
  ok(grp.isError, '群窗口必须拒');
  ok(/只在老大私聊窗口开/.test(grp.text), '拒绝文案要说明怎么才对：' + grp.text.slice(0, 40));

  // 3) 什么都不传 → 拒（默认闭）
  const none = await call({});
  ok(none.isError, '不传参数必须拒（默认闭）');

  // 4) 伪造别人的私聊 → 拒（只认 ownerQQ 那一个窗口）
  const other = await call({ window: 'private:10001' });
  ok(other.isError, '别人的私聊窗口必须拒');

  // 5) 假钥匙 → 拒
  const fake = await call({ token: 'not-a-real-key' });
  ok(fake.isError, '假钥匙必须拒');

  // 6) 只有成功的读取才记审计；拒绝的不记
  let lines = [];
  try { lines = fs.readFileSync(path.join(TMP_DIR, 'access.jsonl'), 'utf8').split('\n').filter(Boolean); } catch {}
  const recs = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  ok(recs.length === 1, `审计只记成功那一次（实际 ${recs.length} 条）`);
  ok(recs[0] && recs[0].by === 'window', '审计要记从哪个口进来的');
  ok(recs[0] && !('text' in recs[0]) && !('content' in recs[0]), '审计不许抄画像内容');

  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  console.log(`\n家人级画像鉴权：${pass} 通过 / ${fail.length} 失败`);
  if (fail.length) { for (const f of fail) console.log('  ✗ ' + f); process.exit(1); }
};

run().catch((e) => { console.error('测试崩溃：' + e.message); process.exit(1); });
