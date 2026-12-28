// DSH会话智能管理优化方案
// 
// 当前问题：
// 1. 被动响应1261错误，缺乏预测性
// 2. 固定轮换间隔，不考虑使用模式
// 3. 压缩策略不够精细
//
// 优化方案：
// 1. 基于使用频率的动态轮换
// 2. 上下文使用率监控
// 3. 分层压缩策略
// 4. 智能窗口管理

/**
 * 智能会话状态分析
 */
import { venueOf } from '../bridge-pure-utils-misc.js';

class SessionIntelligence {
  constructor() {
    this.sessionMetrics = new Map();
    this.compressionHistory = new Map();
    this.predictiveRotation = new Map();
  }

  /**
   * 分析会话使用模式
   */
  analyzeSessionPattern(key) {
    const metrics = this.sessionMetrics.get(key) || {
      messageCount: 0,
      avgMessageLength: 0,
      contextGrowthRate: 0,
      lastActivity: Date.now(),
      peakContextUsage: 0,
      compressionEvents: 0
    };

    // 计算使用频率
    const timeSinceLastActivity = Date.now() - metrics.lastActivity;
    const activityScore = Math.max(0, 100 - timeSinceLastActivity / 60000); // 分钟衰减
    
    // 计算上下文压力指数
    const contextPressure = this.calculateContextPressure(key);
    
    return {
      ...metrics,
      activityScore,
      contextPressure,
      urgency: this.calculateUrgency(metrics, contextPressure)
    };
  }

  /**
   * 计算上下文压力指数
   */
  calculateContextPressure(key) {
    // 基于当前上下文大小、增长速度和历史压缩事件
    const currentContext = this.getCurrentContextSize(key);
    const growthRate = this.getContextGrowthRate(key);
    const compressionCount = this.getCompressionCount(key);
    
    // 压力指数 = (当前使用率/100) + (增长速度系数) + (压缩压力系数)
    const usageRatio = currentContext / this.getMaxContextSize(key);
    const growthPressure = Math.min(1, growthRate / 1000); // 每千tokens增长
    const compressionPressure = Math.min(1, compressionCount / 10); // 10次压缩为满压
    
    return (usageRatio * 0.5) + (growthPressure * 0.3) + (compressionPressure * 0.2);
  }

  /**
   * 计算紧急程度
   */
  calculateUrgency(metrics, contextPressure) {
    let urgency = 0;
    
    // 基础紧急度
    urgency += contextPressure * 50;
    
    // 活跃度加成
    if (metrics.messageCount > 10) urgency += 10;
    if (metrics.avgMessageLength > 500) urgency += 15;
    
    // 增长速度加成
    if (metrics.contextGrowthRate > 2000) urgency += 20;
    
    return Math.min(100, urgency);
  }

  /**
   * 预测性轮换建议
   */
  getPredictiveRotationAdvice(key) {
    const analysis = this.analyzeSessionPattern(key);
    
    if (analysis.urgency > 80) {
      return {
        action: 'immediate_rotation',
        reason: '上下文压力极高，建议立即轮换',
        confidence: 0.9
      };
    }
    
    if (analysis.urgency > 60) {
      return {
        action: 'prepare_rotation',
        reason: '上下文压力较高，建议准备轮换',
        confidence: 0.7
      };
    }
    
    if (analysis.urgency > 40) {
      return {
        action: 'monitor',
        reason: '上下文压力中等，继续监控',
        confidence: 0.5
      };
    }
    
    return {
      action: 'normal',
      reason: '状态正常',
      confidence: 0.8
    };
  }

  /**
   * 分层压缩策略
   */
  getCompressionStrategy(key) {
    const analysis = this.analyzeSessionPattern(key);
    
    if (analysis.contextPressure > 0.8) {
      return {
        strategy: 'aggressive',
        priority: ['keep_recent_messages', 'keep_important_memory', 'keep_personality'],
        compressionRatio: 0.7
      };
    }
    
    if (analysis.contextPressure > 0.6) {
      return {
        strategy: 'balanced',
        priority: ['keep_recent_messages', 'keep_important_memory', 'compress_personality'],
        compressionRatio: 0.5
      };
    }
    
    return {
      strategy: 'conservative',
      priority: ['keep_recent_messages', 'compress_older_content'],
      compressionRatio: 0.3
    };
  }

  /**
   * 获取当前上下文大小
   */
  getCurrentContextSize(key) {
    const metrics = this.sessionMetrics.get(key);
    if (!metrics) return 0;
    
    // 基于消息数量和平均长度估算
    return metrics.messageCount * metrics.avgMessageLength;
  }

  /**
   * 获取最大上下文大小
   */
  getMaxContextSize(key) {
    // 根据会话类型设置不同的最大上下文限制
    const venue = venueOf(key);
    if (venue.isGroup) {
      return 100000; // 群聊最大100k tokens
    } else if (venue.isPrivate) {
      return 80000; // 私聊最大80k tokens
    }
    return 90000; // 默认90k tokens
  }

  /**
   * 获取上下文增长速度
   */
  getContextGrowthRate(key) {
    const metrics = this.sessionMetrics.get(key);
    if (!metrics) return 0;
    return metrics.contextGrowthRate || 0;
  }

  /**
   * 获取压缩次数
   */
  getCompressionCount(key) {
    const history = this.compressionHistory.get(key);
    if (!history) return 0;
    return history.length;
  }
}

/**
 * 动态轮换配置生成器
 */
class DynamicRotationConfig {
  constructor() {
    this.baseConfig = {
      groupMaxAgeMs: 2 * 60 * 60 * 1000,    // 基础2小时
      privateMaxAgeMs: 4 * 60 * 60 * 1000,   // 基础4小时
      minContextThreshold: 0.7,              // 70%使用率开始考虑轮换
      predictiveWindow: 30 * 60 * 1000       // 提前30分钟预测
    };
  }

  /**
   * 基于使用模式生成动态配置
   */
  generateDynamicConfig(key, intelligence) {
    const advice = intelligence.getPredictiveRotationAdvice(key);
    const metrics = intelligence.sessionMetrics.get(key) || {};
    
    let dynamicConfig = { ...this.baseConfig };
    
    // 根据使用频率调整
    const activityScore = metrics.messageCount / 100; // 每100条消息为活跃
    
    if (activityScore > 1) {
      // 高频使用：缩短轮换间隔
      dynamicConfig.groupMaxAgeMs = Math.max(60 * 60 * 1000, this.baseConfig.groupMaxAgeMs * 0.7);
      dynamicConfig.privateMaxAgeMs = Math.max(2 * 60 * 60 * 1000, this.baseConfig.privateMaxAgeMs * 0.7);
    } else if (activityScore < 0.1) {
      // 低频使用：延长轮换间隔
      dynamicConfig.groupMaxAgeMs = this.baseConfig.groupMaxAgeMs * 1.5;
      dynamicConfig.privateMaxAgeMs = this.baseConfig.privateMaxAgeMs * 1.5;
    }
    
    // 根据紧急程度调整
    if (advice.action === 'immediate_rotation') {
      dynamicConfig.groupMaxAgeMs = Math.min(30 * 60 * 1000, dynamicConfig.groupMaxAgeMs);
      dynamicConfig.privateMaxAgeMs = Math.min(60 * 60 * 1000, dynamicConfig.privateMaxAgeMs);
    }
    
    return {
      ...dynamicConfig,
      advice,
      timestamp: Date.now()
    };
  }
}

/**
 * 智能会话管理器
 */
class IntelligentSessionManager {
  constructor() {
    this.intelligence = new SessionIntelligence();
    this.configGenerator = new DynamicRotationConfig();
    this.monitoringInterval = null;
  }

  /**
   * 启动智能监控
   */
  startMonitoring(intervalMs = 60 * 1000) {
    this.monitoringInterval = setInterval(() => {
      this.performHealthCheck();
    }, intervalMs);
  }

  /**
   * 执行健康检查
   */
  performHealthCheck() {
    // 检查所有活跃会话
    const activeSessions = this.getActiveSessions();
    
    for (const key of activeSessions) {
      const advice = this.intelligence.getPredictiveRotationAdvice(key);
      
      if (advice.action === 'immediate_rotation') {
        this.executeImmediateRotation(key, advice);
      } else if (advice.action === 'prepare_rotation') {
        this.schedulePreparedRotation(key, advice);
      }
    }
  }

  /**
   * 执行立即轮换
   */
  executeImmediateRotation(key, advice) {
    console.log(`🚨 立即轮换触发 ${key}: ${advice.reason}`);
    
    // 执行轮换
    this.rotateSession(key);
    
    // 记录事件
    this.logRotationEvent(key, 'immediate', advice);
  }

  /**
   * 计划性轮换
   */
  schedulePreparedRotation(key, advice) {
    const delay = this.configGenerator.baseConfig.predictiveWindow;
    
    console.log(`⏰ 计划性轮换已安排 ${key}: ${advice.reason} (${delay}ms后执行)`);
    
    setTimeout(() => {
      this.rotateSession(key);
      this.logRotationEvent(key, 'scheduled', advice);
    }, delay);
  }

  /**
   * 执行会话轮换
   */
  async rotateSession(key) {
    try {
      // 1. 保存当前会话状态
      await this.saveSessionState(key);
      
      // 2. 执行轮换
      const response = await fetch(`http://localhost:3100/api/socialV2/retire`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key })
      });
      
      if (response.ok) {
        console.log(`✅ 会话轮换成功 ${key}`);
        
        // 3. 重置相关指标
        this.intelligence.sessionMetrics.delete(key);
        this.intelligence.compressionHistory.delete(key);
        
        return true;
      } else {
        console.error(`❌ 会话轮换失败 ${key}: ${response.statusText}`);
        return false;
      }
    } catch (error) {
      console.error(`❌ 会话轮换异常 ${key}:`, error);
      return false;
    }
  }

  /**
   * 记录轮换事件
   */
  logRotationEvent(key, type, advice) {
    const event = {
      key,
      type,
      reason: advice.reason,
      confidence: advice.confidence,
      timestamp: Date.now()
    };
    
    console.log('📊 轮换事件:', event);
  }

  /**
   * 获取活跃会话列表
   */
  getActiveSessions() {
    // 这里应该从实际会话状态中获取
    // 暂时返回示例数据
    return ['group:123456', 'private:<qq-id>'];
  }

  /**
   * 停止监控
   */
  stopMonitoring() {
    if (this.monitoringInterval) {
      clearInterval(this.monitoringInterval);
      this.monitoringInterval = null;
    }
  }
}

// 导出模块
export { IntelligentSessionManager, SessionIntelligence, DynamicRotationConfig };

// 使用示例
/*
const manager = new IntelligentSessionManager();
manager.startMonitoring();

// 在桥接中集成：
// 1. 替换现有的固定轮换逻辑
// 2. 添加上下文监控
// 3. 实现预测性轮换
// 4. 添加分层压缩策略
*/