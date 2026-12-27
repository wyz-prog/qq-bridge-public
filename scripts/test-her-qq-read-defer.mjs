// 轨道 B（工具延迟可见）的自测：纯进程内验证注册数、搜索、激活、执行分发。
// 跑法：node scripts/test-her-qq-read-defer.mjs
// 判据：①不配 deferred 时注册数 = 52（行为零变化）②配了就把那些工具从常驻里摘掉
//      ③qq_tool_search 能按中文描述命中 ④命中即激活、且幂等不重复注册
//      ⑤qq_tool_run 会把参数交给真 handler（唯一一项要连本机 OneBot：判据是"参数到了业务层"，
//        业务层回什么都算到；本机没起桥接/断网时打 SKIP，不按失败记）⑥不在池里的名字给提示不抛错

import { resolvePlugin, allowSkip, importUrl } from './lib/her-qq-read-target.mjs';

const ROOT = new URL('..', import.meta.url);          // 仓库根，跨平台，不写死盘符
// 找插件的口径统一在 scripts/lib/her-qq-read-target.mjs（HER_QQ_READ_PLUGIN 设了就只认它，不回退默认）。
// 缺运行态默认算失败：本机就是她的运行环境，插件找不到等于延迟层根本没验到，
// 不能打一行 SKIP + exit 0 就把红的说成绿的。干净检出/临时机器上要放过，显式设 HER_QQ_READ_ALLOW_SKIP=1。
const PLUGIN = resolvePlugin(ROOT);
if (!PLUGIN) {
    if (allowSkip()) {
        console.log('SKIP 没找到 her-qq-tools 插件（已设 HER_QQ_READ_ALLOW_SKIP=1；设 HER_QQ_READ_PLUGIN 可指定路径）');
        process.exit(0);
    }
    console.log('FAIL 没找到 her-qq-tools 插件：延迟层一项都没验到（要放过就设 HER_QQ_READ_ALLOW_SKIP=1）');
    process.exit(1);
}

const results = [];
let skipped = 0;   // SKIP 项要计数：否则断网时输出仍是 "PASS 16/16"，把没验到的项算成了验过
const check = (name, ok, detail = '') => {
    results.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
};

const fakeCtx = () => {
    const regs = [];
    return {
        regs,
        ctx: {
            tools: {
                register: (tool) => {
                    regs.push(tool);
                    return () => {
                        const i = regs.findIndex((r) => r === tool);
                        if (i >= 0) regs.splice(i, 1);
                    };
                },
            },
        },
    };
};

const mod = await import(importUrl(PLUGIN));
const names = (regs) => regs.map((t) => t.name);
const byName = (regs, n) => regs.find((t) => t.name === n);

// ① 不配 deferred：应当 52 个，一个不多一个不少
{
    const { ctx, regs } = fakeCtx();
    const dispose = mod.apply(ctx, {});
    check('默认注册 52 个', regs.length === 52, `实际 ${regs.length}`);
    check('默认不含检索器', !names(regs).includes('qq_tool_search'), names(regs).filter((n) => n.startsWith('qq_tool_')).join(','));
    check('默认含高频工具', names(regs).includes('qq_send_message') && names(regs).includes('qq_wait_for_messages'));
    dispose();
    check('dispose 后注册清空', regs.length === 0, `残留 ${regs.length}`);
}

// ② 配 6 个延迟：常驻应少 6，另加 2 个检索器
const DEFER = ['qq_study', 'qq_post_qzone', 'qq_send_voice', 'qq_get_group_members', 'qq_recall', 'qq_image_crop'];
let ctxRef = null;
{
    const { ctx, regs } = fakeCtx();
    ctxRef = { ctx, regs };
    mod.apply(ctx, { deferred: DEFER });
    const n = names(regs);
    check('延迟后常驻 = 52-6+2', regs.length === 48, `实际 ${regs.length}`);
    check('被延迟的工具不常驻', DEFER.every((d) => !n.includes(d)), n.filter((x) => DEFER.includes(x)).join(',') || '都不在');
    check('检索器已注册', n.includes('qq_tool_search') && n.includes('qq_tool_run'));
}

// ③④ 搜索命中 + 激活 + 幂等
{
    const { regs } = ctxRef;
    const search = byName(regs, 'qq_tool_search');
    const r1 = await search.execute({ query: '发语音' });
    check('「发语音」命中 qq_send_voice', r1.includes('qq_send_voice'), r1.split('\n')[1]?.slice(0, 40));
    check('命中后已装载', names(regs).includes('qq_send_voice'), `注册数 ${regs.length}`);

    const before = regs.length;
    await search.execute({ query: '发语音' });
    check('重复搜索不重复注册（幂等）', regs.length === before, `${before} -> ${regs.length}`);

    const r2 = await search.execute({ query: '学习' });
    check('「学习」命中 qq_study', r2.includes('qq_study'), r2.split('\n')[1]?.slice(0, 40));

    const r3 = await search.execute({ query: '群成员' });
    check('「群成员」命中 qq_get_group_members', r3.includes('qq_get_group_members'), r3.split('\n')[1]?.slice(0, 40));

    const r4 = await search.execute({ query: 'zzzz不存在的功能' });
    check('搜不到时给可用名单不抛错', r4.includes('没搜到') && r4.includes('qq_'), r4.slice(0, 50));
}

// ⑤ qq_tool_run 当轮执行：判据不是"跑成功"，而是"参数真到了业务层"。
// 插件内部那份工具对象是闭包里的，外面替换 handler 影响不到它；
// 所以故意传非法参数，看回包是不是 OneBot 的业务错误（未授权/token 无效/retcode）——
// 是就说明 run 把参数交给了真 handler，链路成立（与 b5 接线探针同一口径）。
// 判据要分清三种回包，否则结果会随环境漂移：
//   业务层错误（撤回失败/未授权/令牌/retcode）→ 链路通，PASS
//   传输层错误（fetch failed/ECONNREFUSED/中文的请求失败、连接失败）→ 本机没起桥接，SKIP
//   插件层崩溃（TypeError/Cannot read/is not a function）→ 真缺陷，FAIL
{
    const { regs } = ctxRef;
    const run = byName(regs, 'qq_tool_run');
    const out = await run.execute({ name: 'qq_recall', args: {} });
    const business = /撤回失败|未授权|令牌|retcode/.test(out);
    const transport = /fetch failed|ECONNREFUSED|请求失败|连接失败|network/i.test(out);
    const crashed = /Cannot read|is not a function|undefined is not|TypeError/.test(out);
    if (crashed && !transport) {
        // 「崩溃特征」也可能是断网的假象：Node 的传输层报错本身就长成 `TypeError: fetch failed`。
        // 所以只有「崩溃且不含传输层关键字」才判 FAIL，其余交给下面两条。
        check('qq_tool_run 当轮执行（打到业务层）', false, out.slice(0, 70));
    } else if (!business && transport) {
        skipped += 1;
        console.log(`SKIP qq_tool_run 当轮执行（本机 OneBot 没起或断网：${out.slice(0, 50)}）`);
    } else {
        check('qq_tool_run 当轮执行（打到业务层）', business && !crashed, out.slice(0, 70));
    }
    check('run 也会装载该工具', names(regs).includes('qq_recall'));
    const bad = await run.execute({ name: 'qq_not_a_tool', args: {} });
    check('run 不存在的工具给提示不抛错', bad.includes('没有这个工具'), bad.slice(0, 40));
}

const failed = results.filter((r) => !r.ok);
const tally = `${results.length - failed.length}/${results.length}${skipped ? `（另 ${skipped} 项 SKIP 未验）` : ''}`;
console.log(`\n${failed.length ? 'FAIL' : 'PASS'} ${tally}`);
process.exit(failed.length ? 1 : 0);