// B1 离线验收：不连 DSH、不碰线上，只验「这批工具搬过来定义还全不全、跟旧的一不一样」。
// 跑法：node scripts/test-her-qq-read.mjs
//
// 两段，顺序重要：
//   ① 仓库内结构（永远要跑，只读仓库文件）——新模块导出在、主文件只调用未内联；
//   ② 插件对照（需要本机插件 + 工具池快照，缺就打 SKIP 退出 0）——干净检出/CI 上没有，缺环境不是产品缺陷。
// ① 不能放在 ② 的 SKIP 出口之后：那样在没装插件的机器上永不执行，主文件被重新粘回去也是绿的。
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolvePlugin } from './lib/her-qq-read-target.mjs';

const ROOT = new URL('..', import.meta.url);          // 仓库根，跨平台
// 落点口径不在这里另抄一份：插件目录 2026-12-27 改名 her-qq-tools 时，正是「同一个默认路径散在
// 四个文件里」才需要一处一处改（改漏一处就 SKIP，看着绿其实没验）。统一走 lib 的 resolvePlugin。
const pluginPath = resolvePlugin(ROOT);
const POOL = new URL('scripts/fixtures/tools-all-snowluma.json', ROOT);   // 冻结快照，不用运行态
const POOL_LIVE = new URL('state/_tools_all.json', ROOT);

const hardFail = [];

// ── ① 仓库内结构检查（与插件无关）──────────────────────────────────────────
{
    const v2 = await import(new URL('src/mcp/mcp-snowluma-tools-v2.mjs', ROOT).href);
    if (typeof v2.registerV2Tools !== 'function') {
        hardFail.push('mcp-snowluma-tools-v2.mjs 没有导出 registerV2Tools');
    }
    const mainSrc = readFileSync(new URL('src/mcp/mcp-snowluma-safe.js', ROOT), 'utf8');
    const INLINE_RE = /server\.tool\(\s*['"]qq_(get_prompt|self_edit|desire_request|constitution|mark_read|set_wake_config|wake_now|send_burst|send_message|send_poke|wait_for_messages)['"]/g;
    const inlineHits = (mainSrc.match(INLINE_RE) || []).length;
    if (inlineHits) hardFail.push(`主文件又内联了 ${inlineHits} 个 v2 工具定义（应该只在 mcp-snowluma-tools-v2.mjs 里）`);
    if (!/registerV2Tools\(server\)/.test(mainSrc)) hardFail.push('主文件没有调用 registerV2Tools(server)');
}
if (hardFail.length) {
    console.error(`FAIL 仓库内结构 ${hardFail.length} 条：`);
    for (const f of hardFail) console.error(' - ' + f);
    process.exit(1);
}
console.log('PASS 仓库内结构：registerV2Tools 导出在、主文件只调用未内联');

// ── ② 插件对照（需要本机环境）──────────────────────────────────────────────
const pluginHref = pluginPath ? pathToFileURL(pluginPath).href : null;
if (!pluginHref) {
    console.log('SKIP 找不到 her-qq-tools 插件；本机装好后设 HER_QQ_READ_PLUGIN 再跑');
    process.exit(0);
}
if (!existsSync(POOL)) {
    console.log('SKIP 没有 scripts/fixtures/tools-all-snowluma.json 对照夹具（仓库里应该有，缺了说明检出不全）');
    process.exit(0);
}

const mod = await import(pluginHref);
const registered = [];
const ctx = { tools: { register: (t) => { registered.push(t); return () => {}; } } };

await mod.apply(ctx, {});

const fail = [];
const rows = [];

if (!registered.length) fail.push('一个工具都没注册上');

let oldPool = [];
try { oldPool = JSON.parse(readFileSync(POOL, 'utf8')); } catch { /* 快照坏了当空池，下面会逐条报「旧池里没有」 */ }
if (!Array.isArray(oldPool)) oldPool = oldPool.tools || [];
const oldByName = new Map();
for (const t of oldPool) {
    const bare = String(t.name || '').replace(/^mcp__[a-z-]+__/, '');
    if (bare) oldByName.set(bare, t);
}

// 快照里查不到、但确实该收的 4 个（2026-12-26 第三轮）：它们一直被主文件的 TOOL_CONFIG_FLAGS
// 挡在「线上 50」之外，所以 state/_tools_all.json 快照里没有——拿快照当唯一真源就永远收不到，
// 只能靠 qq_tool_call 门面调。列在这里是**显式豁免**，不是静默跳过：下面另加断言，
// 一旦快照里出现了它们，说明豁免过期，要回来删掉这一行。
const NOT_IN_SNAPSHOT = new Set([
    'qq_set_avatar', 'qq_save_meme', 'qq_get_self_image', 'qq_get_message_video_frames',
]);

for (const t of registered) {
    const old = oldByName.get(t.name);
    const oldDesc = old?.description || '';
    // 旧池非空却找不到同名工具 = 名字对不上，属于真问题，不再静默跳过。
    if (oldPool.length && !old && !NOT_IN_SNAPSHOT.has(t.name)) fail.push(`${t.name} 在旧工具池里找不到同名工具（名字对不上）`);
    if (old && NOT_IN_SNAPSHOT.has(t.name)) fail.push(`${t.name} 已在快照里出现，豁免过期，把这行从 NOT_IN_SNAPSHOT 删掉`);
    const oldParams = old?.parameters?.properties ? Object.keys(old.parameters.properties) : null;
    const newParams = Object.keys(t.parameters || {});
    const ratio = oldDesc ? t.description.length / oldDesc.length : null;
    if (!t.description || !t.description.trim()) fail.push(`${t.name} 描述为空`);
    if (ratio !== null && ratio > 1.1) fail.push(`${t.name} 描述涨到 ${(ratio * 100).toFixed(0)}%（>110%）`);
    if (oldParams && oldParams.length) {
        const lost = oldParams.filter((p) => !newParams.includes(p));
        if (lost.length) fail.push(`${t.name} 少了参数 ${lost.join(',')}`);
    }
    rows.push({
        工具: t.name,
        参数: newParams.length ? newParams.join(',') : '(无)',
        描述字: t.description.length,
        旧描述字: oldDesc.length || '(无快照)',
        比: ratio === null ? '-' : `${(ratio * 100).toFixed(0)}%`,
    });
}

console.table(rows);

// 那 4 个必须真搬进来了，否则 MCP 侧两个门面退不掉（退掉 = 丢能力）
const gotNames = new Set(registered.map((t) => t.name));
for (const n of NOT_IN_SNAPSHOT) {
    if (!gotNames.has(n)) fail.push(`${n} 没注册上（门面退掉就丢这个能力）`);
}

if (fail.length) {
    console.error(`FAIL ${fail.length} 条：`);
    for (const f of fail) console.error(' - ' + f);
    process.exit(1);
}
console.log(`PASS ${registered.length}/${registered.length} 个工具：定义非空、参数未丢、描述膨胀检查通过`);

// 顺带报一下运行态还剩多少（不是判据，只是让「MCP 侧归零」有据可查）：
// 运行态快照没有程序在更新，退光之后它可能还是旧的，所以只打印不断言。
try {
    const live = JSON.parse(readFileSync(POOL_LIVE, 'utf8'));
    const liveArr = Array.isArray(live) ? live : (live.tools || []);
    const n = liveArr.filter((t) => String(t.name || '').startsWith('mcp__snowluma__')).length;
    console.log(`FYI 运行态 state/_tools_all.json 里 mcp__snowluma__ 有 ${n} 个（快照不是判据，退光后这里会变旧）`);
} catch { /* 没有运行态快照就不报 */ }

// 说明（别再来一次同样的误判）：本文件所在的 src/mcp/ 上溯两级 `../../` 就是仓库根，
// 所以 mcp-snowluma-tools-media.mjs 里的 `import('../../scripts/…')` 落在仓库根 scripts/，
// 不是仓库的上一级。实测：qq_image_scan 4.2s 返回 994×554 网格、qq_image_crop 0.5s 生成 crop png。