#!/usr/bin/env node
// 判据：dumate 防峰频率按「单账号」口径设，不按账号数放大（2026-12-06 修正）
//
// 修正依据（线上证据，非推测）：
//   上游 429 是 per-account（10rpm/号撞墙）。插件侧 pluginProxySessions 是 per-provider
//   单会话，且【会话绑号】（sessionUsage 实测：session-a421->a2、session-221834->a3），
//   不是请求级轮转。故把厂级闸按账号数放大（6->15），只会让单会话一轮 agent 的十几个
//   请求全压在同一个号上 -> 打爆单号。13:19 改成 15 生效后，13:25:38 实测撞
//   user_rate_limit_exceeded（用户级限流），放大口径被证伪，回退到单号安全值 6。
//   结论：防峰频率本来就是按账号设的；厂级闸应等于单号安全值，不按账号数放大。
//
// gateway 段显式登记同口径，消除「config 无 dsh.gateway -> gatewayAcquire 走默认并发4/不限频」的遗留。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.env.QQ_BRIDGE_ROOT || 'D:/qq-bridge';
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass += 1; console.log('  \u2713 ' + name); }
  else { fail += 1; console.log('  \u2717 ' + name + (extra ? ' \u2014\u2014 ' + extra : '')); }
}

const dsh = cfg.dsh || {};
const provRpm = dsh.providerRpm || {};
const gw = dsh.gateway;

console.log('=== A. 厂级频率闸按单号设，不按账号数放大（13:25 撞 429 后修正）===');
check('providerRpm.dumate = 6（单号安全值 官方10rpm×0.6，不按3号放大到15）',
  Number(provRpm.dumate) === 6, `实得 ${provRpm.dumate}`);
check('providerRpm.dumate <= 6（不得超过单号撞墙值10的60%）',
  Number(provRpm.dumate) <= 6, `实得 ${provRpm.dumate}`);
check('providerRpm.dumate > 0（不能关掉防峰闸）',
  Number(provRpm.dumate) > 0, `实得 ${provRpm.dumate}`);

console.log('=== B. gateway 遗留消除（补 dsh.gateway 段，且与 dsh 同口径）===');
check('config 存在 dsh.gateway 段', !!gw && typeof gw === 'object', String(gw));
check('gateway.providerConcurrency.dumate = 1（账号级并发 1，与 dsh 层同口径）',
  Number(gw?.providerConcurrency?.dumate) === 1, `实得 ${gw?.providerConcurrency?.dumate}`);
check('gateway.providerRpm.dumate = 6（与 dsh.providerRpm.dumate 一致）',
  Number(gw?.providerRpm?.dumate) === Number(provRpm.dumate),
  `gateway=${gw?.providerRpm?.dumate} dsh=${provRpm.dumate}`);
check('gateway 层与 dsh 层 dumate rpm 同口径且等于单号值 6',
  Number(gw?.providerRpm?.dumate) === 6 && Number(provRpm.dumate) === 6);

console.log(`\n结果 ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
