#!/usr/bin/env node
// patch-dsh-world-sleep-tools.mjs — 把「她自己去睡 / 她自己醒」这两个动作挂到外部主体（世界插件）上，可重复执行。
//
// 背景（2026-12-28 老大定）：
//   睡觉这个动作原来只存在于桥接侧的斜杠命令（dsh-qq-internal-bridge/lib/commands.js 的 /睡了 /醒了），
//   也就是**只有在 QQ 会话里喊一声才能睡**——能力被绑在了一个聊天通道上。
//   主体已经独立于会话存在，这类「她自己会做的动作」的入口就该落在主体层/世界插件里：
//   世界侧负责**产生**睡眠状态（写 D:/agent-data/her/state.json），桥接侧只负责**读取**后施加行为约束
//   （睡觉期间群聊吵不醒、只有老大私聊能叫起、18 小时兜底防永久失联）。
//   她什么时候睡、睡多久，全由她自己定：想白天睡就白天睡，想晚上睡就晚上睡，这里不做任何作息推断。
//
// 为什么走 patch：dsh-world 是装出来的包，DSH 升级/重装会整份覆盖。写成幂等 patch 脚本，
// 升级后重跑一次即可，不用回忆改过哪几行。
//
// 用法：
//   node scripts/patch-dsh-world-sleep-tools.mjs [--dry-run] [--profile-dir <目录>]

import fs from 'node:fs';
import path from 'node:path';

const MARK = '[sleep-tools-patch]';

const candidates = [];
function addDir(dir) { if (dir && !candidates.includes(dir)) candidates.push(dir); }

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const profileArg = (() => {
  const hit = args.find((a) => a.startsWith('--profile-dir='));
  if (hit) return hit.slice('--profile-dir='.length);
  const i = args.indexOf('--profile-dir');
  return i >= 0 ? args[i + 1] : '';
})();

if (profileArg) addDir(profileArg);
else {
  addDir('D:/agent-data/.dsh/profiles/desktop');
  addDir(`${process.env.USERPROFILE?.replace(/\\/g, '/') ?? ''}/.dsh/profiles/desktop`);
}

const posix = (p) => p.replace(/\\/g, '/');

// 世界插件里的睡眠桥：与桥接侧 life.mjs 读写同一个 state.json，判据也保持一致。
const BRIDGE_SOURCE = `// ${MARK} 她的睡眠状态桥（2026-12-28）。
// 睡觉这个动作归她本人（主体层）：外部主体负责**产生**状态，桥接侧只负责**读取**后施加行为约束。
// 想什么时候睡就什么时候睡，白天睡也行——这里不做任何作息推断，没有睡标记就是醒着。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const HER_DIR = process.env.HER_DIR || 'D:/agent-data/her';
const STATE = join(HER_DIR, 'state.json');
const FRESH_MS = 18 * 60 * 60 * 1000; // 与桥接侧 life.mjs 的兜底一致：18 小时没人动过才算过期

/** 她睡没睡（生活线暂停判据用）。只听她自己的：没有标记就是醒着。 */
export function isSleeping(now = Date.now()) {
    const s = readState();
    const fresh = s && Number(s.ts || 0) && now - Number(s.ts) < FRESH_MS;
    return Boolean(fresh && s.sleeping === true);
}

/** 她自己改睡眠状态：读-改-写，保住别人（桥接侧）写进去的其它字段。 */
export function writeSleeping(on, note = '') {
    const prev = readState() ?? {};
    const next = {
        ...prev,
        ts: Date.now(),
        doing: on ? '睡了' : '刚醒',
        sleeping: Boolean(on),
        sleepSince: on ? Number(prev.sleepSince || Date.now()) : 0,
    };
    const dir = dirname(STATE);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(STATE, \`\${JSON.stringify(next, null, 2)}\\n\`, 'utf8');
    return { on: Boolean(on), note, file: STATE };
}

function readState() {
    try {
        if (!existsSync(STATE)) return null;
        return JSON.parse(readFileSync(STATE, 'utf8'));
    }
    catch {
        return null;
    }
}
`;

// 工具本体：给她看的说明是第一人称，告诉她这是她自己的作息权利。
const TOOLS_SOURCE = `
import { writeSleeping } from './sleepBridge.js';

// ${MARK} 她自己的作息：去睡 / 醒。参数只有一句可选的 note（为什么睡）。
export function sleepTools() {
    return [
        defineTool({
            name: 'go_sleep',
            description: '你要去睡了就调这个。什么时候睡你自己定——想白天睡就白天睡，想晚上睡就晚上睡；睡下以后群里吵不到你，只有老大私聊能把你叫起来，你也可以自己先定个闹钟。note 写一句为什么睡（可以不写）。',
            parameters: { note: { type: 'string' } },
            output: text,
            execute: async ({ note }) => writeSleeping(true, typeof note === 'string' ? note : ''),
        }),
        defineTool({
            name: 'wake_up',
            description: '你醒了就调这个。老大私聊叫你、或者你自己定的闹钟响了，也会自动把你叫醒，不必非调不可。note 写一句醒来的由头（可以不写）。',
            parameters: { note: { type: 'string' } },
            output: text,
            execute: async ({ note }) => writeSleeping(false, typeof note === 'string' ? note : ''),
        }),
    ];
}
`;

function plan() {
  for (const dir of candidates) {
    const pkg = path.join(dir, 'node_modules', 'dsh-world');
    if (!fs.existsSync(path.join(pkg, 'lib', 'life'))) continue;
    runOne(pkg);
  }
}

function runOne(pkg) {
  const lifeDir = path.join(pkg, 'lib', 'life');
  const bridgeFile = path.join(lifeDir, 'sleepBridge.js');
  const toolsFile = path.join(lifeDir, 'tools.js');
  const registryFile = path.join(lifeDir, 'toolRegistry.js');
  const runtimeFile = path.join(lifeDir, 'runtime.js');

  const steps = [];

  // 1) 睡眠桥文件（整文件写入；内容一致就跳过）
  const bridgeNow = safeRead(bridgeFile);
  const bridgeWant = BRIDGE_SOURCE;
  steps.push({
    file: bridgeFile,
    need: bridgeNow !== bridgeWant,
    what: bridgeNow === null ? '新建' : '更新',
    apply: () => fs.writeFileSync(bridgeFile, bridgeWant, 'utf8'),
  });

  // 2) tools.js 末尾追加 sleepTools（靠 MARK 判重）
  const toolsNow = safeRead(toolsFile);
  if (toolsNow === null) { report(pkg, 'tools.js 不存在，跳过'); return; }
  const toolsNeed = !toolsNow.includes(MARK);
  steps.push({
    file: toolsFile,
    need: toolsNeed,
    what: '追加 sleepTools',
    apply: () => fs.writeFileSync(toolsFile, toolsNow.replace(/\s*$/, '\n') + TOOLS_SOURCE, 'utf8'),
  });

  // 3) toolRegistry.js 把两个工具挂进「每个世界会话都持有」的那一组
  const regNow = safeRead(registryFile);
  if (regNow === null) { report(pkg, 'toolRegistry.js 不存在，跳过'); return; }
  const regNeed = !regNow.includes("'go_sleep'") || !regNow.includes("'wake_up'");
  steps.push({
    file: registryFile,
    need: regNeed,
    what: 'ALARM_TOOLS 加 go_sleep / wake_up',
    apply: () => {
      // 插入式而不是整行替换（2026-12-28 审查建议）：保留上游原有的每一项，
      // 只在末尾补齐她自己的两个动作，免得上游以后加工具时被这份补丁覆盖掉。
      const next = regNow.replace(/const ALARM_TOOLS = \[([^\]]*)\];/, (_m, inner) => {
        const names = inner.split(',').map((s) => s.trim()).filter(Boolean);
        for (const name of ["'go_sleep'", "'wake_up'"]) if (!names.includes(name)) names.push(name);
        return `const ALARM_TOOLS = [${names.join(', ')}];`;
      });
      fs.writeFileSync(registryFile, next, 'utf8');
    },
  });

  // 4) runtime.js：导入 sleepTools 并把它塞进她的工具清单
  const rtNow = safeRead(runtimeFile);
  if (rtNow === null) { report(pkg, 'runtime.js 不存在，跳过'); return; }
  const rtNeed = !rtNow.includes('sleepTools');
  steps.push({
    file: runtimeFile,
    need: rtNeed,
    what: 'runtime 导入并挂载 sleepTools',
    apply: () => {
      let next = rtNow.replace(
        /import \{ alarmDescriptions, dayPlanTool, lifeTools \} from "\.\/tools\.js";/,
        'import { alarmDescriptions, dayPlanTool, lifeTools, sleepTools } from "./tools.js";',
      );
      next = next.replace(
        /(\n\s*dayPlanTool\(planDay, fillMessage\(alarmMessages\(\), 'plan_day 说明', templateValues\(\)\)\),)/,
        '$1\n            ...sleepTools(),',
      );
      fs.writeFileSync(runtimeFile, next, 'utf8');
    },
  });

  // 5) runtime.js：睡眠期暂停生活线（只留她自己定的闹钟），醒来立刻恢复
  //    这一步才是「真睡觉」：光有睡眠标记，她的日程 / 每日回顾 / 问候照样按时把她叫起来，等于没睡。
  const rtPauseNeed = !(rtNow ?? '').includes('[sleep-pause-patch]');
  steps.push({
    file: runtimeFile,
    need: rtPauseNeed,
    what: 'runtime 加睡眠闸（睡着不推进日程，只留闹钟，醒来恢复）',
    apply: () => {
      let next = safeRead(runtimeFile) ?? '';
      // 5.1 睡眠桥的导入与模块级状态
      next = next.replace(
        /(import \{ alarmDescriptions, dayPlanTool, lifeTools, sleepTools \} from "\.\/tools\.js";)/,
        '$1\nimport { isSleeping, writeSleeping } from "./sleepBridge.js";',
      );
      next = next.replace(
        /(\n {4}function record\(work\) \{)/,
        '\n    // [sleep-pause-patch] 睡眠期生活线暂停：三个东西配合（见 deliver 的闸、start 的轮询、stop 的清理）\n'
        + '    let sleepWatch;\n'
        + '    let sleepPaused = isSleeping();$1',
      );
      // 5.2 deliver 闸：睡着时日程 / 回顾 / 问候一律不投递；闹钟照旧（那是她自己要求叫醒的）
      next = next.replace(
        /(function deliver\(\) \{\n {8}const job = nextJob\(\);\n)/,
        '$1        // [sleep-pause-patch] 她睡下后不把日程、回顾、问候当闹钟：这些等她醒了再做\n'
        + '        if (job && job.kind !== \'alarm\' && isSleeping())\n'
        + '            return delivery ?? Promise.resolve();\n',
      );
      // 5.3 闹钟投递成功即视为醒了（她自己定的闹钟响，就是要被叫起来）
      next = next.replace(
        /\(job\.kind === 'alarm' \? send\(job\.alarm\) :/,
        "(job.kind === 'alarm' ? send(job.alarm).then(() => { if (isSleeping()) writeSleeping(false, '闹钟响了'); }) :",
      );
      // 5.4 轮询对账：go_sleep / wake_up 改的是 state.json，没有事件通知，只能每分钟比一次
      next = next.replace(
        /(async function start\(options = \{\}\) \{)/,
        '$1\n        // [sleep-pause-patch] 她调 go_sleep / wake_up 改的是 state.json，这边收不到事件通知，靠每分钟对账一次：\n'
        + '        // 睡着 -> 计时器不再重排（生活线静默）；醒来 -> 立刻 reschedule，期间过期的事件会被补上。\n'
        + '        if (sleepWatch === undefined) {\n'
        + '            sleepWatch = setInterval(() => {\n'
        + '                const asleep = isSleeping();\n'
        + '                if (asleep === sleepPaused)\n'
        + '                    return;\n'
        + '                sleepPaused = asleep;\n'
        + '                if (!asleep)\n'
        + '                    reschedule();\n'
        + '            }, 60_000);\n'
        + '            sleepWatch.unref?.();\n'
        + '        }',
      );
      // 5.5 stop 里清掉轮询，别让暂停状态漏出去
      next = next.replace(
        /( {8}timer\.stop\(\);)/,
        '$1\n        // [sleep-pause-patch] 轮询随运行时一起停\n'
        + '        if (sleepWatch !== undefined) {\n'
        + '            clearInterval(sleepWatch);\n'
        + '            sleepWatch = undefined;\n'
        + '        }',
      );
      fs.writeFileSync(runtimeFile, next, 'utf8');
    },
  });

  // 6) 自检：注入后每个改动点必须真的到位，否则回滚本次写入
  const dirty = steps.filter((s) => s.need);
  if (!dirty.length) { report(pkg, '已打过'); return; }
  if (dryRun) {
    report(pkg, `dry-run：将会 ${dirty.map((s) => s.what).join(' + ')}`);
    return;
  }
  const backup = new Map();
  try {
    for (const s of dirty) {
      backup.set(s.file, safeRead(s.file));
      s.apply();
    }
    // 只校验「改写已有文件」的几处；新建文件天然一致
    const after = {
      bridge: safeRead(bridgeFile) ?? '',
      tools: safeRead(toolsFile) ?? '',
      reg: safeRead(registryFile) ?? '',
      rt: safeRead(runtimeFile) ?? '',
    };
    const bad = [];
    if (!after.bridge.includes('export function writeSleeping')) bad.push('sleepBridge.js');
    if (!after.bridge.includes('export function isSleeping')) bad.push('sleepBridge.js(isSleeping)');
    if (!after.tools.includes('export function sleepTools')) bad.push('tools.js');
    if (!after.reg.includes("'go_sleep'")) bad.push('toolRegistry.js');
    if (!after.rt.includes('...sleepTools()')) bad.push('runtime.js');
    if (!after.rt.includes('sleepTools }')) bad.push('runtime.js(import)');
    // 睡眠闸的五个落点：缺任何一个，「真睡觉」就退化成「只贴了个标签」
    if (!after.rt.includes('isSleeping, writeSleeping')) bad.push('runtime.js(睡眠桥导入)');
    if (!after.rt.includes("job.kind !== 'alarm' && isSleeping()")) bad.push('runtime.js(deliver 闸)');
    if (!after.rt.includes("writeSleeping(false, '闹钟响了')")) bad.push('runtime.js(闹钟即醒)');
    if (!after.rt.includes('sleepWatch = setInterval')) bad.push('runtime.js(唤醒轮询)');
    if (!after.rt.includes('clearInterval(sleepWatch)')) bad.push('runtime.js(停止清轮询)');
    if (bad.length) throw new Error(`注入自检失败：${bad.join(', ')}`);
    report(pkg, `已注入 ${dirty.map((s) => s.what).join(' + ')}`);
  }
  catch (error) {
    for (const [file, content] of backup) {
      if (content !== null) fs.writeFileSync(file, content, 'utf8');
      // 新建的文件回滚就是删掉它（2026-12-28 审查建议）：否则留下一个半成品 sleepBridge.js 挂在那儿，
      // 下次跑补丁会以为「已打过」，工具却 import 不到写盘点。
      else if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    report(pkg, `失败并已回滚：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

function safeRead(file) {
  try { return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null; }
  catch { return null; }
}

function report(pkg, msg) {
  console.log(`[sleep-tools] ${posix(pkg)} → ${msg}`);
}

plan();
if (!process.exitCode) console.log('[sleep-tools] done');
