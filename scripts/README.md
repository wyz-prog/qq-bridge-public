# 资料库管理工具集

这套工具实现了标准化的资料库管理流程，确保每次任务前后都能充分利用和更新知识库。

## 🎯 设计目标

1. **任务前**：快速搜索相关案例，避免重复踩坑
2. **任务后**：自动更新案例库，沉淀经验教训
3. **标准化**：统一的案例格式和管理流程
4. **智能化**：自动关联和经验提取

## 📁 工具清单

### 1. `knowledge-base-manager.mjs` - 资料库管理器
核心管理工具，提供案例的增删改查功能。

#### 使用方法

```bash
# 任务前：搜索相关案例
node scripts/knowledge-base-manager.mjs pre dsh tools 10

# 任务后：更新案例
node scripts/knowledge-base-manager.mjs post '{"id":"20261102-test","title":"测试案例","domain":"config","tags":["test"],"date":"2026-11-02","status":"resolved","file":"cases/20261102-test.md"}'

# 创建新案例（交互式）
node scripts/knowledge-base-manager.mjs create

# 搜索案例
node scripts/knowledge-base-manager.mjs search dsh

# 列出案例
node scripts/knowledge-base-manager.mjs list dsh-lifecycle resolved 10
```

### 2. `task-manager.mjs` - 任务管理器
集成资料库管理的完整任务流程。

#### 使用方法

```bash
# 启动完整任务流程
node scripts/task-manager.mjs start "修复DSH启动问题" "DSH启动失败，需要修复" "dsh,crash,fix"

# 简单任务
node scripts/task-manager.mjs start "优化配置" "优化系统配置参数"
```

### 3. `kb-workflow.mjs` - 工作流程脚本
交互式工作流程，提供友用的用户界面。

#### 使用方法

```bash
# 启动交互式工作流程
node scripts/kb-workflow.mjs

# 命令模式
node scripts/kb-workflow.mjs pre dsh 5          # 任务前搜索
node scripts/kb-workflow.mjs report              # 生成统计报告
```

## 🚀 标准工作流程

### 任务前流程

1. **启动搜索**
   ```bash
   node scripts/kb-workflow.mjs
   ```
   选择 "1. 📚 任务前：搜索相关案例"

2. **输入关键词**
   - 输入与任务相关的关键词
   - 设置返回案例数量
   - 系统自动显示相关案例和经验模式

3. **分析经验**
   - 查看找到的相关案例
   - 了解常见模式和注意事项
   - 避免重复踩坑

### 任务后流程

1. **启动更新**
   ```bash
   node scripts/kb-workflow.mjs
   ```
   选择 "2. 📝 任务后：更新案例库"

2. **填写案例信息**
   - 任务标题和描述
   - 问题根因分析
   - 解决方案
   - 相关标签

3. **自动更新**
   - 系统自动生成案例ID
   - 创建案例文件
   - 更新索引
   - 同步到云端（可选）

### 完整任务流程

1. **启动完整流程**
   ```bash
   node scripts/task-manager.mjs start "任务标题" "任务描述" "标签1,标签2"
   ```

2. **自动执行四步**
   - 任务前：搜索相关案例
   - 任务执行：执行具体任务
   - 任务后：更新案例库
   - 经验总结：提取经验教训

## 📋 案例格式

所有案例都遵循统一的格式：

```markdown
---
id: YYYYMMDD-short-kebab
title: 一句话标题
domain: voice | model | plugin | gate | config | dsh-lifecycle | collaboration | ops
tags: [qq-bridge, dsh, ...]
date: 2026-10-29
status: resolved | open
related: [另一个-case-id]
---

## 现象
- 用户/系统观察到的具体问题。

## 根因
- 本质原因；涉及的关键文件、函数、配置、机制。

## 修复（涉及文件 + 关键改动）
- 文件：`路径`
- 改动：函数/配置/行号级别的具体修改。

## 验证
- 用了什么验证脚本 / 命令 / 观测，结果如何（如 4/4 通过）。

## 注意 / 后续
- 易错点、限制、待办、与其他案例的关联。
```

## 🔍 搜索策略

### 关键词选择
- **技术术语**：dsh、qq-bridge、配置、插件
- **问题类型**：启动、崩溃、修复、优化
- **领域标签**：dsh-lifecycle、config、plugin

### 搜索优先级
1. 标题完全匹配（10分）
2. 标签匹配（5分/个）
3. 领域匹配（8分）
4. 时间权重（最近7天+3分，最近30天+2分）

## 📊 统计功能

### 生成报告
```bash
node scripts/kb-workflow.mjs report
```

输出包括：
- 总案例数
- 最近7天新增
- 按状态统计（已解决/待处理）
- 按领域分布
- 最近案例列表

### 历史记录
任务历史保存在 `task-history.json` 中，包含完整的执行过程。

## 🔄 自动化集成

### 1. Git Hook 集成
可以配置 `post-commit` hook，自动提交案例更新：

```bash
# .git/hooks/post-commit
#!/bin/sh
node scripts/kb-workflow.mjs report
```

### 2. 定时任务
配置定时任务，定期生成报告：

```bash
# 每周一早上8点生成报告
0 8 * * 1 cd /path/to/qq-bridge && node scripts/kb-workflow.mjs report
```

### 3. CI/CD 集成
在CI流程中加入案例检查：

```yaml
- name: Check knowledge base
  run: node scripts/knowledge-base-manager.mjs search ci
```

## 🎯 最佳实践

### 任务前
1. **提前搜索**：在开始技术任务前先搜索相关案例
2. **关注模式**：特别注意重复出现的问题模式
3. **验证经验**：确保理解案例中的经验教训

### 任务后
1. **及时更新**：任务完成后立即更新案例库
2. **详细记录**：记录完整的根因分析和解决方案
3. **关联思考**：思考与现有案例的关联和差异

### 案例质量
1. **标题准确**：用一句话准确描述问题
2. **根因深入**：不只描述现象，要分析本质原因
3. **可验证**：提供具体的验证方法
4. **可复用**：经验要能应用到其他场景

## 🚨 注意事项

1. **文件备份**：修改案例前先备份
2. **格式统一**：遵循统一的案例格式
3. **及时同步**：定期同步到云端
4. **权限管理**：确保文件权限正确

## 📞 支持

如果遇到问题，可以：
1. 查看案例模板 `_template.md`
2. 运行 `help` 命令获取帮助
3. 检查任务历史记录

## 🔄 更新日志

### v1.0.0 (2026-11-02)
- 初始版本发布
- 支持基本的案例管理功能
- 实现标准化工作流程
- 集成经验总结功能