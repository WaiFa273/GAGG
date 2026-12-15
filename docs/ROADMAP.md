# GAGG 想法记录（v0.3.0+）

> 先记下来，做的时候再细化。这里不是承诺，只是备忘。

## 总原则（AI 相关）

- **不内置 AI**。用户在「设置」里自己填 API，key 只存本机（`settings` 表），不上传、不共享。
- 接口按 **OpenAI 兼容格式**（`/v1/chat/completions`）来，填 `baseURL` + `apiKey` + `model` 即可，
  不绑定具体厂商。需要识图的场景要求所填模型支持 vision（图片以 base64 data URL 传入）。
- **AI 产出不直接入库**。一律先进「待确认」列表，核对/修改后再落库——识图、出题都可能出错，
  之前 AI 录错题的教训已经吃过一次。

---

## 1. AI 录题（拍照 / 选图 → 自动出题）

**目标**：拍一张书页 / 笔记 / 截图，AI 识别成结构化题目。

**流程**
```
入口（题库设置 / 课程页「＋」）
  → 选图（拍照 或 相册，可多选）
  → 调视觉模型（直传所在分组由用户选定，默认默认分组）
  → 解析 JSON → 待确认列表（可逐条编辑、可勾选）
  → 入库（走现有单题保存逻辑，分配 id/seq、加入分组）
```

**要做的**
- 设置页新增「AI 设置」：服务商预设（DeepSeek / OpenAI / 通义 / 自定义）+ baseURL / apiKey / model
- 拍照/选图：Capacitor Camera 插件，或 `<input type="file" accept="image/*" capture>` 先用 WebView 能力
- Prompt：system 要求输出 JSON 数组，字段对齐 `docs/schema.md`（`type/stem/options/answer/blanks/refAnswer/analysis/chapter/difficulty`）
- 识别不到的题（图不清、公式破损）标记出来，不静默丢弃

**风险**：公式识别、图片题（题干带图）处理。图片题先跳过，只处理纯文字题。

---

## 2. AI 出同款题

**目标**：基于当前题，换数字/换情境，生成 1~3 道同类型题。

**入口**：练习页题目操作区（或单题编辑页）加「出同款」。

**流程**
```
取当前题（题干 + 选项 + 答案 + 解析）
  → AI 生成同 schema 的新题（不带原 id）
  → 待确认 → 入库到同一分组
```

**要点**
- 生成的题要和原题同题型、同考点，只换数字/语境
- 生成结果要过一遍现有 `semanticCheck`（`tools/validate.mjs` 那套规则），不合格的标出来

---

## 3. 向 AI 提问（这题怎么解）

**目标**：练习页对某道题直接问 AI 思路。

**入口**：练习页「问」按钮 / 解析下方。

**输入**：题干 + 选项 + 正确答案 + 已有解析（可选）+ 用户的作答（可选）。

**输出**：逐步解答，流式显示（SSE）体验更好，先做非流式也行。

**要点**
- 只读，不写库
- 可以把对话留在内存里（切题即清空），不持久化
- 成本和延迟：由用户自己的 key 承担

---

## 4. 多端同步（未定，先记着）

> 诉求：pad 和手机都能用，进度互通；**尽量不搞服务器**。

**现状**：答题状态散在三处——
- `stats`：题级累积（attempts / correct / wrongCount / streak / mastered / lastSeen / lastWrong / starred）
- `sessions`：会话（cursor / answers / finishedAt）
- `settings`：设置（autoNext / 乱序开关）

**用户提到的问题**：「现在的答题记录定义并不明确」——做同步前得先把
「什么算一份进度」定义清楚（大概就是 `stats` + `sessions` + `groups` 三类）。

**候选方案**

| 方案 | 需要服务器 | 体验 | 复杂度 | 备注 |
|---|---|---|---|---|
| A 手动进度包（导出/导入 .gagg-sync） | 否 | 每次同步点两下 | 低 | 可以马上做，和导出 gagg 复用 |
| A2 蓝牙互传（经典 RFCOMM） | 否 | 靠近互传、首次配对 | 中高 | 见下 |
| B 局域网直连（同一 WiFi 互传） | 否 | 一键 | 中 | 需要发现协议/WebSocket |
| C WebDAV / 网盘同步目录 | 第三方 | 半自动 | 中 | 依赖用户有网盘 |
| D 自建后端 / Supabase | 是 | 最好 | 高 | 用户明确"尽量别搞" |

**蓝牙的可行性备注**

- 可行：Android 经典蓝牙 RFCOMM（SPP）有 `BluetoothSocket`，速度几十 KB/s 起步，
  进度包（gzip 后的 stats + sessions，约几十 KB ~ 几百 KB）几秒就能传完。
- 坑一：**Android WebView 不支持 Web Bluetooth**，必须像 `SaveFilePlugin` 那样自己写原生插件。
- 坑二：BLE（低功耗）不适合本场景 —— 速度慢（几 KB/s），1MB 要传几分钟。
- 坑三：首次要配对（系统弹窗），Android 11+ 还要 `BLUETOOTH_SCAN/CONNECT` 运行时权限，
  且扫描附近设备需要定位授权（Android 12+ 附近设备权限）。
- 交互形态：和互传类 App 一样 —— 一方「等待接收」（监听），另一方「选择设备」发起连接。
- 结论：**能做，成本中等**；如果要做，优先级放在 A 之后。

**倾向**：先做 **A**。导出进度包（题目不动，只含 stats + sessions + groups），
在另一台设备上导入并按 qid 合并。

**合并规则（待定，粒度按题）**
- `stats`：attempts 取大者；correct 跟着取大者的那个；mastered/starred 取或
- `sessions`：按 `groupId` 对齐，游标取更靠后的那份，answers 按 qid 并集
- 冲突太多的话，给用户一个「以哪台为准」的选择

---

## 5. 其它待办（顺手记）

- ~~图片旋转~~：已做（素材缩略图左上角 ↻ 顺时针 90°）。
- **重复题目检测**：已在 AI 待录入列表实现（纯算法 Dice 相似度，标「疑似重复」+ 详情对比）。
  还待办：题库存量扫描（找历史重复）。规则仍是只提示不自动拦截。
- **「不是重复」标记**（和「AI 出同款」「AI 解答」一起排期）：
  题目表加一个字段，记录两题已确认**不是**重复（变体题 / 数字不同 / 同型不同数据）。
  去重比对时跳过这些配对，不再标「疑似重复」。
  - 数据形态（待定）：`dupExempt?: string[]` —— 与本题确认互不重复的题 id 列表（两边都写）；
    或单独一张 pair 表。导出 / 导入 / 多端同步都要带上，旧数据无字段按空处理。
  - 交互：重复对比界面（DupCompare）的「本题」页加一个「不是重复」按钮；标记后这对不再出现。
  - 备选简化：不存字段，去重时若题干相似但答案或数字不同就不标（判定不稳，先记着）。
- 背诵模式的填空多空支持（现在只读第一个输入框）
- 分享 / 导入 .gagg 时的版本兼容检查（新版本字段）
- **题库 ID（pack.id）**：不做改 ID 的编辑界面（改 id 要迁移 questions.packId / groups.packId /
  images 的 key 前缀（`${packId}:name`）/ stats.packId / sessions.packId，还要动路由和已导出的 .gagg，
  成本高、收益低）。**改为：新建科目时允许自定义输入 ID**（留空则沿用时间戳自动生成），
  输入框旁提示「创建后不可更改」；校验：小写字母/数字/-/_，2~40 字符、字母数字开头、不与已有题库 ID 冲突；
  输入时自动转小写。
- **工具包（gagg-ingest）反向同步新功能**：App 侧每加字段/能力，得回头同步到 `tools/` 和
  `gagg-ingest` 压缩包，发版时确认两边 schema 一致：
  - 新字段（如 `dupExempt`）要进 `docs/question.schema.json`、`validate.mjs`、`gagg-tool.mjs`、`INGEST.md`
  - 检查 App 侧已有但工具未必有的：difficulty、分组 title、多图 markdown、图片目录
  - 每次重打 zip（`node tools/make-dist.mjs`）并随 Release 一起更新
