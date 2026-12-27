#!/usr/bin/env node

/**
 * 自动知识库同步触发器
 * 
 * 功能：
 * - 监测知识库变更，自动触发同步
 * - 集成到WorkBuddy会话流程中
 * - 支持定时同步和事件触发
 * 
 * 用法：
 *   node scripts/auto-sync-knowledge-base.mjs          # 启动监控
 *   node scripts/auto-sync-knowledge-base.mjs once     # 单次同步
 *   node scripts/auto-sync-knowledge-base.mjs stop     # 停止监控
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import { watch } from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

class AutoSync {
  constructor() {
    this.kbDir = path.join(ROOT, 'knowledge-base');
    this.indexFile = path.join(this.kbDir, 'index.json');
    this.casesDir = path.join(this.kbDir, 'cases');
    this.pidFile = path.join(ROOT, 'state', 'kb-auto-sync.pid');
    this.isRunning = false;
    this.watcher = null;
  }

  log(message) {
    console.log(`[${new Date().toISOString().slice(11, 19)}] ${message}`);
  }

  error(message) {
    console.error(`[${new Date().toISOString().slice(11, 19)}] ❌ ${message}`);
  }

  info(message) {
    console.log(`[${new Date().toISOString().slice(11, 19)}] ℹ️  ${message}`);
  }

  // 检查是否已在运行
  isAlreadyRunning() {
    try {
      if (fs.existsSync(this.pidFile)) {
        const pid = parseInt(fs.readFileSync(this.pidFile, 'utf8').trim());
        process.kill(pid, 0); // 检查进程是否存在
        return true;
      }
    } catch (err) {
      // 进程不存在，删除pid文件
      if (fs.existsSync(this.pidFile)) {
        fs.unlinkSync(this.pidFile);
      }
    }
    return false;
  }

  // 保存PID文件
  savePid() {
    fs.writeFileSync(this.pidFile, process.pid.toString(), 'utf8');
  }

  // 删除PID文件
  removePid() {
    if (fs.existsSync(this.pidFile)) {
      fs.unlinkSync(this.pidFile);
    }
  }

  // 执行同步
  async performSync() {
    try {
      this.log('🔄 开始自动同步知识库...');
      
      // 执行同步脚本
      const result = await new Promise((resolve, reject) => {
        exec('node scripts/knowledge-base-sync.mjs', { cwd: ROOT }, (error, stdout, stderr) => {
          if (error) {
            reject(new Error(`同步失败: ${error.message}`));
          } else {
            resolve(stdout);
          }
        });
      });

      this.log('✅ 同步完成');
      if (result) {
        this.info(result);
      }
      
      return true;
    } catch (err) {
      this.error(`自动同步失败: ${err.message}`);
      return false;
    }
  }

  // 启动监控
  async start() {
    if (this.isAlreadyRunning()) {
      this.error('自动同步已在运行中');
      process.exit(1);
    }

    this.savePid();
    this.isRunning = true;
    
    this.log('🚀 启动知识库自动监控');
    this.info('监控路径：' + this.kbDir);
    this.info('按 Ctrl+C 停止监控');

    // 监控索引文件变化
    this.watcher = watch(this.kbDir, { recursive: true }, async (eventType, filename) => {
      if (!this.isRunning) return;

      // 只处理.md文件和index.json
      if (filename && (filename.endsWith('.md') || filename === 'index.json')) {
        this.log(`📁 检测到文件变化：${eventType} ${filename}`);
        
        // 防抖处理，避免短时间内多次触发
        clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(async () => {
          await this.performSync();
        }, 3000); // 3秒后执行同步
      }
    });

    // 监控进程退出
    process.on('SIGINT', () => {
      this.log('🛑 收到停止信号...');
      this.stop();
    });

    process.on('SIGTERM', () => {
      this.log('🛑 收到终止信号...');
      this.stop();
    });

    // 立即执行一次同步
    await this.performSync();
  }

  // 停止监控
  stop() {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    
    this.isRunning = false;
    this.removePid();
    
    this.log('🛑 自动监控已停止');
    process.exit(0);
  }

  // 单次同步
  async once() {
    if (this.isAlreadyRunning()) {
      this.error('自动同步已在运行中，请先停止监控');
      process.exit(1);
    }

    await this.performSync();
  }

  // 停止现有监控
  async stopExisting() {
    if (this.isAlreadyRunning()) {
      this.log('🛑 停止现有自动同步进程...');
      
      try {
        const pid = parseInt(fs.readFileSync(this.pidFile, 'utf8').trim());
        process.kill(pid, 15); // SIGTERM
        
        // 等待进程结束
        setTimeout(() => {
          if (fs.existsSync(this.pidFile)) {
            fs.unlinkSync(this.pidFile);
          }
          this.log('✅ 现有进程已停止');
        }, 2000);
      } catch (err) {
        this.error('停止现有进程失败：' + err.message);
        process.exit(1);
      }
    } else {
      this.info('没有正在运行的自动同步进程');
    }
  }
}

// 主函数
async function main() {
  const autoSync = new AutoSync();
  const action = process.argv[2] || 'start';

  switch (action) {
    case 'start':
      await autoSync.start();
      break;
      
    case 'once':
      await autoSync.once();
      break;
      
    case 'stop':
      await autoSync.stopExisting();
      break;
      
    default:
      console.log('用法：');
      console.log('  node scripts/auto-sync-knowledge-base.mjs start    # 启动自动监控');
      console.log('  node scripts/auto-sync-knowledge-base.mjs once     # 单次同步');
      console.log('  node scripts/auto-sync-knowledge-base.mjs stop     # 停止监控');
      process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}

export { AutoSync };