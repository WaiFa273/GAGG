/**
 * 打包成 .gagg（zip: manifest.json + questions.jsonl + img/）
 * 用法: node tools/build-pack.mjs marxism
 */
import fs from 'node:fs';
import path from 'node:path';

// 优先用 node_modules 里的 fflate；独立分发包里没有依赖，退回内置副本
let zipSync;
let strToU8;
try {
  ({ strToU8, zipSync } = await import('fflate'));
} catch {
  ({ strToU8, zipSync } = await import('./lib/fflate.mjs'));
}

const course = process.argv[2];
if (!course) {
  console.error('用法: node tools/build-pack.mjs <course>');
  process.exit(1);
}

const dir = path.join('content', course);
const qFile = path.join(dir, 'questions.jsonl');
const metaFile = path.join(dir, 'pack.json');
if (!fs.existsSync(qFile) || !fs.existsSync(metaFile)) {
  console.error(`缺少 ${qFile} 或 ${metaFile}，先跑 xlsx2jsonl`);
  process.exit(1);
}

const jsonl = fs.readFileSync(qFile, 'utf8');
const count = jsonl.split('\n').filter((l) => l.trim()).length;
const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));

const manifest = {
  format: 'gagg/1',
  packId: meta.packId,
  title: meta.title,
  course: meta.course,
  version: meta.version,
  groupSize: meta.groupSize ?? 50,
  count,
  createdAt: new Date().toISOString(),
};

const files = {
  'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
  'questions.jsonl': strToU8(jsonl),
};

// 分组定义（可选）：内容形如 [{groupNo, questionIds, title?}]
let groupCount = 0;
const groupFile = path.join(dir, 'groups.json');
if (fs.existsSync(groupFile)) {
  const defs = JSON.parse(fs.readFileSync(groupFile, 'utf8'));
  if (Array.isArray(defs) && defs.length) {
    files['groups.json'] = strToU8(JSON.stringify(defs, null, 2));
    groupCount = defs.length;
  }
}

let imgCount = 0;
const imgDir = path.join(dir, 'img');
if (fs.existsSync(imgDir)) {
  for (const f of fs.readdirSync(imgDir)) {
    const p = path.join(imgDir, f);
    if (!fs.statSync(p).isFile()) continue;
    files[`img/${f}`] = new Uint8Array(fs.readFileSync(p));
    imgCount += 1;
  }
}

const out = zipSync(files, { level: 6 });
const outFile = path.join('content', `${course}.gagg`);
fs.writeFileSync(outFile, out);

const kb = (n) => (n / 1024).toFixed(1) + ' KB';
console.log(`打包完成 → ${outFile}`);
console.log(
  `  ${manifest.title} v${manifest.version} · ${count} 题 · ${groupCount ? `${groupCount} 组 · ` : ''}${imgCount} 张图 · ${kb(out.length)}`,
);
