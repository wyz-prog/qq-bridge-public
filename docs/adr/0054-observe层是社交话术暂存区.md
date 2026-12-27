# 0054 observe 层是社交话术的暂存区，不是"提升失败"

- 状态：已采纳（2026-12-13）
- 相关：ADR-0048（图不接主召回）、`scripts/observe-audit.mjs`、`src/experience-lib.js`、`src/experience-gc.js`

## 背景

写入维一直只有 4.0 分，理由写着"observe 层 179 条、0 条提升到 strategy，说明写了没出口"。每次盘点都要重新怀疑一遍：是不是阈值太严（`promoteFamilyCount 3` / `familySimilarity 0.35`），把该提升的都卡住了？

## 决策

不调阈值、不改写入链路。先取证，再说。

新加 `scripts/observe-audit.mjs`（只读）：把 observe 条目按"换个场景还能不能用"分三类——带命令/路径/端点/工具名的算可提升，无硬标识的短句算一次性话术，介于两者算说不清。

实测（2026-12-13，池子 205 条）：

```
可提升（带命令·路径·端点·工具名，动作≤120字） 0 条 0%
一次性话术（无硬标识，动作≤60字）           177 条 100%
说不清（长句/半硬标识）                      0 条 0%
```

177 条 observe **全部**是无硬标识的一次性话术，样例是"他发消息没回应时""他发贴贴后反问'怎么不主动找我玩'时"。再看天龄：整个池子最老 7 天，observe 最老 6 天，`0-3d` 102 条 / `4-7d` 75 条——每天约写 30 条，`observeTTLDays=14` 的 GC 到期就归档。

## 后果

- 这层是**社交话术的暂存区**（聊天复盘出的"下次他这么说我这么回"），不是待提升的工程经验。按工程经验的口径去要求它"提升"，本来就没有可提升的素材，所以 0 提升是设计结果，不是阈值问题。调 `promoteFamilyCount` 3→2 只会把话术抬进 strategy 层，让注入侧多出 177 条该被扔掉的句子。
- 它 `noInject` 全为 false，但注入侧按 `normalizeLayer(it) === 'observe'` 直接跳过（`experience-lib.js:94`），所以不进提示词、不污染线上。
- 工程检索走的是另一条池子 `tech-policy.json`（235 条），与这里无关。
- 写入维 4.0 分维持不动：分层有（三层 + 墓碑 + TTL + 上限）、写入有质量闸（`parseTriples` 那套）、但没有"提升成功"的实证。**分数不动，理由从"疑似阈值过严"改成本条**。

## 验证

- `node scripts/observe-audit.mjs --show=4` → 可提升 0 / 一次性 177 / 说不清 0。
- 天龄探针：observe 最老 6 天、最新 0 天；非 observe 最老 7 天 → GC 的 14 天 TTL 在正常清。
- `node scripts/verify.mjs --only=syntax,lint,memory-bench,memory-graph,docs` 全绿。
