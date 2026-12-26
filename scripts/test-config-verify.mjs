// config-verify 的哨兵自检（2026-11-21）
// 进主回归的理由：校验器自己也会静默失效（白名单写宽了、范围写反了、diff 永远空）。
// 按经验第 8 条，只有证明「能变红」的检查才配挂进门禁。
import fs from 'node:fs';
import { selftest, staticChecks, verify } from './config-verify.mjs';

const results = [];
const check = (name, ok) => results.push({ name, pass: !!ok });

const st = selftest();
check('哨兵自检全过', st.ok);
check('哨兵自检确实跑了断言（≥15）', st.pass >= 15 && st.total >= 15);

// 元断言：拿真实 config.json 跑一次，白名单必须覆盖得住（否则每周都会误报）。
const real = verify();
check('真实 config 无 FAIL', real.ok);
check('真实 config 能解析出 ≥500 个键（确实在读它，不是空转）', Object.keys(real.snapshot || {}).length >= 500);
check('真实基线与当前一致（不一致说明有人改了配置，跑 --accept 确认）',
  real.rows.some((r) => r.level === 'PASS' && r.text.includes('与基线')));
check('真实 config 里密钥已脱敏', !Object.entries(real.snapshot || {})
  .some(([k, v]) => /token|secret|password/i.test(k.split('.').pop() || '') && typeof v === 'string' && v && !v.startsWith('<redacted:')));

// 反例：把一个已知字段改坏，staticChecks 必须报出来（防止断言被写空）。
const cfg = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const broken = JSON.parse(JSON.stringify(cfg));
broken.consolePort = '3100';
const bad = staticChecks(broken);
check('改坏端口能报 FAIL', bad.fails.some((f) => f.includes('consolePort')));
const broken2 = JSON.parse(JSON.stringify(cfg));
broken2.socail = {};
check('多余顶层键能报 FAIL', staticChecks(broken2).fails.some((f) => f.includes('socail')));

const pass = results.filter((r) => r.pass).length;
const fail = results.length - pass;
console.log(`test-config-verify：${pass} PASS / ${fail} FAIL`);
if (fail) for (const r of results.filter((x) => !x.pass)) console.log(`  ❌ ${r.name}`);
process.exitCode = fail === 0 ? 0 : 1;
