// 整函数搬出：verifyFileUploadedV2（29 行，原 src/bridge.js L4671~L4699）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createVerifyFileUploadedV2(deps) {
  const log = deps.log;
  const cfg = deps.cfg;

  async function verifyFileUploadedV2(kind, id, fileId) {
    if (!fileId) return null;
    try {
      const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
      const action = kind === 'private' ? 'get_private_file_url' : 'get_group_file_url';
      const params = kind === 'private'
        ? { user_id: Number(id), file_id: fileId }
        : { group_id: Number(id), file_id: fileId, busid: 102 };
      const res = await fetch(`${httpUrl}/${action}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
        },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(30000)
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.status !== 'ok' || body.retcode !== 0) return null;
      const remoteUrl = String(body.data?.url ?? '').trim();
      if (!remoteUrl) return null;
      // 只认 http(s) 直链：如果回的是本机路径，说明服务端没给我们下载地址，不能算验证通过。
      if (!/^https?:\/\//i.test(remoteUrl)) return null;
      return { confirmed: true, hasUrl: true };
    } catch (error) {
      log(`[file] 发送后落地校验失败（不影响已发送）：${error?.message ?? error}`);
      return null;
    }
  }

  return verifyFileUploadedV2;
}
