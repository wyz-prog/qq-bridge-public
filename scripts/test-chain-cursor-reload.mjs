// 配置热重载后的模型链光标校验（2026-11-15）
//
// 为什么必须单独立一个用例：
//   链光标（state/model-chain-state.json 的 keys[k].index）是**持久化**的，含义是
//   「这条链上的第几个档」。链一旦被改（换 provider、删档、重排），同一个下标就指向
//   完全不同的模型了。启动路径有校验（loadModelChainState 里 sig 比对 + 越界回绕），
//   但**热重载路径原来没有**：改完 config.json 后内存光标还是旧下标，而且链上也没有
//   「降级到期自动回链头」的机制 —— MODEL_CHAIN_RESTORE_MS 只用来「跳过最近刚失败过的档」。
//
//   实测现场（2026-11-15 00:45）：私聊链从「hfapi 三档」换成「codearts + router 两档」，
//   热重载后光标还停在旧链第 3 位 → modelChainIndexOf 夹成 Math.min(3, 2-1) = 1
//   → 每条消息都选 router/loomy-glm，**新链首 codearts 一次都没被试过**。
//   她照样出正文、照样发消息，日志里 0 条异常 —— 这种「静默不生效」只能靠回归测试堵。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

const baseCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const { bridgeHarness } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'audit-bridge-harness.mjs')).href);

// 造一条「旧链 4 档」的配置：这正是出事时的形状（私聊链 hfapi 三档 + loomy 兜底）。
const oldCfg = structuredClone(baseCfg);
oldCfg.dsh.privateChain = [
  { provider: 'hfapi', model: 'hy4' },
  { provider: 'hfapi', model: 'deepseek-v4.1-flash' },
  { provider: 'hfapi', model: 'minimax-m3.1-flash' },
  { provider: 'router', model: 'loomy-glm' },
];
oldCfg.dsh.privateExcludeProviders = ['zhipu', 'bailian'];
oldCfg.dsh.modelChain = [{ provider: 'zhipu', model: 'glm-4-flash-250414' }];

const h = await bridgeHarness({ config: oldCfg });
const KEY = 'private:900001';
const names = (k) => h.resolveModelChain(k).map((e) => `${e.provider}/${e.model}`);

console.log('热重载链光标校验：');

// ── 前置：确认初始形状真的是「旧链 4 档」 ─────────────────────────────
const oldChain = names(KEY);
check('初始私聊链是 4 档（hfapi ×3 + loomy）', oldChain.length === 4, oldChain.join(' > '));

// 模拟「旧链上已经降级到第 3 位（minimax）」的持久化光标
h.modelChainCursor.set(KEY, 3);
h.modelChainDemotedAt.set(KEY, Date.now() - 5 * 60_000);
check('光标已置为旧链第 3 位', h.modelChainCursor.get(KEY) === 3);

// ── 改链：换成「codearts + router」两档，然后走真实的热重载路径 ─────────
const newCfg = structuredClone(oldCfg);
newCfg.dsh.privateChain = [
  { provider: 'codearts', model: 'openpangu-2.0-pro' },
  { provider: 'router', model: 'loomy-glm' },
];
newCfg.dsh.privateExcludeProviders = ['zhipu', 'bailian', 'hfapi'];
fs.writeFileSync(path.join(h.temp, 'config.json'), JSON.stringify(newCfg, null, 2), 'utf8');
h.reloadConfigIntoMemory();

const newChain = names(KEY);
check('热重载后链已变成 2 档', newChain.length === 2, newChain.join(' > '));
check('链首是 codearts/openpangu-2.0-pro', newChain[0] === 'codearts/openpangu-2.0-pro', newChain[0]);

// ★ 核心断言：光标必须回到链头，否则选档还是落在 loomy-glm 上
const idx = h.chainIndexForContext(KEY);
check('光标已回链头（选档 index=0）', idx === 0, `实际 index=${idx}`);
check('实际选出的档就是 codearts', newChain[idx] === 'codearts/openpangu-2.0-pro', newChain[idx]);
check('旧光标已从内存清掉', !h.modelChainCursor.has(KEY) || h.modelChainCursor.get(KEY) === 0,
  String(h.modelChainCursor.get(KEY)));
check('旧降级时间戳一并清掉', !h.modelChainDemotedAt.has(KEY), String(h.modelChainDemotedAt.get(KEY)));

// 反向看：不校验的话会怎样 —— 夹到 1、落到 loomy，等于新链首白配
{
  const len = newChain.length;
  const clamped = Math.min(3, len - 1);
  check('（对照）不校验时旧下标会被夹到 1、落在 loomy-glm', clamped === 1 && newChain[clamped] === 'router/loomy-glm',
    `clamped=${clamped} -> ${newChain[clamped]}`);
}

// ── 反向断言：无关配置改动**不得**把正常降级档位扔掉 ────────────────────
// 每次改白名单/情绪参数都触发 reload；如果无脑回零，刚学到的「哪档在限流」就白学了。
{
  h.modelChainCursor.set(KEY, 1); // 合法的降级档
  const touch = structuredClone(newCfg);
  touch.socialV2 = { ...(touch.socialV2 || {}), __reloadProbe: Date.now() };
  fs.writeFileSync(path.join(h.temp, 'config.json'), JSON.stringify(touch, null, 2), 'utf8');
  h.reloadConfigIntoMemory();
  check('链没变时热重载保留降级档位', h.modelChainCursor.get(KEY) === 1, String(h.modelChainCursor.get(KEY)));
  check('链没变时选档仍是第 1 位', h.chainIndexForContext(KEY) === 1, String(h.chainIndexForContext(KEY)));
}

// ── 边界：光标本就是 0 时改链，不该产生噪音日志/异常 ────────────────────
{
  h.modelChainCursor.delete(KEY);
  const again = structuredClone(newCfg);
  again.dsh.privateChain = [{ provider: 'router', model: 'loomy-glm' }];
  fs.writeFileSync(path.join(h.temp, 'config.json'), JSON.stringify(again, null, 2), 'utf8');
  let threw = null;
  try { h.reloadConfigIntoMemory(); } catch (e) { threw = e; }
  check('光标不存在时热重载改链不抛错', threw === null, threw?.message);
  check('单档链选档 index=0', h.chainIndexForContext(KEY) === 0, String(h.chainIndexForContext(KEY)));
}

// ── 静态断言：取指纹必须在覆盖 cfg **之前** ────────────────────────────
// 顺序写反是这套修复最容易犯的错：覆盖后再算 sig，新旧永远相等，校验形同不存在。
{
  const src = bridgeSource();
  const fnStart = src.indexOf('function reloadConfigIntoMemory()');
  const fnEnd = src.indexOf('function revalidateChainCursors', fnStart);
  const body = src.slice(fnStart, fnEnd > 0 ? fnEnd : fnStart + 4000);
  const iOldSigs = body.indexOf('const oldChainSigs');
  const iAssign = body.indexOf('Object.assign(cfg, fresh)');
  const iCall = body.indexOf('revalidateChainCursors(oldChainSigs)');
  check('取旧链指纹在覆盖 cfg 之前', iOldSigs > 0 && iAssign > 0 && iOldSigs < iAssign, `oldSigs@${iOldSigs} assign@${iAssign}`);
  check('覆盖 cfg 之后调用校验', iCall > iAssign, `call@${iCall} assign@${iAssign}`);
  check('校验失败只记日志、不阻断热重载',
    /try\s*\{\s*revalidateChainCursors\(oldChainSigs\)/.test(body) && /catch/.test(body.slice(iCall, iCall + 200)));
}

await h.close();
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
