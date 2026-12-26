// 通用 OneBot v11 WebSocket 客户端。
//
// 目的：让 qq-bridge 除 SnowLuma（@snowluma/sdk）之外，也能接 NapCat / LLOneBot 等
// 标准 OneBot v11 实现，做到「换提供商是配置项」而不是重写连接层。
//
// 接口刻意对齐 bridge.js 当前使用的 SnowLumaWebSocketClient 子集：
//   - 事件订阅：onPrivateMessage / onGroupMessage / onNotice(type,cb) / onEvent(cb) / onBotStatus(cb)
//   - 原生事件：on('open' | 'close' | 'error', cb)（EventEmitter）
//   - 控制：connect() / close(code, reason)
//   - 属性：url（可写，重连时读取）、accessToken（可写）
//   - getLoginInfo() -> Promise<{ nickname, user_id } | null>
//
// 默认 provider 仍是 snowluma，本类只在 onebotProvider !== 'snowluma' 时实例化（dormant）。
// OneBot v11 是公开标准，SnowLuma 本身也是 OneBot v11 实现，所以本客户端连 SnowLuma
// 也能正常工作——scripts/test-onebot-adapter.mjs 会用真实运行的 SnowLuma 验证这一点。
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

export class OneBotWsClient extends EventEmitter {
  constructor({ url, accessToken, httpUrl, reconnect = true } = {}) {
    super();
    this._url = url || 'ws://127.0.0.1:3001';
    this.accessToken = accessToken || undefined;
    this.httpUrl = String(httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    this.reconnect = reconnect;
    this._ws = null;
    this._closedByUser = false;
    this._reconnectDelay = 1000;
    this._maxReconnectDelay = 30000;
    this._privateCbs = [];
    this._groupCbs = [];
    this._noticeCbs = [];
    this._eventCbs = [];
    this._botStatusCbs = [];
  }

  get url() { return this._url; }
  set url(v) { if (v) this._url = v; }

  // ── 事件订阅（对齐 SnowLuma SDK 子集） ──
  onPrivateMessage(cb) { this._privateCbs.push(cb); }
  onGroupMessage(cb) { this._groupCbs.push(cb); }
  onNotice(type, cb) { this._noticeCbs.push({ type, cb }); }
  onEvent(cb) { this._eventCbs.push(cb); }
  onBotStatus(cb) { this._botStatusCbs.push(cb); }

  connect() {
    this._closedByUser = false;
    this._open();
    return this;
  }

  _open() {
    let ws;
    try {
      ws = new WebSocket(
        this._url,
        this.accessToken ? { headers: { authorization: `Bearer ${this.accessToken}` } } : {}
      );
    } catch (e) {
      this.emit('error', e);
      this._scheduleReconnect();
      return;
    }
    this._ws = ws;
    ws.on('open', () => {
      this._reconnectDelay = 1000;
      this.emit('open');
    });
    ws.on('message', (data) => this._onData(data));
    ws.on('close', (code, reason) => {
      this.emit('close', { code, reason: reason && reason.toString ? reason.toString() : reason });
      this._scheduleReconnect();
    });
    ws.on('error', (err) => this.emit('error', err));
  }

  _scheduleReconnect() {
    if (!this.reconnect || this._closedByUser) return;
    const delay = this._reconnectDelay;
    this._reconnectDelay = Math.min(this._reconnectDelay * 2, this._maxReconnectDelay);
    setTimeout(() => this._open(), delay).unref?.();
  }

  _onData(data) {
    let event;
    try { event = JSON.parse(data.toString()); } catch { return; }
    const post = event && event.post_type;

    // 旁路：任何事件都交给 onEvent（bridge 用它给上游健康记账）
    for (const cb of this._eventCbs) { try { cb(event); } catch {} }

    if (post === 'message') {
      if (event.message_type === 'private') {
        for (const cb of this._privateCbs) { try { cb(event); } catch {} }
      } else if (event.message_type === 'group') {
        for (const cb of this._groupCbs) { try { cb(event); } catch {} }
      }
    } else if (post === 'notice') {
      for (const x of this._noticeCbs) { if (x.type === event.notice_type) { try { x.cb(event); } catch {} } }
      if (event.notice_type === 'bot_status') {
        for (const cb of this._botStatusCbs) { try { cb(event); } catch {} }
      }
    }
  }

  /** get_login_info：走 OneBot HTTP API（与 SnowLuma SDK 的 bot.getLoginInfo() 语义一致）。 */
  async getLoginInfo() {
    const token = this.accessToken;
    try {
      const res = await fetch(`${this.httpUrl}/get_login_info`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: '{}'
      });
      const j = await res.json().catch(() => ({}));
      return (j && j.data) || null;
    } catch {
      return null;
    }
  }

  close(code = 1000, reason = 'client') {
    this._closedByUser = true;
    if (this._ws) {
      try { this._ws.close(code, reason); } catch {}
      this._ws = null;
    }
  }
}
