// 整函数搬出：buildChatDirectoryLine（36 行，原 src/bridge.js L4202~L4237）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createBuildChatDirectoryLine(deps) {
  const ownPrivateKeySet = deps.ownPrivateKeySet;
  const isOwnPrivateKey = deps.isOwnPrivateKey; // gitleaks:allow（函数名/键名，不是密钥）
  const cfg = deps.cfg;

  function buildChatDirectoryLine(key) {
    if (cfg.socialV2?.crossChat?.enabled === false) return '';
    const isPrivate = venueOf(key).isPrivate;
    const groups = Array.isArray(cfg.allow?.groups) ? cfg.allow.groups.map(Number).filter((n) => Number.isFinite(n) && n > 0) : [];
    const privates = Array.isArray(cfg.allow?.private) ? cfg.allow.private.map(Number).filter((n) => Number.isFinite(n) && n > 0) : [];
    const owner = Number(cfg.ownerQQ) || 0;
    const ownSet = ownPrivateKeySet();
    const tail = (id) => String(id).slice(-4);
    const lines = [];
    if (isPrivate) {
      // 第三方真人私聊：不注入目录、不授权跨窗口发消息——它只是个普通会话伙伴，
      // 不能被当成"老大的其他窗口"去主动发，否则表现为串号（在 A 的会话里跑去动 B）。
      if (!isOwnPrivateKey(key)) return '';
      const others = groups.slice(0, 6).map((g) => `- 群 ${g}`);
      const peers = privates
        .filter((p) => ownSet.has(p) && `private:${p}` !== key).slice(0, 4)
        .map((p) => `- 私聊 …${tail(p)}${p === owner ? '（老大本人）' : ''}`);
      const all = [...others, ...peers];
      if (!all.length) return '';
      lines.push('【你的窗口】你不只活在当前这个窗口里，下面这些地方也是你自己（不是别人转述）：');
      lines.push('此刻这个窗口只有你和对方一个人；下面列的是你能回去的别的窗口，不是此刻在场听你说话的人。');
      lines.push(...all);
      lines.push(`想看看别的窗口在聊什么：先 go_there 到那个窗口，再用 read_chat 看那边的消息；`);
      lines.push(`想在那儿说话：qq_say(place="...", text="...")——你的其他窗口和白名单内的群都行。`);
      lines.push('不用问老大要权限，也不用说"我去看看"。走过去就直接看、直接说，像你本来就在那儿。别串台：在哪个窗口说话，就是那个窗口里的你。');
    } else {
      // 群里只列「自己窗口」；绝不把真人第三方私聊暴露成可主动发信的目标。
      const peers = privates.filter((p) => ownSet.has(p))
        .map((p) => `私聊 …${tail(p)}${p === owner ? '（老大）' : ''}`);
      if (!peers.length && groups.length <= 1) return '';
      lines.push(`【你的窗口】你现在在群里，另外还有你自己的窗口${peers.length ? `：${peers.join('、')}` : ''}。`);
      lines.push(`那边有话说可以回去接：go_there 回去，要回就用 qq_say。`);
      lines.push('群里的近况也是你的记忆，别当成别人的事；但私聊里的话是私房话，不要搬到群里。');
    }
    return `${lines.join('\n')}\n\n`;
  }

  return buildChatDirectoryLine;
}
