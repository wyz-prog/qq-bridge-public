// 整函数搬出：onebotDeleteMessage（19 行，原 src/bridge.js L10306~L10324）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createOnebotDeleteMessage(deps) {
  const cfg = deps.cfg;

  async function onebotDeleteMessage(messageId) {
    const idStr = String(messageId ?? '').trim();
    if (!idStr) throw new Error('缺少 message_id');
    const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const res = await fetch(httpUrl + '/delete_msg', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cfg.snowluma?.accessToken ? { authorization: 'Bearer ' + cfg.snowluma.accessToken } : {})
      },
      body: JSON.stringify({ message_id: /^-?\d+$/.test(idStr) ? Number(idStr) : idStr }),
      signal: AbortSignal.timeout(15000)
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
      throw new Error('OneBot delete_msg 失败: ' + (body.wording || body.retcode || res.status));
    }
    return true;
  }

  return onebotDeleteMessage;
}
