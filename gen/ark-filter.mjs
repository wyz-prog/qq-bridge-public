import fs from 'fs';
const d = JSON.parse(fs.readFileSync('/home/user/AppData/Local/Temp/ark-models.json', 'utf8'));
const all = d.data || [];
console.log('总模型数:', all.length);
console.log('=== doubao/seed 对话模型（排除向量/视频/绘图） ===');
for (const m of all) {
  const id = m.id || '';
  if (/doubao|seed/i.test(id) && !/embedding|seedance|seedream/i.test(id)) {
    const im = m.input_modalities || m.modalities || m.inputModality || '';
    console.log(id, '|', JSON.stringify(im).slice(0, 90));
  }
}
