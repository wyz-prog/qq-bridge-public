// 整函数搬出：flushPermissionNotifications（28 行，原 src/bridge.js L2967~L2994）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createFlushPermissionNotifications(deps) {
  const readPermissionNotify = deps.readPermissionNotify;
  const log = deps.log;
  const fs = deps.fs;
  const permissionNotifyPath = deps.permissionNotifyPath;
  const clearPermissionNotify = deps.clearPermissionNotify;
  const onebotHttpAction = deps.onebotHttpAction;
  const cfg = deps.cfg;
  const STATE_DIR = deps.STATE_DIR;

  async function flushPermissionNotifications() {
    try {
      const list = readPermissionNotify(STATE_DIR);
      if (!list.length) return;
      const ownerQQ = String(cfg.ownerQQ ?? '').trim();
      if (!ownerQQ) return;
      const left = [];
      for (const n of list) {
        // 口语化跟他要：不用模板、不带编号，像真的在跟老大商量一件事。
        // 走 onebotHttpAction 直发，绕开出站净化——否则「权限/路径」会被当成后台报告摘掉。
        const what = n.action === 'open_app'
          ? `开个程序（${n.app || n.target || '一个应用'}）`
          : (n.action === 'read_file' ? `翻个文件（${n.target || '某个路径'}）` : `写张便签存到 ${n.target || '某个目录'}`);
        const text = `老大，我刚想${what}，结果被权限挡住了，我没敢硬来。你方便的话去控制台给我点个通过呗？不方便就算了。`;
        try {
          await onebotHttpAction('send_private_msg', { user_id: Number(ownerQQ), message: text });
        } catch (e) {
          log(`[权限] 私聊发送失败：${e?.message ?? e}`);
          left.push(n);
        }
      }
      if (left.length) fs.writeFileSync(permissionNotifyPath(STATE_DIR), JSON.stringify(left, null, 2), 'utf8');
      else clearPermissionNotify(STATE_DIR);
      log(`[权限] 已私聊老大 ${list.length - left.length} 条申请`);
    } catch (e) {
      log(`[权限] 提醒发送失败：${e?.message ?? e}`);
    }
  }

  return flushPermissionNotifications;
}
