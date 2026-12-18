#!/usr/bin/env node
/**
 * ClassFlow 课堂数据入仓 · 归档文件组装器（Node 侧参考实现）
 *
 * 作用：把一次课堂的弹幕 / 题目 / 作答 / 名单 / 考勤组装成 7 个 JSON 文件，
 *      目录结构为 data/<课堂号>/<日期>/session-<节次>/。
 * 依据：04-详细设计.md §4.1.6（入仓文件结构与字段规范）、§4.1.7（字段映射）。
 *
 * 与浏览器端的关系：classflow.js 的 buildArchive() 按同一字段规范组装并直接写仓库；
 * 本文件供离线复算、单元测试与对拍使用（06-测试报告 TC-11 用它对拍浏览器产物）。
 *
 * 用法：
 *   node scripts/archive.mjs --in sample.json --out .            # 组装并写盘
 *   node scripts/archive.mjs --in sample.json --out . --dry-run  # 只打印清单
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

export const FILE_NAMES = [
  "danmaku.json",
  "questions.json",
  "answers.json",
  "roster.json",
  "attendance.json",
  "schema.json",
  "_manifest.json"
];

/** 学号掩码：前 4 位 + **** + 后 2 位（不足 7 位时退化为前 2 + ****） */
export function maskId(id) {
  const s = String(id || "").trim();
  if (!s) return "";
  if (s.length <= 6) return s.slice(0, 2) + "****";
  return s.slice(0, 4) + "****" + s.slice(-2);
}

/** 学号哈希：sha256("cf:" + 学号) 前 16 位十六进制，用于跨文件关联且不可逆 */
export function idHash(id) {
  return createHash("sha256").update("cf:" + String(id || "").trim()).digest("hex").slice(0, 16);
}

/** 内容哈希：sha256 十六进制全串，用于 _manifest 校验与幂等判断 */
export function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function dirOf({ room, date, sessionNo }) {
  const n = parseInt(sessionNo, 10) || 1;
  return `data/${room}/${date}/session-${n}`;
}

/**
 * 组装归档文件。
 * @param {object} input
 * @param {string} input.room        课堂号
 * @param {string} input.date        YYYY-MM-DD
 * @param {number} input.sessionNo   节次，默认 1
 * @param {Array}  input.danmaku     cf_danmaku 全量行
 * @param {Array}  input.questions   cf_questions 全量行
 * @param {Array}  input.answers     cf_answers 全量行
 * @param {object} input.roster      选课名单（含 学生 数组）
 * @param {Array}  input.audit       教师口令尝试审计（可空）
 * @param {object} input.schema      仓库根 schema.json 的内容
 * @returns {{dir:string, files:Record<string,string>, manifest:object}}
 */
export function buildArchive(input) {
  const room = String(input.room || "ISAD").trim();
  const date = String(input.date || "").trim();
  const sessionNo = parseInt(input.sessionNo, 10) || 1;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("日期格式应为 YYYY-MM-DD");
  const dir = dirOf({ room, date, sessionNo });
  // 导出时间取本批数据的最晚记录时间：同一批数据重复导出得到完全相同的字节，幂等判断才有效
  const stamps = [...(input.danmaku || []), ...(input.questions || []), ...(input.answers || [])]
    .map((r) => r.created_at || r.createdAt || "")
    .filter((s) => /^\d{4}-\d{2}-\d{2}T/.test(s))
    .sort();
  const exportedAt = stamps.length ? stamps[stamps.length - 1] : new Date().toISOString();

  const danmaku = (input.danmaku || []).map((d) => ({
    id: d.id,
    content: d.content,
    nickname: d.nickname,
    visible: d.visible !== false,
    createdAt: d.created_at || d.createdAt || ""
  }));

  const questions = (input.questions || []).map((q) => ({
    id: q.id,
    stem: q.stem,
    options: parseOptions(q.options),
    answerIndex: typeof q.answer_index === "number" ? q.answer_index : q.answerIndex,
    explanation: q.explanation || "",
    published: q.published !== false,
    createdAt: q.created_at || q.createdAt || ""
  }));

  const answerIndex = new Map(questions.map((q) => [q.id, q.answerIndex]));
  const answers = (input.answers || []).map((a) => ({
    id: a.id,
    questionId: a.question_id || a.questionId,
    studentIdMasked: maskId(a.student_id || a.studentId || a.display_name),
    studentIdHash: idHash(a.student_id || a.studentId || a.display_name),
    displayName: a.display_name || a.displayName || "",
    choice: a.choice,
    correct: answerIndex.get(a.question_id || a.questionId) === a.choice,
    createdAt: a.created_at || a.createdAt || ""
  }));

  const students = ((input.roster && input.roster.学生) || []).map((s, i) => ({
    seq: s.序号 || i + 1,
    studentIdMasked: maskId(s.学号),
    studentIdHash: idHash(s.学号),
    name: s.姓名 || "",
    major: s.专业 || "未填写",
    status: s.状态 || "正常",
    note: s.备注 || ""
  }));

  const attendance = {
    room, date, sessionNo, exportedAt,
    count: students.length,
    items: students.map((s) => ({
      studentIdHash: s.studentIdHash,
      studentIdMasked: s.studentIdMasked,
      name: s.name,
      status: s.status
    })),
    audit: (input.audit || []).map((a) => ({
      at: a.at, action: a.action, room: a.room || room
    }))
  };

  const files = {
    "danmaku.json": JSON.stringify(
      { room, date, sessionNo, exportedAt, count: danmaku.length, items: danmaku }, null, 2),
    "questions.json": JSON.stringify(
      { room, date, sessionNo, exportedAt, count: questions.length, items: questions }, null, 2),
    "answers.json": JSON.stringify(
      { room, date, sessionNo, exportedAt, count: answers.length, items: answers }, null, 2),
    "roster.json": JSON.stringify(
      { course: (input.roster && input.roster.课程) || "信息系统分析与设计",
        exportedAt, count: students.length, students }, null, 2),
    "attendance.json": JSON.stringify(attendance, null, 2),
    "schema.json": JSON.stringify(input.schema || {}, null, 2)
  };

  const manifest = {
    room, date, sessionNo, generatedAt: exportedAt,
    dir,
    files: Object.keys(files).map((name) => ({
      path: `${dir}/${name}`,
      bytes: Buffer.byteLength(files[name], "utf8"),
      sha256: sha256(files[name])
    })),
    counts: {
      danmaku: danmaku.length,
      questions: questions.length,
      answers: answers.length,
      roster: students.length
    }
  };
  files["_manifest.json"] = JSON.stringify(manifest, null, 2);

  return { dir, files, manifest };
}

function parseOptions(v) {
  if (Array.isArray(v)) return v;
  try {
    const arr = JSON.parse(String(v || "[]"));
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

/** 写盘：<outRoot>/<dir>/<file> */
export async function writeArchive(outRoot, arch) {
  const target = path.join(outRoot, arch.dir);
  await mkdir(target, { recursive: true });
  const written = [];
  for (const name of Object.keys(arch.files)) {
    const p = path.join(target, name);
    await writeFile(p, arch.files[name], "utf8");
    written.push(p);
  }
  return written;
}

/* ---------------- CLI ---------------- */
const isMain = process.argv[1] && process.argv[1].endsWith("archive.mjs");
if (isMain) {
  const args = process.argv.slice(2);
  const get = (k) => {
    const i = args.indexOf(k);
    return i > -1 ? args[i + 1] : "";
  };
  const inFile = get("--in");
  const outRoot = get("--out") || ".";
  const dry = args.includes("--dry-run");
  if (!inFile) {
    console.error("用法: node scripts/archive.mjs --in sample.json --out . [--dry-run]");
    process.exit(1);
  }
  const raw = JSON.parse(await readFile(inFile, "utf8"));
  if (!raw.schema) {
    try {
      raw.schema = JSON.parse(await readFile(path.join(outRoot, "schema.json"), "utf8"));
    } catch (e) {
      raw.schema = {};
    }
  }
  const arch = buildArchive(raw);
  console.log(`目录: ${arch.dir}`);
  console.log(`计数: ${JSON.stringify(arch.manifest.counts)}`);
  for (const f of arch.manifest.files) console.log(`  ${f.path}  ${f.bytes} B  ${f.sha256.slice(0, 12)}…`);
  if (!dry) {
    const written = await writeArchive(outRoot, arch);
    console.log(`已写入 ${written.length} 个文件`);
  }
}
