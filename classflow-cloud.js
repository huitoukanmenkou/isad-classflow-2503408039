/* ===========================================================
   ClassFlow Cloud · 师生双向互动数据层
   依赖：vendor/workbuddy-cloud-sdk.global.js（本地内置，CDN 兜底）
   说明：云端 SDK 不提供实时订阅，采用 2 秒轮询实现秒级同步。
   身份：课堂号 + 昵称；教师需口令，仅用于 UI 角色区分。
   =========================================================== */
(function(){
  "use strict";

  /* publicConfig 来自云服务开通返回值，可直接随静态站点分发 */
  var CFG = {
    endpoint: "https://isad-classflow.app.workbuddy.host",
    oauthRelayBaseUrl: "https://www.workbuddy.cn/v2/as/genie-baas/oauth",
    publishableKey: "wbpk_toVO64kJ8hHUM8rxfKeMGi_DJbJQYTwlr8gceOzDv9EeggtRH553m6N",
    sdkLocal: "../vendor/workbuddy-cloud-sdk.global.js",
    sdkCdn: "https://cdn.jsdelivr.net/npm/@tencent-ai/workbuddy-cloud-sdk@dev/lib/index.global.js",
    /* v1.1（A3）：教师口令不再以明文常量保存。
       源码只保留哈希文件位置与 KDF 参数；口令哈希、盐、有效期随课堂元数据
       放在 data/<课堂号>/classroom.json（见 04 §4.5.2 前提 B）。 */
    classroomDir: "../data",
    pbkdf2Iterations: 100000,
    defaultRoom: "ISAD",
    pollMs: 2000
  };

  var ID_KEY = "isad_classflow_live_identity_v1";
  var state = {
    client: null,
    readyPromise: null,
    identity: null
  };

  function loadScript(src){
    return new Promise(function(resolve, reject){
      var s = document.createElement("script");
      s.src = src;
      s.onload = function(){ resolve(true); };
      s.onerror = function(){ reject(new Error("加载失败：" + src)); };
      document.head.appendChild(s);
    });
  }
  function ensureClient(){
    if(state.client) return Promise.resolve(state.client);
    if(state.readyPromise) return state.readyPromise;
    state.readyPromise = (window.WorkBuddyCloud
        ? Promise.resolve(true)
        : loadScript(CFG.sdkLocal).catch(function(){ return loadScript(CFG.sdkCdn); })
      ).then(function(){
        if(!window.WorkBuddyCloud || typeof window.WorkBuddyCloud.createWorkBuddyCloud !== "function"){
          throw new Error("云端 SDK 未就绪");
        }
        state.client = window.WorkBuddyCloud.createWorkBuddyCloud({
          endpoint: CFG.endpoint,
          oauthRelayBaseUrl: CFG.oauthRelayBaseUrl,
          publishableKey: CFG.publishableKey
        });
        return state.client;
      }).catch(function(e){
        state.readyPromise = null;
        throw e;
      });
    return state.readyPromise;
  }

  function unwrap(res){
    if(res && res.error) throw new Error(res.error.message || "云端请求失败");
    return (res && res.data) || [];
  }
  function trim(v){ return String(v == null ? "" : v).trim(); }
  function roomOf(){ return (state.identity && state.identity.room) || CFG.defaultRoom; }

  function loadIdentity(){
    try {
      var raw = localStorage.getItem(ID_KEY);
      var obj = raw ? JSON.parse(raw) : null;
      return obj && obj.role && obj.nickname ? obj : null;
    } catch(e){ return null; }
  }
  function setIdentity(role, room, nickname){
    state.identity = {role: role, room: trim(room) || CFG.defaultRoom, nickname: trim(nickname) || "同学"};
    try { localStorage.setItem(ID_KEY, JSON.stringify(state.identity)); } catch(e){}
    return state.identity;
  }
  function clearIdentity(){
    state.identity = null;
    try { localStorage.removeItem(ID_KEY); } catch(e){}
  }
  /* ---------------- 教师身份（A3：不可逆哈希 + 短时效 + 可观测） ----------------
     改造前：checkTeacherCode(code) 用 trim(code) === CFG.teacherCode 明文等值比较，
             凭据、比对逻辑、判定结果全在客户端，源码公开即等于口令公开。
     改造后：口令只以 PBKDF2-SHA256(100000 次, 盐=课堂号) 的十六进制摘要存在
             data/<课堂号>/classroom.json，源码与 config 中不含任何口令；
             连续 3 次失败锁定 60 秒，每次尝试写审计（可随归档入仓）。
     安全边界：这是「提高门槛」而非「账号鉴权」。匿名 key 可读该哈希文件，
             离线爆破风险靠 10 万次迭代与 30 分钟有效期压低，不能等同于登录。 */

  var GATE_KEY = "isad_classflow_teacher_gate_v1";
  var AUDIT_KEY = "isad_classflow_teacher_audit_v1";
  var MAX_FAILS = 3;
  var LOCK_MS = 60000;

  function classroomUrl(room){
    return CFG.classroomDir + "/" + encodeURIComponent(trim(room) || CFG.defaultRoom) + "/classroom.json";
  }
  function toHex(buf){
    var b = new Uint8Array(buf), s = "";
    for(var i = 0; i < b.length; i++) s += ("0" + b[i].toString(16)).slice(-2);
    return s;
  }
  function pbkdf2Hex(code, salt, iterations){
    if(!window.crypto || !window.crypto.subtle){
      return Promise.reject(new Error("当前环境不支持 WebCrypto，请用 http(s) 打开（localhost 亦可）"));
    }
    var enc = new TextEncoder();
    return window.crypto.subtle
      .importKey("raw", enc.encode(String(code)), "PBKDF2", false, ["deriveBits"])
      .then(function(k){
        return window.crypto.subtle.deriveBits(
          { name:"PBKDF2", salt: enc.encode(String(salt)), iterations: iterations || CFG.pbkdf2Iterations, hash:"SHA-256" },
          k, 256);
      })
      .then(toHex);
  }
  /* 读课堂元数据：{ teacherCodeHash, salt, codeExpiresAt, sessionNo } */
  function loadClassroom(room){
    var url = classroomUrl(room) + "?t=" + Date.now();
    return fetch(url, {cache:"no-store"}).then(function(r){
      if(r.status === 404) throw new Error("未配置课堂码：请先运行 node scripts/setup-classroom.mjs 生成 classroom.json");
      if(!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
  }
  function gateState(){
    try {
      var raw = sessionStorage.getItem(GATE_KEY);
      return raw ? JSON.parse(raw) : { fails:[], lockedUntil:0 };
    } catch(e){ return { fails:[], lockedUntil:0 }; }
  }
  function saveGate(g){
    try { sessionStorage.setItem(GATE_KEY, JSON.stringify(g)); } catch(e){}
  }
  function pushAudit(action, room){
    var rec = { at: new Date().toISOString(), action: action, room: trim(room) || roomOf() };
    try {
      var raw = sessionStorage.getItem(AUDIT_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      arr.push(rec);
      while(arr.length > 50) arr.shift();
      sessionStorage.setItem(AUDIT_KEY, JSON.stringify(arr));
    } catch(e){}
    return rec;
  }
  /* 校验教师口令：返回 Promise<boolean>，失败原因放在 Error.message 里由调用方提示 */
  function checkTeacherCode(code, room){
    var g = gateState();
    if(g.lockedUntil && g.lockedUntil > Date.now()){
      pushAudit("lock", room);
      var left = Math.ceil((g.lockedUntil - Date.now()) / 1000);
      return Promise.reject(new Error("尝试过多，请 " + left + " 秒后再试"));
    }
    return loadClassroom(room).then(function(meta){
      if(meta.codeExpiresAt && Date.parse(meta.codeExpiresAt) < Date.now()){
        pushAudit("verify_fail", room);
        throw new Error("课堂码已过期，请向教师索取新的课堂码");
      }
      return pbkdf2Hex(code, meta.salt || trim(room) || CFG.defaultRoom, meta.iterations).then(function(hex){
        if(hex === String(meta.teacherCodeHash || "")){
          saveGate({ fails:[], lockedUntil:0 });
          pushAudit("verify_ok", room);
          return true;
        }
        g.fails.push(Date.now());
        if(g.fails.length >= MAX_FAILS){
          g.lockedUntil = Date.now() + LOCK_MS;
          g.fails = [];
          saveGate(g);
          pushAudit("lock", room);
          throw new Error("尝试过多，请 60 秒后再试");
        }
        saveGate(g);
        pushAudit("verify_fail", room);
        throw new Error("教师口令不正确");
      });
    });
  }
  function getAudit(){
    try { return JSON.parse(sessionStorage.getItem(AUDIT_KEY) || "[]"); } catch(e){ return []; }
  }
  function classroomInfo(room){ return loadClassroom(room); }

  /* ---------------- 弹幕 ---------------- */
  function sendDanmaku(text){
    var id = state.identity;
    if(!id) return Promise.reject(new Error("请先进入课堂"));
    var content = trim(text).slice(0, 200);
    if(!content) return Promise.reject(new Error("弹幕内容不能为空"));
    return ensureClient().then(function(c){
      return c.database.from("cf_danmaku").insert({
        room: id.room, content: content, nickname: id.nickname, visible: true
      }).select("id, content, nickname, created_at");
    }).then(unwrap);
  }
  function fetchDanmaku(sinceId, limit){
    var n = parseInt(sinceId, 10) || 0;
    return ensureClient().then(function(c){
      var q = c.database.from("cf_danmaku")
        .select("id, room, content, nickname, visible, created_at")
        .eq("room", roomOf())
        .gt("id", n)
        .order("id", {ascending:true})
        .limit(Math.min(parseInt(limit, 10) || 50, 100));
      return q;
    }).then(unwrap);
  }
  function hideDanmaku(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可隐藏弹幕"));
    return ensureClient().then(function(c){
      return c.database.from("cf_danmaku").update({visible:false}).eq("id", id).select("id, visible");
    }).then(unwrap);
  }

  /* ---------------- 题目 ---------------- */
  function publishQuestion(q){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可发布题目"));
    var stem = trim(q.stem).slice(0, 500);
    if(!stem) return Promise.reject(new Error("题干不能为空"));
    var payload = {
      room: roomOf(),
      stem: stem,
      options: JSON.stringify((q.options || []).map(function(o){ return trim(o).slice(0, 120); }).filter(Boolean)),
      answer_index: parseInt(q.answer_index, 10) >= 0 ? parseInt(q.answer_index, 10) : 0,
      explanation: trim(q.explanation || "").slice(0, 500),
      published: true,
      updated_at: new Date().toISOString()
    };
    return ensureClient().then(function(c){
      return c.database.from("cf_questions").insert(payload).select("id, stem, options, published, created_at");
    }).then(unwrap);
  }
  function fetchQuestions(sinceId){
    var n = parseInt(sinceId, 10) || 0;
    return ensureClient().then(function(c){
      return c.database.from("cf_questions")
        .select("id, room, stem, options, published, created_at")
        .eq("room", roomOf())
        .eq("published", true)
        .gt("id", n)
        .order("id", {ascending:true})
        .limit(100);
    }).then(unwrap);
  }
  function withdrawQuestion(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可撤回题目"));
    return ensureClient().then(function(c){
      return c.database.from("cf_questions").update({published:false, updated_at:new Date().toISOString()}).eq("id", id).select("id, published");
    }).then(unwrap);
  }

  /* ---------------- 答卷 ---------------- */
  function submitAnswer(questionId, choice){
    if(!state.identity) return Promise.reject(new Error("请先进入课堂"));
    var qid = parseInt(questionId, 10);
    var idx = parseInt(choice, 10);
    if(!qid || idx < 0) return Promise.reject(new Error("作答无效"));
    return ensureClient().then(function(c){
      return c.database.from("cf_answers").insert({
        question_id: qid, room: roomOf(), display_name: state.identity.nickname, choice: idx
      }).select("id, question_id, choice, created_at");
    }).then(unwrap);
  }
  function fetchAnswers(questionId){
    return ensureClient().then(function(c){
      return c.database.from("cf_answers")
        .select("id, question_id, display_name, choice, created_at")
        .eq("room", roomOf())
        .eq("question_id", parseInt(questionId, 10))
        .order("id", {ascending:true})
        .limit(500);
    }).then(unwrap);
  }

  /* ---------------- 轮询调度 ---------------- */
  function poll(task, ms){
    var timer = null, stopped = false;
    function run(){
      if(stopped) return;
      Promise.resolve().then(task).catch(function(){});
    }
    run();
    timer = setInterval(run, ms || CFG.pollMs);
    return function(){ stopped = true; clearInterval(timer); };
  }

  state.identity = loadIdentity();

  window.ClassFlowCloud = {
    config: CFG,
    ready: ensureClient,
    getIdentity: function(){ return state.identity; },
    setIdentity: setIdentity,
    clearIdentity: clearIdentity,
    checkTeacherCode: checkTeacherCode,
    getAudit: getAudit,
    classroomInfo: classroomInfo,
    sendDanmaku: sendDanmaku,
    fetchDanmaku: fetchDanmaku,
    hideDanmaku: hideDanmaku,
    publishQuestion: publishQuestion,
    fetchQuestions: fetchQuestions,
    withdrawQuestion: withdrawQuestion,
    submitAnswer: submitAnswer,
    fetchAnswers: fetchAnswers,
    poll: poll
  };
})();
