# 题库录入手册

> 这份文档写给接手录入的 AI Agent。按顺序执行即可，不需要额外背景知识。
> 工作目录：`D:/Dev/Android/GAGG`

---

## 0. 你的任务

把用户提供的**截图 / 文字**转换成 `.gagg` 题库包，并装到他的设备上。

核心原则：**你只提供语义内容（题干、选项、答案），编号、校验、落盘、打包全部由工具完成。**
不要自己写 JSON 文件，不要自己算 id。

---

## 1. 先确认三件事

```bash
cat content/courses.json                       # 有哪些课程、各自的 id 前缀
node tools/gagg-tool.mjs list --course <key>   # 该课程当前进度
```

**不需要 adb，也不需要连着设备**。录入的产物是 `content/<course>.gagg` 文件，用户自己拿去导入。
只有一种情况需要设备：录完想直接装上去看效果（见第 5.3 节）。

### 录一门新课程

```bash
node tools/gagg-tool.mjs course-add \
  --key data-structures --prefix ds --title "数据结构" --group-size 20
```

- `key`：小写字母/数字/连字符，题库的唯一标识
- `prefix`：2-4 个小写字母，题号前缀（`ds-0001`），不能和已有课程重复
- `group-size`：每组多少题，题少的课设小一点（10-20）

已存在的课程会返回 `EXISTS` 和当前配置，**直接用那个 key 开始录题即可**，不要重复创建。

`courses.json` 结构：

```json
{ "probability": { "prefix": "prb", "title": "概率论与数理统计", "groupSize": 10 } }
```

---

## 2. 命令清单

```bash
# 录入一题（推荐 stdin，避免转义地狱）
node tools/gagg-tool.mjs add --course <key> --stdin <<'JSON'
{"type":"single","stem":"...","options":["...","..."],"answer":"A"}
JSON

# 批量录入（一次 10–15 题，效率高得多）
node tools/gagg-tool.mjs add-many --course <key> --stdin <<'JSON'
[ {"type":"single","stem":"...","answer":"A"}, {"type":"multi","stem":"...","answer":"AB"} ]
JSON

# 查看
node tools/gagg-tool.mjs list --course <key>

# 分组（可选，不配就按 groupSize 自动切）
node tools/gagg-tool.mjs group-gen  --course <key> --size 10          # 按尺寸生成
node tools/gagg-tool.mjs group-list --course <key>                    # 查看分组与漏网题目
node tools/gagg-tool.mjs group-move --course <key> --from 1 --to 2 --ids q1,q2
node tools/gagg-tool.mjs group-set  --course <key> --file groups.json # 直接写入自定义分组

# 撤回上一题（录错了用这个）
node tools/gagg-tool.mjs undo --course <key>

# 全部录完：校验 + 合并 + 打包
node tools/gagg-tool.mjs finalize --course <key>
```

### 批量录入的语义（重要）

`add-many` **不是事务**：成功的题会立即入库，失败的返回在下标里。

```json
{
  "ok": false, "total": 3, "added": 2, "failed": 1,
  "ids": ["prb-0001", "prb-0002"],
  "failures": [
    { "index": 2, "code": "ANSWER_NOT_IN_OPTIONS", "detail": "答案 E 不在选项 ABCD 中" }
  ],
  "hint": "其余已入库；按 failures 里的 index 修正这几条后，单独再发一次即可，不要重发整批"
}
```

规则：
- **只重发 `failures` 里那几个下标对应的题**，不要重发整批（会导致其余题被判重复）
- 失败的题不占编号，所以修正后补录，它的 `seq` 会排在后面（如果需要严格按教材顺序，就按顺序一次提交，发现失败立刻修正补发）
- `ok: true` 才表示整批都进去了

**必须用带引号的 heredoc（`<<'JSON'`）**。不加引号时 shell 会把 `$` 当变量展开、把 `\` 当转义符，公式会全毁。

`add` 的返回永远是 JSON：

```json
{ "ok": true,  "id": "prb-0003", "seq": 3, "qtype": "single" }
{ "ok": false, "code": "ANSWER_NOT_IN_OPTIONS", "detail": "答案 E 不在选项 ABCD 中", "hint": "..." }
```

返回 `ok:false` 就按 `hint` 修正后重试，**不要跳过**。

### 分组定义（可选）

默认按 `groupSize` 自动切片。如果要「每组题数不同」或「任意组合」，生成一份 `groups.json`：

```bash
node tools/gagg-tool.mjs group-gen  --course <key> --size 10
node tools/gagg-tool.mjs group-move --course <key> --from 1 --to 2 --ids q1,q2
```

文件放在 `content/<course>/groups.json`：

```json
[
  { "groupNo": 1, "questionIds": ["q1","q2","q3"] },
  { "groupNo": 2, "questionIds": ["q4","q5"] }
]
```

`finalize` 时会打进 `.gagg`，App 导入后按这个分组显示；没有这个文件就按 `groupSize` 自动切。

**新增题目后要重新 `group-gen`**（或手动补进 groups.json），否则新题不属于任何组。`group-list` 会报 `ungrouped` 数量。

> 想先看完整示例：`tools/ingest-probability.mjs` 是两道真实题（含公式、块级公式、解析）的录入脚本，字段写法可以直接照抄。

---

## 3. 字段规范

只需关心这些字段，其余由工具生成（`id` `seq` `course`）。

### 所有题型都要有

| 字段 | 说明 |
|---|---|
| `type` | `single` / `multi` / `fill` / `judge` / `essay` |
| `stem` | 题干，支持 `$行内公式$` 和 `$$独占一行的公式$$` |

### 按题型补充

```jsonc
// single
{ "options": [{"k":"A","v":"..."}, {"k":"B","v":"..."}], "answer": "B" }

// multi  —— answer 可写 "ACD" 或 ["A","C","D"]
{ "options": ["...","...","...","..."], "answer": "ACD" }

// judge  —— T 对 / F 错
{ "answer": "T" }

// fill   —— 每题多空，每空多个可接受答案用 / 分隔
{ "blanks": "adapt / adapts ; 3 / 0.3" }

// essay
{ "refAnswer": "参考答案文本" }
```

### 可选增强（建议填）

| 字段 | 用途 |
|---|---|
| `chapter` | 章节名，显示在题目上方 |
| `difficulty` | `易` / `中` / `难`，自动转 1/2/3 |
| `analysis` | 解析，支持公式 |
| `answerSource` | **`"key"`（原题有答案）或 `"ai"`（你推理的）** |
| `sourceRef` | 来源标记，如 `"LumaShot/6.2.jpg"`，方便回溯原图 |
| `imagePath` / `imagePaths` | 需要配图的题（见下） |

### 配图（物理题、几何图、复杂公式）

**不要硬转 LaTeX**，直接引用图片。工具会复制进包、按题号重命名、并回填到题干：

```json
{
  "type": "single",
  "stem": "如图，质量为 $m$ 的物块静止在倾角为 $\\theta$ 的光滑斜面上。\n\n{{img}}\n\n则斜面对物块的支持力大小为（　）",
  "imagePath": "素材/probability/013.png",
  "options": ["$mg\\cos\\theta$", "$mg\\sin\\theta$"],
  "answer": "A"
}
```

规则：

- `{{img}}` 表示第一张图；多张图用 `{{img:0}}`、`{{img:1}}` 按顺序
- **不写占位符**时，图片自动追加到题干末尾
- 图片会存成 `img/<题目id>-<序号>.png`，返回的 `images` 字段告诉你最终路径
- 图片必须是**独立文件**：如果配图只是截图里的一小块，请先单独截出来；工具不做裁剪

`imagePaths` 传多张（如「图 1」「图 2」）：

```json
{ "stem": "图 1 与图 2 中 … {{img:0}} … {{img:1}}", "imagePaths": ["a.png", "b.png"] }
```

工具对入参**很宽容**，下面这些写法都等价：

```
"answer": "B"      →  ["B"]
"answer": "A,C,D"  →  ["A","C","D"]
"options": {"A":"…","B":"…"}  →  [{k:"A",v:"…"}, …]
"options": ["…","…"]          →  A、B 自动编号
"difficulty": "易"            →  1
```

---

## 4. 识图规则（最关键的一节）

用户在学习通上截的题，**公式是图片渲染的**，必须看成图片再转 LaTeX。

### 4.1 公式

- 行内用 `$...$`，独占一行的用 `$$...$$`
- **JSON 里 LaTeX 的反斜杠要双写**：`\frac` 写成 `\\frac`（heredoc 不处理转义，所以这里双写就是 JSON 规范要求的那一次）
- 常见对照：`\bar X` 均值、`\sum_{i=1}^{n}` 求和、`\frac{}{}` `\dfrac{}{}` 分式、`\sqrt{}` 根号、`\sim` 服从、`\mu` `\sigma` `\theta`
- 转完用工具里的 KaTeX 预览自查（见第 6 步），看有没有错位

### 4.2 答案归属（最容易出错的地方）

学习通会同时显示**「我的答案」和「正确答案」**两栏。

- 永远取**正确答案**，不是我的答案
- 原题能看到答案 → `answerSource: "key"`
- 原题只有题目、没答案 → 你自己算，`answerSource: "ai"`，**并在最终汇报里单独列出这些题让用户复核**
- 完全算不出来（题目残缺、图不清）→ **不要编**，跳过这题并在汇报里说明

### 4.3 该保留原图的情况

遇到这些，不要硬转 LaTeX，改用 `imagePath` 保留原图：

- 矩阵、分段函数、多行大括号
- 几何图形、电路图、图表、坐标系
- 公式里有手写体或特殊符号，转出来会变形

### 4.4 其他

- 题干末尾的「（　）」是原题的填空位，**保留**
- 题干开头的「（教材第 134 页 总习题 6 第 6 题）」这类出处，保留在题干里，用户可以对照教材
- 换行用 `\n`，不要用 HTML

---

## 5. 标准流程

### 5.1 目录驱动（首选，适合一次几十张图）

用户把截图丢进一个目录，你循环推进，中断了也能接着做。

**目录约定**：`素材/<course>/` 放图片，文件名按顺序（`001.png`、`002.png`…）。

```bash
node tools/gagg-tool.mjs scan --course <key> --dir 素材/<course> --batch 5
```

返回：

```json
{
  "total": 50, "done": 12, "remaining": 38,
  "nextBatch": ["素材/probability/013.png", "…"],
  "hint": "还有 38 张没处理，先把 nextBatch 这几张识别并 add-many"
}
```

然后循环：

```
① scan 拿 nextBatch（默认 5 张）
② 逐张读图识别
③ add-many 提交，**每题必须带 sourceRef: "013.png"**
④ 再 scan，remaining 减少 → 回到 ②
⑤ remaining 为 0 → finalize
```

**`sourceRef` 是进度标记**：`scan` 靠题目里的 `src` 字段判断哪张图已经录过。漏了它，同一张图会被反复识别。

### 5.2 手动流程（题少或图在对话里）

```
① 定 course        → 看 courses.json，没有就先加
② 逐题录入         → 看图 → 组织 JSON → add / add-many → 看返回
③ 出错就修        → 按 code/hint 改，重试失败的题
④ finalize        → 校验 + 合并 + 打包
⑤ 生成对照页      → 让用户肉眼确认公式没走样
⑥ 部署            → 装到设备
```

### 第 ⑤ 步：对照页

```bash
node tools/make-compare.mjs <course> <原图1> <原图2> ...
```

生成 `.shots/compare-<course>.html`，左原始截图、右 KaTeX 重排版。
用 `present_files` 打开它，让用户确认「公式有没有明显走样」。
这一步比逐条念 LaTeX 有效得多。

### 第 ⑥ 步：交付

**默认只交付文件，不碰设备。** `finalize` 之后产物在 `content/<course>.gagg`，告诉用户这个路径即可。

想装到自己设备上看效果时（可选，需要 adb）：

```bash
npm run deploy    # 构建 + 打包 + 装到已连接的设备，约 50 秒；没设备会跳过，不算失败
```

让题库内置进 App（用户不必手动导入）：

```bash
cp content/<course>.gagg public/ && npm run deploy
```

设备上手动导入（adb 可用时）：

```bash
A="D:/Dev/Android/Sdk/platform-tools/adb.exe"
S=$("$A" devices | awk 'NR>1 && $2=="device"{print $1; exit}')
SOCK=$("$A" -s $S shell cat /proc/net/unix | grep -o "webview_devtools_remote_[0-9]*" | head -1)
"$A" -s $S forward tcp:9223 localabstract:$SOCK
CDP_PORT=9223 node tools/cdp.mjs "(async()=>{const r=await fetch('<course>.gagg');const b=await r.arrayBuffer();return JSON.stringify(await window.__gagg.importPackFromFile(new File([b],'<course>.gagg',{type:'application/zip'})));})()"
```

---

## 6. 错误码对照表

| code | 含义 | 怎么修 |
|---|---|---|
| `ANSWER_NOT_IN_OPTIONS` | 答案字母不在选项里 | 十有八九取错了「我的答案」栏，或选项只出现了 ABC 但答案是 E |
| `DUPLICATE` | 题干与已有题目重复 | 确实重复就跳过；不同题就改写题干（如补上小问编号） |
| `ODD_DOLLAR` | `$` 数量为奇数 | 有一处公式没闭合 |
| `SINGLE_NEEDS_ONE` | 单选答案超过 1 项 | 多半是这题其实是多选，改 `type` |
| `MULTI_NEEDS_TWO` | 多选答案只有 1 项 | 改 `type` 为 single |
| `TOO_FEW_OPTIONS` | 选项少于 2 个 | 检查是不是漏识别了选项 |
| `EMPTY_OPTION` | 有空选项 | 选项序号错位 |
| `NO_BLANKS` | 填空没给答案 | 补 `blanks` |
| `NO_REF_ANSWER` | 大题没给参考答案 | 补 `refAnswer` |
| `IMAGE_NOT_FOUND` | `imagePath` 指向的文件不存在 | 检查路径 |
| `BAD_JSON` | heredoc 里的 JSON 不合法 | 常见是 LaTeX 反斜杠没双写 |

---

## 7. 禁止事项

- ❌ 不要手写或编辑 `content/*/questions.jsonl`（那是工具的输出，不是输入）
- ❌ 不要自己编 `id` 和 `seq`
- ❌ 不要跳过 `finalize` 直接打包（会漏校验）
- ❌ 不要在 `ok:false` 的情况下继续往下加题，先修好这一题
- ❌ 不要把答案猜出来标成 `answerSource: "key"`

---

## 8. 交付前自查

- [ ] `list` 显示 `pending` 为 0（所有题都已 finalize）
- [ ] `finalize` 返回 `validateOk: true` 且 `packaged: true`
- [ ] 统计有多少题是 `answerSource: "ai"`，逐条列出让用户复核
- [ ] 对照页已生成并打开
- [ ] 有设备时已 deploy，并在设备上实际打开一道公式题确认渲染正常

---

## 9. 一次对话大概能处理多少

- 单批建议 **10–15 题**：识别质量可控，出错能定位
- 一次对话最多 30 题左右；再多容易出现答非所问、漏题
- 超过这个量，分多轮，每轮结束都 `finalize` 一次（工具支持增量合并，不会覆盖已有题）
- **优先用 `add-many`**：一批一次调用，比逐题 `add` 快一个数量级，而且失败会集中报在 `failures` 里
