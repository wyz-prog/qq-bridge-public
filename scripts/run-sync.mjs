#!/usr/bin/env node

/**
 * 知识库同步运行器
 * 解决ES模块执行问题
 */

import { KnowledgeBaseSync } from './knowledge-base-sync.mjs';

// 解析命令行参数
const args = process.argv.slice(2);
const options = {
  dryRun: args.includes('--dry-run'),
  force: args.includes('--force'),
  showStatus: args.includes('--status')
};

const sync = new KnowledgeBaseSync(options);

sync.sync().then(success => {
  process.exit(success ? 0 : 1);
}).catch(err => {
  console.error('同步失败:', err.message);
  process.exit(1);
});