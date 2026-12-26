#!/usr/bin/env node

/**
 * 知识库管理交互式工作流程
 * 提供用户友好的菜单界面
 */

const KnowledgeBaseManager = require('./knowledge-base-manager.cjs');
const readline = require('readline');

class KBWorkflow {
  constructor() {
    this.manager = new KnowledgeBaseManager();
    this.rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    this.running = true;
  }

  // 显示主菜单
  showMenu() {
    console.log('\n📚 知识库管理系统');
    console.log('='.repeat(40));
    console.log('1. 任务前案例搜索');
    console.log('2. 任务后案例更新');
    console.log('3. 查看所有案例');
    console.log('4. 搜索案例');
    console.log('5. 退出');
    console.log('='.repeat(40));
  }

  // 获取用户输入
  async getUserInput(prompt) {
    return new Promise((resolve) => {
      this.rl.question(prompt, (answer) => {
        resolve(answer.trim());
      });
    });
  }

  // 任务前搜索
  async preTaskSearch() {
    console.log('\n🔍 任务前案例搜索');
    console.log('-'.repeat(40));
    
    const domain = await this.getUserInput('请输入任务领域 (如: 开发, 测试, 部署): ');
    const keywordsInput = await this.getUserInput('请输入关键词 (多个关键词用空格分隔，可选): ');
    const keywords = keywordsInput ? keywordsInput.split(' ').filter(k => k) : [];
    
    await this.manager.preTaskSearch(domain, keywords);
  }

  // 任务后更新
  async postTaskUpdate() {
    console.log('\n📝 任务后案例更新');
    console.log('-'.repeat(40));
    
    const domain = await this.getUserInput('请输入任务领域: ');
    const title = await this.getUserInput('请输入案例标题: ');
    const description = await this.getUserInput('请输入案例描述: ');
    const keywordsInput = await this.getUserInput('请输入关键词 (多个关键词用空格分隔，可选): ');
    const keywords = keywordsInput ? keywordsInput.split(' ').filter(k => k) : [];
    
    await this.manager.postTaskUpdate(domain, title, description, keywords);
  }

  // 查看所有案例
  async listAllCases() {
    console.log('\n📋 所有案例列表');
    console.log('-'.repeat(40));
    
    const cases = this.manager.listCases();
    return cases;
  }

  // 搜索案例
  async searchCases() {
    console.log('\n🔍 搜索案例');
    console.log('-'.repeat(40));
    
    const query = await this.getUserInput('请输入搜索关键词: ');
    this.manager.searchCases(query);
  }

  // 主循环
  async start() {
    console.log('🚀 知识库管理系统启动');
    console.log('='.repeat(50));
    
    while (this.running) {
      this.showMenu();
      
      const choice = await this.getUserInput('请选择操作 (1-5): ');
      
      switch (choice) {
        case '1':
          await this.preTaskSearch();
          break;
          
        case '2':
          await this.postTaskUpdate();
          break;
          
        case '3':
          await this.listAllCases();
          break;
          
        case '4':
          await this.searchCases();
          break;
          
        case '5':
          this.running = false;
          console.log('👋 感谢使用知识库管理系统');
          break;
          
        default:
          console.log('❌ 无效选择，请重新输入');
          break;
      }
      
      if (this.running) {
        await this.getUserInput('\n按 Enter 继续...');
      }
    }
    
    // 关闭readline接口
    this.rl.close();
  }
}

// 如果直接运行此脚本
if (require.main === module) {
  const workflow = new KBWorkflow();
  workflow.start().catch(console.error);
}

module.exports = KBWorkflow;