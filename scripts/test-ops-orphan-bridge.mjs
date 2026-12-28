// 孤儿桥判定的直测：既测纯函数，也测「调用方接线」。
// 现场来源：2026-12-22 19:44 抓到 pid=41140 —— 16:51 起的桥、父进程已退出、
// 不在 bridge.lock 里，ops stop 因此报「已停止」exit 0，而它一直占着 OneBot 端口，
// 把之后每次新桥启动都挡成「端口已被健康实例占用 → 自动退出」。
import fs from 'node:fs';
import { pickOrphanBridges, isPidAlive } from './lib-orphan-bridge.mjs';

let failed = 0;
let passed = 0;
function check(name, cond) {
  if (cond) { passed += 1; console.log(`✓ ${name}`); }
  else { failed++; console.error(`✗ ${name}`); }
}

// 1) 父进程已死 → 判孤儿
check('父进程已退出 → 孤儿',
  JSON.stringify(pickOrphanBridges([{ pid: 41140, ppid: 9999 }], () => false)) === '[41140]');

// 2) 父进程活着（守护正常拉起的实例）→ 不许动
check('父进程还活着 → 不是孤儿',
  pickOrphanBridges([{ pid: 48700, ppid: 49804 }], (p) => p === 49804).length === 0);

// 3) 父 pid 缺失 / 父就是自己 → 也算孤儿（没有父可依的形态）
check('父 pid 缺失或等于自己 → 孤儿',
  JSON.stringify(pickOrphanBridges([{ pid: 7, ppid: 0 }, { pid: 8, ppid: 8 }], () => true)) === '[7,8]');

// 4) 脏输入不炸、不误判（父进程已死，剩下那个合法项要照常判出来）
check('脏输入被跳过',
  JSON.stringify(pickOrphanBridges([null, { pid: 'x', ppid: 1 }, { pid: 9, ppid: 1 }], () => false)) === '[9]');

// 5) 活体检测本身（2026-12-23 抽成 isPidAlive 的原因见下条）
check('isPidAlive：自己在活、999999 已死、非法值当死',
  isPidAlive(process.pid) === true && isPidAlive(999999) === false
  && isPidAlive(0) === false && isPidAlive(-1) === false && isPidAlive('x') === false);

// 5b) 无权访问不等于已死：Windows 上 pid 4 是 System，kill 0 报 EPERM（实测），
//     libuv 还可能报 EACCES。只认 EPERM 的那版会把它判成死的，进而误杀守护拉起的桥。
check('系统进程算活（EPERM/EACCES 都不当死）',
  process.platform === 'win32' ? isPidAlive(4) === true : true);

// 6) 接线断言（2026-12-23 补）：上面 1~5 全过也可能线上仍然杀错人 —— ops.mjs 曾把
//    pidRegistered（查 bridge.lock 登记表）当成 alive 传进来：守护正常拉起、还没来得及登记的桥
//    被判成孤儿直接 SIGKILL，真孤儿的父 pid 恰好登记过又会被漏杀。契约对、接线错，纯函数测不出来，
//    所以这里直接盯调用点（2026-12-23 起调用点随扫描一起住在 lib 里，ops 只负责调 reapOrphanBridges）。
const libSrc = fs.readFileSync(new URL('./lib-orphan-bridge.mjs', import.meta.url), 'utf8');
const opsSrc = fs.readFileSync(new URL('./ops.mjs', import.meta.url), 'utf8');
check('调用点传的是活体检测，不是 bridge.lock 登记表',
  /pickOrphanBridges\(scanBridgeProcs\(\), isPidAlive\)/.test(libSrc)
  && !/pickOrphanBridges\([^)]*pidRegistered/.test(libSrc));
check('ops 用的是 lib 里那份 reap，没在本地另写一套',
  /import\s*\{\s*reapOrphanBridges\s*\}\s*from\s*'\.\/lib-orphan-bridge\.mjs'/.test(opsSrc)
  && /reapOrphanBridges\(\)/.test(opsSrc)
  && !/function reapOrphanBridges/.test(opsSrc));

if (failed) {
  console.error(`\n${failed} 条断言失败`);
  process.exit(1);
}
console.log(`\
${passed} 条断言全部通过`);
