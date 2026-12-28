// 临时：端到端验证「桥接杂活网关真的走魔搭池」。
// 做法：热重载把魔搭档位提到链头 → 打一条真实 1-token 请求 → 读日志确认
//       (a) 命中 ms1；(b) 把 ms1 标成额度耗尽后，下一条自动换到 ms2。
// 无论成败，finally 里按字节还原 config.json 并 reload，池状态复位。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const CFG = path.join(ROOT, 'config.json');
const BAK = path.join(ROOT, 'state', `config.backup-mspool-${Date.now()}.json`);
const LOG = path.join(ROOT, 'state', 'bridge.log');
const BASE = 'http://127.0.0.1:3100';

const consoleToken = fs.readFileSync(path.join(ROOT, 'state', 'console-token'), 'utf8').trim();
const hkKey = (fs.readFileSync(path.join(process.env.USERPROFILE || process.env.HOME, '.dsh', '.credentials.yaml'), 'utf8')
  .match(/^\s*HOUSEKEEPING_API_KEY:\s*(.+)$/m) || [])[1];

const { report, pickKeys } = await import('../src/ms-pool.js');

// 写接口必须带 application/json（CSRF 防护，见 bridge.js 11313），否则一律 415
const api = (p, init = {}) => fetch(
  `${BASE}${p}${p.includes('?') ? '&' : '?'}token=${encodeURIComponent(consoleToken)}`,
  { ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) } },
);
const logTail = (n = 400) => fs.readFileSync(LOG, 'utf8').split('\n').slice(-n).join('\n');

async function hk() {
  if (!hkKey) throw new Error('HOUSEKEEPING_API_KEY 未读到');
  const t0 = Date.now();
  const r = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${hkKey.trim()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: '1' }], max_tokens: 4, stream: false }),
  });
  const txt = await r.text();
  return { status: r.status, ms: Date.now() - t0, txt };
}

// ── 0. 忙就先不打扰（有回合在跑时改链会影响到真实对话）
const st = await (await api('/api/status')).json().catch(() => ({}));
const busy = Array.isArray(st.busyTurns) ? st.busyTurns.length : Object.keys(st.busyTurns || {}).length;
if (busy > 0) {
  console.log(`✗ 有 ${busy} 个回合在跑，放弃本次端到端验证（不打断真实对话）`);
  process.exit(0);
}

fs.copyFileSync(CFG, BAK);
let restored = false;
const restore = async () => {
  if (restored) return;
  restored = true;
  fs.copyFileSync(BAK, CFG);
  await api('/api/config/reload', { method: 'POST' }).catch(() => {});
  report('ms1', 'ok'); report('ms2', 'ok'); report('ms3', 'ok');
  console.log('✓ config.json 已按字节还原并 reload；池状态已复位');
};

try {
  // 注意：housekeepingChain 的元素是 {provider, model} 对象，不是 "provider/model" 字符串
  const cfg = JSON.parse(fs.readFileSync(CFG, 'utf8'));
  const orig = cfg.dsh.housekeepingChain;
  const head = [{ provider: 'modelscope', model: 'ZhipuAI/GLM-5.2' }, ...orig.filter((e) => e?.provider !== 'modelscope')];
  cfg.dsh.housekeepingChain = head;
  fs.writeFileSync(CFG, JSON.stringify(cfg, null, 2), 'utf8');
  const rl = await api('/api/config/reload', { method: 'POST' });
  console.log(`链头已切到魔搭（reload ${rl.status}），链长 ${head.length}`);

  // ── 2. 正常路径：应该走池里排第一的号
  const before = (await pickKeys()).map((c) => c.key).join('>');
  const r1 = await hk();
  const tail1 = logTail();
  const okLine = (tail1.match(/\[housekeeping\] 杂活走 modelscope\/[^\n]*/g) || []).pop() || '';
  console.log(`\n[A] 池序 ${before}`);
  console.log(`[A] 请求 ${r1.status} ${r1.ms}ms`);
  console.log(`[A] 日志：${okLine || '(未捕获)'}`);

  // ── 3. 换号路径：把当前第一号标成当日额度耗尽，再打一条
  const firstKey = (await pickKeys())[0].key;
  report(firstKey, 'quota', 'e2e: 人为标记额度耗尽');
  const after = (await pickKeys()).map((c) => `${c.key}${c.cooling ? '(冷却)' : ''}`).join('>');
  const r2 = await hk();
  const tail2 = logTail();
  const swapLine = (tail2.match(/\[housekeeping\] modelscope\/[^\n]*不可用[^\n]*/g) || []).pop() || '';
  const ok2 = (tail2.match(/\[housekeeping\] 杂活走 modelscope\/[^\n]*/g) || []).slice(-1)[0] || '';
  console.log(`\n[B] 把 ${firstKey} 标成额度耗尽 → 池序 ${after}`);
  console.log(`[B] 请求 ${r2.status} ${r2.ms}ms`);
  console.log(`[B] 换号日志：${swapLine || '(未捕获)'}`);
  console.log(`[B] 成功日志：${ok2 || '(未捕获/被节流)'}`);

  const passA = r1.status === 200 && /杂活走 modelscope\//.test(okLine);
  const passB = r2.status === 200 && /不可用/.test(swapLine) && swapLine.includes(firstKey);
  console.log(`\n结论：A=${passA ? 'PASS' : 'FAIL'}（池里第一个号真的接住了请求） B=${passB ? 'PASS' : 'FAIL'}（额度耗尽自动换号）`);
} finally {
  await restore();
}
