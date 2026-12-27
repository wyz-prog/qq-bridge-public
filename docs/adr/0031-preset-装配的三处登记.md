# ADR-0031 preset 装配的三处登记（少一处就静默降级）

- 日期：2026-12-12
- 状态：已采纳

## 背景

`qq-chat-v2-group` 是群聊专用的 agent preset：与 `qq-chat-v2` 同源，但执行期白名单里摘掉了 `mcp__windows__App`（桌面控制只按 10 分钟租约临时挂）。它的存在意义就是**别让群里任何人调得动本机程序**。

2026-12-11 00:39 这个 preset 的 patch 文件就生成好了（`plugins/qq-agent-presets/presets/qq-chat-v2-group.patch.yml`，37 KB，内容完整），profile 的 `dsh-world.agentPresets` 白名单里也早就有它。但 2026-12-12 重启桥接后，日志里持续刷：

```
⚠️ 群聊 preset "qq-chat-v2-group" 不在 DSH 可用清单（standard, ptc, minimal, cordis, ops-ptc,
qq-chat, redteam, qq-chat-v2, qq-agent-readonly, qq-home, ...）中，
群会话暂时回退 qq-chat-v2（仍带桌面控制权限）
```

单次进程生命周期内同一条合并了 287 + 205 次。也就是说：**这期间群会话一直在跑带桌面控制权限的那档 preset**，而"没有桌面控制权"这个硬边界是静默失效的。

根因不是文件没生成，也不是白名单没写，而是 DSH 0.1.7 的 preset 装配要**三处同时成立**：

| # | 登记处 | 谁维护 | 漏了会怎样 |
|---|---|---|---|
| 1 | 源 `dsh/agent-presets/<name>/{preset.yml,agent.cordis.yml}` | 人写 / 控制台改 | 产物生成不出来 |
| 2 | 产物 patch 文件 + **bundle `package.json` 的 `dsh.bundle.patch` 清单** | `buildPatches()` | 文件躺在磁盘上，DSH 根本不装载 |
| 3 | profile `cordis.patch.yml` 的 `dsh-world.agentPresets` 白名单 | `syncPresetAllowlist()` | 装载了但桥接请求被拒/回退 |

第 2 处的清单是**手写数组**，而第 1 处是 `PRESETS` 常量（真源）。加 preset 时只改真源、忘了清单，就得到一个"文件在、白名单在、就是没生效"的状态——比报错难查得多，因为 DSH 不报错，桥接也只是 warn + 回退。

历史背景：同一个坑 2026-11-28 已经踩过一次（那次漏的是第 3 处白名单，已经用 `syncPresetAllowlist` 自动化）。这次漏的是第 2 处。

## 决策

1. **清单跟随真源**：新增 `syncBundlePatchList()`，让 `dsh.bundle.patch` 至少包含 `PRESETS` 映射出的每一项。
   - 只追加缺失项，不删、不重排（清单里还有 `qq-agent-*`、`qq-home` 等不由 `PRESETS` 生成的分层 patch）；
   - 幂等：齐全时一个字节都不动；
   - 写前留原文、写后重解析校验，校验不过立即回滚；
   - `--check` 只报告不写盘。
2. **接入安装路径**：`setup-dsh.mjs` 的 `regeneratePresetPatches()` 在生成 patch 后调用它；清单结构坏掉（非法 JSON / 没有 `dsh.bundle.patch`）直接 `fatal`，不让安装"半成功"。
3. **接入防漂移校验**：`build-agent-preset-patches.mjs --check` 与 `test-agent-preset-patches.mjs` 都断言"清单没有漏登记"。
4. **回归的口子收紧**：该测试过去在第 4 节崩溃（`injectToolCatalog is not a function`，功能早已搬离守卫模块），崩溃把后面所有断言都截断了——现在导出不存在就 skip 并留痕，别再让一个死引用冒充"测试通过"。

运行期兜底保持原样：桥接拿不到 `qq-chat-v2-group` 时**回退到 `qq-chat-v2` 而不是拒绝建会话**（`modePreset` 里 2026-11-28 的决定）。少一层权限保护好过整群失声；代价是必须靠告警被人看见。

## 后果

- 加一个 preset 现在只需改 `PRESETS` + 源文件；清单由 `setup-dsh` / `build-agent-preset-patches.mjs` 自动补齐，手工漏登记会被 `--check` 和测试同时拦。
- 生效仍需 **重启 DSH**：bundle 是 DSH 启动时装载的，`package.json` 改动不会热加载。桥接侧的预设清单缓存也只在"DSH ready 变 true"或 DSH 重启时刷新。
- 代价：`syncBundlePatchList` 会整份重写 `package.json`（`JSON.stringify` 2 空格）。这是可接受的，因为该文件是纯声明、无注释；但格式若被换成别的缩进，会被重写回 2 空格。
- 未解决：这份清单仍是"数组 + 常量"两份数据，靠代码对齐而不是靠单一真源。彻底的做法是让 `dsh.bundle.patch` 由构建时生成（package.json 只留 `bundle.patchDir`），那要动 bundle 包的格式，等 DSH 侧支持再说。

## 验证

```bash
# 产物与源一致 + 清单齐全 + 白名单齐全（三者任一漂移就 exit 1）
node scripts/build-agent-preset-patches.mjs --check

# 装配契约（含"清单没有漏登记"）
node scripts/test-agent-preset-patches.mjs

# 重启 DSH 后应看到清单里出现 qq-chat-v2-group
node scripts/bridge-daemon.mjs --status
# 然后看 state/bridge.log 里 preset 缺失告警是否停止
```

2026-12-12 实测：`--check` 输出「bundle 清单齐全（7 项）」；契约测试从"第 4 节崩溃"变为全绿通过；`package.json` 修复前为 6 项、缺 `./presets/qq-chat-v2-group.patch.yml`。

重启（`restart-dsh-when-idle --restart-bridge --force`：先换桥接 PID 2188，再用快捷方式拉起 DSH，新 PID 45816）后，DSH 启动时间线里第一次出现这一行：

```
[+   5505ms][pid 45816] PENDING -> LOADING  preset-qq-chat-v2-group
[+  13743ms][pid 45816] LOADING -> ACTIVE   preset-qq-chat-v2-group （在 LOADING 停留 8238ms）
```

修复前这份时间线里连 `PENDING` 都没有它——不是失败，是**根本没被装载**。桥接侧 `state/bridge.log` 的「不在 DSH 可用清单」告警最后一条停在 17:29:08（DSH 就绪前的旧连接），17:29:58 就绪后未再出现。