// 判据：重启链路的热文件清单必须包含 cordis.patch.yml
// （DSH 启动读的插件配置，改了必须重启；漏掉=「改了没重启=没生效」静默失败）。
// 2026-12-18：热文件清单从 restart-dsh-when-idle.mjs 按域切到 dsh-hot-files.mjs（该文件过体量线），
// 文本锚点跟着实现走；同时把断言从「文件里任意位置出现 cordis.patch.yml」收紧成「hotFiles() 真的调 collectCordisPatch()」。
import fs from 'fs';
const P = new URL('./dsh-hot-files.mjs', import.meta.url);
const text = fs.readFileSync(P, 'utf8');
let pass = 0, fail = 0;
const check = (n, ok, d = '') => { ok ? (pass++, console.log('  PASS ' + n)) : (fail++, console.log('  FAIL ' + n + (d ? ' | ' + d : ''))); };

check('hotFiles() 内显式纳入 cordis.patch.yml（真的调 collectCordisPatch）',
  /function hotFiles\(\)[\s\S]*?collectCordisPatch\(\)/.test(text)
  && /function collectCordisPatch\(\)[\s\S]*?cordis\.patch\.yml/.test(text));
check('cordis.patch.yml 走 User 级 .dsh/profiles 路径',
  /'\.dsh'[\s\S]{0,120}cordis\.patch\.yml/.test(text));
check('纳入判据用的是 statSync mtime（晚于进程启动才重启）',
  /cordis\.patch\.yml[\s\S]{0,400}mtimeMs/.test(text));

console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);