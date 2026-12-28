// scripts/lib/machine-rules.mjs — 本机标识规则（唯一真源）
//
// 2026-12-24 抽出（审查建议 commit-own.mjs:211-219，耗中/收高）：
// 入库口 commit-own.mjs 的脱敏判据与出口闸 privacy-scan.mjs 的 machineRules 各写一份，
// 口径一漂就出现「这里放行、那边照拦」，而当天的现场正是出口闸在镜像推送那一刻拦下整条推送链。
// 现在两边都 import 本文件：改判据只改这一处，谁也不会落后半步。
import os from 'node:os';

// 两条用户目录规则共用的片段（2026-12-24 审查建议 machine-rules.mjs:37，耗低/收中）：
// 原来两条各自把 `分隔符 + Users + 分隔符` 写了一遍，漂移风险就藏在这种重复里。
// ⚠️ 拼出来的字符串必须与冻结时的字面量**逐字节相同**（存量豁免按模式串登记，差一个字符就
// 把 394 处老命中全变成"新增"）——test-commit-own.mjs 里有一条断言专门钉住这件事。
const SEP = '[\\\\/]+';
const usersDir = (drive) => `${drive}${SEP}Users${SEP}`;


/**
 * 本机标识规则：用户目录路径 + 裸用户名。用户名短于 3 位时不推（太容易误伤数字/短词）。
 * 返回 [{ name, pattern, flags, machineId }]，直接拼进 privacy-scan 的 deny 规则。
 */
export function machineRules() {
  const out = [];
  // 2026-12-24：CI 上不注入「当前环境」的用户名/家目录。
  // 现场：公开仓 qq-bridge-public 第一次跑 CI，privacy-scan 报「新增 111 处」，
  // 类别全是「本机用户名（ru…）」——GitHub Actions 的用户是 runner、家目录 /home/runner，
  // 命中的是 core-runner.mjs / her-life-runner.mjs 这类文件名，不是任何私料。
  // 这条规则的本意是「防本机标识外泄」，而 CI 里那台机器不是谁的机器；
  // 真正与机器无关的私料（QQ 号、盘符路径、密钥）走默认规则，照样被扫。
  // 本机（pre-commit 入库口、commit-own 脱敏）行为一字不变——那里没有 CI 变量。
  // 2026-12-24 采纳审查建议 732c9d4:30：只认字面 true。原来写 `if (process.env.CI)`，
  // 而 CI=false / CI=0 这类"非空但不真"的赋值（部分工具链、个人 profile 会设）也会让规则整批消失，
  // 本机入库扫描就漏检本机标识了。GitHub Actions 给的是 CI=true，只认它。
  if (String(process.env.CI || '').toLowerCase() === 'true') return out;
  let user = '';
  try { user = String(os.userInfo().username || '').trim(); } catch { user = ''; }
  if (user.length >= 3) {
    const esc = user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out.push({
      id: 'user',
      name: `本机用户名（${user.slice(0, 2)}…，运行环境自动注入）`,
      pattern: `(?<![0-9A-Za-z_])${esc}(?![0-9A-Za-z_])`,
      flags: '',
      machineId: true,
    });
    out.push({
      id: 'dir',
      name: '本机用户目录（正/反斜杠都认，运行环境自动注入）',
      // 这一条是 2026-12-23 冻结的存量判据，**模式串一个字都不能动**：
      // privacy-scan 的存量豁免按规则名/模式登记，改一个字符就把 394 处老命中全变成"新增"，
      // 整条推送链当场被挡（实测过，改完立刻报「新增 394 处」）。
      pattern: `${usersDir('[A-Za-z]:')}${esc}(?![0-9A-Za-z_])`,
      flags: 'i',
      machineId: true,
    });
    // 2026-12-24 采纳审查建议（495c2d2，耗低/收中）的第二种写法：**追加**一条变体，
    // 专收 Git Bash 风格 `/c/Users/<名>`、`\c\Users\<名>`（有盘符但前面带分隔符）。
    // 不动上面那条，所以存量豁免照旧；裸 `/Users/<名>` 故意不收——macOS 文档里满地都是，
    // 收进来就是一整片误报（这条判据已按 wontfix 登记在案）。
    out.push({
      id: 'dir-gitbash',
      name: '本机用户目录（Git Bash 变体 /c/Users，运行环境自动注入）',
      pattern: `${usersDir('[\\\\/][A-Za-z]')}${esc}(?![0-9A-Za-z_])`,
      flags: 'i',
      machineId: true,
    });
  }
  return out;
}

/**
 * 具名规则：入库口（commit-own.mjs 的脱敏）直接用，不必自己按 name 里关键字 find。
 * 用户名推不出时两项为 null，调用方自己决定兜底（脱敏要宽、拦截要窄）。
 *
 * 2026-12-24 采纳审查建议 bab04c2:45：改成按机器可读的 id 取，不再按 name 里的中文关键字 find。
 * 原来 pick('用户目录') 靠名字子串匹配，谁把规则名改顺口（比如「用户家目录」）脱敏就静默失效，
 * 而且是"少脱敏"这种最难发现的方向。name 只留给人看，取用一律走 id。
 * dirRule 仍取 id='dir'（主形态），dir-gitbash 是追加的变体，不进这里。
 */
export function machineRuleSet() {
  const list = machineRules();
  const pick = (id) => list.find((r) => r.id === id) || null;
  return { dirRule: pick('dir'), userRule: pick('user') };
}
