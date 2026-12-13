# GAGG 题库格式规范 v0.1

唯一事实来源。AI 洗数据、导入器、校验器、客户端渲染都以本文件为准。

## 1. 三层结构

```
编辑态   questions.jsonl（一行一题） + img/*.png       ← AI 洗数据产出这个
交换态   <course>.gagg（zip: manifest.json + questions.jsonl + img/）
运行时   IndexedDB（Dexie）                            ← App 导入后落这里
```

## 2. JSONL 行内字段

一行一个完整 JSON 对象，**不允许换行**，UTF-8 无 BOM。

### 公共字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | ✔ | 全局唯一，`<course>-<4位seq>`，如 `mks-0143` |
| `type` | enum | ✔ | `single` / `multi` / `fill` / `judge` / `essay` |
| `course` | string | ✔ | 课程 key，见 §6 |
| `seq` | int | ✔ | 课程内稳定序号，从 1 起，决定分组顺序 |
| `stem` | string | ✔ | 题干，富文本语法见 §3 |
| `chapter` | string | | 章节名，用于按章节筛题 |
| `options` | array | 视题型 | `[{"k":"A","v":"选项文本"}]`，single/multi 必填 |
| `answer` | string[] | 视题型 | single `["B"]` / multi `["A","C"]` / judge `["T"]` / fill 单空 |
| `blanks` | string[][] | 视题型 | fill 专用，每空一组**可接受写法** |
| `refAnswer` | string | 视题型 | essay 专用参考答案，富文本语法同 stem |
| `analysis` | string | | 解析，富文本语法同上 |
| `difficulty` | 1\|2\|3 | | 易 / 中 / 难 |
| `tags` | string[] | | 自由标签 |
| `groupId` | string | | 共用词库的题组（英语 12 题一组填空） |
| `src` | string | | 溯源，如 `xlsx:马克思主义基本原理-单项选择.xlsx#r143` |

### 题型与必填字段对照

| type | 必填 | 判分方式 |
|---|---|---|
| `single` | options, answer(1项) | 完全相等 |
| `multi` | options, answer(≥2项) | 集合相等（默认误选/漏选 0 分） |
| `fill` | blanks | 每空命中该空的可接受写法，全对才算对 |
| `judge` | answer(1项，`"T"`或`"F"`) | 完全相等 |
| `essay` | refAnswer | 不自动判分，用户自评 对/半对/错 |

> `fill` 单空时用 `blanks` 而**不用** `answer`，保持语义唯一。
> `essay` 不写 `answer`。

## 3. 富文本语法（stem / options[].v / analysis / refAnswer 通用）

普通字符串 + 两种行内标记，**不要用嵌套对象结构**。

| 标记 | 含义 | 示例 |
|---|---|---|
| `$...$` | 行内公式 | `设 $A,B,C$ 为三个事件` |
| `$$...$$` | 独立公式块 | `$$P(A\cup B)=0.7$$` |
| `![](img/x.png)` | 图片，相对包根路径 | `![](img/p0011.png)` |
| `\n` | 换行 | |

**禁止** `\(...\)`、`\[...\]`、`<img>`、HTML 标签。JSON 内的反斜杠必须双写：源码里写 `"\\frac{1}{2}"`，渲染时是 `\frac{1}{2}`。

同一道题的配图统一命名 `img/<id>-<序号>.png`。

## 4. 分组规则（重要）

**题库不含「组号」字段。** 分组是查询层行为：

```
按 filter 取题 → 按 seq 升序 → 每 groupSize 条切一刀
```

`groupSize` 默认 50，在 manifest 中可覆盖。任何题型组合、任何筛选结果都复用它，
所以「章节组 / 错题组 / 未做组 / 随机组」共用同一套 UI。

历史成绩必须记录 `questionIds` 快照，**不得只记组号**——题库更新后组号会位移。

## 5. 图片

- 独立文件放 `img/`，**禁止 base64 内嵌**。
- 单张图建议 ≤ 300KB，长边 ≤ 1600px。
- 公式题若转 LaTeX 失败，允许整题用一张图 + 空 stem，但 `stem` 不得为空字符串，
  写 `![](img/xxx.png)` 即可。

## 6. manifest.json（每个包一个）

```json
{
  "format": "gagg/1",
  "packId": "marxism",
  "title": "马克思主义基本原理",
  "course": "marxism",
  "version": "2026-12-13",
  "groupSize": 50,
  "count": 300,
  "createdAt": "2026-12-13T17:00:00+08:00"
}
```

课程 key 约定：`marxism` / `electronics` / `english` / `probability` / `discrete` / `physics` / `python` / `dsa`。

## 7. 校验规则（validate 必须全过才能打包）

1. `id` 全局唯一；`seq` 课程内唯一。
2. `type` 对应必填字段齐全（见 §2 对照表）。
3. `multi` 的 answer ≥ 2 项且全部存在于 options。
4. `single`/`multi` 的 options 数量 2–6，`k` 不重复。
5. `stem` 去空格后非空。
6. 富文本中引用的 `img/...` 文件必须存在于包内。
7. LaTeX 美元符号成对（偶数个 `$` 未被 `$$` 吃掉）。
8. `answer` 中的选项 key 必须存在于 options。
9. 重复题检测：`stem` 归一化后与已有题相同，warning（不阻断）。

## 8. 判分细节

- 统一预处理：`trim` → 全角转半角 → 折叠连续空白。
- `fill` 额外：英文转小写、去掉首尾标点。**不做词形还原**——可接受写法应直接写在 `blanks` 里
  （如 `[["adapt","adapts","adapted"]]`），把变体的责任交给数据，不交给代码。
- `multi` 默认全对才得分；如需考研式「漏选半分」在设置里开关，不改数据。
