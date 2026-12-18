/* ===========================================================
   ClassFlow · 《信息系统分析与设计》课堂悬浮条
   功能：名单导入 / 考勤状态标记 / 选课名单.json 生成 · 弹幕 · 练习入口
   依赖：无（原生 JS）；样式见 style.css 末尾 ClassFlow 段
   =========================================================== */
(function(){
  "use strict";

  var STORE_KEY  = "isad_classflow_roster_v1";
  var SESSION_KEY = "isad_classflow_prompted_v1";
  var ROSTER_URL = "../%E9%80%89%E8%AF%BE%E5%90%8D%E5%8D%95.json";
  var REPO_FILE = "选课名单.json";
  var XLSX_LIB = "../vendor/xlsx.full.min.js";
  var DB_NAME = "isad-classflow";
  /* 作业库：上传目标改指本人仓库，避免误写课程仓库（v1.1 起） */
  var GH_API = "https://api.github.com/repos/huitoukanmenkou/isad-classflow-2503408039";
  var GH_REPO = "huitoukanmenkou/isad-classflow-2503408039";
  var GH_BRANCH = "main";
  var GH_TOKEN_KEY = "isad_classflow_github_token_v1";
  var STATUS = ["正常", "请假", "缺勤", "迟到", "早退", "其他"];
  var STATUS_CODE = {"正常":"normal", "请假":"leave", "缺勤":"absent", "迟到":"late", "早退":"early", "其他":"other"};
  var SEEDS = [
    "欢迎来到《信息系统分析与设计》课堂",
    "ClassFlow 弹幕已开启，请文明发言",
    "有疑问可以课后在课程仓库提 Issue",
    "第 1—9 章实验共用同一项目主线",
    "记得保存学习进度与练习证据"
  ];

  var state = {
    roster: {课程:"信息系统分析与设计", 更新时间:"", 学生:[]},
    modal: null,
    lastFocus: null,
    toastTimer: null,
    danmakuOn: false,
    danmakuTimer: null,
    rosterView: {filter:"全部", keyword:""},
    xlsxPromise: null,
    githubToken: "",
    live: {dmStop:null, qStop:null, lastDm:0, lastQ:0, currentQ:0, dmList:[]}
  };

  function cloud(){ return window.ClassFlowCloud || null; }

  /* ---------------- 通用工具 ---------------- */
  function esc(v){
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function trim(v){ return String(v == null ? "" : v).trim(); }
  function byId(id){ return document.getElementById(id); }
  function baseHref(){
    try { return decodeURIComponent(location.pathname).indexOf("html教材") > -1 ? "" : "../html教材/"; }
    catch(e){ return ""; }
  }
  function isHomepage(){
    return /index\.html$/.test(location.pathname) && decodeURIComponentSafe(location.pathname).indexOf("html教材") > -1;
  }
  function decodeURIComponentSafe(s){
    try { return decodeURIComponent(s); } catch(e){ return s; }
  }
  function toast(msg, type){
    var t = byId("cfToast");
    if(!t){
      t = document.createElement("div");
      t.id = "cfToast";
      t.className = "cf-toast";
      t.setAttribute("role", "status");
      t.setAttribute("aria-live", "polite");
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.className = "cf-toast show" + (type ? " " + type : "");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function(){ t.className = "cf-toast"; }, 3200);
  }

  /* ---------------- 名单解析 ---------------- */
  function detectDelimiter(line){
    var s = String(line || "");
    var tabs = (s.match(/\t/g) || []).length;
    var commas = (s.match(/,/g) || []).length;
    var cn = (s.match(/，/g) || []).length;
    var semi = (s.match(/;/g) || []).length;
    var best = null, max = 0;
    if(tabs > max){ best = "\t"; max = tabs; }
    if(commas > max){ best = ","; max = commas; }
    if(cn > max){ best = "，"; max = cn; }
    if(semi > max){ best = ";"; max = semi; }
    return best;
  }
  function parseCsvLine(line){
    var out = [], cur = "", quoted = false;
    for(var i = 0; i < line.length; i++){
      var c = line.charAt(i);
      if(c === '"'){
        if(quoted && line.charAt(i + 1) === '"'){ cur += '"'; i++; }
        else quoted = !quoted;
      }else if(c === "," && !quoted){
        out.push(cur.trim()); cur = "";
      }else cur += c;
    }
    out.push(cur.trim());
    return out;
  }
  function splitLine(line, delim){
    if(delim === null) return line.trim().split(/\s{2,}/).map(trim);
    if(delim === ",") return parseCsvLine(line);
    return line.split(delim).map(trim);
  }
  function pick(o, keys){
    for(var i = 0; i < keys.length; i++){
      var v = o[keys[i]];
      if(v !== undefined && v !== null && v !== "") return v;
    }
    return "";
  }
  function normalizeData(data){
    var arr = Array.isArray(data) ? data : ((data && (data.学生 || data.students || data.data)) || []);
    if(!Array.isArray(arr)) return [];
    return arr.map(function(o){
      return {
        序号: pick(o, ["序号", "no", "NO", "index", "order"]),
        学号: pick(o, ["学号", "studentId", "student_id", "sid", "id", "ID"]),
        姓名: pick(o, ["姓名", "name", "Name"]),
        专业: pick(o, ["专业", "major", "Major", "院系"]),
        状态: pick(o, ["状态", "status", "statusText"]),
        备注: pick(o, ["备注", "note", "remark"])
      };
    });
  }
  function parseRosterText(text){
    var t = String(text || "").trim();
    if(!t) return {header:[], rows:[], hasHeader:false};
    if(t.charAt(0) === "[" || t.charAt(0) === "{"){
      var data;
      try { data = JSON.parse(t); }
      catch(e){ throw new Error("JSON 解析失败：" + e.message); }
      var arr = normalizeData(data);
      if(!arr.length) throw new Error("JSON 中没有读到学生记录");
      var keys = ["序号", "学号", "姓名", "专业", "状态", "备注"];
      return {
        header: keys,
        rows: arr.map(function(s){ return keys.map(function(k){ return s[k] || ""; }); }),
        hasHeader: true,
        json: true
      };
    }
    var lines = t.split(/\r?\n/).filter(function(l){ return l.trim(); });
    var delim = detectDelimiter(lines[0]);
    var matrix = lines.map(function(l){ return splitLine(l, delim); });
    var width = 0;
    matrix.forEach(function(r){ if(r.length > width) width = r.length; });
    if(width > 12) width = 12;
    matrix.forEach(function(r){ while(r.length < width) r.push(""); });
    var hasHeader = matrix[0].some(function(c){
      return /学号|姓名|专业|序号|student|name|major|^id$|^no\.?$/i.test(trim(c));
    });
    var header = hasHeader ? matrix[0].slice(0, width) : [];
    if(!hasHeader){ for(var i = 0; i < width; i++) header.push("第" + (i + 1) + "列"); }
    var rows = hasHeader ? matrix.slice(1) : matrix;
    return {header:header, rows:rows, hasHeader:hasHeader, delimiter:delim};
  }
  function guessMapping(parsed){
    var g = {};
    var patterns = {
      学号: /学号|student\s*id|^id$|^sno$|^no\./i,
      姓名: /姓名|名字|^name$/i,
      专业: /专业|major|院系/i,
      状态: /状态|考勤|status/i,
      备注: /备注|说明|note|remark/i,
      序号: /序号|^no\.?$|编号|index|序/i
    };
    ["学号", "姓名", "专业", "状态", "备注", "序号"].forEach(function(k){
      for(var i = 0; i < parsed.header.length; i++){
        if(g[k] === undefined && patterns[k].test(trim(parsed.header[i]))) g[k] = i;
      }
    });
    if(!parsed.hasHeader){
      if(parsed.header.length >= 4){ g.序号 = 0; g.学号 = 1; g.姓名 = 2; g.专业 = 3; }
      else if(parsed.header.length === 3){ g.学号 = 0; g.姓名 = 1; g.专业 = 2; }
      else if(parsed.header.length === 2){ g.学号 = 0; g.姓名 = 1; }
    }
    return g;
  }

  /* ---------------- 存取与 JSON ---------------- */
  function loadLocal(){
    try {
      var raw = localStorage.getItem(STORE_KEY);
      var data = raw ? JSON.parse(raw) : null;
      return data && Array.isArray(data.学生) ? data : null;
    } catch(e){ return null; }
  }
  function saveLocal(){
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state.roster));
      return true;
    } catch(e){
      toast("本机存储不可用，状态可能无法保留", "warn");
      return false;
    }
  }
  function hasRoster(){ return state.roster.学生.length > 0; }
  function rosterJson(){
    return JSON.stringify({
      课程: state.roster.课程 || "信息系统分析与设计",
      更新时间: state.roster.更新时间 || "",
      学生: state.roster.学生.map(function(s){
        return {
          序号: Number(s.序号) || 0,
          学号: String(s.学号 || ""),
          姓名: String(s.姓名 || ""),
          专业: String(s.专业 || ""),
          状态: STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常",
          备注: String(s.备注 || "")
        };
      })
    }, null, 2);
  }
  function downloadJson(text){
    try {
      var blob = new Blob([text], {type:"application/json;charset=utf-8"});
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "选课名单.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function(){ URL.revokeObjectURL(url); }, 1500);
      return true;
    } catch(e){ return false; }
  }
  /* ---- 导出到仓库：绑定目录后可一键写入 ---- */
  function openDb(){
    return new Promise(function(resolve, reject){
      if(!window.indexedDB){ reject(new Error("浏览器不支持目录记忆")); return; }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function(){ req.result.createObjectStore("settings"); };
      req.onsuccess = function(){ resolve(req.result); };
      req.onerror = function(){ reject(req.error || new Error("数据库打开失败")); };
    });
  }
  function getRepoHandle(){
    return openDb().then(function(db){
      return new Promise(function(resolve, reject){
        var req = db.transaction("settings", "readonly").objectStore("settings").get("repoDir");
        req.onsuccess = function(){ resolve(req.result || null); };
        req.onerror = function(){ reject(req.error); };
      });
    }).catch(function(){ return null; });
  }
  function setRepoHandle(handle){
    return openDb().then(function(db){
      return new Promise(function(resolve, reject){
        var tx = db.transaction("settings", "readwrite");
        tx.objectStore("settings").put(handle, "repoDir");
        tx.oncomplete = function(){ resolve(true); };
        tx.onerror = function(){ reject(tx.error); };
      });
    }).catch(function(){ return false; });
  }
  function canWrite(handle){
    if(!handle || !handle.queryPermission) return Promise.resolve(false);
    return handle.queryPermission({mode:"readwrite"}).then(function(p){ return p === "granted"; }).catch(function(){ return false; });
  }
  function askWrite(handle){
    if(!handle || !handle.requestPermission) return Promise.resolve(false);
    return handle.requestPermission({mode:"readwrite"}).then(function(p){ return p === "granted"; }).catch(function(){ return false; });
  }
  function writeToDir(handle, text){
    return handle.getFileHandle(REPO_FILE, {create:true})
      .then(function(fh){ return fh.createWritable(); })
      .then(function(w){ return w.write(text).then(function(){ return w.close(); }); });
  }
  function updateRepoState(){
    var el = byId("cfRepoState");
    if(!el) return;
    if(!window.showDirectoryPicker){ el.textContent = "本地目录：当前浏览器不支持直接写入，可使用下载方式。"; return; }
    getRepoHandle().then(function(h){
      if(!h){ el.textContent = "本地目录：尚未绑定，点「写入本地目录」时选择 ISAD 仓库根目录。"; return; }
      canWrite(h).then(function(ok){
        el.textContent = ok ? "本地目录：已绑定，可一键写入 " + REPO_FILE + "。" : "本地目录：已绑定，写入时会请求重新授权。";
      });
    });
  }
  function saveToRepo(forcePick){
    var text = rosterJson();
    if(!hasRoster()){ openImport(); return; }
    if(!window.showDirectoryPicker){
      downloadJson(text);
      toast("当前浏览器不支持直接写入目录，已下载 " + REPO_FILE);
      return;
    }
    getRepoHandle().then(function(handle){
      if(forcePick || !handle) return null;
      return canWrite(handle).then(function(ok){
        if(ok) return handle;
        return askWrite(handle).then(function(ok2){ return ok2 ? handle : null; });
      });
    }).then(function(handle){
      if(handle) return handle;
      return window.showDirectoryPicker({id:"isad-repo", mode:"readwrite"}).then(function(picked){
        return setRepoHandle(picked).then(function(){ return picked; });
      });
    }).then(function(handle){
      if(!handle) return;
      return writeToDir(handle, text).then(function(){
        toast("已写入仓库目录：" + REPO_FILE);
        updateRepoState();
      });
    }).catch(function(e){
      if(e && e.name === "AbortError"){ toast("已取消导出", "warn"); return; }
      downloadJson(text);
      toast("直接写入失败，已改为下载 JSON", "warn");
    });
  }
  function loadXlsxLib(){
    if(window.XLSX) return Promise.resolve(window.XLSX);
    if(state.xlsxPromise) return state.xlsxPromise;
    state.xlsxPromise = new Promise(function(resolve, reject){
      var s = document.createElement("script");
      s.src = XLSX_LIB;
      s.onload = function(){ window.XLSX ? resolve(window.XLSX) : reject(new Error("解析库未就绪")); };
      s.onerror = function(){ state.xlsxPromise = null; reject(new Error("解析库加载失败")); };
      document.head.appendChild(s);
    });
    return state.xlsxPromise;
  }
  function loadFromRepo(silent){
    return fetch(ROSTER_URL + "?t=" + Date.now(), {cache:"no-store"})
      .then(function(r){ if(!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function(data){
        var arr = normalizeData(data);
        if(!arr.length) throw new Error("仓库名单为空");
        state.roster.学生 = arr.map(function(s, i){
          return {
            序号: s.序号 || (i + 1),
            学号: trim(s.学号),
            姓名: trim(s.姓名),
            专业: trim(s.专业),
            状态: STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常",
            备注: trim(s.备注)
          };
        });
        state.roster.更新时间 = (data && data.更新时间) || new Date().toLocaleString("zh-CN");
        saveLocal();
        refreshRosterRows();
        if(!silent) toast("已从仓库载入 " + arr.length + " 人");
        return arr.length;
      })
      .catch(function(e){
        if(!silent) toast("读取仓库名单失败：" + e.message, "warn");
        throw e;
      });
  }

  /* ---------------- 上传到线上仓库（GitHub Contents API） ---------------- */
  function toBase64(str){
    if(window.TextEncoder){
      var bytes = new TextEncoder().encode(str), bin = "";
      for(var i = 0; i < bytes.length; i += 0x8000){
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      return btoa(bin);
    }
    return btoa(unescape(encodeURIComponent(str)));
  }
  function ghHeaders(token){
    return {
      "Authorization": "Bearer " + token,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json"
    };
  }
  function ghPath(){ return encodeURIComponent(REPO_FILE); }
  function getOnlineSha(token){
    return fetch(GH_API + "/contents/" + ghPath() + "?ref=" + GH_BRANCH, {headers:ghHeaders(token)})
      .then(function(r){
        if(r.status === 200) return r.json().then(function(j){ return j.sha || null; });
        if(r.status === 404) return null;
        if(r.status === 401) throw new Error("令牌无效或已过期");
        if(r.status === 403) throw new Error("没有访问权限或请求过于频繁");
        throw new Error("HTTP " + r.status);
      });
  }
  function putOnline(token, text, sha){
    var payload = {message:"ClassFlow: 更新选课名单", content:toBase64(text), branch:GH_BRANCH};
    if(sha) payload.sha = sha;
    return fetch(GH_API + "/contents/" + ghPath(), {
      method:"PUT", headers:ghHeaders(token), body:JSON.stringify(payload)
    }).then(function(r){
      return r.json().then(function(j){
        var failed = (typeof r.status === "number") ? (r.status >= 400) : !r.ok;
        if(failed) throw new Error(j.message || ("HTTP " + (r.status || "")));
        return j;
      });
    });
  }
  function getToken(){
    if(state.githubToken) return state.githubToken;
    try { return sessionStorage.getItem(GH_TOKEN_KEY) || ""; } catch(e){ return ""; }
  }
  function openUploadModal(){
    var token = getToken();
    var body =
      '<p class="cf-sub">将当前名单直接提交到线上仓库 <code>' + GH_REPO + '</code> → <code>' + REPO_FILE + '</code>（<code>' + GH_BRANCH + '</code> 分支）。</p>' +
      '<label class="cf-field"><span>GitHub Personal Access Token</span>' +
        '<input type="password" id="cfToken" autocomplete="off" spellcheck="false" placeholder="ghp_… 或 github_pat_…" value="' + esc(token) + '">' +
      '</label>' +
      '<label class="cf-check"><input type="checkbox" id="cfRememberToken"' + (token ? " checked" : "") + '> 本次会话记住令牌（只存于浏览器会话，不写入本地文件）</label>' +
      '<p class="cf-sub">令牌需对该仓库有 Contents 写权限：经典 token 勾选 <code>repo</code>；fine-grained token 授予该仓库 <code>Contents: write</code>。' +
        '<a href="https://github.com/settings/tokens/new?scopes=repo&description=ISAD%20ClassFlow" target="_blank" rel="noopener noreferrer">创建令牌 →</a></p>' +
      '<p class="cf-sub" id="cfUploadStatus">令牌只用于调用 GitHub API，不会随名单内容上传。</p>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="doUpload">上传并提交</button>';
    openModal("上传到线上仓库", body, foot);
  }
  function performUpload(){
    var input = byId("cfToken");
    var token = input ? input.value.trim() : "";
    if(!token){ toast("请输入 GitHub 令牌", "warn"); return; }
    state.githubToken = token;
    try {
      if(byId("cfRememberToken").checked) sessionStorage.setItem(GH_TOKEN_KEY, token);
      else sessionStorage.removeItem(GH_TOKEN_KEY);
    } catch(e){}
    var status = byId("cfUploadStatus");
    status.textContent = "正在检查线上文件…";
    var text = rosterJson();
    getOnlineSha(token).then(function(sha){
      status.textContent = "正在提交到 GitHub…";
      return putOnline(token, text, sha);
    }).then(function(res){
      var url = res.html_url || ("https://github.com/" + GH_REPO + "/blob/" + GH_BRANCH + "/" + ghPath());
      status.innerHTML = '✓ 已上传并提交 · <a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">查看线上文件 →</a>';
      status.className = "cf-sub cf-ok-inline";
      toast("已上传到线上仓库");
    }).catch(function(e){
      var msg = (e && e.message) || "未知错误";
      if(msg.indexOf("fetch") > -1 || msg.indexOf("Failed") > -1) msg = "网络请求失败，请检查网络后重试";
      status.textContent = "上传失败：" + msg;
      status.className = "cf-sub";
      toast("上传失败：" + msg, "warn");
    });
  }

  /* ================= 课堂数据入仓（A5） =================
     依据 04-详细设计.md §4.1.6 / §4.1.7：一次课堂落 7 个文件到
     data/<课堂号>/<日期>/session-<节次>/，最后写 _manifest.json 并回读校验。
     与 scripts/archive.mjs 使用同一字段规范（仓库根 schema.json）。 */

  function todayStr(){
    var d = new Date(), p = function(n){ return ("0" + n).slice(-2); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }
  function maskId(id){
    var s = trim(id);
    if(!s) return "";
    if(s.length <= 6) return s.slice(0, 2) + "****";
    return s.slice(0, 4) + "****" + s.slice(-2);
  }
  function sha256Hex(text){
    if(!window.crypto || !window.crypto.subtle) return Promise.reject(new Error("当前环境不支持 WebCrypto"));
    return window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then(function(buf){
      var b = new Uint8Array(buf), s = "";
      for(var i = 0; i < b.length; i++) s += ("0" + b[i].toString(16)).slice(-2);
      return s;
    });
  }
  function idHash(id){ return sha256Hex("cf:" + trim(id)).then(function(h){ return h.slice(0, 16); }); }
  function repoPathEncoded(p){
    return String(p).split("/").map(encodeURIComponent).join("/");
  }
  function getFileSha(token, repoPath){
    return fetch(GH_API + "/contents/" + repoPathEncoded(repoPath) + "?ref=" + GH_BRANCH, {headers:ghHeaders(token)})
      .then(function(r){
        if(r.status === 200) return r.json().then(function(j){ return j.sha || null; });
        if(r.status === 404) return null;
        if(r.status === 401) throw new Error("E401 令牌无效或已过期");
        if(r.status === 403) throw new Error("E403 没有访问权限或请求过于频繁");
        throw new Error("E402 HTTP " + r.status);
      });
  }
  function getFileText(token, repoPath){
    return fetch(GH_API + "/contents/" + repoPathEncoded(repoPath) + "?ref=" + GH_BRANCH, {headers:ghHeaders(token)})
      .then(function(r){ return r.status === 200 ? r.json() : null; })
      .then(function(j){
        if(!j || !j.content) return "";
        return decodeURIComponent(escape(atob(String(j.content).replace(/\s/g, ""))));
      });
  }
  function putFile(token, repoPath, text, sha, message){
    var payload = {message: message || "ClassFlow: 课堂数据入仓", content:toBase64(text), branch:GH_BRANCH};
    if(sha) payload.sha = sha;
    return fetch(GH_API + "/contents/" + repoPathEncoded(repoPath), {
      method:"PUT", headers:ghHeaders(token), body:JSON.stringify(payload)
    }).then(function(r){
      return r.json().then(function(j){
        var failed = (typeof r.status === "number") ? (r.status >= 400) : !r.ok;
        if(failed) throw new Error((r.status === 409 ? "E409 内容冲突，" : "E404 ") + (j.message || ("HTTP " + r.status)));
        return j;
      });
    });
  }
  /* 退避重试 1s / 3s / 9s，最多 3 次（04 §4.4.3） */
  function putWithRetry(token, repoPath, text, message){
    var delays = [1000, 3000, 9000], attempt = 0;
    function once(){
      return getFileSha(token, repoPath).then(function(sha){
        return putFile(token, repoPath, text, sha, message);
      }).catch(function(e){
        var msg = (e && e.message) || "";
        var retryable = msg.indexOf("E409") === 0 || msg.indexOf("E404") === 0 || msg.indexOf("Failed") > -1 || msg.indexOf("fetch") > -1;
        if(!retryable || attempt >= delays.length) throw e;
        var wait = delays[attempt++];
        return new Promise(function(res){ setTimeout(res, wait); }).then(once);
      });
    }
    return once();
  }
  function fetchAllDanmaku(){
    var out = [], last = 0, guard = 0;
    function loop(){
      if(guard++ > 40) return Promise.resolve(out);
      return cloud().fetchDanmaku(last, 100).then(function(rows){
        if(!rows.length) return out;
        rows.forEach(function(r){ out.push(r); last = Math.max(last, r.id); });
        return loop();
      });
    }
    return loop();
  }
  function fetchAllQuestions(){
    var out = [], last = 0, guard = 0;
    function loop(){
      if(guard++ > 40) return Promise.resolve(out);
      return cloud().fetchQuestions(last).then(function(rows){
        if(!rows.length) return out;
        rows.forEach(function(r){ out.push(r); last = Math.max(last, r.id); });
        return loop();
      });
    }
    return loop();
  }
  function fetchAllAnswers(questions){
    var out = [];
    return questions.reduce(function(chain, q){
      return chain.then(function(){
        return cloud().fetchAnswers(q.id).then(function(rows){
          rows.forEach(function(r){ out.push(r); });
        });
      });
    }, Promise.resolve()).then(function(){ return out; });
  }
  /* 组装 7 个文件（与 scripts/archive.mjs 同规则） */
  function buildArchive(opt){
    var room = opt.room, date = opt.date, sessionNo = opt.sessionNo;
    var dir = "data/" + room + "/" + date + "/session-" + sessionNo;
    /* 与 Node 侧一致：导出时间取本批数据的最晚记录时间，保证重复入仓字节一致 */
    var stamps = [].concat(opt.danmaku || [], opt.questions || [], opt.answers || [])
      .map(function(r){ return r.created_at || r.createdAt || ""; })
      .filter(function(s){ return /^\d{4}-\d{2}-\d{2}T/.test(s); })
      .sort();
    var exportedAt = stamps.length ? stamps[stamps.length - 1] : new Date().toISOString();
    var answerIdx = {};
    opt.questions.forEach(function(q){
      answerIdx[q.id] = (typeof q.answer_index === "number") ? q.answer_index : Number(q.answer_index);
    });
    var answers = opt.answers.map(function(a){
      return {
        id: a.id,
        questionId: a.question_id,
        studentIdMasked: maskId(a.student_id || a.display_name),
        studentIdHash: "",
        displayName: a.display_name || "",
        choice: a.choice,
        correct: answerIdx[a.question_id] === a.choice,
        createdAt: a.created_at || ""
      };
    });
    var students = (state.roster.学生 || []).map(function(s, i){
      return {
        seq: s.序号 || i + 1,
        studentIdMasked: maskId(s.学号),
        studentIdHash: "",
        name: s.姓名 || "",
        major: s.专业 || "未填写",
        status: s.状态 || "正常",
        note: s.备注 || ""
      };
    });
    return Promise.all(answers.map(function(a, i){
      return idHash(opt.answers[i].student_id || opt.answers[i].display_name).then(function(h){ a.studentIdHash = h; });
    }).concat(students.map(function(s, i){
      return idHash((state.roster.学生[i] || {}).学号).then(function(h){ s.studentIdHash = h; });
    }))).then(function(){
      var files = {};
      files["danmaku.json"] = JSON.stringify({room:room, date:date, sessionNo:sessionNo, exportedAt:exportedAt,
        count:opt.danmaku.length, items:opt.danmaku.map(function(d){
          return {id:d.id, content:d.content, nickname:d.nickname, visible:d.visible !== false, createdAt:d.created_at || ""};
        })}, null, 2);
      files["questions.json"] = JSON.stringify({room:room, date:date, sessionNo:sessionNo, exportedAt:exportedAt,
        count:opt.questions.length, items:opt.questions.map(function(q){
          var opts = q.options;
          if(typeof opts === "string"){ try { opts = JSON.parse(opts); } catch(e){ opts = []; } }
          return {id:q.id, stem:q.stem, options:opts || [], answerIndex:answerIdx[q.id],
            explanation:q.explanation || "", published:q.published !== false, createdAt:q.created_at || ""};
        })}, null, 2);
      files["answers.json"] = JSON.stringify({room:room, date:date, sessionNo:sessionNo, exportedAt:exportedAt,
        count:answers.length, items:answers}, null, 2);
      files["roster.json"] = JSON.stringify({course:state.roster.课程 || "信息系统分析与设计",
        exportedAt:exportedAt, count:students.length, students:students}, null, 2);
      files["attendance.json"] = JSON.stringify({room:room, date:date, sessionNo:sessionNo, exportedAt:exportedAt,
        count:students.length,
        items:students.map(function(s){
          return {studentIdHash:s.studentIdHash, studentIdMasked:s.studentIdMasked, name:s.name, status:s.status};
        }),
        audit:(opt.audit || [])}, null, 2);
      var schemaText = JSON.stringify(opt.schema || {}, null, 2);
      files["schema.json"] = schemaText;
      var names = Object.keys(files);
      return Promise.all(names.map(function(n){ return sha256Hex(files[n]); })).then(function(hashes){
        var manifest = {
          room:room, date:date, sessionNo:sessionNo, generatedAt:exportedAt, dir:dir,
          files:names.map(function(n, i){
            return {path: dir + "/" + n, bytes: new TextEncoder().encode(files[n]).length, sha256: hashes[i]};
          }),
          counts:{danmaku:opt.danmaku.length, questions:opt.questions.length, answers:answers.length, roster:students.length}
        };
        files["_manifest.json"] = JSON.stringify(manifest, null, 2);
        return {dir:dir, files:files, manifest:manifest};
      });
    });
  }
  function archiveClassroom(opt){
    opt = opt || {};
    var token = getToken();
    if(!token) return Promise.reject(new Error("E401 缺少 GitHub 令牌：请先在「上传」中填写并记住令牌"));
    var room = trim(opt.room) || cloud().config.defaultRoom;
    var date = trim(opt.date) || todayStr();
    var sessionNo = parseInt(opt.sessionNo, 10) || 1;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) return Promise.reject(new Error("E401 日期格式应为 YYYY-MM-DD"));
    var progress = opt.onProgress || function(){};
    var ctx = {};
    return Promise.all([
      fetch(GH_API + "/contents/schema.json?ref=" + GH_BRANCH, {headers:ghHeaders(token)})
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(function(j){
          if(!j || !j.content) return {};
          try { return JSON.parse(decodeURIComponent(escape(atob(String(j.content).replace(/\s/g, ""))))); } catch(e){ return {}; }
        })
    ]).then(function(res){
      ctx.schema = res[0] || {};
      progress("拉取弹幕…");
      return fetchAllDanmaku();
    }).then(function(danmaku){
      ctx.danmaku = danmaku;
      progress("拉取题目…");
      return fetchAllQuestions();
    }).then(function(questions){
      ctx.questions = questions;
      progress("拉取作答…");
      return fetchAllAnswers(questions);
    }).then(function(answers){
      ctx.answers = answers;
      progress("组装 7 个文件…");
      return buildArchive({room:room, date:date, sessionNo:sessionNo, danmaku:ctx.danmaku,
        questions:ctx.questions, answers:ctx.answers, audit:(cloud().getAudit ? cloud().getAudit() : []), schema:ctx.schema});
    }).then(function(arch){
      ctx.arch = arch;
      var names = Object.keys(arch.files);
      var skipped = [], commit = null;
      var chain = Promise.resolve();
      names.forEach(function(name){
        chain = chain.then(function(){
          var path = arch.dir + "/" + name;
          progress("写入 " + name + "…");
          return getFileText(token, path).then(function(remote){
            if(remote && remote === arch.files[name]){
              skipped.push(path);
              return null;
            }
            return putWithRetry(token, path, arch.files[name], "ClassFlow: 入仓 " + arch.dir);
          }).then(function(res){ if(res && res.commit) commit = res.commit; });
        });
      });
      return chain.then(function(){
        progress("回读校验…");
        return getFileText(token, arch.dir + "/_manifest.json");
      }).then(function(remoteManifest){
        var ok = false;
        try { ok = JSON.parse(remoteManifest).counts.answers === arch.manifest.counts.answers; } catch(e){ ok = false; }
        return {dir:arch.dir, counts:arch.manifest.counts, skipped:skipped,
          commitUrl: commit ? commit.html_url : "", verified: ok};
      });
    });
  }
  function openArchiveModal(){
    var body =
      '<p class="cf-sub">把本次课堂的弹幕、题目、作答、名单、考勤组装成 7 个 JSON，写入 ' +
        '<code>data/&lt;课堂号&gt;/&lt;日期&gt;/session-&lt;节次&gt;/</code>（依据 04 §4.1.6）。</p>' +
      '<label class="cf-field"><span>课堂号</span><input id="cfArcRoom" type="text" maxlength="24" value="' +
        esc((liveIdentity() && liveIdentity().room) || cloud().config.defaultRoom) + '"></label>' +
      '<label class="cf-field"><span>日期</span><input id="cfArcDate" type="date" value="' + todayStr() + '"></label>' +
      '<label class="cf-field"><span>节次</span><input id="cfArcSession" type="number" min="1" max="6" value="1"></label>' +
      '<label class="cf-field"><span>GitHub 令牌</span><input type="password" id="cfArcToken" autocomplete="off" value="' + esc(getToken()) + '" placeholder="ghp_…"></label>' +
      '<p class="cf-sub" id="cfArcStatus">令牌只需 Contents 写权限，仅本次会话使用。</p>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="doArchive">开始入仓</button>';
    openModal("课堂数据入仓", body, foot);
  }
  function doArchive(){
    var token = byId("cfArcToken") ? byId("cfArcToken").value.trim() : "";
    if(!token){ toast("请输入 GitHub 令牌", "warn"); return; }
    state.githubToken = token;
    var status = byId("cfArcStatus");
    var setStatus = function(msg){ if(status) status.textContent = msg; };
    setStatus("开始…");
    archiveClassroom({
      room: byId("cfArcRoom").value, date: byId("cfArcDate").value, sessionNo: byId("cfArcSession").value,
      onProgress: setStatus
    }).then(function(r){
      var tail = r.verified ? "回读校验一致" : "回读校验不一致，请检查";
      status.innerHTML = "✓ " + r.dir + " · 弹幕 " + r.counts.danmaku + " / 题 " + r.counts.questions +
        " / 作答 " + r.counts.answers + " / 名单 " + r.counts.roster +
        (r.skipped.length ? " · 跳过 " + r.skipped.length + " 个未变文件" : "") +
        " · " + tail +
        (r.commitUrl ? ' · <a href="' + esc(r.commitUrl) + '" target="_blank" rel="noopener noreferrer">查看提交 →</a>' : "");
      status.className = "cf-sub cf-ok-inline";
      toast("入仓完成");
    }).catch(function(e){
      setStatus("✗ " + ((e && e.message) || "未知错误"));
      status.className = "cf-sub cf-err-inline";
      toast("入仓失败：" + ((e && e.message) || ""), "warn");
    });
  }

  /* ---------------- 悬浮条 ---------------- */
  function initDock(){
    if(byId("cfDock")) return;
    var dock = document.createElement("aside");
    dock.id = "cfDock";
    dock.className = "cf-dock";
    dock.setAttribute("aria-label", "ClassFlow 课堂工具");
    dock.innerHTML =
      '<div class="cf-tools" id="cfTools" hidden>' +
        '<button type="button" class="cf-tool" data-cf="roster"><span class="cf-ico">名</span><span>名单</span></button>' +
        '<button type="button" class="cf-tool" data-cf="live"><span class="cf-ico">互</span><span>互动</span></button>' +
        '<button type="button" class="cf-tool" data-cf="danmaku" aria-pressed="false"><span class="cf-ico">弹</span><span>弹幕</span></button>' +
        '<button type="button" class="cf-tool" data-cf="practice"><span class="cf-ico">练</span><span>练习</span></button>' +
        '<button type="button" class="cf-tool" data-cf="export" title="上传到线上仓库（GitHub）"><span class="cf-ico">云</span><span>上传</span></button>' +
        '<button type="button" class="cf-tool" data-cf="archive" title="课堂数据入仓（A5）"><span class="cf-ico">仓</span><span>入仓</span></button>' +
      '</div>' +
      '<button type="button" class="cf-toggle" id="cfToggle" aria-expanded="false" aria-controls="cfTools" aria-label="展开 ClassFlow 课堂工具">' +
        '<span class="cf-mark">CF</span><span class="cf-name">ClassFlow</span><span class="cf-arrow" aria-hidden="true">›</span>' +
      '</button>';
    document.body.appendChild(dock);

    byId("cfToggle").addEventListener("click", function(){
      var tools = byId("cfTools");
      var open = tools.hidden;
      tools.hidden = !open;
      dock.classList.toggle("open", open);
      this.setAttribute("aria-expanded", String(open));
      this.setAttribute("aria-label", (open ? "收起" : "展开") + " ClassFlow 课堂工具");
      if(open && !hasRoster() && isHomepage()){
        var prompted = false;
        try { prompted = sessionStorage.getItem(SESSION_KEY) === "1"; } catch(e){}
        if(!prompted){
          try { sessionStorage.setItem(SESSION_KEY, "1"); } catch(e){}
          openImport();
        }
      }
    });

    dock.addEventListener("click", function(e){
      var btn = e.target.closest ? e.target.closest(".cf-tool") : null;
      if(!btn) return;
      var action = btn.getAttribute("data-cf");
      if(action === "roster"){ hasRoster() ? openRoster() : openImport(); }
      else if(action === "live") openLiveEntry();
      else if(action === "danmaku") toggleDanmaku(btn);
      else if(action === "practice") openPractice();
      else if(action === "export") openUploadModal();
      else if(action === "archive") openArchiveModal();
    });
  }

  /* ---------------- 弹窗 ---------------- */
  function ensureModal(){
    if(state.modal) return state.modal;
    var m = document.createElement("div");
    m.className = "cf-modal";
    m.id = "cfModal";
    m.hidden = true;
    m.setAttribute("role", "dialog");
    m.setAttribute("aria-modal", "true");
    m.setAttribute("aria-labelledby", "cfModalTitle");
    m.innerHTML =
      '<div class="cf-modal-card">' +
        '<header class="cf-modal-head"><h3 class="cf-modal-title" id="cfModalTitle"></h3>' +
        '<button type="button" class="cf-modal-close" data-cf-modal="close" aria-label="关闭弹窗">×</button></header>' +
        '<div class="cf-modal-body"></div><footer class="cf-modal-foot"></footer>' +
      '</div>';
    document.body.appendChild(m);
    state.modal = m;
    m.addEventListener("click", function(e){
      if(e.target === m) closeModal();
    });
    m.querySelector(".cf-modal-close").addEventListener("click", closeModal);
    document.addEventListener("keydown", function(e){
      if(!state.modal || state.modal.hidden) return;
      if(e.key === "Escape"){ closeModal(); return; }
      if(e.key !== "Tab") return;
      var f = state.modal.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]');
      if(!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if(e.shiftKey && document.activeElement === first){ e.preventDefault(); last.focus(); }
      else if(!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
    });
    return m;
  }
  function wireFoot(){
    var foot = state.modal.querySelector(".cf-modal-foot");
    function handle(e){
      var b = e.target.closest ? e.target.closest("[data-cf-modal]") : null;
      if(!b) return;
      var a = b.getAttribute("data-cf-modal");
      if(a === "close") closeModal();
      else if(a === "liveEnter") enterLive();
      else if(a === "liveSwitch"){ cloud().clearIdentity(); stopLiveSync(); closeModal(); openLiveEntry(); }
      else if(a === "livePublish"){
        var stem = byId("cfQStem"), opts = byId("cfQOpts"), ans = byId("cfQAnswer");
        if(!stem || !stem.value.trim()){ toast("请输入题干", "warn"); return; }
        var list = opts.value.split(/\r?\n/).map(function(x){ return x.trim(); }).filter(Boolean);
        if(list.length < 2){ toast("至少填写两个选项", "warn"); return; }
        cloud().publishQuestion({stem:stem.value, options:list, answer_index:ans.value}).then(function(){
          toast("题目已发布给学生端"); stem.value = ""; opts.value = ""; refreshTeacherList();
        }).catch(function(err){ toast(err.message, "warn"); });
      }
      else if(a === "liveSend") sendLive();
      else if(a === "liveBack") openTeacherPanel(liveIdentity());
      else if(a === "save") openUploadModal();
      else if(a === "doArchive") doArchive();
      else if(a === "doUpload") performUpload();
      else if(a === "localSave") saveToRepo();
      else if(a === "download"){ downloadJson(rosterJson()); toast("已下载 选课名单.json"); }
      else if(a === "roster") openRoster();
      else if(a === "import") openImport();
      else if(a === "reload") loadFromRepo(false).catch(function(){});
      else if(a === "rebind") saveToRepo(true);  /* 本地目录备用路径 */
      else if(a === "send"){
        var input = byId("cfDanmakuText");
        if(input && input.value.trim()){ shoot(input.value.trim()); input.value = ""; input.focus(); }
        else toast("请输入弹幕内容", "warn");
      }
      else if(a === "stop"){
        var dockBtn = document.querySelector('#cfDock [data-cf="danmaku"]');
        closeModal();
        toggleDanmaku(dockBtn);
      }
      else if(a === "clear"){
        if(confirm("确定清空本机名单吗？仓库中的 JSON 文件不会被删除。")){
          state.roster.学生 = [];
          state.roster.更新时间 = "";
          saveLocal();
          closeModal();
          toast("名单已清空");
        }
      }
    }
    foot.onclick = handle;
    var mb = state.modal.querySelector(".cf-modal-body");
    if(mb) mb.addEventListener("click", handle);
  }
  function openModal(title, bodyHtml, footHtml){
    var m = ensureModal();
    state.lastFocus = document.activeElement;
    m.querySelector(".cf-modal-title").textContent = title;
    var oldBody = m.querySelector(".cf-modal-body");
    var freshBody = oldBody.cloneNode(false);
    oldBody.parentNode.replaceChild(freshBody, oldBody);
    freshBody.innerHTML = bodyHtml;
    m.querySelector(".cf-modal-foot").innerHTML = footHtml || "";
    m.hidden = false;
    document.body.classList.add("cf-lock");
    wireFoot();
    var f = m.querySelector(".cf-modal-body button, .cf-modal-body input, .cf-modal-body textarea, .cf-modal-body select");
    if(f) f.focus();
    return m;
  }
  function closeModal(){
    if(!state.modal || state.modal.hidden) return;
    state.modal.hidden = true;
    document.body.classList.remove("cf-lock");
    if(state.lastFocus && typeof state.lastFocus.focus === "function") state.lastFocus.focus();
    state.lastFocus = null;
  }

  /* ---------------- 导入名单 ---------------- */
  function openImport(){
    var body =
      '<p class="cf-sub">支持 Excel 复制粘贴（制表符分隔）、<b>.xls / .xlsx</b> 工作簿、CSV / TSV / TXT / JSON 文件；首行可以是表头。导入后生成 <code>选课名单.json</code>。</p>' +
      '<label class="cf-field"><span>粘贴名单</span><textarea id="cfInput" rows="8" spellcheck="false" placeholder="序号,学号,姓名,专业&#10;1,2503408001,张三,信息资源管理&#10;2,2503408002,李四,图书馆学"></textarea></label>' +
      '<label class="cf-field"><span>或选择文件（.xls / .xlsx / .csv / .tsv / .txt / .json）</span><input type="file" id="cfFile" accept=".xls,.xlsx,.csv,.tsv,.txt,.json,text/csv,application/json,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>' +
      '<p class="cf-sub" id="cfRepoState"></p>' +
      '<div id="cfPreview" class="cf-preview" hidden></div>';
    var foot =
      '<label class="cf-check"><input type="radio" name="cfMode" value="replace" checked> 替换现有名单</label>' +
      '<label class="cf-check"><input type="radio" name="cfMode" value="append"' + (hasRoster() ? "" : " disabled") + '> 追加到现有名单</label>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" id="cfParse">解析并预览</button>';
    var m = openModal("导入选课名单", body, foot);
    updateRepoState();

    byId("cfFile").addEventListener("change", function(e){
      var file = e.target.files && e.target.files[0];
      if(!file) return;
      var name = file.name.toLowerCase();
      var reader = new FileReader();
      if(/\.(xls|xlsx)$/.test(name)){
        reader.onload = function(){
          loadXlsxLib().then(function(XLSX){
            var wb = XLSX.read(new Uint8Array(reader.result), {type:"array"});
            var sheet = wb.SheetNames[0];
            if(!sheet) throw new Error("工作簿中没有工作表");
            var csv = XLSX.utils.sheet_to_csv(wb.Sheets[sheet], {blankrows:false});
            byId("cfInput").value = csv;
            toast("已读取工作表“" + sheet + "”，请点击“解析并预览”");
          }).catch(function(err){
            toast("Excel 读取失败：" + err.message + "；可另存为 CSV 后导入", "warn");
          });
        };
        reader.onerror = function(){ toast("文件读取失败", "warn"); };
        reader.readAsArrayBuffer(file);
        return;
      }
      reader.onload = function(){ byId("cfInput").value = String(reader.result || ""); toast("文件已读入，请点击“解析并预览”"); };
      reader.onerror = function(){ toast("文件读取失败", "warn"); };
      reader.readAsText(file, "UTF-8");
    });
    byId("cfParse").addEventListener("click", function(){
      var text = byId("cfInput").value;
      if(!text.trim()){ toast("请先粘贴名单或选择文件", "warn"); return; }
      var parsed;
      try { parsed = parseRosterText(text); }
      catch(err){ toast(err.message, "warn"); return; }
      if(!parsed.rows.length){ toast("没有读到数据行", "warn"); return; }
      renderPreview(parsed);
    });
  }
  function renderPreview(parsed){
    var box = byId("cfPreview");
    if(!box) return;
    var guess = guessMapping(parsed);
    var keys = ["序号", "学号", "姓名", "专业", "状态", "备注"];
    var selects = parsed.header.map(function(h, i){
      return '<select data-col="' + i + '" aria-label="第' + (i + 1) + '列映射">' +
        '<option value="">不使用</option>' +
        keys.map(function(k){ return '<option value="' + k + '"' + (guess[k] === i ? " selected" : "") + '>' + k + "</option>"; }).join("") +
        "</select>";
    }).join("");
    var head = "<tr>" + selects + "</tr><tr>" + parsed.header.map(function(h){ return "<th>" + esc(h) + "</th>"; }).join("") + "</tr>";
    var body = parsed.rows.slice(0, 8).map(function(row){
      return "<tr>" + row.map(function(c){ return "<td>" + esc(c) + "</td>"; }).join("") + "</tr>";
    }).join("");
    box.innerHTML =
      '<div class="cf-preview-head">识别到 ' + parsed.rows.length + " 行 · 请在第一行下拉框确认列对应关系（下方预览前 8 行）</div>" +
      '<div class="cf-table-scroll"><table class="cf-table cf-preview-table"><thead>' + head + "</thead><tbody>" + body + "</tbody></table></div>" +
      '<button type="button" class="cf-btn" id="cfConfirm">确认导入</button>';
    box.hidden = false;
    byId("cfConfirm").addEventListener("click", function(){ confirmImport(parsed); });
    box.scrollIntoView({behavior:"smooth", block:"nearest"});
  }
  function confirmImport(parsed){
    var mapping = {};
    var sels = byId("cfPreview").querySelectorAll("select[data-col]");
    Array.prototype.forEach.call(sels, function(s){
      if(s.value) mapping[s.value] = parseInt(s.getAttribute("data-col"), 10);
    });
    if(mapping.学号 === undefined && mapping.姓名 === undefined){
      toast("请至少指定“学号”或“姓名”列", "warn"); return;
    }
    var mode = "replace";
    var checked = document.querySelector('input[name="cfMode"]:checked');
    if(checked) mode = checked.value;
    if(mode === "append" && !hasRoster()) mode = "replace";

    var list = mode === "append" ? state.roster.学生.slice() : [];
    var seen = {};
    list.forEach(function(s){ if(s.学号) seen[String(s.学号)] = true; });
    var added = 0;
    parsed.rows.forEach(function(row){
      var sid = mapping.学号 !== undefined ? trim(row[mapping.学号]) : "";
      var name = mapping.姓名 !== undefined ? trim(row[mapping.姓名]) : "";
      if(!sid && !name) return;
      if(sid && seen[sid]) return;
      var rawStatus = mapping.状态 !== undefined ? trim(row[mapping.状态]) : "";
      var major = mapping.专业 !== undefined ? trim(row[mapping.专业]) : "";
      var remark = mapping.备注 !== undefined ? trim(row[mapping.备注]) : "";
      var no = mapping.序号 !== undefined ? trim(row[mapping.序号]) : "";
      list.push({
        序号: no || (list.length + 1),
        学号: sid || ("—" + (list.length + 1)),
        姓名: name || "（未填）",
        专业: major,
        状态: STATUS.indexOf(rawStatus) > -1 ? rawStatus : "正常",
        备注: remark
      });
      if(sid) seen[sid] = true;
      added++;
    });
    if(!added){ toast("没有可导入的有效行，请检查列映射", "warn"); return; }
    list.forEach(function(s, i){ s.序号 = i + 1; });
    state.roster.学生 = list;
    state.roster.更新时间 = new Date().toLocaleString("zh-CN");
    saveLocal();
    var json = rosterJson();
    downloadJson(json);
    showImportSuccess(added, json);
  }
  function showImportSuccess(added, json){
    var m = state.modal;
    m.querySelector(".cf-modal-title").textContent = "导入完成";
    m.querySelector(".cf-modal-body").innerHTML =
      '<div class="cf-ok"><b>✓ 已导入 ' + added + " 条记录</b>" +
      "<p>已生成 <code>选课名单.json</code>，包含序号、学号、姓名、专业（另含状态、备注），并自动下载了一份。</p>" +
      '<p class="cf-sub">点击下方「上传到线上仓库」，用有写权限的 GitHub 令牌即可把 <code>选课名单.json</code> 直接提交到线上仓库；也可写入本地目录或下载后手动提交。</p></div>' +
      '<pre class="cf-json-preview">' + esc(json.slice(0, 1200)) + (json.length > 1200 ? "\n…" : "") + "</pre>";
    m.querySelector(".cf-modal-foot").innerHTML =
      '<button type="button" class="cf-btn" data-cf-modal="save">上传到线上仓库</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="localSave">写入本地目录</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="download">重新下载 JSON</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="roster">查看全班名单</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>';
    wireFoot();
  }

  /* ---------------- 全班名单与考勤状态 ---------------- */
  function statsHtml(){
    var c = {全部:state.roster.学生.length};
    STATUS.forEach(function(s){ c[s] = 0; });
    state.roster.学生.forEach(function(s){
      var k = STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常";
      c[k]++;
    });
    var keys = ["全部"].concat(STATUS);
    return '<div class="cf-stats">' + keys.map(function(k){
      return '<span class="cf-stat">' + k + " <b>" + c[k] + "</b></span>";
    }).join("") + "</div>";
  }
  function rowsHtml(){
    var kw = state.rosterView.keyword.toLowerCase();
    var filter = state.rosterView.filter;
    var rows = [];
    state.roster.学生.forEach(function(s, i){
      if(filter !== "全部" && (STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常") !== filter) return;
      var hay = [s.序号, s.学号, s.姓名, s.专业, s.备注].join(" ").toLowerCase();
      if(kw && hay.indexOf(kw) < 0) return;
      rows.push({i:i, s:s});
    });
    if(!rows.length) return '<tr><td colspan="6" class="cf-empty">没有符合条件的学生</td></tr>';
    return rows.map(function(r){
      var s = r.s, st = STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常";
      return "<tr>" +
        "<td>" + esc(s.序号) + "</td>" +
        "<td>" + esc(s.学号) + "</td>" +
        "<td><b>" + esc(s.姓名) + "</b></td>" +
        "<td>" + esc(s.专业) + "</td>" +
        '<td><select class="cf-status cf-s-' + STATUS_CODE[st] + '" data-status="' + r.i + '" aria-label="' + esc(s.姓名) + '的考勤状态">' +
          STATUS.map(function(k){ return '<option value="' + k + '"' + (k === st ? " selected" : "") + ">" + k + "</option>"; }).join("") +
        "</select></td>" +
        '<td><input class="cf-remark" data-remark="' + r.i + '" value="' + esc(s.备注) + '" placeholder="备注" aria-label="' + esc(s.姓名) + '的备注"></td>' +
      "</tr>";
    }).join("");
  }
  function refreshRosterRows(){
    var m = state.modal;
    if(!m || m.hidden) return;
    var body = m.querySelector(".cf-modal-body");
    var tbody = byId("cfRosterRows");
    if(!body || !tbody) return;
    tbody.innerHTML = rowsHtml();
    var stats = byId("cfStats");
    if(stats) stats.innerHTML = statsHtml();
    Array.prototype.forEach.call(body.querySelectorAll(".cf-chip"), function(chip){
      chip.classList.toggle("on", chip.getAttribute("data-filter") === state.rosterView.filter);
    });
  }
  function openRoster(){
    state.rosterView = {filter:"全部", keyword:""};
    var body =
      '<div id="cfStats">' + statsHtml() + "</div>" +
      '<div class="cf-toolbar"><input id="cfSearch" class="cf-search" type="search" placeholder="搜索学号 / 姓名 / 专业" aria-label="搜索名单">' +
      '<div class="cf-chips">' + ["全部"].concat(STATUS).map(function(k){
        return '<button type="button" class="cf-chip' + (k === "全部" ? " on" : "") + '" data-filter="' + k + '">' + k + "</button>";
      }).join("") + "</div></div>" +
      '<div class="cf-table-scroll"><table class="cf-table"><thead><tr>' +
        "<th>序号</th><th>学号</th><th>姓名</th><th>专业</th><th>状态</th><th>备注</th>" +
      "</tr></thead><tbody id=\"cfRosterRows\">" + rowsHtml() + "</tbody></table></div>" +
      '<p class="cf-sub" id="cfRepoState"></p>' +
      '<p class="cf-sub">状态与备注保存在本机浏览器；上传到线上仓库后全班可见。更新时间：' + esc(state.roster.更新时间 || "—") + "</p>";
    var foot =
      '<button type="button" class="cf-btn" data-cf-modal="save">上传到线上仓库</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="localSave">写入本地目录</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="download">下载 JSON</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="rebind">换本地目录</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="reload">从仓库载入</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="import">重新导入</button>' +
      '<button type="button" class="cf-btn danger" data-cf-modal="clear">清空名单</button>';
    var m = openModal("全班名单 · 考勤标记", body, foot);
    updateRepoState();
    var mb = m.querySelector(".cf-modal-body");
    mb.addEventListener("input", function(e){
      if(e.target.id === "cfSearch"){
        state.rosterView.keyword = e.target.value.trim();
        refreshRosterRows();
      }
      if(e.target.matches && e.target.matches("[data-remark]")){
        var i = parseInt(e.target.getAttribute("data-remark"), 10);
        if(state.roster.学生[i]){
          state.roster.学生[i].备注 = e.target.value;
          state.roster.更新时间 = new Date().toLocaleString("zh-CN");
          saveLocal();
        }
      }
    });
    mb.addEventListener("change", function(e){
      if(!e.target.matches || !e.target.matches("[data-status]")) return;
      var i = parseInt(e.target.getAttribute("data-status"), 10);
      var s = state.roster.学生[i];
      if(!s) return;
      s.状态 = e.target.value;
      s.备注 = s.备注 || "";
      state.roster.更新时间 = new Date().toLocaleString("zh-CN");
      saveLocal();
      e.target.className = "cf-status cf-s-" + (STATUS_CODE[s.状态] || "other");
      refreshRosterRows();
      toast(s.姓名 + " 已标记为“" + s.状态 + "”");
    });
    mb.addEventListener("click", function(e){
      var chip = e.target.closest ? e.target.closest("[data-filter]") : null;
      if(!chip) return;
      state.rosterView.filter = chip.getAttribute("data-filter");
      refreshRosterRows();
    });
  }

  /* ---------------- 云端师生互动 ---------------- */
  function hasCloud(){ return !!cloud(); }
  function liveIdentity(){ return hasCloud() ? cloud().getIdentity() : null; }

  function openLiveEntry(){
    if(!hasCloud()){ toast("互动模块未加载", "warn"); return; }
    var id = liveIdentity();
    if(id){ openLivePanel(); return; }
    var body =
      '<p class="cf-sub">输入课堂号与昵称即可进入；同一课堂号内学生弹幕与答题实时汇聚到教师端（约 2 秒同步）。</p>' +
      '<label class="cf-field"><span>身份</span><select id="cfLiveRole">' +
        '<option value="student">学生（发弹幕 / 答题）</option>' +
        '<option value="teacher">教师（发布题目 / 管理弹幕）</option>' +
      '</select></label>' +
      '<label class="cf-field"><span>课堂号</span><input id="cfLiveRoom" type="text" maxlength="24" value="' + esc(cloud().config.defaultRoom) + '" placeholder="ISAD"></label>' +
      '<label class="cf-field"><span>昵称 / 姓名</span><input id="cfLiveName" type="text" maxlength="40" placeholder="例如：张三"></label>' +
      '<div id="cfTeacherGate" hidden><label class="cf-field"><span>教师口令</span><input id="cfTeacherCode" type="password" autocomplete="off" placeholder="教师课堂码"></label>' +
      '<p class="cf-sub">安全边界：口令以不可逆哈希（PBKDF2-SHA256，10 万次迭代）保存在课堂元数据中，源码与控制台不含明文；' +
        '连续 3 次错误锁定 60 秒。该机制用于课堂内区分教师角色，<b>不等同于账号登录或强鉴权</b>。</p></div>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="liveEnter">进入课堂</button>';
    openModal("进入课堂互动", body, foot);
    var role = byId("cfLiveRole");
    role.addEventListener("change", function(){ byId("cfTeacherGate").hidden = role.value !== "teacher"; });
  }
  function enterLive(){
    var role = byId("cfLiveRole").value;
    var room = byId("cfLiveRoom").value.trim();
    var name = byId("cfLiveName").value.trim();
    if(!name){ toast("请输入昵称", "warn"); return; }
    /* A3：口令校验改为异步（PBKDF2 哈希比对），失败原因由云端层给出可读文案 */
    var gate = (role === "teacher")
      ? cloud().checkTeacherCode(byId("cfTeacherCode").value, room).catch(function(e){
          toast((e && e.message) || "教师口令不正确", "warn");
          return false;
        })
      : Promise.resolve(true);
    gate.then(function(ok){
      if(!ok) return;
      cloud().setIdentity(role, room, name);
      startLiveSync();
      openLivePanel();
      toast("已进入课堂：" + (room || cloud().config.defaultRoom));
    });
  }
  function stopLiveSync(){
    if(state.live.dmStop){ state.live.dmStop(); state.live.dmStop = null; }
    if(state.live.qStop){ state.live.qStop(); state.live.qStop = null; }
  }
  function startLiveSync(){
    stopLiveSync();
    var id = liveIdentity();
    if(!id || !hasCloud()) return;
    state.live.lastDm = 0;
    state.live.lastQ = 0;
    state.live.dmStop = cloud().poll(function(){
      return cloud().fetchDanmaku(state.live.lastDm).then(function(rows){
        if(!rows.length) return;
        rows.forEach(function(r){
          state.live.lastDm = Math.max(state.live.lastDm, r.id);
          if(r.visible !== false && (id.role === "teacher" || r.nickname !== id.nickname)) shoot(r.content);
        });
        if(id.role === "teacher") refreshTeacherList();
      });
    });
    state.live.qStop = cloud().poll(function(){
      return cloud().fetchQuestions(state.live.lastQ).then(function(rows){
        if(!rows.length) return;
        rows.forEach(function(r){ state.live.lastQ = Math.max(state.live.lastQ, r.id); });
        if(id.role === "student") showIncomingQuestion(rows[rows.length - 1]);
        else refreshTeacherList();
      });
    });
  }
  function refreshTeacherList(){
    var m = state.modal;
    if(!m || m.hidden) return;
    var box = byId("cfLiveDmList");
    if(box){
      cloud().fetchDanmaku(0, 100).then(function(rows){
        box.innerHTML = rows.length ? rows.slice().reverse().map(function(r){
          return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(r.nickname) + "</span>" +
            '<span class="cf-dm-text">' + esc(r.content) + "</span>" +
            (r.visible !== false ? '<button type="button" class="cf-dm-hide" data-hide="' + r.id + '">隐藏</button>' : '<span class="cf-dm-hidden">已隐藏</span>') +
            "</div>";
        }).join("") : '<div class="cf-empty">暂无弹幕</div>';
      }).catch(function(){});
    }
    var qbox = byId("cfLiveQuestionList");
    if(qbox){
      cloud().fetchQuestions(0).then(function(rows){
        qbox.innerHTML = rows.length ? rows.slice().reverse().map(function(r){
          var opts = parseOptions(r.options);
          return '<div class="cf-q-row"><b>#' + r.id + " " + esc(r.stem) + "</b>" +
            '<span class="cf-sub">' + opts.map(function(o, i){ return "ABCD"[i] + ". " + esc(o); }).join(" · ") + "</span>" +
            '<button type="button" class="cf-btn ghost" data-stats="' + r.id + '">答题统计</button>' +
            '<button type="button" class="cf-btn ghost" data-withdraw="' + r.id + '">撤回</button></div>';
        }).join("") : '<div class="cf-empty">暂无已发布题目</div>';
      }).catch(function(){});
    }
  }
  function parseOptions(raw){
    if(Array.isArray(raw)) return raw;
    try { var a = JSON.parse(raw || "[]"); return Array.isArray(a) ? a : []; } catch(e){ return []; }
  }
  function openLivePanel(){
    var id = liveIdentity();
    if(!id) return openLiveEntry();
    if(id.role === "teacher") openTeacherPanel(id);
    else openStudentPanel(id);
  }
  function openTeacherPanel(id){
    var body =
      '<div class="cf-live-head"><span class="cf-badge teacher">教师端</span> 课堂 ' + esc(id.room || cloud().config.defaultRoom) + ' · ' + esc(id.nickname) +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="liveSwitch">切换身份</button></div>' +
      '<h4 class="cf-h4">发布随堂题</h4>' +
      '<label class="cf-field"><span>题干</span><textarea id="cfQStem" rows="2" maxlength="500" placeholder="例如：需求分析阶段的核心产出是什么？"></textarea></label>' +
      '<label class="cf-field"><span>选项（每行一个，A/B/C/D）</span><textarea id="cfQOpts" rows="4" placeholder="需求规格说明书&#10;项目计划&#10;测试报告&#10;用户手册"></textarea></label>' +
      '<label class="cf-field"><span>正确答案</span><select id="cfQAnswer"><option value="0">A</option><option value="1">B</option><option value="2">C</option><option value="3">D</option></select></label>' +
      '<button type="button" class="cf-btn" data-cf-modal="livePublish">发布题目</button>' +
      '<h4 class="cf-h4">弹幕管理</h4><div id="cfLiveDmList" class="cf-live-list"><div class="cf-empty">加载中…</div></div>' +
      '<h4 class="cf-h4">已发布题目</h4><div id="cfLiveQuestionList" class="cf-live-list"><div class="cf-empty">加载中…</div></div>';
    var foot = '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>';
    openModal("课堂互动 · 教师端", body, foot);
    refreshTeacherList();
    var mb = state.modal.querySelector(".cf-modal-body");
    mb.addEventListener("click", function(e){
      var t = e.target;
      if(t.matches && t.matches("[data-hide]")){
        cloud().hideDanmaku(t.getAttribute("data-hide")).then(function(){ toast("已隐藏该弹幕"); refreshTeacherList(); }).catch(function(err){ toast(err.message, "warn"); });
      }
      if(t.matches && t.matches("[data-withdraw]")){
        cloud().withdrawQuestion(t.getAttribute("data-withdraw")).then(function(){ toast("题目已撤回"); refreshTeacherList(); }).catch(function(err){ toast(err.message, "warn"); });
      }
      if(t.matches && t.matches("[data-stats]")) showStats(t.getAttribute("data-stats"));
    });
  }
  function showStats(qid){
    cloud().fetchAnswers(qid).then(function(rows){
      var counts = [0, 0, 0, 0];
      rows.forEach(function(r){ if(r.choice >= 0 && r.choice < 4) counts[r.choice]++; });
      var total = rows.length;
      var body = '<p class="cf-sub">题目 #' + esc(qid) + " · 共 " + total + " 份作答</p><div class=\"cf-stats\">" +
        ["A", "B", "C", "D"].map(function(k, i){
          return '<span class="cf-stat">' + k + " <b>" + counts[i] + "</b> 人" + (total ? "（" + Math.round(counts[i] * 100 / total) + "%）" : "") + "</span>";
        }).join("") + "</div>" +
        '<div class="cf-live-list">' + rows.slice(-20).map(function(r){
          return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(r.display_name) + "</span><span class=\"cf-dm-text\">" + "ABCD"[r.choice] + "</span></div>";
        }).join("") + "</div>";
      openModal("答题统计", body, '<button type="button" class="cf-btn ghost" data-cf-modal="liveBack">返回教师端</button>');
    }).catch(function(err){ toast(err.message, "warn"); });
  }
  function openStudentPanel(id){
    var body =
      '<div class="cf-live-head"><span class="cf-badge">学生端</span> 课堂 ' + esc(id.room || cloud().config.defaultRoom) + ' · ' + esc(id.nickname) +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="liveSwitch">切换身份</button></div>' +
      '<label class="cf-field"><span>发送弹幕到教师端</span><input id="cfLiveDmText" type="text" maxlength="200" placeholder="输入弹幕，回车发送"></label>' +
      '<button type="button" class="cf-btn" data-cf-modal="liveSend">发送弹幕</button>' +
      '<h4 class="cf-h4">当前题目</h4><div id="cfLiveQuestion" class="cf-q-card"><div class="cf-empty">等待教师发布题目…</div></div>' +
      '<p class="cf-sub">弹幕与题目每 2 秒自动同步；无需刷新页面。</p>';
    openModal("课堂互动 · 学生端", body, '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
    var f = byId("cfLiveDmText");
    f.addEventListener("keydown", function(e){ if(e.key === "Enter"){ e.preventDefault(); sendLive(); } });
  }
  function sendLive(){
    var f = byId("cfLiveDmText");
    if(!f || !f.value.trim()){ toast("请输入弹幕内容", "warn"); return; }
    var text = f.value.trim();
    cloud().sendDanmaku(text).then(function(){ f.value = ""; shoot(text); f.focus(); }).catch(function(err){ toast(err.message, "warn"); });
  }
  function showIncomingQuestion(q){
    var box = byId("cfLiveQuestion");
    if(!box) return;
    if(state.live.currentQ === q.id) return;
    state.live.currentQ = q.id;
    var opts = parseOptions(q.options);
    box.innerHTML = '<div class="cf-q-stem">#' + q.id + " " + esc(q.stem) + "</div>" +
      opts.map(function(o, i){
        return '<button type="button" class="cf-q-opt" data-answer="' + q.id + ":" + i + '">' + "ABCD"[i] + ". " + esc(o) + "</button>";
      }).join("");
    var mb = state.modal && state.modal.querySelector(".cf-modal-body");
    if(!mb) return;
    mb.onclick = function(e){
      var b = e.target.closest ? e.target.closest("[data-answer]") : null;
      if(!b) return;
      var parts = b.getAttribute("data-answer").split(":");
      cloud().submitAnswer(parts[0], parts[1]).then(function(){
        toast("已提交答案 " + "ABCD"[parseInt(parts[1], 10)]);
        Array.prototype.forEach.call(box.querySelectorAll(".cf-q-opt"), function(x){ x.classList.remove("picked"); });
        b.classList.add("picked");
      }).catch(function(err){ toast(err.message, "warn"); });
    };
  }

  /* ---------------- 弹幕 ---------------- */
  function shoot(text){
    var layer = byId("cfDanmaku");
    if(!layer || layer.hidden || !text) return;
    var item = document.createElement("span");
    item.className = "cf-danmaku-item";
    item.textContent = text;
    item.style.top = (6 + Math.random() * 76) + "%";
    item.style.animationDuration = (10 + Math.random() * 5) + "s";
    layer.appendChild(item);
    item.addEventListener("animationend", function(){ item.remove(); });
  }
  function toggleDanmaku(btn){
    state.danmakuOn = !state.danmakuOn;
    var layer = byId("cfDanmaku");
    if(!layer){
      layer = document.createElement("div");
      layer.id = "cfDanmaku";
      layer.className = "cf-danmaku";
      layer.hidden = true;
      layer.setAttribute("aria-hidden", "true");
      document.body.appendChild(layer);
    }
    layer.hidden = !state.danmakuOn;
    if(btn){
      btn.classList.toggle("on", state.danmakuOn);
      btn.setAttribute("aria-pressed", String(state.danmakuOn));
    }
    if(state.danmakuOn){
      shoot("ClassFlow 弹幕已开启");
      state.danmakuTimer = setInterval(function(){
        shoot(SEEDS[Math.floor(Math.random() * SEEDS.length)]);
      }, 2800);
      openDanmakuInput();
    }else{
      clearInterval(state.danmakuTimer);
      state.danmakuTimer = null;
      layer.innerHTML = "";
      toast("弹幕已关闭");
    }
  }
  function openDanmakuInput(){
    var body =
      '<p class="cf-sub">弹幕仅在本机显示，不上传、不共享。输入内容后点击发送。</p>' +
      '<label class="cf-field"><span>弹幕内容</span><input id="cfDanmakuText" type="text" maxlength="60" placeholder="例如：这道题我选 B，对吗？"></label>';
    var foot =
      '<button type="button" class="cf-btn" data-cf-modal="send">发送弹幕</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="stop">关闭弹幕</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭面板</button>';
    openModal("课堂弹幕", body, foot);
    var f = byId("cfDanmakuText");
    f.addEventListener("keydown", function(e){
      if(e.key === "Enter"){
        e.preventDefault();
        if(f.value.trim()){ shoot(f.value.trim()); f.value = ""; f.focus(); }
        else toast("请输入弹幕内容", "warn");
      }
    });
  }

  /* ---------------- 练习入口 ---------------- */
  function openPractice(){
    var titles = [
      "信息系统与智能体概述", "规划与可行性", "需求分析", "总体设计与架构",
      "知识库与提示词", "记忆与多模态", "工作流与多智能体", "低代码与 AI 编程", "实施测试与项目管理"
    ];
    var cards = titles.map(function(t, i){
      var n = i + 1 < 10 ? "0" + (i + 1) : String(i + 1);
      return '<a class="cf-practice-card" href="' + baseHref() + 'ch' + n + '.html"><b>第 ' + n + " 章</b>" + esc(t) + "</a>";
    }).join("");
    var body =
      '<p class="cf-sub">九章练习与实验入口均来自教材现有页面，点击即可打开。</p>' +
      '<div class="cf-practice-grid">' + cards +
        '<a class="cf-practice-card" href="' + baseHref() + 'lab-redesign.html"><b>实验体系</b>抗 AI 代做四机制</a>' +
        '<a class="cf-practice-card" href="' + baseHref() + 'project-packs.html"><b>场景项目包</b>三套贯穿式项目</a>' +
        '<a class="cf-practice-card" href="' + baseHref() + '课程实验环境.html"><b>实验环境</b>平台与工具说明</a>' +
      "</div>";
    openModal("练习入口", body, '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
  }

  /* ---------------- 启动 ---------------- */
  document.addEventListener("DOMContentLoaded", function(){
    var local = loadLocal();
    if(local) state.roster = local;
    else loadFromRepo(true).catch(function(){});
    initDock();
    if(cloud() && cloud().getIdentity()){
      cloud().ready().then(startLiveSync).catch(function(){});
    }
  });

  /* 供自动化检查使用 */
  window.ClassFlow = {
    parseText: parseRosterText,
    guessMapping: guessMapping,
    rosterJson: rosterJson,
    getRoster: function(){ return state.roster; }
  };
})();
