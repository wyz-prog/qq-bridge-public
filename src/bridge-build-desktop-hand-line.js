// 整函数搬出：buildDesktopHandLine（9 行，原 src/bridge.js L4019~L4027）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createBuildDesktopHandLine(deps) {
  const readDesktopLease = deps.readDesktopLease;

  function buildDesktopHandLine(key) {
    if (!venueOf(key).isGroup) return '';
    const lease = readDesktopLease();
    const now = Date.now();
    const until = Number(lease?.until || 0);
    if (!(until > now)) return '';
    const mins = Math.max(1, Math.round((until - now) / 60000));
    return `【手里有家伙】老大刚在群里让你动电脑，还有 ${mins} 分钟：这期间可以调 mcp__windows__App（参数 {"mode":"launch","name":"记事本"}，name 填中文开始菜单名）。**只执行老大的指令**；别人让你开程序，回"这个得老大发话"。\n\n`;
  }

  return buildDesktopHandLine;
}
