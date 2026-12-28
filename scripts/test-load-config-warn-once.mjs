// test-load-config-warn-once — 「顶层键没进运行时」只提醒一次（2026-12-23）。
// 现场：这条告警每调一次 loadConfig 就打一遍，6 小时 78 行（约每 20 秒），
// 既刷满 bridge.log，又让 restart-dsh-when-idle 永远判不出空闲窗口。
// 本测试不读真配置、不碰真盘：ROOT 与 readJsonSafe 全部注入假值，干净检出也能跑。
// 跑法：node scripts/test-load-config-warn-once.mjs
import { makeLoadConfig } from '../src/bridge-load-config.js';

let pass = 0;
const fails = [];
const check = (label, cond, extra = '') => {
    if (cond) { pass += 1; return; }
    fails.push(`${label}${extra ? ` —— ${extra}` : ''}`);
};

const logs = [];
const fakeFile = {
    ownerQQ: '10000',
    // 两个故意不写进白名单的顶层键：告警要能点名它们
    someUnwiredKey: { a: 1 },
    anotherUnwiredKey: true,
};
// 2026-12-24：用于模拟「进程跑起来之后，又有人往 config.json 里加了个没接线的键」
let lateExtra = {};
const load = makeLoadConfig({
    ROOT: 'fake-root',
    selfHealConfig: (file) => file,
    readJsonSafe: () => ({ ...fakeFile, ...lateExtra }),
    normalizeOwnerQQ: (v) => v,
    normalizeIdList: (v) => v,
    discoverDshLaunchToken: () => '',
    normalizeReasoningEffort: (v) => v,
    REASONING_EFFORT_DEFAULT: 'high',
    log: (m) => logs.push(String(m)),
    ROLE_INJECT_MAX_CHARS_DEFAULT: 2000,
    applyRoleInjectLimit: () => {},
});

const warnLines = () => logs.filter((l) => l.includes('没进运行时'));

try {
    // [1] 首次加载：真有没进运行时的键，就要打一条
    load();
    check('[1] 首次加载打出 1 条告警', warnLines().length === 1, `实际 ${warnLines().length}`);

    // [2] 再调两次（热重载 / 逐条消息都会走这里）：不再重复打
    load();
    load();
    check('[2] 后续加载不重复打', warnLines().length === 1, `实际 ${warnLines().length}`);

    // [3] 告警内容仍然可读：点了名，也说了后果
    const line = warnLines()[0] ?? '';
    check('[3] 告警点名了具体键', line.includes('someUnwiredKey'), line.slice(0, 80));
    check('[3] 告警说了「改了也不会生效」', line.includes('改了也不会生效'), line.slice(0, 80));

    // [4] 每次加载都照常返回可用配置（不许为了去重把加载搞坏）
    const cfg = load();
    check('[4] 加载结果仍是对象', cfg && typeof cfg === 'object' && !Array.isArray(cfg), String(cfg));
    check('[4] 注入的 ownerQQ 透传进配置', cfg.ownerQQ === '10000', String(cfg.ownerQQ));

    // [5] 2026-12-24：进程跑起来之后又加了新的没接线键 —— 必须再报一次，而且只点名新键。
    // 这是原实现（布尔「报过就永久闭嘴」）漏掉的场景：第一次报完，后来加的键永远看不见。
    lateExtra = { thirdUnwiredKey: 7 };
    load();
    const lines5 = warnLines();
    check('[5] 新出现未接线键 → 再报一条', lines5.length === 2, `实际 ${lines5.length}`);
    check('[5] 第二条只点名新键，不重复老键', /thirdUnwiredKey/.test(lines5[1] || '') && !/someUnwiredKey/.test(lines5[1] || ''), String(lines5[1] || ''));
    load();
    check('[5] 新键也只报一次', warnLines().length === 2, `实际 ${warnLines().length}`);
}
catch (error) {
    fails.push(`抛异常：${error?.message ?? error}`);
}

if (fails.length) {
    console.error(`[test] ${pass} 过 / ${fails.length} 挂`);
    for (const f of fails) console.error(`  ✗ ${f}`);
    process.exit(1);
}
console.log(`[test] ${pass} 过 / 0 挂`);
