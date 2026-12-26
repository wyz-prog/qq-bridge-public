// DSH会话管理集成优化方案
// 
// 将智能会话管理集成到现有的qq-bridge系统中
// 替换现有的被动式轮换机制
//
// 2026-12-19：补上三个被引用却没 import 的类。原来这里直接 new 未定义的名字，
// 一构造就 ReferenceError，被 bridge.js 的 try/catch 吞成「模块加载失败」，
// 也就是说实验开关打开也永远不生效（eslint no-undef 报的就是这三行）。
import { IntelligentSessionManager } from './intelligent-session-manager.mjs';
import { ContextAwareCompressor } from './intelligent-compression.mjs';
import { IntelligentWindowManager } from './intelligent-window-manager.mjs';

/**
 * 集成优化配置
 */
const INTEGRATION_CONFIG = {
  // 启用智能管理
  enabled: true,
  
  // 监控间隔（毫秒）
  monitoringInterval: 60 * 1000,  // 1分钟
  
  // 预测性轮换提前量
  predictiveRotationWindow: 30 * 60 * 1000,  // 30分钟
  
  // 压缩触发阈值
  compressionThreshold: 0.7,  // 70%使用率
  
  // 窗口优化间隔
  windowOptimizationInterval: 5 * 60 * 1000,  // 5分钟
  
  // 冷却时间（毫秒）
  cooldownPeriod: 10 * 60 * 1000,  // 10分钟
  
  // 调试模式
  debug: true
};

/**
 * 智能会话管理集成器
 */
class IntelligentSessionIntegration {
  constructor(bridge) {
    this.bridge = bridge;
    this.intelligentManager = new IntelligentSessionManager();
    this.compressor = new ContextAwareCompressor();
    this.windowManager = new IntelligentWindowManager();
    
    this.monitoringActive = false;
    this.optimizationHistory = [];
  }

  /**
   * 启动智能管理
   */
  startIntelligentManagement() {
    if (!INTEGRATION_CONFIG.enabled) {
      console.log('⚠️ 智能会话管理已禁用');
      return;
    }
    
    console.log('🚀 启动智能会话管理');
    
    // 启动会话监控
    this.intelligentManager.startMonitoring(INTEGRATION_CONFIG.monitoringInterval);
    
    // 启动定期优化
    this.startPeriodicOptimization();
    
    // 监听会话事件
    this.setupSessionEventListeners();
    
    this.monitoringActive = true;
  }

  /**
   * 停止智能管理
   */
  stopIntelligentManagement() {
    if (this.monitoringActive) {
      console.log('🛑 停止智能会话管理');
      
      this.intelligentManager.stopMonitoring();
      this.monitoringActive = false;
    }
  }

  /**
   * 设置会话事件监听
   */
  setupSessionEventListeners() {
    // 监听新会话创建
    this.bridge.on('sessionCreated', (sessionKey) => {
      this.handleSessionCreated(sessionKey);
    });
    
    // 监听消息接收
    this.bridge.on('messageReceived', (sessionKey, message) => {
      this.handleMessageReceived(sessionKey, message);
    });
    
    // 监听上下文超限
    this.bridge.on('contextOverflow', (sessionKey) => {
      this.handleContextOverflow(sessionKey);
    });
  }

  /**
   * 处理会话创建
   */
  handleSessionCreated(sessionKey) {
    if (INTEGRATION_CONFIG.debug) {
      console.log(`📝 新会话创建: ${sessionKey}`);
    }
    
    // 初始化会话指标
    this.intelligentManager.intelligence.sessionMetrics.set(sessionKey, {
      messageCount: 0,
      avgMessageLength: 0,
      contextGrowthRate: 0,
      lastActivity: Date.now(),
      peakContextUsage: 0,
      compressionEvents: 0
    });
  }

  /**
   * 处理消息接收
   */
  handleMessageReceived(sessionKey, message) {
    // 更新使用指标
    this.intelligentManager.intelligence.sessionMetrics.get(sessionKey).messageCount++;
    this.intelligentManager.intelligence.sessionMetrics.get(sessionKey).lastActivity = Date.now();
    
    // 更新窗口使用指标
    this.windowManager.updateUsageMetrics(sessionKey, message);
    
    // 检查是否需要优化
    this.checkOptimizationNeeds(sessionKey);
  }

  /**
   * 处理上下文超限
   */
  async handleContextOverflow(sessionKey) {
    console.log(`⚠️ 上下文超限处理: ${sessionKey}`);
    
    // 获取当前上下文
    const currentContext = await this.getCurrentContext(sessionKey);
    
    // 检查是否在冷却期
    if (this.isInCooldown(sessionKey)) {
      console.log(`🕐 会话在冷却期，跳过处理: ${sessionKey}`);
      return;
    }
    
    // 执行智能压缩
    const targetSize = this.calculateTargetSize(sessionKey);
    const compressionResult = await this.compressor.compressContext(
      sessionKey,
      currentContext,
      targetSize
    );
    
    // 如果压缩后仍然超限，执行轮换
    if (this.checkStillOverflow(compressionResult.compressed)) {
      await this.executeIntelligentRotation(sessionKey);
    }
  }

  /**
   * 执行智能轮换
   */
  async executeIntelligentRotation(sessionKey) {
    const advice = this.intelligentManager.intelligence.getPredictiveRotationAdvice(sessionKey);
    
    console.log(`🔄 智能轮换建议: ${sessionKey} - ${advice.action} - ${advice.reason}`);
    
    if (advice.action === 'immediate_rotation' || advice.action === 'prepare_rotation') {
      // 设置冷却期
      this.setCooldown(sessionKey);
      
      // 执行轮换
      await this.intelligentManager.rotateSession(sessionKey);
      
      // 记录优化事件
      this.recordOptimizationEvent(sessionKey, 'rotation', advice);
    }
  }

  /**
   * 检查优化需求
   */
  checkOptimizationNeeds(sessionKey) {
    const analysis = this.intelligentManager.intelligence.analyzeSessionPattern(sessionKey);
    
    // 检查是否需要压缩
    if (analysis.contextPressure > INTEGRATION_CONFIG.compressionThreshold) {
      this.scheduleCompression(sessionKey);
    }
    
    // 检查是否需要窗口优化
    if (analysis.urgency > 60) {
      this.scheduleWindowOptimization(sessionKey);
    }
  }

  /**
   * 安排压缩任务
   */
  scheduleCompression(sessionKey) {
    setTimeout(async () => {
      try {
        const currentContext = await this.getCurrentContext(sessionKey);
        const targetSize = this.calculateTargetSize(sessionKey);
        
        const result = await this.compressor.compressContext(
          sessionKey,
          currentContext,
          targetSize
        );
        
        console.log(`✅ 智能压缩完成: ${sessionKey}`);
        this.recordOptimizationEvent(sessionKey, 'compression', result.report);
      } catch (error) {
        console.error(`❌ 压缩失败: ${sessionKey}`, error);
      }
    }, 1000); // 1秒后执行
  }

  /**
   * 安排窗口优化
   */
  scheduleWindowOptimization(sessionKey) {
    setTimeout(async () => {
      try {
        await this.windowManager.optimizeWindow(sessionKey);
        console.log(`✅ 窗口优化完成: ${sessionKey}`);
      } catch (error) {
        console.error(`❌ 窗口优化失败: ${sessionKey}`, error);
      }
    }, 2000); // 2秒后执行
  }

  /**
   * 启动定期优化
   */
  startPeriodicOptimization() {
    // 定期窗口优化
    setInterval(() => {
      this.performWindowOptimization();
    }, INTEGRATION_CONFIG.windowOptimizationInterval);
    
    // 定期健康检查
    setInterval(() => {
      this.performHealthCheck();
    }, INTEGRATION_CONFIG.monitoringInterval * 2);
  }

  /**
   * 执行窗口优化
   */
  async performWindowOptimization() {
    const activeSessions = this.getActiveSessions();
    
    for (const sessionKey of activeSessions) {
      try {
        await this.windowManager.optimizeWindow(sessionKey);
      } catch (error) {
        console.error(`❌ 窗口优化异常: ${sessionKey}`, error);
      }
    }
  }

  /**
   * 执行健康检查
   */
  performHealthCheck() {
    const activeSessions = this.getActiveSessions();
    
    for (const sessionKey of activeSessions) {
      const analysis = this.intelligentManager.intelligence.analyzeSessionPattern(sessionKey);
      
      if (analysis.urgency > 90) {
        console.log(`🚨 高优先级会话需要关注: ${sessionKey}`);
      }
    }
  }

  /**
   * 获取活跃会话列表
   */
  getActiveSessions() {
    // 从桥接状态中获取活跃会话
    return Object.keys(this.bridge.state.sessions || {});
  }

  /**
   * 获取当前上下文
   */
  async getCurrentContext(sessionKey) {
    // 从桥接状态中获取当前上下文
    const session = this.bridge.state.sessions[sessionKey];
    return session?.context || [];
  }

  /**
   * 计算目标压缩大小
   */
  calculateTargetSize(sessionKey) {
    const analysis = this.intelligentManager.intelligence.analyzeSessionPattern(sessionKey);
    const maxContextSize = this.getMaxContextSize(sessionKey);
    
    // 根据紧急程度调整压缩比例
    let compressionRatio = 0.5; // 默认压缩50%
    
    if (analysis.urgency > 80) {
      compressionRatio = 0.3; // 高紧急度压缩70%
    } else if (analysis.urgency > 60) {
      compressionRatio = 0.4; // 中紧急度压缩60%
    }
    
    return Math.floor(maxContextSize * compressionRatio);
  }

  /**
   * 获取最大上下文大小
   */
  getMaxContextSize(sessionKey) {
    const currentModel = this.windowManager.getCurrentModel(sessionKey);
    const config = this.windowManager.getCurrentWindowConfig(sessionKey);
    return config[currentModel] || 131072;
  }

  /**
   * 检查是否仍然超限
   */
  checkStillOverflow(compressedContext) {
    const maxSize = this.getMaxContextSize('default');
    return compressedContext.reduce((sum, msg) => sum + msg.content.length, 0) > maxSize;
  }

  /**
   * 检查是否在冷却期
   */
  isInCooldown(sessionKey) {
    const cooldowns = this.intelligentManager.intelligence.sessionMetrics.get(sessionKey)?.cooldowns || {};
    const lastCooldown = cooldowns[sessionKey];
    
    if (!lastCooldown) return false;
    
    return Date.now() - lastCooldown < INTEGRATION_CONFIG.cooldownPeriod;
  }

  /**
   * 设置冷却期
   */
  setCooldown(sessionKey) {
    const metrics = this.intelligentManager.intelligence.sessionMetrics.get(sessionKey) || {};
    if (!metrics.cooldowns) metrics.cooldowns = {};
    
    metrics.cooldowns[sessionKey] = Date.now();
    this.intelligentManager.intelligence.sessionMetrics.set(sessionKey, metrics);
  }

  /**
   * 记录优化事件
   */
  recordOptimizationEvent(sessionKey, type, data) {
    const event = {
      sessionKey,
      type,
      data,
      timestamp: Date.now()
    };
    
    this.optimizationHistory.push(event);
    
    // 保留最近1000次记录
    if (this.optimizationHistory.length > 1000) {
      this.optimizationHistory.shift();
    }
    
    if (INTEGRATION_CONFIG.debug) {
      console.log('📊 优化事件:', event);
    }
  }

  /**
   * 获取优化报告
   */
  getOptimizationReport() {
    const report = {
      totalEvents: this.optimizationHistory.length,
      sessionStats: {},
      typeStats: {},
      recentEvents: this.optimizationHistory.slice(-10),
      windowManagerReport: this.windowManager.getOptimizationReport()
    };
    
    // 统计各会话的事件
    for (const event of this.optimizationHistory) {
      if (!report.sessionStats[event.sessionKey]) {
        report.sessionStats[event.sessionKey] = 0;
      }
      report.sessionStats[event.sessionKey]++;
      
      if (!report.typeStats[event.type]) {
        report.typeStats[event.type] = 0;
      }
      report.typeStats[event.type]++;
    }
    
    return report;
  }

  /**
   * 获取会话状态
   */
  getSessionStatus(sessionKey) {
    const metrics = this.intelligentManager.intelligence.sessionMetrics.get(sessionKey);
    const advice = this.intelligentManager.intelligence.getPredictiveRotationAdvice(sessionKey);
    const windowAnalysis = this.windowManager.getWindowUtilizationAnalysis(sessionKey);
    
    return {
      sessionKey,
      metrics,
      advice,
      windowAnalysis,
      lastOptimization: this.optimizationHistory
        .filter(e => e.sessionKey === sessionKey)
        .sort((a, b) => b.timestamp - a.timestamp)[0]
    };
  }
}

// 导出模块
export { IntelligentSessionIntegration, INTEGRATION_CONFIG };

// 集成到桥接的示例
/*
// 在 bridge.js 中添加：
import { IntelligentSessionIntegration } from '../src/intelligent-session-integration.mjs';

// 在桥接初始化时：
const intelligentIntegration = new IntelligentSessionIntegration(this);
intelligentIntegration.startIntelligentManagement();

// 在上下文超限处理中替换现有逻辑：
if (isOverflow1261(key)) {
  // 替换为智能处理
  await intelligentIntegration.handleContextOverflow(key);
}
*/