# gagg-ingest · 题库打包工具

把截图或文字里的题目整理成 `.gagg` 题库包，导入 GAGG 刷题 App 使用。

**零依赖**：只要装了 Node.js 18+，不需要 `npm install`。

---

## 三分钟上手

### 1. 建一门课程

```bash
node tools/gagg-tool.mjs course-add --key ds --prefix ds --title "数据结构" --group-size 20
```

`key` 是课程标识（小写字母/数字/连字符），`prefix` 是题号前缀（2-4 个小写字母）。

### 2. 录题

单题：

```bash
node tools/gagg-tool.mjs add --course ds --stdin <<'JSON'
{"type":"single","stem":"栈的特点是（　）","options":["先进先出","后进先出"],"answer":"B"}
JSON
```

批量（一次 10-15 题最稳）：

```bash
node tools/gagg-tool.mjs add-many --course ds --stdin <<'JSON'
[ {"type":"single","stem":"...","answer":"A"}, {"type":"multi","stem":"...","answer":"AB"} ]
JSON
```

**heredoc 的引号不能省**（`<<'JSON'`）。省了的话 shell 会把 `$` 当变量展开、把 `\` 当转义符，公式全毁。

### 3. 打包

```bash
node tools/gagg-tool.mjs finalize --course ds
```

产物：`content/ds.gagg`，校验通过才会生成。

### 4. 导入 App

GAGG → 首页「导入/更新题库包」→ 选中这个文件。

---

## 命令一览

| 命令 | 作用 |
|---|---|
| `course-add --key k --prefix p --title t [--group-size n]` | 新建课程 |
| `add --course k --stdin \| --file f` | 录一题 |
| `add-many --course k --stdin \| --file f` | 批量录（失败逐条报告，只补失败的那几条） |
| `scan --course k --dir 素材目录 [--batch 5]` | 扫描素材目录，告诉你下一批该处理哪几张 |
| `list --course k` | 看待提交 / 已入库 |
| `undo --course k` | 撤回上一题 |
| `finalize --course k` | 校验 + 合并 + 打包 |

---

## 让 AI 帮你录

把 `docs/INGEST.md` 交给任意 AI Agent（Claude / GPT / 本地模型都行），它会按里面的规则逐题录入。

核心设计是：**AI 只提供语义内容（题干、选项、答案），编号、校验、落盘、打包全由工具负责**。所以不会出现编号错乱、JSON 格式崩坏这类问题；出错时工具会返回可读的错误码，AI 当场就能改。

---

## 格式速查

必填 5 个字段：

| 字段 | 说明 |
|---|---|
| `type` | `single` `multi` `fill` `judge` `essay` |
| `stem` | 题干，支持 `$公式$` 和 `$$独占一行的公式$$` |
| `course` | 由命令行参数给，JSON 里不用写 |
| `id` / `seq` | 工具自动生成，**不要自己写** |

按题型补充：

```jsonc
// 单选
{ "options": [{"k":"A","v":"..."}], "answer": "B" }

// 多选（answer 可写 "ACD" 或 ["A","C","D"]）
{ "options": ["...","...","...","..."], "answer": "ACD" }

// 判断（T 对 / F 错）
{ "answer": "T" }

// 填空（多空用分号分隔，每空的多个可接受答案用斜杠分隔）
{ "blanks": "adapt / adapts ; 3" }

// 大题
{ "refAnswer": "参考答案" }
```

可选：`chapter` `difficulty`(`易`/`中`/`难`) `analysis` `answerSource`(`key`/`ai`) `sourceRef` `imagePath`

### 配图

```jsonc
{
  "stem": "如图……{{img}}……则支持力为（　）",
  "imagePath": "素材/013.png"
}
```

`{{img}}` 会被替换成 `![](img/<题号>-1.png)`；不写占位符则自动追加到题干末尾。多张图用 `{{img:0}}`、`{{img:1}}`。

---

## 目录结构

```
gagg-ingest/
├── README.md                  本文件
├── package.json               仅声明 type=module，无依赖
├── docs/
│   ├── INGEST.md              给 AI Agent 的操作手册
│   ├── schema.md              完整字段规范
│   └── question.schema.json   JSON Schema
├── tools/
│   ├── gagg-tool.mjs          录入工具（核心）
│   ├── build-pack.mjs         打包成 .gagg
│   ├── validate.mjs           校验 JSONL
│   ├── make-compare.mjs       生成「原图 vs 渲染」对照页
│   └── lib/fflate.mjs         内置的 zip 实现
└── content/
    └── courses.json           课程表
```

所有数据都是纯文本，可以用 git 管理，也方便手改。

---

## 常见问题

**公式怎么录？** 转 LaTeX，行内 `$...$`，独占一行 `$$...$$`。JSON 里反斜杠要双写（`\frac` → `\\frac`）。

**原题的公式是图片怎么办？** 两种做法：简单公式转 LaTeX（KaTeX 渲染效果接近原图）；复杂公式（矩阵、多行）用 `imagePath` 保留原图，别硬转。

**题目录错了？** `undo` 撤回上一题；已 finalize 的，改 `content/<course>/questions.jsonl` 后重新 `finalize`。

**`finalize` 报错？** 看 `docs/INGEST.md` 第 6 节的错误码对照表，每个错误码都写了怎么修。
