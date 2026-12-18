# 05 实施成果（阶段五 D5）

> 课程：信息系统分析与设计 · 期末上机考试
> 学生：2503408039 · 选题方向 1（课堂数据入仓）+ 方向 2（公平考核增强）
> 阶段五对应任务：**A3 教师身份改进**（方向 2）+ **A5 课堂数据入仓**（自拟，方向 1），另做 **A1 名单导入健壮性** 作加分项。

## 一、本次改了什么

| 编号 | 改进项 | 对应设计条款 | 落点文件 | 状态 |
| --- | --- | --- | --- | --- |
| A3 | 教师身份：删除前端明文口令，改 PBKDF2-SHA256 摘要 + 课堂码有效期 + 3 次失败锁定 + 尝试审计 | `04-详细设计.md` §4.5.2（含「环境适配」前提 B） | `classflow-cloud.js`、`classflow.js`、`scripts/setup-classroom.mjs`、`data/ISAD/classroom.json` | 已实现，Node 侧与浏览器侧均已实测 |
| A5 | 课堂数据入仓：一次课堂落 7 个 JSON 到 `data/<课堂号>/<日期>/session-<节次>/`，含掩码与哈希、清单、回读校验、幂等 | `04-详细设计.md` §4.1.6、§4.1.7、§4.4.3 | `classflow.js`（`buildArchive`/`archiveClassroom`）、`scripts/archive.mjs`、`schema.json` | 已实现；离线入仓实测通过，浏览器面板已实测，写库分支现场演示 |
| A1 | 名单导入健壮性：重复学号高亮、学号位数提示、专业为空补「未填写」、成功/跳过汇总 | `04` 中 A1 对应段落 | `classflow.js`（`parseRosterText`/`renderPreview`/`confirmImport`） | 未纳入本次交付（加分候选，见文末「未做项」） |

详细实现说明与验证证据见同目录：

- [A3-教师身份改进.md](A3-教师身份改进.md)
- [A5-课堂数据入仓.md](A5-课堂数据入仓.md)
- [验证记录.md](验证记录.md)
- [changes/](changes/)：改动补丁（`git diff` 导出，可直接 `git apply` 复现）
- `screenshots/`：运行截图

## 二、为什么这样改（与需求的对应）

| 需求编号 | 需求描述 | 本阶段落点 |
| --- | --- | --- |
| M2 / FR-09、NFR-05 | 教师身份不得依赖前端明文比对的「伪鉴权」 | A3 |
| M3 / FR-11、FR-12 | 课堂过程数据须以文本形式入仓，可追溯、可复算、不泄露学号 | A5 |

M1（名单导入校验 / FR-01）在 D1 中列为 Must，本次未实现，属加分候选，见文末「未做项」，不在此冒充已完成。

## 三、兼容性（任务 B）

- 五类 v1.0 功能全部保留：名单导入、考勤标记、上传到仓库、弹幕、练习（含统计）。
- `node --check classflow.js`、`node --check classflow-cloud.js` 均通过（见验证记录 §1）。
- 新增能力都是「加一个入口、加一个文件」，未改动原有函数签名；`enterLive()` 由同步返回改为返回 Promise，调用方已同步改为 `.then/.catch`，学生分支行为不变（`Promise.resolve(true)`）。
- 命名沿用 `cf*` 前缀；新增函数均有注释；未留 `console.log` 调试输出（A3 明确禁止在控制台输出凭据）。

## 四、过程化课堂数据如何纳入仓库（任务 C，规格说明）

| 项目 | 约定 |
| --- | --- |
| 路径 | `data/<课堂号>/<YYYY-MM-DD>/session-<节次>/`，例：`data/ISAD/2026-12-18/session-1/` |
| 每次课堂文件数 | 7 个：`danmaku.json`、`questions.json`、`answers.json`、`roster.json`、`attendance.json`、`schema.json`、`_manifest.json` |
| 格式 | UTF-8 JSON，2 空格缩进；字段规范见仓库根 `schema.json`（`classflow-archive-schema-v1`） |
| 关键字段 | `studentIdMasked`（前 4 + `****` + 后 2）、`studentIdHash`（`sha256("cf:"+学号)` 前 16 位）、`correct`（本地按 `answerIndex` 判定） |
| 提交频率 | 每节课结束入仓一次（一次提交或按文件多次提交均可）；同一批数据重复入仓时逐文件比内容，未变化即跳过，不产生空提交 |
| 隐私 | 仓库中不出现原始学号；`attendance.json` 内含 `audit[]`（口令尝试记录），不含口令本身 |

## 五、复现步骤（答辩时按此顺序演示）

```bash
# 0 前提：Node 18+，仓库已 clone，工作目录为仓库根
node scripts/setup-classroom.mjs --room ISAD --code "你的口令"     # 生成课堂码摘要（默认 30 分钟有效）
node scripts/archive.mjs --in scripts/sample-session.json --out .  # 离线演示入仓（不依赖云端）
node --check classflow.js && node --check classflow-cloud.js       # 兼容性检查
python -m http.server 8000                                          # 本地起服务
# 浏览器打开 http://127.0.0.1:8000/classflow/index.html
```

浏览器侧：点悬浮条「入仓」→ 填课堂号 / 日期 / 节次 / GitHub 令牌 → 「开始入仓」，页面会依次显示拉取弹幕、题目、作答、写入 7 个文件、回读校验，末尾给出提交链接。

## 六、未做项（如实列出）

- **A1 名单导入健壮性**：仅列为加分候选，本次未改动 `parseRosterText()` / `renderPreview()` / `confirmImport()`。若时间允许再补，可作为第三项加分（+3，封顶 +10）。
- **浏览器端真实写库一次**：需要 GitHub 令牌，本地未替教师填写，安排在课堂现场演示时执行并补截图。
- **`06-测试报告.md`、`07-部署交付.md`**：属于第 16 周阶段六、七，不在本次范围。
