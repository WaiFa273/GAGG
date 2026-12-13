# GAGG

本地刷题 App。题库自己造，数据不出设备。

安卓端由 Capacitor 打包，同一套代码也能在浏览器里跑。

---

## 特点

**做题**
- 单选、多选、判断、填空、大题五种题型
- 公式用 KaTeX 渲染（`$...$` 行内 / `$$...$$` 独占一行），配图可点开放大
- 选中即判分；答对 0.55 秒自动跳下一题，答错停留看解析
- 答题卡跳转、断点续做（重进停在原题，作答记录都在）
- 错题连续答对 2 次自动移出错题池

**组织**
- 按序切片分组（每组题数可调），每组独立进度
- 每组可**单独重置进度**——只清作答记录，错题池和收藏不动
- 只做未做题、错题重练、收藏夹三种视图

**界面**
- 手机单栏、平板横屏双栏（左答题 / 右答题卡常驻）
- 深色 / 浅色跟随系统
- 安卓返回键逐级回退：练习页 → 课程页 → 首页 → 连按两次退出

---

## 技术栈

| 层 | 选型 |
|---|---|
| 容器 | Ionic Capacitor 8（Android / Web） |
| 界面 | React 19 + Vite + 手写 CSS |
| 存储 | Dexie（IndexedDB），纯本地 |
| 公式 | KaTeX |
| 校验 | zod |
| 题库 | `.gagg`（zip：manifest + questions.jsonl + img/） |

没有后端。题库和答题记录都在设备本地。

---

## 开发

```bash
npm install
npm run dev        # 浏览器预览 http://127.0.0.1:5173
npm run deploy     # 构建 + 同步 + 打包 APK + 装到已连接的设备
npm run deploy -- --no-install   # 只出 APK 不安装
```

APK 产物：`GAGG-v0.1.0-debug.apk`（debug 签名，自用足够）。

---

## 题库怎么来

题库是纯文本，一条题一行 JSON：

```jsonc
{"id":"mks-0143","type":"single","course":"marxism","seq":143,
 "stem":"马克思主义理论从广义上说是（　）",
 "options":[{"k":"A","v":"…"},{"k":"B","v":"…"}],
 "answer":["B"],"analysis":"…"}
```

手工写太慢，所以做了录入工具 `tools/gagg-tool.mjs`：

```bash
node tools/gagg-tool.mjs course-add --key ds --prefix ds --title "数据结构" --group-size 20
node tools/gagg-tool.mjs add --course ds --stdin <<'JSON'
{"type":"single","stem":"栈的特点是（　）","options":["先进先出","后进先出"],"answer":"B"}
JSON
node tools/gagg-tool.mjs finalize --course ds   # → content/ds.gagg
```

工具负责编号、校验、去重、图片落盘、打包；录题的人（或 AI）只需要提供题干、选项、答案。

完整规则见 [`docs/INGEST.md`](docs/INGEST.md)，字段规范见 [`docs/schema.md`](docs/schema.md)。

**也可以让 AI 帮你录**：把 `docs/INGEST.md` 交给任意 AI Agent，它会按里面的流程逐题调用工具。截图 → 识别公式 → 结构化 → 打包，全程不需要人碰 JSON。

分发给别人用的独立压缩包：`node tools/make-dist.mjs` → `dist-gagg-ingest.zip`（零依赖，只需 Node 18+）。

---

## 目录

```
src/
  core/     数据层：db(Dexie)、pack(导入导出)、grade(判分)、session(会话)
  pages/    Home / Course / Practice / Wrong / Settings
  ui/       RichText（公式与图片渲染）
tools/      录入、打包、校验、部署、调试脚本
docs/       手册与 schema
content/    题库源数据（questions.jsonl）+ 课程表
android/    Capacitor 原生工程
```

---

## 说明

`content/` 下的题库来自教材与课程资料，**版权归原出版方所有**，仅作个人学习使用。如果你 fork 这个仓库，建议清掉 `content/` 里不打算公开的部分。
