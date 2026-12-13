/**
 * 生成可分发的「题库录入工具」独立压缩包
 *   node tools/make-dist.mjs
 * 产物：dist-gagg-ingest.zip（内含 gagg-ingest/ 目录）
 */
import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from './lib/fflate.mjs';

const ROOT = process.cwd();
const PKG = 'gagg-ingest';
const files = {};

function add(relPath, content) {
  const inZip = `${PKG}/${relPath.replace(/\\/g, '/')}`;
  files[inZip] = typeof content === 'string' ? strToU8(content) : new Uint8Array(content);
}

function addFile(relPath) {
  const abs = path.join(ROOT, relPath);
  if (!fs.existsSync(abs)) {
    console.warn(`跳过（不存在）: ${relPath}`);
    return;
  }
  add(relPath, fs.readFileSync(abs));
}

/* ---------- 手册：去掉与本项目 App 相关的内容 ---------- */
let guide = fs.readFileSync(path.join(ROOT, 'docs/INGEST.md'), 'utf8');

// 去掉本地绝对路径
guide = guide.replace(/^> 工作目录：.*\n/m, '');

// 第 1 节的“需要设备”说明
guide = guide.replace(
  /### 录一门新课程[\s\S]*?$/m,
  (m) => m, // 占位，实际替换在下面
);

guide = guide.replace(
  /\*\*不需要 adb[\s\S]*?（见第 5\.3 节）。/,
  '录入的产物是 `content/<course>.gagg` 文件，导入 GAGG App 即可。',
);

// 第 ⑥ 步「交付」整段替换
const startDelivery = guide.indexOf('### 第 ⑥ 步：交付');
const endDelivery = guide.indexOf('## 6. 错误码对照表');
if (startDelivery > 0 && endDelivery > startDelivery) {
  guide =
    guide.slice(0, startDelivery) +
    '### 第 ⑥ 步：交付\n\n' +
    '`finalize` 成功后会生成 `content/<course>.gagg`。把这个文件交给用户，' +
    '在 GAGG App 首页「导入/更新题库包」里选中即可。\n\n' +
    '校验不通过时**不会**生成包，`finalize` 的返回值里 `validateOk` 为 false，' +
    '按 `report` 里的提示修完再来一次。\n\n' +
    guide.slice(endDelivery);
}

// 自查清单里去掉部署项
guide = guide.replace(
  /^- \[ \] 有设备时已 deploy.*$/m,
  '- [ ] 已确认 `content/<course>.gagg` 存在，并告知用户路径',
);

add('docs/INGEST.md', guide);
addFile('docs/schema.md');
addFile('docs/question.schema.json');

/* ---------- README 与 package.json ---------- */
const readme = fs.readFileSync(path.join(ROOT, 'docs/DIST-README.md'), 'utf8');
add('README.md', readme);

add(
  'package.json',
  JSON.stringify(
    {
      name: 'gagg-ingest',
      version: '1.0.0',
      private: true,
      type: 'module',
      description: '把题目整理成 .gagg 题库包（零依赖，仅需 Node 18+）',
      scripts: {
        list: 'node tools/gagg-tool.mjs list',
        finalize: 'node tools/gagg-tool.mjs finalize',
        compare: 'node tools/make-compare.mjs',
      },
      engines: { node: '>=18' },
    },
    null,
    2,
  ),
);

/* ---------- 工具 ---------- */
addFile('tools/gagg-tool.mjs');
addFile('tools/build-pack.mjs');
addFile('tools/validate.mjs');
addFile('tools/make-compare.mjs');
addFile('tools/lib/fflate.mjs');

/* ---------- 空课程表 ---------- */
add(
  'content/courses.json',
  JSON.stringify(
    {
      example: {
        prefix: 'exm',
        title: '示例课程',
        groupSize: 20,
      },
    },
    null,
    2,
  ) + '\n',
);

/* ---------- 打包 ---------- */
const zipped = zipSync(files, { level: 9 });
const out = 'dist-gagg-ingest.zip';
fs.writeFileSync(out, zipped);
const kb = (zipped.length / 1024).toFixed(0);
console.log(`已生成 ${out} · ${kb} KB · ${Object.keys(files).length} 个文件`);
for (const k of Object.keys(files).sort()) console.log(`  ${k}`);
