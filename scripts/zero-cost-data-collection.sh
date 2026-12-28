#!/bin/bash

# 零成本数据收集自动化脚本
# 帮助学生快速收集GPT-SoVITS训练数据

echo "🎵 零成本数据收集自动化脚本"
echo "================================"

# 检查环境
echo "🔍 检查运行环境..."

# 检查Python
if command -v python3 &> /dev/null; then
    echo "✅ Python3: 已安装"
else
    echo "❌ Python3未安装，请先安装Python3"
    exit 1
fi

# 检查youtube-dl
if command -v youtube-dl &> /dev/null; then
    echo "✅ youtube-dl: 已安装"
else
    echo "⚠️  youtube-dl未安装，正在安装..."
    pip install youtube-dl
fi

# 检查FFmpeg
if command -v ffmpeg &> /dev/null; then
    echo "✅ FFmpeg: 已安装"
else
    echo "⚠️  FFmpeg未安装，请手动安装"
    echo "Windows: 下载FFmpeg并添加到PATH"
    echo "macOS: brew install ffmpeg"
    echo "Linux: sudo apt install ffmpeg"
fi

echo ""
echo "📁 创建数据收集目录结构..."

# 创建目录结构
mkdir -p recordings/{流行,民谣,古风}
mkdir -p youtube_downloads/{流行,民谣,古风}
mkdir -p free_audio_libraries/{Freesound,OpenGameArt,Musopen}
mkdir -p processed_data/{音频处理,数据标注}

echo "✅ 目录结构创建完成"
echo ""

echo "🎯 数据收集计划"
echo "================================"
echo ""
echo "📊 目标设定："
echo "- 总时长：至少4小时高质量音频"
echo "- 个人录制：2小时（50%）"
echo "- YouTube下载：1小时（25%）"
echo "- 免费音频库：1小时（25%）"
echo ""

echo "📅 时间安排："
echo "- 第1周：个人录制（至少5首歌曲）"
echo "- 第2周：YouTube下载（至少10个视频）"
echo "- 第3周：免费音频库（至少10个音频）"
echo "- 第4周：整理和验证"
echo ""

echo "🎵 推荐歌曲列表"
echo "================================"
echo ""
echo "🎤 流行歌曲："
echo "1. 小幸运 - 田馥甄"
echo "2. 演员 - 薛之谦"
echo "3. 告白气球 - 周杰伦"
echo "4. 像我这样的人 - 毛不易"
echo "5. 光年之外 - 邓紫棋"
echo ""
echo "🎤 民谣歌曲："
echo "1. 成都 - 赵雷"
echo "2. 南山南 - 马頔"
echo "3. 理想三旬 - 陈鸿宇"
echo "4. 董小姐 - 宋冬野"
echo "5. 斑马 - 许巍"
echo ""
echo "🎤 古风歌曲："
echo "1. 青花瓷 - 周杰伦"
echo "2. 卷珠帘 - 霍尊"
echo "3. 大鱼 - 周深"
echo "4. 红颜劫 - 姚贝娜"
echo "5. 千本樱 - 初音未来"
echo ""

echo "🎤 个人录制指南"
echo "================================"
echo ""
echo "📱 设备准备："
echo "- 录音设备：智能手机"
echo "- 监听设备：耳机"
echo "- 环境：安静房间"
echo ""
echo "🎯 录制技巧："
echo "1. 选择安静的环境"
echo "2. 保持适当的距离（30-50cm）"
echo "3. 自然演唱，情感投入"
echo "4. 录制多次，选择最佳版本"
echo "5. 确保无背景噪音"
echo ""
echo "📁 文件命名："
echo "格式：歌曲名_序号.wav"
echo "示例：小幸运_001.wav"
echo ""

echo "📹 YouTube下载指南"
echo "================================"
echo ""
echo "🔧 下载命令："
echo "单个视频：youtube-dl -x --audio-format wav \"视频链接\""
echo "批量下载：youtube-dl -x --audio-format wav -a \"视频列表.txt\""
echo ""
echo "🎯 搜索关键词："
echo "- 翻唱：\"歌曲名 翻唱\""
echo "- 教学：\"歌曲名 教学\""
echo "- 现场：\"歌曲名 现场\""
echo "- 直播：\"歌曲名 直播\""
echo ""
echo "📁 文件管理："
echo "格式：歌曲名_类型_序号.wav"
echo "示例：小幸运_翻唱_001.wav"
echo ""

echo "🎵 免费音频库指南"
echo "================================"
echo ""
echo "🌐 推荐网站："
echo "1. Freesound - freesound.org"
echo "2. OpenGameArt - opengameart.org"
echo "3. Free Music Archive - freemusicarchive.org"
echo "4. Musopen - musopen.org"
echo ""
echo "🎯 搜索关键词："
echo "- vocal, singing, voice"
echo "- 人声, 唱歌, 演唱"
echo "- acoustic, singer, song"
echo ""
echo "⚠️ 使用条款："
echo "- 仅用于个人学习研究"
echo "- 遵守版权和许可条款"
echo "- 正确标注来源"
echo ""

echo "🛠️ 音频处理工具"
echo "================================"
echo ""
echo "🎛️ Audacity使用步骤："
echo "1. 打开音频文件"
echo "2. 降噪处理（效果 → 降噪）"
echo "3. 音量标准化（效果 → 音量 → 音量标准化）"
echo "4. 剪辑处理（编辑 → 剪切）"
echo "5. 导出为WAV（文件 → 导出 → 导出为WAV）"
echo ""
echo "📝 标注指南："
echo "- 音高标注：使用Audacity音高分析"
echo "- 节奏标注：使用节拍器功能"
echo "- 文本对齐：将歌词与音频对齐"
echo ""

echo "📊 质量检查清单"
echo "================================"
echo ""
echo "✅ 音频质量检查："
echo "- [ ] 音频格式为WAV"
echo "- [ ] 采样率为48kHz"
echo "- [ ] 位深度为16bit"
echo "- [ ] 单声道"
echo "- [ ] 无背景噪音"
echo "- [ ] 音量适中（-12dB左右）"
echo "- [ ] 音准准确"
echo "- [ ] 节奏稳定"
echo "- [ ] 情感丰富"
echo ""
echo "✅ 文件管理检查："
echo "- [ ] 文件命名规范"
echo "- [ ] 目录结构清晰"
echo "- [ ] 多重备份"
echo "- [ ] 文件大小合适"
echo "- [ ] 元数据完整"
echo ""

echo "🚀 自动化脚本"
echo "================================"
echo ""
echo "📝 创建批量下载脚本..."

# 创建YouTube批量下载脚本
cat > batch_download_youtube.sh << 'EOF'
#!/bin/bash

# YouTube批量下载脚本

# 视频列表
videos=(
    "https://www.youtube.com/watch?v=视频1链接"
    "https://www.youtube.com/watch?v=视频2链接"
    "https://www.youtube.com/watch?v=视频3链接"
)

# 创建下载目录
mkdir -p youtube_downloads

# 下载视频
for video in "${videos[@]}"; do
    echo "正在下载: $video"
    youtube-dl -x --audio-format wav "$video"
    echo "下载完成: $video"
done

echo "批量下载完成！"
EOF

# 创建音频处理脚本
cat > process_audio.sh << 'EOF'
#!/bin/bash

# 音频处理脚本

# 创建处理目录
mkdir -p processed_data/音频处理

# 处理录制的音频
for file in recordings/**/*.wav; do
    if [ -f "$file" ]; then
        echo "正在处理: $file"
        # 这里可以添加音频处理命令
        # 例如：ffmpeg -i "$file" -af "highpass=f=80,lowpass=f=14000" "processed_data/音频处理/$(basename "$file")"
        echo "处理完成: $file"
    fi
done

echo "音频处理完成！"
EOF

# 创建数据统计脚本
cat > count_data.sh << 'EOF'
#!/bin/bash

# 数据统计脚本

echo "📊 数据收集统计"
echo "================================"

# 统计录制数据
echo "🎤 录制数据统计："
recorded_count=$(find recordings -name "*.wav" | wc -l)
recorded_duration=$(find recordings -name "*.wav" -exec soxi -D {} + 2>/dev/null | awk '{sum+=$1} END {print sum}')
echo "文件数量: $recorded_count"
echo "总时长: ${recorded_duration}秒"

# 统计YouTube数据
echo "📹 YouTube数据统计："
youtube_count=$(find youtube_downloads -name "*.wav" | wc -l)
youtube_duration=$(find youtube_downloads -name "*.wav" -exec soxi -D {} + 2>/dev/null | awk '{sum+=$1} END {print sum}')
echo "文件数量: $youtube_count"
echo "总时长: ${youtube_duration}秒"

# 统计免费库数据
echo "🎵 免费库数据统计："
library_count=$(find free_audio_libraries -name "*.wav" | wc -l)
library_duration=$(find free_audio_libraries -name "*.wav" -exec soxi -D {} + 2>/dev/null | awk '{sum+=$1} END {print sum}')
echo "文件数量: $library_count"
echo "总时长: ${library_duration}秒"

# 总计
echo "================================"
total_count=$((recorded_count + youtube_count + library_count))
total_duration=$(echo "$recorded_duration + $youtube_duration + $library_duration" | bc)
echo "📈 总计："
echo "文件数量: $total_count"
echo "总时长: ${total_duration}秒"

# 检查是否达到目标
target_hours=4
target_seconds=$((target_hours * 3600))
if (( $(echo "$total_duration >= $target_seconds" | bc -l) )); then
    echo "✅ 已达到目标：$target_hours小时"
else
    echo "⚠️  未达到目标：还需要 $((target_seconds - total_duration))秒"
fi
EOF

echo "✅ 自动化脚本创建完成"
echo ""

echo "📋 数据收集进度跟踪"
echo "================================"
echo ""
echo "创建进度跟踪文件："

# 创建进度跟踪文件
cat > progress_tracker.txt << EOF
🎵 GPT-SoVITS数据收集进度跟踪
================================

📅 第1周：个人录制
[ ] 录制小幸运
[ ] 录制演员
[ ] 录制告白气球
[ ] 录制像我这样的人
[ ] 录制光年之外
[ ] 完成时长：0/2小时

📅 第2周：YouTube下载
[ ] 下载小幸运翻唱
[ ] 下载演员翻唱
[ ] 下载告白气球翻唱
[ ] 下载像我这样的人翻唱
[ ] 下载光年之外翻唱
[ ] 完成时长：0/1小时

📅 第3周：免费音频库
[ ] 下载Freesound人声
[ ] 下载OpenGameArt音乐
[ ] 下载Musopen古典
[ ] 完成时长：0/1小时

📅 第4周：整理和验证
[ ] 音频处理
[ ] 数据标注
[ ] 质量检查
[ ] 备份数据

📊 总体进度：
- 总时长：0/4小时
- 完成度：0%
- 预计完成时间：第4周

🎯 下一步行动：
1. 开始第1周的个人录制
2. 每天录制1-2首歌曲
3. 定期更新进度
4. 确保音频质量

EOF

echo "✅ 进度跟踪文件创建完成"
echo ""

echo "🎉 零成本数据收集准备就绪！"
echo "================================"
echo ""
echo "📁 创建的文件："
echo "- batch_download_youtube.sh: YouTube批量下载脚本"
echo "- process_audio.sh: 音频处理脚本"
echo "- count_data.sh: 数据统计脚本"
echo "- progress_tracker.txt: 进度跟踪文件"
echo ""
echo "📂 创建的目录："
echo "- recordings/: 个人录制音频"
echo "- youtube_downloads/: YouTube下载音频"
echo "- free_audio_libraries/: 免费音频库"
echo "- processed_data/: 处理后的数据"
echo ""
echo "🚀 立即行动："
echo "1. 运行progress_tracker.txt跟踪进度"
echo "2. 开始第1周的个人录制"
echo "3. 使用batch_download_youtube.sh下载YouTube视频"
echo "4. 定期运行count_data.sh统计进度"
echo ""
echo "💡 提示："
echo "- 每天坚持录制，保持进度"
echo "- 注重音频质量，避免返工"
echo "- 定期备份重要数据"
echo "- 遇到问题及时解决"
echo ""
echo "🎵 祝您数据收集顺利！"

# 运行数据统计
echo ""
echo "📊 当前数据统计："
if [ -f count_data.sh ]; then
    bash count_data.sh
fi