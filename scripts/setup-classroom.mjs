#!/usr/bin/env node
/**
 * 生成课堂元数据 classroom.json（A3 教师身份改造的配套工具）
 *
 * 口径依据 04-详细设计.md §4.5.2 前提 B：
 *   - 口令只以 PBKDF2-SHA256(10 万次, 盐 = 课堂号) 的十六进制摘要落盘；
 *   - 明码不写入仓库、不打印到控制台、不出现在前端源码；
 *   - 课堂码默认 30 分钟失效，演示/上课前重新生成一次即可。
 *
 * 用法：
 *   node scripts/setup-classroom.mjs --room ISAD --code "你的口令"            # 默认 30 分钟
 *   node scripts/setup-classroom.mjs --room ISAD --code "你的口令" --minutes 120
 *   node scripts/setup-classroom.mjs --room ISAD --code "你的口令" --out data
 */
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

const args = process.argv.slice(2);
const get = (k, d = "") => {
  const i = args.indexOf(k);
  return i > -1 ? args[i + 1] : d;
};

const room = String(get("--room", "ISAD")).trim();
const code = String(get("--code", "")).trim();
const minutes = parseInt(get("--minutes", "30"), 10) || 30;
const outRoot = get("--out", "data");

if (!code) {
  console.error('用法: node scripts/setup-classroom.mjs --room ISAD --code "口令" [--minutes 30] [--out data]');
  process.exit(1);
}
if (code.length < 6) {
  console.error("口令至少 6 位");
  process.exit(1);
}

const iterations = 100000;
const salt = room; // 盐取课堂号，保证同一课堂跨设备可复算
const hash = pbkdf2Sync(code, salt, iterations, 32, "sha256").toString("hex");
const expires = new Date(Date.now() + minutes * 60 * 1000).toISOString();

const meta = {
  schema: "classflow-classroom-v1",
  说明: "教师口令的不可逆摘要。明文不落仓库；口令由教师本人设定，勿写入任何文件。",
  room,
  teacherCodeHash: hash,
  salt,
  algorithm: "PBKDF2-SHA256",
  iterations,
  codeExpiresAt: expires,
  sessionNo: 1,
  generatedAt: new Date().toISOString(),
  nonce: randomBytes(4).toString("hex")
};

const target = path.join(outRoot, room);
await mkdir(target, { recursive: true });
const file = path.join(target, "classroom.json");
await writeFile(file, JSON.stringify(meta, null, 2), "utf8");

console.log(`已写入 ${file}`);
console.log(`算法 ${meta.algorithm} · 迭代 ${iterations} · 有效期至 ${expires}`);
console.log("提示：哈希可公开，明文口令请自己记住，不要写进仓库或截图。");
