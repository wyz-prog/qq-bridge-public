#!/usr/bin/env node

/**
 * 简化的记忆空间状态检查
 */

import fs from 'fs'
import path from 'path'

console.log('🚀 检查记忆空间状态\n')

// 检查配置文件
const configPath = '/home/user/.dsh/profiles/desktop/cordis.patch.yml'
try {
  const content = fs.readFileSync(configPath, 'utf8')
  if (content.includes('id: mnemon')) {
    console.log('✅ mnemon 插件已配置')
    
    // 检查关键配置
    const hasEmbedding = content.includes('embedding:') && content.includes('enabled: true')
    const hasOllama = content.includes('endpoint: http://127.0.0.1:11434')
    const hasRecallMode = content.includes('recallMode: guided')
    
    console.log(`   - 向量嵌入: ${hasEmbedding ? '✅ 已启用' : '❌ 未启用'}`)
    console.log(`   - Ollama 端点: ${hasOllama ? '✅ 已配置' : '❌ 未配置'}`)
    console.log(`   - 回忆模式: ${hasRecallMode ? '✅ guided' : '❌ 其他模式'}`)
  } else {
    console.log('❌ mnemon 插件未配置')
  }
} catch (error) {
  console.log(`❌ 无法读取配置文件: ${error.message}`)
}

// 检查存储目录
const storageBase = '/home/user/.dsh/storages/mnemon'
try {
  if (fs.existsSync(storageBase)) {
    console.log('\n✅ 记忆存储目录存在')
    const items = fs.readdirSync(storageBase)
    console.log(`   - 目录项: ${items.join(', ')}`)
    
    // 检查子目录
    ['shared', 'private'].forEach(dir => {
      const dirPath = path.join(storageBase, dir)
      if (fs.existsSync(dirPath)) {
        const files = fs.readdirSync(dirPath)
        console.log(`   - ${dir}: ${files.length} 个文件`)
      }
    })
  } else {
    console.log('\n❌ 记忆存储目录不存在')
    console.log('   - 这可能是正常的，记忆空间会在首次使用时创建')
  }
} catch (error) {
  console.log(`\n❌ 无法检查存储目录: ${error.message}`)
}

// 检查 Ollama 服务
console.log('\n🔍 检查 Ollama 向量服务...')
import { exec } from 'child_process'
exec('curl -s http://127.0.0.1:11434/api/tags', (error, stdout, stderr) => {
  if (error) {
    console.log(`   - Ollama 状态: ❌ 无法连接 (${error.message})`)
    console.log('   - 建议: 确保 Ollama 服务正在运行')
  } else {
    try {
      const response = JSON.parse(stdout)
      const models = response.models?.map(m => m.name) || []
      console.log(`   - Ollama 状态: ✅ 运行中`)
      console.log(`   - 已安装模型: ${models.join(', ') || '无'}`)
      
      if (!models.includes('nomic-embed-text')) {
        console.log('   - ⚠️ nomic-embed-text 模型未安装')
        console.log('   - 建议: 运行 ollama pull nomic-embed-text')
      }
    } catch (parseError) {
      console.log(`   - Ollama 状态: ⚠️ 响应异常`)
    }
  }
})

console.log('\n💡 记忆空间使用说明:')
console.log('1. mnemon 插件已配置，支持向量嵌入和按需检索')
console.log('2. 长尾记忆会存储在 ~/.dsh/storages/mnemon/ 目录下')
console.log('3. 使用 mnemon_remember 记录重要信息')
console.log('4. 使用 mnemon_recall 按需检索，减少上下文占用')
console.log('5. 共享记忆 (shared) 跨会话使用，私有记忆 (private) 仅限当前会话')