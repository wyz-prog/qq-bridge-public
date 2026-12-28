#!/usr/bin/env node
// world-health.mjs —— her-world 升级后的常驻自检（2026-12-17 与 0.8.11-her.1 同批加）。
// 为什么要它：插件升完级、拆完文件，最容易在"下次重启"时才发现漏了哪个文件；
// 这个脚本把"该在的东西在不在、该关的关没关"变成一句可判的话，挂进守护里就不会躺在仓库冷角落。
// 用法：node world-health.mjs          人类可读一行 + 细节
//       node world-health.mjs --json   给守护/桥接消费
//       node world-health.mjs --watch --interval 21600000   常驻，每 6 小时一轮（给 daemons.json 用）
// 退出码：0 全过；1 有 FAIL（--watch 模式不退出，只写日志）。
import { readFileSync, existsSync, appendFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const PROFILE = '/srv/\agent-data\\.dsh\\profiles\\desktop';
const WORLD = '/srv/\agent-data\\.dsh\\worlds\\default';
const PLUGIN = join(PROFILE, 'local-plugins', 'her-world');
const LIB = join(PLUGIN, 'lib');
const LOG = '/srv/\qq-bridge\\state\\world-health.log';
const EXPECT_VERSION = '0.8.11-her.1';
const EXPECT_HOST = '0.3.0-rc.3';
const MEMORY_FILES = ['shared.js', 'find.js', 'read.js', 'wikiOpen.js', 'image.js', 'note.js', 'registry.js', 'index.js'];

const checks = [];
const add = (name, ok, detail = '') => checks.push({ name, ok, detail });
const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return undefined; } };

// 1. 版本与宿主兼容声明
const pkgRaw = read(join(PLUGIN, 'package.json'));
if (pkgRaw) {
    const pkg = JSON.parse(pkgRaw);
    add('package.version', pkg.version === EXPECT_VERSION, `当前 ${pkg.version}，期望 ${EXPECT_VERSION}`);
    add('engines.dsh 覆盖宿主', String(pkg.engines?.dsh ?? '').includes(EXPECT_HOST), `engines=${pkg.engines?.dsh}`);
} else {
    add('package.json 可读', false, '读不到');
}

// 2. 0.8.11 新能力在位：plan_day 三件套
add('life/dayPlan.js 在位', existsSync(join(LIB, 'life', 'dayPlan.js')));
const tools = read(join(LIB, 'life', 'tools.js')) ?? '';
add('tools.js 注册 plan_day', tools.includes("name: 'plan_day'"));
const runtime = read(join(LIB, 'life', 'runtime.js')) ?? '';
add('runtime.js 挂了 dayPlanTool', runtime.includes('dayPlanTool('));

// 3. 记忆族拆分后的文件齐不齐 + 入口还是再导出
const memDir = join(LIB, 'memory');
const memHave = existsSync(memDir) ? readdirSync(memDir) : [];
add('lib/memory 八件齐', MEMORY_FILES.every(f => memHave.includes(f)), `有 ${memHave.filter(f => f.endsWith('.js')).length} 个 js`);
add('memoryTools.js 只是再导出', (read(join(LIB, 'memoryTools.js')) ?? '').includes('memory/index.js'));

// 4. 本地去重措施没被上游覆盖回去：相册三件只由 her-album 注册
const livePhotoReg = runtime.split('\n').filter(l => l.includes('photoTools(') && !l.trim().startsWith('//'));
add('world 不注册相册工具', livePhotoReg.length === 0, livePhotoReg.length ? '又注册了，会和 her-album 撞名' : '');
add('相册授权名单在位', runtime.includes('photoAuthorized'));

// 5. 挂载点：只挂 her-world，没同时挂上游 dsh-world
const patch = read(join(PROFILE, 'cordis.patch.yml')) ?? '';
add('cordis 挂的是 her-world', patch.includes('local-plugins/her-world/lib/index.js'));
add('没有双挂 dsh-world', !/name:\s*'?dsh-world'?\s*$/m.test(patch));

// 6. 数据面在位
add('archive.sqlite 在位', existsSync(join(WORLD, 'archive.sqlite')));
const photoFile = '/srv/\qq-bridge\\state\\photo-sessions.json';
if (existsSync(photoFile)) {
    try {
        const data = JSON.parse(read(photoFile));
        add('photo-sessions.json 可解析', Array.isArray(data.sessions), `${data?.sessions?.length ?? 0} 个会话`);
    } catch (error) {
        add('photo-sessions.json 可解析', false, String(error?.message ?? error));
    }
} else {
    add('photo-sessions.json 可解析', true, '文件不在（桥接没起时正常）');
}

// 7. 拆出去的兄弟插件在位（拆了就得真的各就各位）
for (const p of ['her-album', 'her-desktop', 'her-browser']) {
    add(`${p} 在位`, existsSync(join(PROFILE, 'node_modules', p, 'lib', 'index.js')));
}

const failed = checks.filter(c => !c.ok);
const summary = { at: new Date().toISOString(), ok: failed.length === 0, passed: checks.length - failed.length, total: checks.length, failed: failed.map(c => ({ name: c.name, detail: c.detail })) };

try { appendFileSync(LOG, JSON.stringify(summary) + '\n'); } catch { /* 日志写不了不影响判定 */ }

if (process.argv.includes('--json')) {
    console.log(JSON.stringify(summary));
} else {
    const head = summary.ok ? 'OK' : 'FAIL';
    console.log(`[world-health] ${head} ${summary.passed}/${summary.total}${failed.length ? '：' + failed.map(c => c.name + (c.detail ? `（${c.detail}）` : '')).join('；') : ''}`);
    if (!summary.ok) for (const c of failed) console.log(`  - ${c.name}${c.detail ? '：' + c.detail : ''}`);
}

// --watch：常驻给 daemons.json 用。每轮起一次自己（--json）拿结果，不退出；
// 结果照样进 world-health.log，桥接/控制台想看就看，人不看也不会烂在仓库里。
if (process.argv.includes('--watch')) {
    const { spawnSync } = await import('node:child_process');
    const argOf = (flag, fallback) => {
        const i = process.argv.indexOf(flag);
        const v = i >= 0 ? Number(process.argv[i + 1]) : NaN;
        return Number.isFinite(v) && v >= 60000 ? v : fallback;
    };
    const every = argOf('--interval', 6 * 3600 * 1000);
    console.log(`[world-health] watch 模式，每 ${Math.round(every / 60000)} 分钟一轮`);
    const once = () => {
        // windowsHide 必带：本文件是 daemon-host 托管的常驻（宿主进程没有控制台），
        // 不隐藏就会每轮闪一个黑窗（2026-12-22 实测可见窗口事件含 node.exe 一闪而过）。
        const out = spawnSync(process.execPath, [process.argv[1], '--json'], { encoding: 'utf8', windowsHide: true });
        const line = (out.stdout ?? '').trim() || `{"ok":false,"failed":[{"name":"spawn"}]}`;
        try { console.log(`[world-health] ${new Date().toISOString()} ${line}`); } catch { /* ignore */ }
    };
    once();
    setInterval(once, every);
} else {
    process.exit(summary.ok ? 0 : 1);
}


