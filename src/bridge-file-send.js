// 整函数搬出：sendFileV2（71 行，原 src/bridge.js L5099~L5169）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSendFileV2(deps) {
  const path = deps.path;
  const sanitizeSendFileName = deps.sanitizeSendFileName;
  const guardEgress = deps.guardEgress;
  const formatBytes = deps.formatBytes;
  const fileCfg = deps.fileCfg;
  const assertOutboundAuditOk = deps.assertOutboundAuditOk;
  const inspectSendFile = deps.inspectSendFile;
  const captureSendGuard = deps.captureSendGuard;
  const assertGroupSpeakable = deps.assertGroupSpeakable;
  const cfg = deps.cfg;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const getSendChain = deps.getSendChain;
  const setSendChain = deps.setSendChain;
  const STATE_DIR = deps.STATE_DIR;

  async function sendFileV2(key, filePath, { name = '', guard = false, audit = true } = {}) {
    const fc = fileCfg();
    if (audit) assertOutboundAuditOk(key, `[文件:${path.basename(filePath)}]`);
    const info = inspectSendFile(filePath, fc);
    if (!info.ok) throw new Error(`文件不可发送：${info.error}`);
    const sendName = sanitizeSendFileName(name, info.name);
    const [kind, id] = key.split(':');
    // 2026-12-06 上传也要过出口检查：文件名带路径/凭据就不发；文件内容本身不做 OCR。
    const uploadGuard = guardEgress(STATE_DIR, {
      text: '',
      attachments: [{ kind: 'file', name: sendName }],
      who: '小吉',
      target: String(id),
      channel: 'qq',
      action: 'upload',
      cfg
    });
    if (!uploadGuard.ok) throw new Error('出口检查拦截：' + uploadGuard.reason);


    const assertSendAllowed = guard ? captureSendGuard(key) : null;
    await assertGroupSpeakable(kind, id);

    const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const headers = {
      'content-type': 'application/json',
      ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
    };
    const action = kind === 'private' ? 'upload_private_file' : 'upload_group_file';
    const params = kind === 'private'
      ? { user_id: Number(id), file: filePath, name: sendName, upload_file: true }
      : { group_id: Number(id), file: filePath, name: sendName, upload_file: true };

    let resolveSend;
    let rejectSend;
    const sendPromise = new Promise((resolve, reject) => { resolveSend = resolve; rejectSend = reject; });
    setSendChain(getSendChain().then(async () => {
      try {
        if (assertSendAllowed) assertSendAllowed();
        // 文件按体积走，比语音慢得多（默认上限 50MB），给 180s 预算。
        // 同样挂在 sendChain 上：文件没传完，后面的文本不会插队到它前面。
        const res = await fetch(`${httpUrl}/${action}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(180000)
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
          const hint = res.status === 426 ? '（HTTP 426：snowluma.httpUrl 可能指向了 WebSocket 端口）' : '';
          throw new Error(`网关 ${action} 失败: ${body.wording || body.message || body.retcode || res.status}${hint}`);
        }
        resolveSend(body.data ?? {});
      } catch (error) {
        rejectSend(error);
      }
    }));

    const data = await sendPromise;
    // 网关对这两个动作只回 { file_id }（源码 okResponse({ file_id })），没有 message_id。
    // 少数封装会再包一层 data，这里两种都认。
    const fileId = data?.file_id ?? data?.data?.file_id ?? null;
    return {
      fileId,
      mode: kind === 'private' ? 'private-message' : 'group-file',
      name: sendName,
      bytes: info.size,
      detail: `${sendName}（${formatBytes(info.size)}）`,
      warnings: info.warnings ?? []
    };
  }

  return sendFileV2;
}
