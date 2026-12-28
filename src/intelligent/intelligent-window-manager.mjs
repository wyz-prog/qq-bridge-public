// 智能窗口管理优化
// 
// 当前问题：
// - 固定的模型窗口配置
// - 没有根据使用模式动态调整
// - 可能浪费或不足
//
// 优化方案：
// - 基于使用模式的动态窗口调整
// - 智能模型切换
// - 窗口使用率监控

/**
 * 智能窗口管理器
 */
class IntelligentWindowManager {
  constructor() {
    this.usageMetrics = new Map();
    this.windowConfig = {
      // 默认窗口配置
      defaults: {
        'longcat/LongCat-2.5-Preview': 1000000,
        'zhipu/glm-4.5-flash': 131072,
        'bailian/deepseek-v4.1-flash': 131072,
        'hfapi/hy3': 196608,
        'hfapi/glm-5.3-flash': 1000000,
        'deepseek-account/deepseek-flash': 131072
      },
      
      // 动态调整规则
      adjustmentRules: {
        // 高频使用：增加窗口
        highFrequency: {
          threshold: 50, // 每小时50条消息
          multiplier: 1.2
        },
        
        // 低频使用：减少窗口
        lowFrequency: {
          threshold: 5, // 每小时5条消息
          multiplier: 0.8
        },
        
        // 大消息模式：增加窗口
        largeMessageMode: {
          threshold: 2000, // 平均消息长度
          multiplier: 1.3
        },
        
        // 小消息模式：减少窗口
        smallMessageMode: {
          threshold: 100, // 平均消息长度
          multiplier: 0.9
        }
      }
    };
    
    this.usageMetrics = new Map();
    this.windowHistory = new Map();
  }

  /**
   * 获取当前窗口配置
   */
  getCurrentWindowConfig(sessionKey) {
    const metrics = this.getSessionMetrics(sessionKey);
    const baseConfig = { ...this.windowConfig.defaults };
    
    // 应用动态调整
    const adjustedConfig = this.applyDynamicAdjustments(baseConfig, metrics);
    
    return adjustedConfig;
  }

  /**
   * 获取会话使用指标
   */
  getSessionMetrics(sessionKey) {
    const now = Date.now();
    const metrics = this.usageMetrics.get(sessionKey) || {
      messageCount: 0,
      totalMessageLength: 0,
      startTime: now,
      lastActivity: now,
      contextGrowth: [],
      windowUtilization: []
    };
    
    // 计算使用频率
    const timeSpan = now - metrics.startTime;
    const messagesPerHour = (metrics.messageCount / timeSpan) * 3600000;
    
    // 计算平均消息长度
    const avgMessageLength = metrics.totalMessageLength / metrics.messageCount || 0;
    
    return {
      ...metrics,
      messagesPerHour,
      avgMessageLength,
      timeSpan
    };
  }

  /**
   * 应用动态调整
   */
  applyDynamicAdjustments(baseConfig, metrics) {
    const adjusted = { ...baseConfig };
    
    // 高频使用调整
    if (metrics.messagesPerHour > this.windowConfig.adjustmentRules.highFrequency.threshold) {
      for (const [model, window] of Object.entries(adjusted)) {
        adjusted[model] = Math.floor(window * this.windowConfig.adjustmentRules.highFrequency.multiplier);
      }
    }
    
    // 低频使用调整
    if (metrics.messagesPerHour < this.windowConfig.adjustmentRules.lowFrequency.threshold) {
      for (const [model, window] of Object.entries(adjusted)) {
        adjusted[model] = Math.floor(window * this.windowConfig.adjustmentRules.lowFrequency.multiplier);
      }
    }
    
    // 大消息模式调整
    if (metrics.avgMessageLength > this.windowConfig.adjustmentRules.largeMessageMode.threshold) {
      for (const [model, window] of Object.entries(adjusted)) {
        adjusted[model] = Math.floor(window * this.windowConfig.adjustmentRules.largeMessageMode.multiplier);
      }
    }
    
    // 小消息模式调整
    if (metrics.avgMessageLength < this.windowConfig.adjustmentRules.smallMessageMode.threshold) {
      for (const [model, window] of Object.entries(adjusted)) {
        adjusted[model] = Math.floor(window * this.windowConfig.adjustmentRules.smallMessageMode.multiplier);
      }
    }
    
    return adjusted;
  }

  /**
   * 更新使用指标
   */
  updateUsageMetrics(sessionKey, message) {
    const now = Date.now();
    const metrics = this.getSessionMetrics(sessionKey);
    
    // 更新消息计数
    metrics.messageCount += 1;
    metrics.totalMessageLength += message.content.length;
    metrics.lastActivity = now;
    
    // 记录上下文增长
    metrics.contextGrowth.push({
      timestamp: now,
      messageLength: message.content.length,
      cumulativeLength: metrics.totalMessageLength
    });
    
    // 保持最近100条记录
    if (metrics.contextGrowth.length > 100) {
      metrics.contextGrowth = metrics.contextGrowth.slice(-100);
    }
    
    // 保存更新后的指标
    this.usageMetrics.set(sessionKey, metrics);
  }

  /**
   * 获取窗口使用率分析
   */
  getWindowUtilizationAnalysis(sessionKey) {
    const metrics = this.getSessionMetrics(sessionKey);
    const currentConfig = this.getCurrentWindowConfig(sessionKey);
    
    // 获取当前使用的模型和窗口
    const currentModel = this.getCurrentModel(sessionKey);
    const currentWindow = currentConfig[currentModel] || 131072;
    
    // 计算使用率
    const currentContextSize = this.getCurrentContextSize(sessionKey);
    const utilizationRate = currentContextSize / currentWindow;
    
    // 预测未来使用
    const projectedUtilization = this.projectFutureUtilization(sessionKey, metrics, currentWindow);
    
    return {
      currentModel,
      currentWindow,
      currentContextSize,
      utilizationRate,
      projectedUtilization,
      trend: this.calculateUtilizationTrend(metrics),
      recommendation: this.getRecommendation(utilizationRate, projectedUtilization)
    };
  }

  /**
   * 获取当前使用的模型
   */
  getCurrentModel(sessionKey) {
    // 这里应该从实际会话状态中获取
    // 暂时返回默认值
    return 'zhipu/glm-4.5-flash';
  }

  /**
   * 获取当前上下文大小
   */
  getCurrentContextSize(sessionKey) {
    const metrics = this.getSessionMetrics(sessionKey);
    return metrics.totalMessageLength;
  }

  /**
   * 预测未来使用情况
   */
  projectFutureUtilization(sessionKey, metrics, currentWindow) {
    if (metrics.contextGrowth.length < 2) {
      return {
        projectedUtilization: 0,
        timeToFull: Infinity,
        confidence: 0
      };
    }
    
    // 计算增长趋势
    const recentGrowth = metrics.contextGrowth.slice(-10);
    const avgGrowthPerMessage = recentGrowth.reduce((sum, item, index) => {
      if (index === 0) return 0;
      return sum + (item.cumulativeLength - recentGrowth[index - 1].cumulativeLength);
    }, 0) / recentGrowth.length;
    
    // 预测达到窗口上限的时间
    const remainingSpace = currentWindow - this.getCurrentContextSize(sessionKey);
    const messagesToFull = remainingSpace / avgGrowthPerMessage;
    const timeToFull = messagesToFull * (3600000 / metrics.messagesPerHour); // 转换为毫秒
    
    return {
      projectedUtilization: Math.min(1, this.getCurrentContextSize(sessionKey) / currentWindow + avgGrowthPerMessage * 10 / currentWindow),
      timeToFull,
      confidence: Math.min(1, recentGrowth.length / 20)
    };
  }

  /**
   * 计算使用率趋势
   */
  calculateUtilizationTrend(metrics) {
    if (metrics.contextGrowth.length < 5) {
      return 'stable';
    }
    
    const recent = metrics.contextGrowth.slice(-5);
    const older = metrics.contextGrowth.slice(-10, -5);
    
    const recentAvg = recent.reduce((sum, item) => sum + item.cumulativeLength, 0) / recent.length;
    const olderAvg = older.reduce((sum, item) => sum + item.cumulativeLength, 0) / older.length;
    
    if (recentAvg > olderAvg * 1.1) {
      return 'increasing';
    } else if (recentAvg < olderAvg * 0.9) {
      return 'decreasing';
    } else {
      return 'stable';
    }
  }

  /**
   * 获取优化建议
   */
  getRecommendation(currentUtilization, projectedUtilization) {
    if (currentUtilization > 0.8) {
      return {
        action: 'increase_window',
        reason: '当前使用率过高，建议增加窗口',
        urgency: 'high'
      };
    }
    
    if (projectedUtilization.projectedUtilization > 0.9) {
      return {
        action: 'prepare_increase',
        reason: '预计很快达到窗口上限，建议准备增加窗口',
        urgency: 'medium'
      };
    }
    
    if (currentUtilization < 0.3 && projectedUtilization.projectedUtilization < 0.5) {
      return {
        action: 'decrease_window',
        reason: '使用率较低，可以考虑减少窗口',
        urgency: 'low'
      };
    }
    
    return {
      action: 'maintain',
      reason: '当前窗口配置合适',
      urgency: 'none'
    };
  }

  /**
   * 执行窗口优化
   */
  async optimizeWindow(sessionKey) {
    const analysis = this.getWindowUtilizationAnalysis(sessionKey);
    const recommendation = analysis.recommendation;
    
    console.log(`📊 窗口优化分析 ${sessionKey}:`, analysis);
    
    switch (recommendation.action) {
      case 'increase_window':
        await this.increaseWindow(sessionKey, recommendation);
        break;
        
      case 'prepare_increase':
        await this.prepareWindowIncrease(sessionKey, recommendation);
        break;
        
      case 'decrease_window':
        await this.decreaseWindow(sessionKey, recommendation);
        break;
        
      default:
        console.log(`✅ 窗口配置合适 ${sessionKey}`);
    }
  }

  /**
   * 增加窗口
   */
  async increaseWindow(sessionKey, recommendation) {
    const currentModel = this.getCurrentModel(sessionKey);
    const newWindow = Math.floor(this.windowConfig.defaults[currentModel] * 1.5);
    
    console.log(`📈 增加窗口 ${sessionKey}: ${currentModel} ${this.windowConfig.defaults[currentModel]} -> ${newWindow}`);
    
    // 这里应该实际更新窗口配置
    // 暂时记录日志
    this.recordWindowChange(sessionKey, currentModel, this.windowConfig.defaults[currentModel], newWindow, recommendation);
  }

  /**
   * 准备增加窗口
   */
  async prepareWindowIncrease(sessionKey, recommendation) {
    console.log(`⏰ 准备增加窗口 ${sessionKey}: ${recommendation.reason}`);
    
    // 可以提前加载更大的模型或准备资源
    this.recordWindowChange(sessionKey, 'preparing', 0, 0, recommendation);
  }

  /**
   * 减少窗口
   */
  async decreaseWindow(sessionKey, recommendation) {
    const currentModel = this.getCurrentModel(sessionKey);
    const newWindow = Math.floor(this.windowConfig.defaults[currentModel] * 0.8);
    
    console.log(`📉 减少窗口 ${sessionKey}: ${currentModel} ${this.windowConfig.defaults[currentModel]} -> ${newWindow}`);
    
    this.recordWindowChange(sessionKey, currentModel, this.windowConfig.defaults[currentModel], newWindow, recommendation);
  }

  /**
   * 记录窗口变更
   */
  recordWindowChange(sessionKey, model, oldWindow, newWindow, recommendation) {
    const change = {
      sessionKey,
      model,
      oldWindow,
      newWindow,
      reason: recommendation.reason,
      timestamp: Date.now()
    };
    
    const history = this.windowHistory.get(sessionKey) || [];
    history.push(change);
    
    // 保留最近50次记录
    if (history.length > 50) {
      history.shift();
    }
    
    this.windowHistory.set(sessionKey, history);
    
    console.log('📝 窗口变更记录:', change);
  }

  /**
   * 获取窗口优化报告
   */
  getOptimizationReport() {
    const report = {
      totalSessions: this.usageMetrics.size,
      averageUtilization: 0,
      recommendations: [],
      windowChanges: 0
    };
    
    let totalUtilization = 0;
    const activeSessions = [];
    
    for (const [sessionKey, _metrics] of this.usageMetrics) {
      const analysis = this.getWindowUtilizationAnalysis(sessionKey);
      totalUtilization += analysis.utilizationRate;
      activeSessions.push({ sessionKey, analysis });
    }
    
    report.averageUtilization = totalUtilization / this.usageMetrics.size;
    
    // 生成建议
    for (const session of activeSessions) {
      const recommendation = session.analysis.recommendation;
      if (recommendation.action !== 'maintain') {
        report.recommendations.push({
          sessionKey: session.sessionKey,
          ...recommendation
        });
      }
    }
    
    // 统计窗口变更次数
    for (const history of this.windowHistory.values()) {
      report.windowChanges += history.length;
    }
    
    return report;
  }
}

// 导出模块
export { IntelligentWindowManager };

// 使用示例
/*
const windowManager = new IntelligentWindowManager();
const config = windowManager.getCurrentWindowConfig('session-123');
windowManager.updateUsageMetrics('session-123', { content: '测试消息', length: 100 });
const analysis = windowManager.getWindowUtilizationAnalysis('session-123');
await windowManager.optimizeWindow('session-123');
const report = windowManager.getOptimizationReport();
*/