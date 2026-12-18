# 变更日志

格式参考 Keep a Changelog，版本号按「阶段」推进。每次改动记录：改了什么文件、为什么改、怎么验证。

## v1.2 · 第 15 周 阶段五（D5）教师身份哈希化 + 课堂数据入仓

代码提交：`f506afe feat(classflow): 教师身份改为 PBKDF2 摘要校验，新增课堂数据入仓`

### 新增

| 文件 | 说明 |
| --- | --- |
| `schema.json` | 入仓字段规范 `classflow-archive-schema-v1`，浏览器端与 Node 端共用，定义 7 个文件的字段、类型、必填、隐私规则 |
| `scripts/archive.mjs` | 离线归档器：`buildArchive()` + CLI（`--in` / `--out` / `--dry-run`），把一次课堂导出为 7 个 JSON |
| `scripts/setup-classroom.mjs` | 生成 `data/<课堂号>/classroom.json`：口令 → PBKDF2-SHA256(10 万次, 盐=课堂号) 摘要 + 有效期 |
| `scripts/sample-session.json` | 离线演示样例（3 条弹幕 / 1 题 / 2 条作答 / 3 人名单），用于不依赖云端的复现 |
| `data/ISAD/classroom.json` | 课堂元数据（仅含哈希与有效期，无明文口令） |
| `data/ISAD/2026-12-18/session-1/` | 一次课堂的 7 个归档文件示例 |

### 变更

| 文件 | 改动 | 原因 |
| --- | --- | --- |
| `classflow-cloud.js` | 删除 `CFG.teacherCode` 明文口令；`checkTeacherCode()` 改为 `Promise`，读 `classroom.json` 后做 PBKDF2 比对；新增有效期校验、3 次失败锁 60 秒、`pushAudit()` 审计、导出 `getAudit()` / `classroomInfo()` | A3：原实现是「源码里写口令 + 客户端硬比较」的伪鉴权，公开仓库即等于口令公开（细则扣 4 分项） |
| `classflow.js` | ① `enterLive()` 改为异步门禁（`.catch` 提示云端可读文案，学生分支 `Promise.resolve(true)`）；② 教师入口增加安全边界说明文案；③ 新增 `buildArchive()` / `archiveClassroom()` / `putFile()` / `putWithRetry()` / `fetchAllDanmaku()` 等；④ `initDock()` 增加「仓」入仓入口与弹窗 | ①② A3 的 UI 与边界说明（细则「无 UI 说明扣 1」）；③④ A5 课堂数据入仓 |
| `classflow/index.html` | 演示页文案补「入仓」入口说明 | 与新的悬浮条入口保持一致 |

### 修复（测试阶段发现，详见 `06-测试报告.md`）

| 缺陷 | 现象 | 修复 |
| --- | --- | --- |
| D-01（高） | 「开始入仓」按钮点击无响应：弹窗 footer 的 `data-cf-modal` 分发器缺 `doArchive` 分支 | `classflow.js` 补分支（`3669fdd`） |
| D-02（中） | 同一批数据重复入仓哈希每次都变、幂等失效：`exportedAt` 用了 `now()` | 导出时间改取本批数据最晚 `created_at`，Node 与浏览器两端同步 |

### 验证
```bash
node --check classflow.js          # 通过
node --check classflow-cloud.js    # 通过
node scripts/archive.mjs --in scripts/sample-session.json --out .
# → data/ISAD/2026-12-18/session-1/ 生成 7 个文件，计数 {"danmaku":3,"questions":1,"answers":2,"roster":3}
```

- 隐私：7 个归档文件全文检索无原始学号（`2503408001` 0 命中），只有 `2503****01` 掩码与 16 位哈希。
- 幂等：同一批数据连续导出两次，7 个文件字节一致（导出时间取数据最晚时间戳，不用 `now()`）。
- 浏览器：教师身份错误口令被拒（「教师口令不正确」）、正确口令进入教师端；入仓面板渲染正常、空令牌被前端拦截。详见 `05-实施成果/验证记录.md`。

## v1.1 · 第 14–15 周 阶段一至四（D1–D4）

- `01-规划与可行性.md`：MoSCoW 收敛为 3 个 Must（M1 名单导入校验 / M2 教师身份改造 / M3 课堂数据入仓）。
- `02-需求分析.md`：UC-01–UC-16、FR-01–FR-14、NFR-01–NFR-07 与追踪矩阵。
- `03-总体设计.md`：五部分架构图 + 两张时序图（Mermaid，LR 布局）。
- `04-详细设计.md`：数据设计（ER、DDL、入仓 7 文件规范、列级权限）、时序、界面状态、安全与公平性，并补「环境适配：无 DDL 权限时的前提 B」。

## v1.0 · 第 14 周 基线

- 保留课程原型五类功能：名单导入、考勤标记、上传到仓库、弹幕、练习。
- `选课名单.json` 改为脱敏假数据（10 条），用于演示。
- `classflow/index.html` 演示入口页；`vendor/` 内置云端 SDK 与 xlsx 库，离线可用。
- `classflow.js` 上传目标由课程仓库改指本人仓库（`GH_REPO` / `GH_API`），避免误写线上生产数据。
