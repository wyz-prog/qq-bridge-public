// 动态目录 provider 选档前对账的回归（2026-12-15）
//
// 为什么要这个测试：小浣熊目录多节点各报一套（实测同一分钟两次 RPC 拿到 3 个/4 个两套），
// 链上写死具体名只有随机命中率。对账兜底是「让它仍然可用」的唯一办法，但它插在
// 唤醒热路径上，一旦被误删/挪到 sig 之后（判重会吃掉切换）就静默失效 —— 必须有一条
// 会红的断言钉住「结构还在、顺序还对、异常还吞」。
import fs from 'node:fs';

const src = fs.readFileSync('D:/qq-bridge/src/bridge.js', 'utf8');
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' —— ' + detail : '')); }
};

// ① 覆盖范围：只对「名字由上游滚动下发」的 provider 生效；our-free-model 有 kilo-auto 聚合名，不在此列
check('动态 provider 集合含 raccoon 与 raccoon-vision',
  /const DYNAMIC_CATALOG_PROVIDERS = new Set\(\[[^\]]*'raccoon'[^\]]*'raccoon-vision'[^\]]*\]\)/.test(src));
check('our-free-model 不在动态集合里（它有 kilo-auto 聚合名，不该被逐个替换）',
  !/const DYNAMIC_CATALOG_PROVIDERS = new Set\(\[[^\]]*'our-free-model'/.test(src));

// ② 函数定义与唯一调用点
check('reconcileDynamicTier 已定义', src.includes('async function reconcileDynamicTier(picked, key)'));
const callCount = (src.match(/await reconcileDynamicTier\(/g) || []).length;
check('只有一处调用点（避免双份 RPC）', callCount === 1, '实际 ' + callCount);

// ③ 顺序：必须在 `const sig =` 之前 —— 放在之后的话判重会认为「档没变」，切换被吃掉
const idxCall = src.indexOf('await reconcileDynamicTier(picked, key)');
const idxSig = src.indexOf("const sig = (picked.inherit ? 'inherit'");
check('调用点在 sig 计算之前', idxCall > 0 && idxSig > 0 && idxCall < idxSig, `call=${idxCall} sig=${idxSig}`);

// ④ 核心行为：只在「不在册」时换，且轻量/free 档优先
const fnStart = src.indexOf('async function reconcileDynamicTier');
const fnBody = src.slice(fnStart, fnStart + 4200);
check('优先挑轻量档（官方 tags 带 fast）', /m\.tags\.includes\('fast'\)/.test(fnBody) || /const fast = withTags\.find/.test(fnBody));
check('替换会记一条节流日志（可观测）', /logThrottled\(`dyn-tier:/.test(fnBody));

// ④b 可达性判据必须是 DSH（执行通道），官方只当语义参照（2026-12-15 纠错）
check('先读 DSH 目录当可达性判据', fnBody.indexOf('dynamicCatalogGroups') > 0 && fnBody.indexOf('dynamicCatalogGroups') < fnBody.indexOf('raccoonOfficialModels'));
check('DSH 认就直接用（零行为变化）', /if \(dshIds\.includes\(String\(picked\.model\)\)\) return picked;/.test(fnBody));
check('DSH 目录空就原样走（不瞎换）', /if \(!dshIds\.length\) return picked;/.test(fnBody));
check('换档用 DSH ∩ 官方 交集', /dshIds\.filter\(\(n\) => officialSet\.has\(n\)\)/.test(fnBody));
check('交集为空时退化为 DSH 全量', /const usable = pool\.length \? pool : dshIds\.slice\(\)/.test(fnBody));
check('官方拉不到不影响换档', /catch \{ \/\* 官方拿不到不影响换档/.test(fnBody));
check('DSH 目录超时按原样走（不阻断）', /DSH 目录取不到，本轮不对账/.test(fnBody));
check('官方清单缓存 300s', /raccoonOfficialCache\.models && Date\.now\(\) - raccoonOfficialCache\.at < 300_000/.test(src));
check('只取 visible=true 的官方模型', /m\?\.visible === false\) continue/.test(src));
check('凭据从 refs 里取（真实结构），且不打印 token', /doc\.refs : doc/.test(src) && /RACCOON_ACCOUNT_/.test(src) && !/log.*access_token/.test(src));

// ⑤ 失败不阻断：调用点必须 try/catch，且 catch 里不 throw
const callBlock = src.slice(idxCall - 260, idxCall + 320);
check('调用点包了 try/catch', /try \{ picked = await reconcileDynamicTier/.test(callBlock) && /catch \(error\)/.test(callBlock));
check('catch 里只记日志不抛出', /catch \(error\) \{ logThrottled\(/.test(callBlock));

// ⑥ 缓存：热路径不能每轮都打 RPC
check('目录结果带 120s 缓存', /Date\.now\(\) - dynamicTierCatalog\.at < 120_000/.test(src));
check('拉目录带 3s 超时', /withTimeout\(fetchModelCatalog\(\), 3000/.test(src));

// ⑦ 复用现成的 catalog RPC（不能另起一个门面方法，0.1.1-rc.2 上不存在）
check('走 fetchModelCatalog 而不是 api.sessions.modelCatalog', /withTimeout\(fetchModelCatalog\(\)/.test(src));

console.log(`\n对账回归：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
