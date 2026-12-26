#!/usr/bin/env node

/**
 * 验证记忆空间配置和状态
 */

import fs from 'fs'
import path from 'path'

const __dirname = path.dirname(process.argv[1])

// 检查 mnemon 配置
function checkMnemonConfig() {
  console.log('🔍 检查 mnemon 插件配置...')
  
  const configPath = '/home/user/.dsh/profiles/desktop/cordis.patch.yml'
  
  try {
    const content = fs.readFileSync(configPath, 'utf8')
    const mnemonMatch = content.match(/- id: mnemon[\s\S]*?config:\s*\{([\s\S]*?)\}/)
    
    if (mnemonMatch) {
      console.log('✅ mnemon 插件已配置')
      console.log('   - ID: mnemon')
      console.log('   - 名称: dsh-mnemon')
      
      // 提取配置项
      const configContent = mnemonMatch[1]
      const enabled = configContent.includes('enabled: true')
      const embedding = configContent.includes('embedding: enabled: true')
      const recallMode = configContent.match(/recallMode:\s*(\w+)/)?.[1] || 'unknown'
      const writebackMode = configContent.match(/writebackMode:\s*(\w+)/)?.[1] || 'unknown'
      const storageScope = configContent.match(/storageScope:\s*(\w+)/)?.[1] || 'unknown'
      
      console.log(`   - 向量嵌入: ${enabled ? '✅ 已启用' : '❌ 未启用'}`)
      console.log(`   - 回忆模式: ${recallMode}`)
      console.log(`   - 写入模式: ${writebackMode}`)
      console.log(`   - 存储范围: ${storageScope}`)
      
      return { enabled, embedding, recallMode, writebackMode, storageScope }
    } else {
      console.log('❌ mnemon 插件配置未找到')
      return null
    }
  } catch (error) {
    console.log('❌ 无法读取配置文件:', error.message)
    return null
  }
}

// 检查 Ollama 服务
function checkOllamaService() {
  console.log('\n🔍 检查 Ollama 向量服务...')
  
  const configPath = '/home/user/.dsh/profiles/desktop/cordis.patch.yml'
  
  try {
    const content = fs.readFileSync(configPath, 'utf8')
    const embeddingMatch = content.match(/embedding:\s*\{[\s\S]*?\}/)
    
    if (embeddingMatch) {
      const endpointMatch = embeddingMatch[0].match(/endpoint:\s*([^,\s]+)/)
      const modelMatch = embeddingMatch[0].match(/model:\s*([^,\s]+)/)
      
      if (endpointMatch && modelMatch) {
        const endpoint = endpointMatch[1].replace(/['"]/g, '')
        const model = modelMatch[1].replace(/['"]/g, '')
        
        console.log(`   - 端点: ${endpoint}`)
        console.log(`   - 模型: ${model}`)
        
        // 检查服务是否可用
        const { exec } = require('child_process')
        exec(`curl -s ${endpoint}/api/tags`, (error, stdout, stderr) => {
          if (error) {
            console.log(`   - 服务状态: ❌ 无法连接 (${error.message})`)
          } else {
            try {
              const response = JSON.parse(stdout)
              const models = response.models?.map(m => m.name) || []
              console.log(`   - 服务状态: ✅ 运行中`)
              console.log(`   - 可用模型: ${models.includes(model) ? `✅ ${model}` : `❌ ${model} (未安装)`}`)
            } catch (parseError) {
              console.log(`   - 服务状态: ⚠️ 响应异常`)
            }
          }
        })
        
        return { endpoint, model }
      }
    }
    
    console.log('❌ 向量配置未找到')
    return null
  } catch (error) {
    console.log('❌ 无法读取配置文件:', error.message)
    return null
  }
}

// 检查存储目录
function checkStorageDirectories() {
  console.log('\n🔍 检查记忆存储目录...')
  
  const storageDirs = [
    '/home/user/.dsh/storages/mnemon',
    '/home/user/.dsh/storages/mnemon/shared',
    '/home/user/.dsh/storages/mnemon/private'
  ]
  
  storageDirs.forEach(dir => {
    try {
      if (fs.existsSync(dir)) {
        const files = fs.readdirSync(dir)
        console.log(`   - ${dir}: ✅ 存在 (${files.length} 个文件)`)
      } else {
        console.log(`   - ${dir}: ❌ 不存在`)
      }
    } catch (error) {
      console.log(`   - ${dir}: ❌ 无法访问 (${error.message})`)
    }
  })
}

// 检查当前记忆状态
function checkCurrentMemoryStatus() {
  console.log('\n🔍 检查当前记忆状态...')
  
  try {
    // 检查运行时记忆
    const runtimeMemoryPath = '/home/user/.dsh/storages/mnemon/runtime-memory.json'
    if (fs.existsSync(runtimeMemoryPath)) {
      const content = fs.readFileSync(runtimeMemoryPath, 'utf8')
      const memory = JSON.parse(content)
      console.log(`   - 运行时记忆: ✅ 存在 (${Object.keys(memory).length} 个条目)`)
    } else {
      console.log('   - 运行时记忆: ❌ 不存在')
    }
    
    // 检查记忆体
    const bodiesPath = '/home/user/.dsh/storages/mnemon/memory-bodies'
    if (fs.existsSync(bodiesPath)) {
      const bodies = fs.readdirSync(bodiesPath)
      console.log(`   - 记忆体: ✅ 存在 (${bodies.length} 个)`)
      
      // 检查共享记忆体
      const sharedPath = path.join(bodiesPath, 'shared')
      if (fs.existsSync(sharedPath)) {
        const sharedFiles = fs.readdirSync(sharedPath)
        console.log(`   - 共享记忆: ✅ 存在 (${sharedFiles.length} 个文件)`)
      }
      
      // 检查私有记忆体
      const privatePath = path.join(bodiesPath, 'private')
      if (fs.existsSync(privatePath)) {
        const privateFiles = fs.readdirSync(privatePath)
        console.log(`   - 私有记忆: ✅ 存在 (${privateFiles.length} 个文件)`)
      }
    } else {
      console.log('   - 记忆体: ❌ 不存在')
    }
    
  } catch (error) {
    console.log(`   - 记忆状态检查失败: ${error.message}`)
  }
}

// 生成记忆空间使用建议
function generateUsageSuggestions() {
  console.log('\n💡 记忆空间使用建议...')
  
  console.log('1. 长尾记忆管理:')
  console.log('   - 使用 mnemon_remember 记录重要但当前不活跃的信息')
  console.log('   - 使用 mnemon_recall 按需检索，而不是每轮都注入')
  console.log('   - 定期使用 mnemon_status 查看记忆内容')
  
  console.log('\n2. 记忆分类建议:')
  console.log('   - shared: 群聊相关、跨会话共享的信息')
  console.log('   - private: 私人信息、个人偏好、特定会话内容')
  
  console.log('\n3. 记忆卫生:')
  console.log('   - 过期或不再相关的记忆及时删除')
  console.log('   - 避免重复记录相同信息')
  console.log('   - 保持记忆条目简洁明了')
}

// 主函数
function main() {
  console.log('🚀 开始验证记忆空间配置和状态\n')
  
  try {
    // 1. 检查 mnemon 配置
    const config = checkMnemonConfig()
    
    // 2. 检查 Ollama 服务
    const ollama = checkOllamaService()
    
    // 3. 检查存储目录
    checkStorageDirectories()
    
    // 4. 检查当前记忆状态
    checkCurrentMemoryStatus()
    
    // 5. 生成使用建议
    generateUsageSuggestions()
    
    console.log('\n✅ 验证完成!')
    
  } catch (error) {
    console.error('❌ 验证过程中出现错误:', error)
    process.exit(1)
  }
}

// 运行主函数
main()