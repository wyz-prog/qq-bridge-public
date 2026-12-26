# 补丁交接：私聊 `Prompt exceeds max length`（DSH code 1261）自愈

> ✅ **已应用（2026-10-28 19:30）**：租约到期后由本工作区落地，`src/bridge.js` 语法校验通过并已重启加载。
> 静态验证：真实报错串命中、超时串与消息 ID 不误判、摘除 sticky 后 config 仍是合法 JSON。
> 端到端待下一次真实 1261 触发，届时 `state/bridge.log` 应出现
> `♻️ private:… 上下文超限（1261）→ 已退役会话 … 并摘除 sticky`。
>
> 以下为原始交接内容（保留以便追溯）。
>
> 原状态：**未应用**（2026-10-28 15:20）。`src/bridge.js` 当时被工作区
> `2026-10-27-23-02-32` 以 `auto-hook:Edit` 租用（剩 116 分钟），按协作纪律
> 不得由其他工作区硬改。本文件把补丁完整写好，交给持有租约的一方落地。
>
> 落地后请：`node --check src/bridge.js` → 重启桥接（`node scripts/bridge-daemon.mjs --stop`
> 或直接 kill 子进程等守护自愈）→ 观察 `state/bridge.log` 不再出现 `1261`。

---

## 一、根因

owner 私聊是**粘性会话**：`config.json` 的 `socialV2.stickySessions` 把
`private:<qq-id>` 钉死到某个 `sessionId`（设计目的是「sessions.json 丢一次也不断记忆」）。

代价是**该会话历史只增不减**。一旦顶到 DSH 的 prompt 上限，这一条会话就**永久**返回
`400 {"code":"1261","message":"Prompt exceeds max length"}`。

实测：`state/bridge.log` 共 8 次 1261，**全部**在 `private:<qq-id>`，时间点
22:52、13:08、13:20、13:38（都成对出现，间隔 15–20 秒）。

而现有代码在 turn 结束的 `error` 分支里**只把错误原样丢给 QQ**，既不重置会话、
也不重试 —— 于是私聊从此哑掉，后续每条消息都在同一个超限会话上重复失败。

另有一个隐藏坑：即便退役了会话，**桥接重启时 `applyStickySessions()`（约 1245 行）
会把 `config.stickySessions` 里的旧 sessionId 原样找回**（只要会话目录还在磁盘、
且没被归档），1261 立刻复发。所以必须连 sticky 钉死项一起摘掉。

---

## 二、补丁（三处）

### 2.1 在 `function retireSession(key) {` **之前**插入（约 5025 行）

```js
  // ── 2026-10-28：DSH 1261「Prompt exceeds max length」自愈 ────────────────
  //
  // owner 私聊是粘性会话（config.socialV2.stickySessions 钉死 sessionId，为了
  // 「sessions.json 丢一次也不断记忆」）。代价是历史只增不减 —— 一旦顶到 DSH 的
  // prompt 上限，这条会话就永久 1261（实测 8 次，全在 private:<qq-id>）。
  // 老代码只把错误原样丢给 QQ，既不重置也不重试，私聊从此哑掉。
  //
  // 修法两步，缺一不可：
  //   ① retireSession(key) —— 停用旧映射，下一条消息用全新会话（历史不丢，只是不带入新会话）；
  //   ② 摘掉 config.stickySessions 的钉死项 —— 否则重启时 applyStickySessions()
  //      发现「磁盘上会话还在、又没被归档」就会把它原样找回，1261 立刻复发。
  // 另加 10 分钟冷却：若单条消息本身超长，重置后仍会 1261，冷却避免「重置↔超限」死循环。
  const PROMPT_OVERFLOW_COOLDOWN_MS = 10 * 60 * 1000;
  const promptOverflowAt = new Map(); // key -> 上次自动换会话的时间

  function isPromptOverflowError(text) {
    const s = String(text ?? '');
    return /(^|\D)1261(\D|$)/.test(s)
      || /prompt\s+exceeds\s+max\s+length/i.test(s)
      || /exceeds\s+max\s+length/i.test(s);
  }

  /** 从 config.socialV2.stickySessions 摘除某 key 的钉死项（原子写，失败只记日志）。 */
  function dropStickySession(key) {
    try {
      const cfgPath = path.join(ROOT, 'config.json');
      const raw = readJsonSafe(cfgPath, null);
      const sticky = raw?.socialV2?.stickySessions;
      if (!sticky || typeof sticky !== 'object' || Array.isArray(sticky)) return;
      if (!Object.prototype.hasOwnProperty.call(sticky, key)) return;
      const removed = sticky[key]?.sessionId ?? sticky[key];
      delete sticky[key];
      // 原子写：先写临时文件再 rename，避免与 config-guard / 控制台的写入互相截断。
      const text = JSON.stringify(raw, null, 2) + '\n';
      const tmp = `${cfgPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, text, 'utf8');
      let renamed = false;
      for (let i = 0; i < 4 && !renamed; i += 1) {
        try { fs.renameSync(tmp, cfgPath); renamed = true; } catch (error) {
          if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code) || i === 3) {
            try { fs.unlinkSync(tmp); } catch {}
            throw error;
          }
        }
      }
      if (cfg?.socialV2?.stickySessions) delete cfg.socialV2.stickySessions[key];
      log(`已从 config.stickySessions 摘除 ${key}（原 ${removed}）：避免桥接重启后把超限旧会话找回`);
    } catch (error) {
      log(`摘除 stickySessions 失败 ${key}：${error?.message ?? error}`);
    }
  }

  /**
   * 上下文超限自愈。返回 true = 本次已安排重置；false = 处在冷却期
   *（刚重置过仍超限，多半是单条内容过长，需要人看）。
   */
  function recoverPromptOverflow(key) {
    const now = Date.now();
    const last = promptOverflowAt.get(key) ?? 0;
    if (now - last < PROMPT_OVERFLOW_COOLDOWN_MS) {
      log(`⚠️ ${key} 上下文再次超限（1261），但 ${Math.round(PROMPT_OVERFLOW_COOLDOWN_MS / 60000)} 分钟内已自动换过会话 → 停止自动重置，请检查单条消息或角色卡是否过长`);
      return false;
    }
    promptOverflowAt.set(key, now);
    // 延后到当前回合事件处理完之后再退役：此刻正在处理该会话的 turn/end 事件，
    // 立刻 events.forget + 清定时器容易和事件流迭代打架。
    setTimeout(() => {
      try {
        const old = state.sessions[key];
        dropStickySession(key);
        retireSession(key);
        log(`♻️ ${key} 上下文超限（1261）→ 已退役会话 ${old ?? '-'} 并摘除 sticky；下一条消息将用全新会话处理（旧会话数据仍在 DSH，可手动查看）`);
      } catch (error) {
        log(`上下文超限自愈失败 ${key}：${error?.message ?? error}`);
      }
    }, 0);
    return true;
  }

```

### 2.2 turn 结束的 `error` 分支（约 15333 行）

把这一句：

```js
                await sendToQQ(key, `⚠️ agent 处理出错：${safeMsg}`);
```

替换为：

```js
                if (isPromptOverflowError(msg)) {
                  // 这是「会话历史太长」，不是模型/网络故障，别把原始 1261 甩给用户。
                  const recovered = recoverPromptOverflow(key);
                  await sendToQQ(key, recovered
                    ? '⚠️ 这段对话我记太多了，换个新本子，下条消息我重新接。'
                    : '⚠️ 上下文太长，自动换本也没成功，可能单条内容过长。');
                } else {
                  await sendToQQ(key, `⚠️ agent 处理出错：${safeMsg}`);
                }
```

### 2.3 投递就被拒的分支（约 12399 行，可选但建议）

在 `if (!accepted.result.ok) {` 块里，`return { ok: false, error: safeErrText };` **之前**加：

```js
      if (isPromptOverflowError(errText)) {
        const recovered = recoverPromptOverflow(key);
        if (!opts.silent) await sendToQQ(key, recovered
          ? '⚠️ 这段对话我记太多了，换个新本子，下条消息我重新接。'
          : '⚠️ 上下文太长，自动换本也没成功，可能单条内容过长。');
        return { ok: false, error: safeErrText, overflow: true };
      }
```

> 注意：2.3 与 2.2 的文案重复，若两处都加，可只在其中一处 `sendToQQ`，
> 另一处仅调用 `recoverPromptOverflow(key)`，避免用户收到两条提示。

---

## 三、验证清单

1. `node --check src/bridge.js` 通过。
2. 重启桥接，`state/bridge.log` 出现新会话创建日志；`/api/status` 的
   `snowluma.connected=true`。
3. 复现用（不碰真实聊天的低成本方式）：把 `config.socialV2.stickySessions`
   里 `private:<qq-id>` 手动改回一个**已知超限**的旧 sessionId，再发一条私聊，
   观察日志出现 `♻️ ... 上下文超限（1261）→ 已退役会话 ...`，随后该条消息在
   新会话里正常回复。
4. 重启桥接一次，确认 `config.stickySessions` 里该 key 已消失（1261 不复发）。

---

## 四、另一个连带发现（供参考，未修）

同一份 `bridge.log` 里，1261 往往伴随 `QQ 发送失败 … 操作超时(15000ms)`。
那是当时 SnowLuma 掉线导致发送通道不可用，不是 1261 的成因；
SnowLuma 恢复后（3000/3001 正常）该错误自然消失。**排查时别把两者混为一谈。**
