// 检索命中率回归：拿她平时会说的白话去试 qq_tool_search，看延迟池里的工具能不能被搜到。
// 跑法：node scripts/test-her-qq-read-search-hits.mjs
//
// 为什么单独立一条：延迟可见的代价就是「搜不到等于没这个能力」。
// 2026-12-26 第一版只按名字/描述做整串子串匹配，41 句白话里 only 7% 进 top3——
// 中文整句「语音消息」在中文描述「语音」里匹配不到。加了手工别名表（只在插件里，零 token）
// 和中文双字切之后到 100%。阈值定 95%，掉下来就是别名表被改坏或工具描述被重写。
import { readFileSync } from 'node:fs';
import { resolvePlugin, resolvePatchYml, allowSkip, importUrl } from './lib/her-qq-read-target.mjs';

const ROOT = new URL('..', import.meta.url);
// 找插件/配置的口径统一在 scripts/lib/her-qq-read-target.mjs 里（HER_QQ_READ_PLUGIN 设了就只认它，
// 不回退默认路径；file:// 形式也认）。缺运行态默认算失败：本机就是她的运行环境，
// 插件找不到等于能力真的没了，不能打一行 SKIP + exit 0 就把红的说成绿的。
const PLUGIN = resolvePlugin(ROOT);
const ALLOW_SKIP = allowSkip();
if (!PLUGIN) {
    if (ALLOW_SKIP) {
        console.log('SKIP 没找到 her-qq-tools 插件（已设 HER_QQ_READ_ALLOW_SKIP=1；设 HER_QQ_READ_PLUGIN 可指定路径）');
        process.exit(0);
    }
    console.log('FAIL 没找到 her-qq-tools 插件：命中率根本没验到（要放过就设 HER_QQ_READ_ALLOW_SKIP=1）');
    process.exit(1);
}

const { collectLegacyTools, scoreTool, SEARCH_HINTS, EXPECTED_TOOLS } = await import(importUrl(PLUGIN));

// 每组：目标工具 + 她会怎么说。说法要像人话，不要照抄工具名与参数名。
const CASES = [
    ['qq_send_voice', ['发语音', '用语音回她', '语音消息']],
    ['qq_study', ['学习', '学点东西', '记个学习笔记']],
    ['qq_study_recall', ['复习一下', '之前学的还记得吗', '回顾学习']],
    ['qq_get_group_members', ['群里有谁', '看看群成员', '群里多少人']],
    ['qq_get_my_qzone', ['看看我的空间', '我空间有人留言吗']],
    ['qq_post_qzone', ['发个说说', '发条空间', '更新空间']],
    ['qq_fetch_meme', ['存个表情', '偷个表情包', '收藏表情']],
    ['qq_image_scan', ['看看这张图', '识别一下图片', '图里是什么']],
    ['qq_image_crop', ['把图裁一下', '裁图', '截取图片一部分']],
    ['qq_library_lookup', ['查一下资料库', '图书馆里有没有', '查知识库']],
    ['qq_guide_read', ['读一下指南', '看看手册']],
    ['qq_guide_search', ['搜一下指南', '手册里查']],
    ['qq_list_channels', ['有哪些频道', '频道列表']],
    ['qq_list_friends', ['好友列表', '我有哪些好友']],
    ['qq_notify_window', ['提醒一下窗口', '弹个提示']],
    ['qq_update_persona', ['改一下人设', '更新我的设定']],
];

const THRESHOLD = 0.95;
const results = [];
let skipped = 0;
const check = (name, ok, detail = '') => {
    results.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
};

// ① 别名表必须盖住所有会被延迟的工具：新增延迟名单却忘了写别名，命中率会静默掉下来
// 插件在、配置没了 = 真异常（不是"环境缺失"），必须红，不能 skip 掉装看不见。
// HER_QQ_READ_PATCH_YML 一旦设了就只认它，不回退默认路径（同 PLUGIN 的理由）。
const deferCfg = resolvePatchYml(ROOT);
if (deferCfg) {
    const yml = readFileSync(deferCfg, 'utf8');
    const block = yml.split('deferred:')[1] || '';
    const deferred = [...block.matchAll(/^\s*-\s*(qq_[a-z_]+)\s*$/gm)].map((m) => m[1]);
    const noHint = deferred.filter((n) => !SEARCH_HINTS[n]);
    check(`延迟名单 ${deferred.length} 个都有别名`, noHint.length === 0, noHint.join(',') || '全有');
    const notInPlugin = deferred.filter((n) => !EXPECTED_TOOLS.includes(n));
    check('延迟名单都在插件名单里', notInPlugin.length === 0, notInPlugin.join(',') || '全在');
} else if (ALLOW_SKIP) {
    skipped += 1;
    console.log('SKIP 没读到运行态 cordis.patch.yml（已设 HER_QQ_READ_ALLOW_SKIP=1），跳过「延迟名单都有别名」两项');
} else {
    check('延迟名单都有别名', false, '没读到运行态 cordis.patch.yml——这道守卫根本没跑，不能算绿');
}

// ② 命中率
const { picked } = await collectLegacyTools({ log: () => {} });
const desc = new Map(picked.map((t) => [t.name, t.description || '']));
const pool = picked.map((t) => t.name);
let total = 0; let inTop3 = 0;
const misses = [];
for (const [target, phrases] of CASES) {
    for (const phrase of phrases) {
        total += 1;
        const ranked = pool
            .map((n) => ({ n, s: scoreTool(n, desc.get(n), phrase, SEARCH_HINTS[n] || '') }))
            .filter((x) => x.s > 0)
            .sort((a, b) => b.s - a.s)
            .slice(0, 3);
        if (ranked.some((r) => r.n === target)) inTop3 += 1;
        else misses.push(`「${phrase}」想找 ${target}，实际 ${ranked.map((r) => r.n).join('/') || '无命中'}`);
    }
}
const rate = total ? inTop3 / total : 0;
check(`白话 top3 命中率 ≥ ${Math.round(THRESHOLD * 100)}%`, rate >= THRESHOLD, `${inTop3}/${total} = ${Math.round(rate * 100)}%`);
if (misses.length) console.log(`  漏掉的 ${misses.length} 句：\n    ${misses.join('\n    ')}`);

const failed = results.filter((r) => !r.ok);
const tally = `${results.length - failed.length}/${results.length}${skipped ? `（另 ${skipped} 项 SKIP 未验）` : ''}`;
console.log(`\n${failed.length ? 'FAIL' : 'PASS'} ${tally}`);
process.exit(failed.length ? 1 : 0);