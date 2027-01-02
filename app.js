/* 大乐透 App · 四模块业务逻辑（视觉与交互沿用快乐8设计体系）
 * 数据源：./data.json（GitHub Actions 开奖后自动同步）→ window.DLT_FALLBACK（离线兜底）
 * 所有统计/推荐均为历史统计参考或纯随机，不构成购彩建议
 */
(function () {
  "use strict";

  var DLT_SCF_URL = window.DLT_SCF_URL || ""; // 预留云端实时通道，当前为空
  var APP_VERSION = "2027.1.2";
  var STORAGE_PICK = "dlt_picker_v2";
  var STORAGE_DISMISS = "dlt_dismissed_version";
  var UPDATE_POLL_MS = 60 * 1000;
  var REFRESH_COOLDOWN_MS = 30 * 1000;
  var FRONT_MAX = 35, FRONT_PICK = 5;
  var BACK_MAX = 12, BACK_PICK = 2;
  var MAX_BETS = 10000; // 单张彩票上限 10000 注（¥20000）
  var MAX_DETAIL = 500; // 结果弹层最多枚举展示前 500 注明细
  var PRICE = 2;
  var DISCLAIMER = "历史统计仅供参考，不构成购彩建议";

  // 常用复式机选规格（前区数 f + 后区数 b）
  var MULTI_PRESETS = [
    { f: 6, b: 2 }, { f: 7, b: 2 }, { f: 8, b: 2 },
    { f: 5, b: 3 }, { f: 5, b: 4 }, { f: 5, b: 5 },
    { f: 6, b: 3 }, { f: 7, b: 3 }, { f: 8, b: 3 }
  ];
  // 常用前区胆拖机选规格（前胆 d + 前拖 t + 后区 b）
  var DAN_PRESETS = [
    { d: 1, t: 5, b: 2 }, { d: 2, t: 4, b: 2 }, { d: 3, t: 3, b: 2 }, { d: 4, t: 2, b: 2 },
    { d: 2, t: 5, b: 2 }, { d: 3, t: 4, b: 2 }, { d: 1, t: 6, b: 2 }
  ];

  var $ = function (id) { return document.getElementById(id); };
  var pad2 = function (n) { return String(n).padStart(2, "0"); };

  var state = {
    data: [],
    source: "offline",
    lastCheck: null,
    tab: 0,
    mode: "single",     // single | multi | dan
    danSlot: "dan",     // 胆拖模式当前槽位 dan | tuo
    fronts: [],         // 单式/复式前区
    backs: [],          // 后区池
    dans: [],           // 前区胆码
    tuos: [],           // 前区拖码
    matrixHotSet: [],   // 近30期前区热号 Top10（选号矩阵标记）
    trendRange: 30,
    trendStats: null,
    histLimit: 4,
    histRange: 30,
    histQuery: ""
  };

  var remoteVersion = "";
  var updating = false;
  var lastFetchAt = 0;

  // ===== 通用工具 =====
  function toast(msg) {
    var el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove("show"); }, 2400);
  }

  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function sample(arr, k) {
    return shuffle(arr).slice(0, k);
  }

  function comb(n, k) {
    if (k < 0 || k > n) return 0;
    if (k > n - k) k = n - k;
    var r = 1;
    for (var i = 1; i <= k; i++) {
      r = r * (n - k + i) / i;
      if (r > 1e12) return 1e12;
    }
    return Math.round(r);
  }

  function uniqSorted(arr) {
    return arr.filter(function (v, i, a) { return a.indexOf(v) === i; }).sort(function (a, b) { return a - b; });
  }

  // 保留已选号码，从剩余号码池随机补足到 target 个；超出 target 时从已选里随机抽 target 个
  function fillTo(selected, target, maxNum, exclude) {
    var clean = uniqSorted((selected || []).filter(function (n) { return Number.isInteger(n) && n >= 1 && n <= maxNum; }));
    var cur = clean.length > target ? shuffle(clean).slice(0, target) : clean.slice();
    var pool = [];
    for (var i = 1; i <= maxNum; i++) {
      if (cur.indexOf(i) < 0 && (!exclude || exclude.indexOf(i) < 0)) pool.push(i);
    }
    return uniqSorted(cur.concat(sample(pool, Math.max(0, target - cur.length))));
  }

  // 按字典序枚举数组中 k 个元素的组合，最多返回 limit 组（已排序输入保持有序）
  function enumComb(arr, k, limit) {
    var out = [], n = arr.length;
    if (k < 0 || k > n || limit <= 0) return out;
    var idx = [], i;
    for (i = 0; i < k; i++) idx[i] = i;
    while (out.length < limit) {
      var c = [];
      for (var j = 0; j < k; j++) c.push(arr[idx[j]]);
      out.push(c);
      var p = k - 1;
      while (p >= 0 && idx[p] === n - k + p) p--;
      if (p < 0) break;
      idx[p]++;
      for (var q = p + 1; q < k; q++) idx[q] = idx[q - 1] + 1;
    }
    return out;
  }

  function moneyShort(m) {
    var n = Number(m || 0);
    return n ? "¥" + n.toLocaleString("zh-CN") : "--";
  }

  function drawShape(d) {
    var fronts = d.front.map(Number).sort(function (a, b) { return a - b; });
    var sum = fronts.reduce(function (a, b) { return a + b; }, 0);
    var odd = fronts.filter(function (n) { return n % 2 === 1; }).length;
    var z0 = 0, z1 = 0, z2 = 0;
    fronts.forEach(function (n) {
      if (n <= 12) z0++; else if (n <= 24) z1++; else z2++;
    });
    return { sum: sum, span: fronts.length ? fronts[fronts.length - 1] - fronts[0] : 0,
             odd: odd, z0: z0, z1: z1, z2: z2 };
  }

  function modeLabel() {
    return state.mode === "single" ? "单式" : state.mode === "multi" ? "复式" : "胆拖";
  }

  function selectedAllFronts() {
    return state.mode === "dan" ? state.dans.concat(state.tuos) : state.fronts;
  }

  function clearSelection() {
    state.fronts = []; state.backs = []; state.dans = []; state.tuos = [];
  }

  // ===== 注数计算（严格大乐透规则：前区 5/35，后区 2/12） =====
  function evalBets(mode, fronts, backs, dans, tuos) {
    var f = fronts.length, b = backs.length;
    if (mode === "single") {
      var okS = f === FRONT_PICK && b === BACK_PICK;
      var reasonS = f !== FRONT_PICK ? "前区需选满 5 个（当前 " + f + " 个）" : "后区需选满 2 个（当前 " + b + " 个）";
      return { bets: okS ? 1 : 0, label: "单式 · 5前2后", reason: reasonS };
    }
    if (mode === "multi") {
      var okM = f >= FRONT_PICK && b >= BACK_PICK;
      var labelM = "单式 · 5前2后";
      if (f > FRONT_PICK && b === BACK_PICK) labelM = "前区复式 · " + f + "前2后";
      else if (f === FRONT_PICK && b > BACK_PICK) labelM = "后区复式 · 5前" + b + "后";
      else if (f > FRONT_PICK && b > BACK_PICK) labelM = "全复式 · " + f + "前" + b + "后";
      var reasonM = f < FRONT_PICK ? "复式前区至少 5 个（还差 " + (FRONT_PICK - f) + " 个）" : "后区至少选择 2 个";
      return { bets: okM ? comb(f, FRONT_PICK) * comb(b, BACK_PICK) : 0, label: labelM, reason: reasonM };
    }
    var d = dans.length, t = tuos.length;
    var okD = d >= 1 && d <= FRONT_PICK - 1 && (d + t) >= FRONT_PICK + 1 &&
              t >= (FRONT_PICK - d) && b >= BACK_PICK;
    var labelD = "前区胆拖 · " + d + "胆" + t + "拖" + b + "后";
    var reasonD = "胆+拖至少 6 个前区，后区至少 2 个";
    if (d < 1) reasonD = "请先选 1–4 个前区胆码";
    else if ((d + t) < FRONT_PICK + 1 || t < (FRONT_PICK - d)) reasonD = "前区拖码不足（胆+拖至少 6 个）";
    else if (b < BACK_PICK) reasonD = "请至少选择 2 个后区号码";
    return { bets: okD ? comb(t, FRONT_PICK - d) * comb(b, BACK_PICK) : 0, label: labelD, reason: reasonD };
  }

  function savePick() {
    try {
      localStorage.setItem(STORAGE_PICK, JSON.stringify({
        mode: state.mode, fronts: state.fronts, backs: state.backs, dans: state.dans, tuos: state.tuos
      }));
    } catch (e) {}
  }

  function loadPick() {
    try {
      var raw = localStorage.getItem(STORAGE_PICK);
      if (!raw) return;
      var p = JSON.parse(raw);
      if (!p || ["single", "multi", "dan"].indexOf(p.mode) < 0) return;
      var clean = function (a, max) {
        return Array.isArray(a) ? uniqSorted(a.filter(function (n) { return Number.isInteger(n) && n >= 1 && n <= max; })) : [];
      };
      state.mode = p.mode;
      state.fronts = clean(p.fronts, FRONT_MAX).slice(0, 20);
      state.backs = clean(p.backs, BACK_MAX);
      state.dans = clean(p.dans, FRONT_MAX).slice(0, 4);
      state.tuos = clean(p.tuos, FRONT_MAX);
      if (evalBets(state.mode, state.fronts, state.backs, state.dans, state.tuos).bets > MAX_BETS) clearSelection();
    } catch (e) {}
  }

  // ===== 数据加载（统一入口：刷新 / 切页签 / 回前台均触发） =====
  async function fetchWithTimeout(url, ms) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, ms || 5000);
    try {
      var r = await fetch(url, { cache: "no-store", signal: ctrl.signal });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } finally { clearTimeout(timer); }
  }

  function isValidData(d) {
    return Array.isArray(d) && d.length > 0 &&
           Array.isArray(d[0].front) && d[0].front.length === FRONT_PICK &&
           Array.isArray(d[0].back) && d[0].back.length === BACK_PICK;
  }

  function normalizeList(list) {
    return list.map(function (r) {
      var p1 = r.p1 || { count: 0, money: 0 }, p2 = r.p2 || { count: 0, money: 0 };
      return {
        code: String(r.code || ""), date: String(r.date || "").split(" ")[0],
        week: String(r.week || "").replace(/[周()（）]/g, ""),
        front: (r.front || []).map(function (n) { return pad2(Number(n)); }).sort(),
        back: (r.back || []).map(function (n) { return pad2(Number(n)); }).sort(),
        p1: { count: Number(p1.count || 0), money: Number(p1.money || 0) },
        p2: { count: Number(p2.count || 0), money: Number(p2.money || 0) }
      };
    });
  }

  var SOURCE_LABEL = {
    live: "实时（云端直连抓取）",
    data: "云端同步（开奖后自动更新）",
    offline: "离线内置快照"
  };

  function updateFooter() {
    var d = state.data[0];
    var tag = SOURCE_LABEL[state.source] || SOURCE_LABEL.data;
    var t = state.lastCheck
      ? " · 刚查于 " + pad2(state.lastCheck.getHours()) + ":" + pad2(state.lastCheck.getMinutes()) + ":" + pad2(state.lastCheck.getSeconds())
      : "";
    var txt = d ? "数据更新至 " + d.date + " · " + tag + "（最近" + state.data.length + "期）" + t + " · 点此刷新" : "数据加载中…";
    ["data-updated", "data-updated-2"].forEach(function (id) {
      var el = $(id);
      if (el) el.textContent = txt;
    });
  }

  async function refreshData(reason) {
    var now = Date.now();
    if (reason !== "manual" && now - lastFetchAt < REFRESH_COOLDOWN_MS) return;
    lastFetchAt = now;
    if (reason === "manual") toast("正在刷新开奖数据…");

    var prevSig = state.data.length ? JSON.stringify(state.data[0]) + "|" + state.data.length : "";
    var list = null, src = "offline";

    if (DLT_SCF_URL) {
      try {
        var remote = await fetchWithTimeout(DLT_SCF_URL, 9000);
        if (isValidData(remote)) { list = remote; src = "live"; }
      } catch (e) { /* 回退同源 */ }
    }
    if (!list) {
      try {
        var local = await fetchWithTimeout("./data.json?t=" + Date.now(), 5000);
        if (isValidData(local)) { list = local; src = "data"; }
      } catch (e) { /* 回退离线快照 */ }
    }
    if (!list && isValidData(window.DLT_FALLBACK)) { list = window.DLT_FALLBACK; src = "offline"; }
    if (!list) {
      if (reason === "manual") toast("刷新失败，请联网后重试");
      return;
    }

    var norm = normalizeList(list);
    state.data = norm;
    state.source = src;
    state.lastCheck = new Date();
    var sig = JSON.stringify(norm[0]) + "|" + norm.length;
    if (sig !== prevSig) {
      computeMatrixHot();
      renderAll();
      if (prevSig && reason !== "boot") toast("已更新到最新一期 " + norm[0].code);
    }
    updateFooter();
  }

  // ===== 基础频次（近30期，供选号矩阵热号标记） =====
  function computeMatrixHot() {
    var freq = new Array(FRONT_MAX + 1).fill(0);
    state.data.slice(0, 30).forEach(function (d) {
      d.front.forEach(function (n) { freq[Number(n)]++; });
    });
    var arr = [];
    for (var i = 1; i <= FRONT_MAX; i++) arr.push({ n: i, c: freq[i] });
    arr.sort(function (a, b) { return b.c - a.c || a.n - b.n; });
    state.matrixHotSet = arr.slice(0, 10).map(function (x) { return x.n; });
  }

  // ===== 01 今期开奖 =====
  function renderToday() {
    var d = state.data[0];
    if (!d) return;
    $("today-issue").textContent = "第 " + d.code + " 期";
    $("today-date").textContent = d.date + "（周" + (d.week || "--") + "）";

    var html = "";
    d.front.forEach(function (n, i) {
      html += '<span class="dlt-ball red ball-pop" style="animation-delay:' + (i * 0.035) + 's">' + pad2(n) + "</span>";
    });
    html += '<span class="draw-plus">+</span>';
    d.back.forEach(function (n, i) {
      html += '<span class="dlt-ball blue ball-pop" style="animation-delay:' + (0.25 + i * 0.05) + 's">' + pad2(n) + "</span>";
    });
    $("today-balls").innerHTML = html;

    var s = drawShape(d);
    $("today-tags").innerHTML =
      '<span class="d-tag">和值<b>' + s.sum + '</b></span>' +
      '<span class="d-tag">跨度<b>' + s.span + '</b></span>' +
      '<span class="d-tag">奇偶<b>' + s.odd + ":" + (FRONT_PICK - s.odd) + '</b></span>' +
      '<span class="d-tag">三区比<b>' + s.z0 + ":" + s.z1 + ":" + s.z2 + "</b></span>";

    renderMyPick();
    renderRecentMini();
  }

  function renderMyPick() {
    var ev = evalBets(state.mode, state.fronts, state.backs, state.dans, state.tuos);
    var fTotal = selectedAllFronts().length, bTotal = state.backs.length;
    if (!fTotal && !bTotal) {
      $("my-pick-count").textContent = "未选号";
      $("my-pick-mode").textContent = "去选号页开始 ›";
    } else {
      $("my-pick-count").textContent = fTotal + " 前 · " + bTotal + " 后";
      $("my-pick-mode").textContent = modeLabel() + " · " + (ev.bets ? ev.bets + " 注" : "待补全");
    }
  }

  function renderRecentMini() {
    var html = "";
    state.data.slice(1, 4).forEach(function (d) {
      html += '<div class="mini-draw-row"><div class="mini-meta"><span class="mini-issue">' + d.code + '</span><span class="mini-date">' + d.date + " 周" + (d.week || "--") + "</span></div><div class=\"mini-balls\">";
      d.front.forEach(function (n) { html += '<span class="mini-ball-r">' + pad2(n) + "</span>"; });
      html += '<span class="mini-plus">+</span>';
      d.back.forEach(function (n) { html += '<span class="mini-ball-b">' + pad2(n) + "</span>"; });
      html += "</div></div>";
    });
    $("recent-list").innerHTML = html;
  }

  function nextDrawDate(now) {
    var days = [1, 3, 6]; // 周一、周三、周六
    for (var add = 0; add <= 7; add++) {
      var c = new Date(now.getFullYear(), now.getMonth(), now.getDate() + add, 21, 25, 0, 0);
      if (days.indexOf(c.getDay()) >= 0 && c.getTime() > now.getTime()) return c;
    }
    return new Date(now.getTime() + 86400000);
  }

  function tickCountdown() {
    var now = new Date();
    var target = nextDrawDate(now);
    var diff = Math.max(0, Math.floor((target.getTime() - now.getTime()) / 1000));
    var h = pad2(Math.floor(diff / 3600)), m = pad2(Math.floor((diff % 3600) / 60)), s = pad2(diff % 60);
    $("countdown").textContent = h + ":" + m + ":" + s;
    var isToday = target.toDateString() === now.toDateString();
    var tom = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    var isTom = target.toDateString() === tom.toDateString();
    var wk = ["日", "一", "二", "三", "四", "五", "六"][target.getDay()];
    $("countdown-note").textContent = isToday ? "今晚 21:25 开奖" : isTom ? "明晚 21:25 开奖" : "周" + wk + " 21:25 开奖";
  }

  // ===== 02 智能选号 =====
  function toggleFront(n) {
    var fronts = state.fronts.slice(), dans = state.dans.slice(), tuos = state.tuos.slice();
    if (state.mode === "dan") {
      var target = state.danSlot === "dan" ? dans : tuos;
      var other = state.danSlot === "dan" ? tuos : dans;
      var ti = target.indexOf(n), oi = other.indexOf(n);
      if (ti >= 0) {
        target.splice(ti, 1);
      } else {
        if (oi >= 0) other.splice(oi, 1);
        else {
          if (state.danSlot === "dan" && dans.length >= 4) { toast("前区胆码最多选 4 个"); return; }
          if (dans.length + tuos.length >= 20) { toast("胆码+拖码最多共 20 个前区"); return; }
          target.push(n);
        }
      }
      dans.sort(function (a, b) { return a - b; });
      tuos.sort(function (a, b) { return a - b; });
    } else {
      var idx = fronts.indexOf(n);
      if (idx >= 0) fronts.splice(idx, 1);
      else {
        if (state.mode === "single" && fronts.length >= FRONT_PICK) { toast("单式最多选 5 个前区，多选请切「复式」"); return; }
        if (state.mode === "multi" && fronts.length >= 20) { toast("前区最多选 20 个"); return; }
        fronts.push(n);
      }
      fronts.sort(function (a, b) { return a - b; });
    }
    var ev = evalBets(state.mode, fronts, state.backs, dans, tuos);
    if (ev.bets > MAX_BETS) { toast("超出单张上限（最多 10000 注 ¥20000），请减少号码"); return; }
    state.fronts = fronts; state.dans = dans; state.tuos = tuos;
    afterPickChange();
  }

  function toggleBack(n) {
    var backs = state.backs.slice();
    var idx = backs.indexOf(n);
    if (idx >= 0) backs.splice(idx, 1);
    else {
      if (state.mode === "single" && backs.length >= BACK_PICK) { toast("单式只能选 2 个后区，多选请切「复式」"); return; }
      backs.push(n);
      backs.sort(function (a, b) { return a - b; });
    }
    var ev = evalBets(state.mode, state.fronts, backs, state.dans, state.tuos);
    if (ev.bets > MAX_BETS) { toast("超出单张上限（最多 10000 注 ¥20000），请减少后区"); return; }
    state.backs = backs;
    afterPickChange();
  }

  function afterPickChange() {
    savePick();
    renderPicker();
    renderMyPick();
  }

  function renderPicker() {
    var modeBtns = $("mode-row").querySelectorAll(".mode-btn");
    for (var i = 0; i < modeBtns.length; i++) modeBtns[i].classList.toggle("active", modeBtns[i].dataset.mode === state.mode);

    $("dan-wrap").classList.toggle("show", state.mode === "dan");
    $("dan-slot-dan").classList.toggle("active", state.danSlot === "dan");
    $("dan-slot-tuo").classList.toggle("active", state.danSlot === "tuo");
    $("dan-slot-dan").textContent = "选前胆码（" + state.dans.length + "/4）";
    $("dan-slot-tuo").textContent = "选前拖码（" + state.tuos.length + "个）";

    // 已选前区 chips
    var fHtml = "", dans = state.mode === "dan" ? uniqSorted(state.dans) : [];
    var others = state.mode === "dan" ? uniqSorted(state.tuos) : uniqSorted(state.fronts);
    if (state.mode === "dan") {
      dans.forEach(function (n) { fHtml += '<span class="sel-chip r dan" title="胆码">' + pad2(n) + "</span>"; });
      others.forEach(function (n) { fHtml += '<span class="sel-chip tuo" title="拖码">' + pad2(n) + "</span>"; });
      if (!dans.length && !others.length) fHtml = '<span class="sel-empty">先点「选前胆码」或「选前拖码」，再点下方号码</span>';
    } else {
      others.forEach(function (n) { fHtml += '<span class="sel-chip r">' + pad2(n) + "</span>"; });
      if (!others.length) fHtml = '<span class="sel-empty">点击下方前区矩阵开始选号</span>';
    }
    $("sel-red-balls").innerHTML = fHtml;

    var bHtml = "";
    uniqSorted(state.backs).forEach(function (n) { bHtml += '<span class="sel-chip b">' + pad2(n) + "</span>"; });
    if (!state.backs.length) bHtml = '<span class="sel-empty">' + (state.mode === "single" ? "请选择 2 个后区" : "可点选 2 个或多个后区") + "</span>";
    $("sel-blue-balls").innerHTML = bHtml;

    var totalF = selectedAllFronts().length;
    $("red-count-label").textContent = state.mode === "single" ? state.fronts.length + "/5" : state.mode === "dan" ? state.dans.length + "胆+" + state.tuos.length + "拖" : String(state.fronts.length);
    $("blue-count-label").textContent = state.mode === "single" ? state.backs.length + "/2" : String(state.backs.length);
    $("sel-summary").textContent = (totalF || state.backs.length) ? "清空" : "重置";

    var hint = "";
    if (state.mode === "single") hint = "单式规则：5 个前区 + 2 个后区 = 1 注（¥2）。";
    else if (state.mode === "multi") hint = "复式规则：前区 ≥6 为前区复式，后区 ≥3 为后区复式，两者都超为全复式；注数 = C(前,5) × C(后,2)。";
    else hint = "金圈 = 前区胆码（每注必含） · 青色 = 前区拖码 · 后区每多 1 注翻倍。当前后区池 " + state.backs.length + " 个。";
    $("picker-hint").textContent = hint;

    // 前区矩阵 01–35
    var frontHtml = "";
    for (var rn = 1; rn <= FRONT_MAX; rn++) {
      var s = pad2(rn);
      var cls = "num-cell";
      if (state.mode === "dan") {
        if (state.dans.indexOf(rn) >= 0) cls += " sel-red is-dan";
        else if (state.tuos.indexOf(rn) >= 0) cls += " sel-tuo";
        else if (state.matrixHotSet.indexOf(rn) >= 0) cls += " hot";
      } else {
        if (state.fronts.indexOf(rn) >= 0) cls += " sel-red";
        else if (state.matrixHotSet.indexOf(rn) >= 0) cls += " hot";
      }
      frontHtml += '<button class="' + cls + '" type="button" data-num="' + rn + '">' + s + "</button>";
    }
    $("red-matrix").innerHTML = frontHtml;

    // 后区矩阵 01–12
    var backHtml = "";
    for (var bn = 1; bn <= BACK_MAX; bn++) {
      var bcls = "num-cell" + (state.backs.indexOf(bn) >= 0 ? " sel-blue" : "");
      backHtml += '<button class="' + bcls + '" type="button" data-num="' + bn + '">' + pad2(bn) + "</button>";
    }
    $("blue-matrix").innerHTML = backHtml;
    $("blue-hint").textContent = state.mode === "single" ? "单式选 2 个" : state.mode === "multi" ? "多选为后区复式" : "后区池 · 每注必含";
    renderPresetRow();

    var ev = evalBets(state.mode, state.fronts, state.backs, state.dans, state.tuos);
    $("act-price").textContent = ev.bets ? ev.bets.toLocaleString("zh-CN") + " 注 · ¥" + (ev.bets * PRICE).toLocaleString("zh-CN") : "0 注 · ¥0";
    $("act-sub").textContent = ev.bets ? ev.label : ev.reason;
  }

  // 渲染当前模式下的常用机选规格快捷按钮（单式无需规格）
  function renderPresetRow() {
    var wrap = $("preset-wrap"), row = $("preset-row");
    if (!wrap || !row) return;
    if (state.mode === "single") { wrap.style.display = "none"; return; }
    wrap.style.display = "flex";
    var html = "";
    if (state.mode === "multi") {
      var curF = state.fronts.length, curB = state.backs.length;
      MULTI_PRESETS.forEach(function (p, idx) {
        var bets = comb(p.f, FRONT_PICK) * comb(p.b, BACK_PICK);
        var active = curF === p.f && curB === p.b ? " active" : "";
        html += '<button class="preset-chip' + active + '" type="button" data-preset="' + idx + '">' +
          p.f + "前+" + p.b + "后<small>" + bets + " 注 · ¥" + (bets * PRICE) + "</small></button>";
      });
    } else {
      var dLen = state.dans.length, tLen = state.tuos.length;
      DAN_PRESETS.forEach(function (p, idx) {
        var bets = comb(p.t, FRONT_PICK - p.d) * comb(p.b, BACK_PICK);
        var active = dLen === p.d && tLen === p.t && state.backs.length === p.b ? " active" : "";
        html += '<button class="preset-chip' + active + '" type="button" data-preset="' + idx + '">' +
          p.d + "胆" + p.t + "拖" + (p.b > BACK_PICK ? "+" + p.b + "后" : "") + "<small>" + bets + " 注 · ¥" + (bets * PRICE) + "</small></button>";
      });
    }
    var prevScrollLeft = row.scrollLeft;
    row.innerHTML = html;
    row.scrollLeft = prevScrollLeft;
  }

  function stateSig() {
    return state.mode + "|" + state.fronts.join(",") + "|" + state.backs.join(",") + "|" + state.dans.join(",") + "|" + state.tuos.join(",");
  }

  // 按指定规格纯随机机选：每次从完整号码池全新抽取，不保留上一次号码；偶发相同则重摇
  function applyPreset(spec, silent) {
    var prev = stateSig();
    for (var attempt = 0; attempt < 30; attempt++) {
      if (state.mode === "multi") {
        state.fronts = fillTo([], spec.f, FRONT_MAX);
        state.backs = fillTo([], spec.b, BACK_MAX);
      } else if (state.mode === "dan") {
        state.dans = fillTo([], spec.d, FRONT_MAX);
        state.tuos = fillTo([], spec.t, FRONT_MAX, state.dans);
        state.backs = fillTo([], spec.b, BACK_MAX);
      } else {
        state.fronts = fillTo([], FRONT_PICK, FRONT_MAX);
        state.backs = fillTo([], BACK_PICK, BACK_MAX);
      }
      if (stateSig() !== prev) break;
    }
    afterPickChange();
    if (!silent) {
      var ev = evalBets(state.mode, state.fronts, state.backs, state.dans, state.tuos);
      toast("已机选 " + ev.label + "（" + ev.bets + " 注 · ¥" + (ev.bets * PRICE) + "）");
    }
  }

  // 机选按钮：永远全随机重摇一组
  function quickPick(fromHome) {
    if (fromHome) {
      state.mode = "single";
      applyPreset(null, true);
      return;
    }
    if (state.mode === "single") {
      applyPreset(null, false);
      return;
    }
    var spec = state.mode === "multi"
      ? MULTI_PRESETS[Math.floor(Math.random() * MULTI_PRESETS.length)]
      : DAN_PRESETS[Math.floor(Math.random() * DAN_PRESETS.length)];
    applyPreset(spec, false);
  }

  var detailCombos = [];
  var detailShown = false;

  function buildCombos() {
    var list = [], i, j;
    var backCombs = enumComb(state.backs, BACK_PICK, MAX_DETAIL);
    if (state.mode === "multi") {
      var frontCombs = enumComb(state.fronts, FRONT_PICK, MAX_DETAIL);
      for (i = 0; i < frontCombs.length && list.length < MAX_DETAIL; i++) {
        for (j = 0; j < backCombs.length && list.length < MAX_DETAIL; j++) {
          list.push({ front: frontCombs[i], back: backCombs[j] });
        }
      }
    } else if (state.mode === "dan") {
      var dSorted = state.dans.slice().sort(function (a, b) { return a - b; });
      var tCombs = enumComb(state.tuos, FRONT_PICK - state.dans.length, MAX_DETAIL);
      for (i = 0; i < tCombs.length && list.length < MAX_DETAIL; i++) {
        for (j = 0; j < backCombs.length && list.length < MAX_DETAIL; j++) {
          list.push({ front: uniqSorted(dSorted.concat(tCombs[i])), back: backCombs[j] });
        }
      }
    } else {
      list.push({ front: state.fronts.slice(), back: state.backs.slice() });
    }
    return list;
  }

  function renderDetailList() {
    var btn = $("result-more-btn"), wrap = $("combo-list-wrap"), box = $("combo-list");
    if (!btn || !wrap || !box) return;
    if (detailCombos.length <= 1) { btn.style.display = "none"; wrap.style.display = "none"; return; }
    btn.style.display = "block";
    var capped = detailCombos.length >= MAX_DETAIL;
    btn.textContent = detailShown
      ? "收起组合明细 ↑"
      : "查看组合明细（" + (capped ? "前 " + MAX_DETAIL + " 注" : "全部 " + detailCombos.length + " 注") + "）↓";
    wrap.style.display = detailShown ? "block" : "none";
    if (detailShown) {
      var h = "";
      detailCombos.forEach(function (c, idx) {
        var fTxt = c.front.map(function (n) { return pad2(n); }).join(" ");
        var bTxt = c.back.map(function (n) { return pad2(n); }).join(" ");
        h += '<div class="combo-row"><span class="combo-idx">' + pad2(idx + 1) + '</span><span class="combo-reds">' +
          fTxt + '</span><span class="combo-plus">+</span><span class="combo-blue">' + bTxt + "</span></div>";
      });
      if (capped) h += '<div style="font-size:10px;color:var(--text-dim);padding:6px 0;text-align:center">注数较多，仅展示前 ' + MAX_DETAIL + ' 注组合，投注时按整组复式/胆拖票出票即可</div>';
      box.innerHTML = h;
    }
  }

  function showResult() {
    var ev = evalBets(state.mode, state.fronts, state.backs, state.dans, state.tuos);
    if (!ev.bets) { toast(ev.reason); return; }

    detailCombos = buildCombos();
    detailShown = false;
    var sampleIdx = Math.floor(Math.random() * detailCombos.length);
    var one = detailCombos[sampleIdx] || { front: state.fronts.slice(0, FRONT_PICK), back: state.backs.slice(0, BACK_PICK) };

    $("result-title").textContent = (state.mode === "single" ? "随机推荐 · " : "方案推荐 · ") + ev.label;
    $("result-sub").textContent = state.mode === "dan"
      ? "包含全部 " + state.dans.length + " 个前区胆码，从 " + state.tuos.length + " 个拖码中组合（胆码每注必含）"
      : state.mode === "multi"
        ? "由您选定的 " + state.fronts.length + " 个前区、" + state.backs.length + " 个后区组成整组方案"
        : "从您已选的号码中随机组合 1 注";

    var html = "";
    one.front.forEach(function (n) { html += '<span class="dlt-ball red">' + pad2(n) + "</span>"; });
    html += '<span class="draw-plus">+</span>';
    one.back.forEach(function (n) { html += '<span class="dlt-ball blue">' + pad2(n) + "</span>"; });
    $("result-balls").innerHTML = html;

    $("ticket-box").innerHTML = state.mode === "single"
      ? "本注方案：<b>1 注</b>，参考金额 <b>¥" + PRICE + "</b>。"
      : "当前整组方案：<b>" + ev.label + "</b>，共 <b>" + ev.bets.toLocaleString("zh-CN") +
        "</b> 注，参考金额 <b>¥" + (ev.bets * PRICE).toLocaleString("zh-CN") + "</b>。" +
        (ev.bets > 1 ? "<br>上方大球为其中 1 注示例，点下方按钮可查看整组全部组合。" : "");
    $("result-note").textContent = "组合基于所选号码生成，每期开奖相互独立，不保证中奖。" + DISCLAIMER + "，请理性购彩。";
    renderDetailList();
    $("result-mask").classList.add("show");
  }

  // ===== 03 走势分析 =====
  function computeTrendStats(rangeN) {
    var list = state.data.slice(0, rangeN);
    if (!list.length) return null;
    var fFreq = new Array(FRONT_MAX + 1).fill(0), bFreq = new Array(BACK_MAX + 1).fill(0);
    var fMiss = new Array(FRONT_MAX + 1).fill(undefined), bMiss = new Array(BACK_MAX + 1).fill(undefined);
    var sumSum = 0, z0 = 0, z1 = 0, z2 = 0, conn = 0, repeat = 0;
    var parMap = {}, sizeMap = {};

    // 当前遗漏：从最新一期往前回溯
    state.data.forEach(function (d, idx) {
      for (var n = 1; n <= FRONT_MAX; n++) {
        if (fMiss[n] === undefined && d.front.indexOf(pad2(n)) >= 0) fMiss[n] = idx;
      }
      d.back.forEach(function (x) {
        var b = Number(x);
        if (bMiss[b] === undefined) bMiss[b] = idx;
      });
    });
    for (var fn = 1; fn <= FRONT_MAX; fn++) if (fMiss[fn] === undefined) fMiss[fn] = state.data.length;
    for (var bn = 1; bn <= BACK_MAX; bn++) if (bMiss[bn] === undefined) bMiss[bn] = state.data.length;

    list.forEach(function (d, i) {
      var fronts = d.front.map(Number);
      fronts.forEach(function (n) { fFreq[n]++; });
      d.back.forEach(function (x) { bFreq[Number(x)]++; });
      var odd = fronts.filter(function (x) { return x % 2; }).length;
      var big = fronts.filter(function (x) { return x >= 18; }).length;
      var pk = odd + ":" + (FRONT_PICK - odd), sk = big + ":" + (FRONT_PICK - big);
      parMap[pk] = (parMap[pk] || 0) + 1;
      sizeMap[sk] = (sizeMap[sk] || 0) + 1;
      sumSum += fronts.reduce(function (a, b) { return a + b; }, 0);
      fronts.forEach(function (n) { if (n <= 12) z0++; else if (n <= 24) z1++; else z2++; });
      var sf = fronts.slice().sort(function (a, b) { return a - b; }), hasC = false;
      for (var k = 1; k < FRONT_PICK; k++) if (sf[k] - sf[k - 1] === 1) hasC = true;
      if (hasC) conn++;
      if (i + 1 < list.length) {
        var prev = list[i + 1].front;
        var hasR = fronts.some(function (n) { return prev.indexOf(pad2(n)) >= 0; });
        if (hasR) repeat++;
      }
    });

    var byFreq = function (freq, max) {
      var a = [];
      for (var n = 1; n <= max; n++) a.push({ n: n, c: freq[n] });
      return a.sort(function (x, y) { return y.c - x.c || x.n - y.n; });
    };
    var byMiss = function (miss, max) {
      var a = [];
      for (var n = 1; n <= max; n++) a.push({ n: n, m: miss[n] });
      return a.sort(function (x, y) { return y.m - x.m || x.n - y.n; });
    };
    var topKey = function (map) {
      var best = "", bv = -1, total = 0, k;
      for (k in map) { total += map[k]; if (map[k] > bv) { bv = map[k]; best = k; } }
      return { key: best, pct: total ? Math.round(bv / total * 100) : 0 };
    };

    var fSorted = byFreq(fFreq, FRONT_MAX), bSorted = byFreq(bFreq, BACK_MAX);
    var fHot10 = fSorted.slice(0, 10).map(function (x) { return pad2(x.n); });
    var recent = list.slice().reverse();
    var hits = recent.map(function (d) {
      return d.front.filter(function (n) { return fHot10.indexOf(n) >= 0; }).length;
    });

    var nEff = list.length;
    return {
      N: nEff,
      fTop: fSorted[0], bTop: bSorted[0],
      hotFront: fSorted.slice(0, 8), coldFront: fSorted.slice(-8).reverse(), hotBack: bSorted.slice(0, 6),
      avgSum: sumSum / nEff,
      zoneAvg: [(z0 / nEff).toFixed(1), (z1 / nEff).toFixed(1), (z2 / nEff).toFixed(1)],
      par: topKey(parMap), size: topKey(sizeMap),
      connPct: Math.round(conn / nEff * 100), repeatPct: Math.round(repeat / Math.max(1, nEff - 1) * 100),
      hits: hits,
      fMissTop: byMiss(fMiss, FRONT_MAX).slice(0, 6), bMissTop: byMiss(bMiss, BACK_MAX).slice(0, 5)
    };
  }

  function fillMiniCells(id, label, cls, arr) {
    var html = '<span class="hot-tag" style="color:' + (cls === "hot" ? "#ff8a80" : cls === "blue" ? "#78baff" : "var(--teal)") + '">' + label + "</span>";
    arr.forEach(function (x) {
      html += '<span class="mini-cell ' + cls + '" title="出现 ' + (x.c || 0) + ' 次">' + pad2(x.n) + "</span>";
    });
    $(id).innerHTML = html;
  }

  function renderTrend() {
    var st = computeTrendStats(state.trendRange);
    if (!st) return;
    state.trendStats = st;
    var rangeTxt = "近 " + st.N + " 期";
    $("trend-sub").textContent = rangeTxt + " · 历史统计参考";
    $("trend-range-btn").textContent = rangeTxt;

    $("kpi-red-top").textContent = pad2(st.fTop.n);
    $("kpi-red-top-name").textContent = "前区热号 · " + st.fTop.c + "次";
    $("kpi-blue-top").textContent = pad2(st.bTop.n);
    $("kpi-blue-top-name").textContent = "后区热号 · " + st.bTop.c + "次";
    $("kpi-sum").textContent = st.avgSum.toFixed(1);

    fillMiniCells("trend-hot-nums", "前热", "hot", st.hotFront);
    fillMiniCells("trend-cold-nums", "前冷", "cold", st.coldFront);
    fillMiniCells("trend-blue-nums", "后热", "blue", st.hotBack);

    // 折线图（path 显式 fill="none"，避免默认黑色填充块）
    $("trend-chart-title").textContent = "热号命中趋势 · " + rangeTxt;
    var hits = st.hits;
    var W = 326, H = 128, padX = 8, topPad = 16, botPad = 24;
    var min = Math.min.apply(null, hits), max = Math.max.apply(null, hits);
    var span = Math.max(1, max - min);
    var pts = hits.map(function (v, i) {
      var x = padX + (W - padX * 2) * i / Math.max(1, hits.length - 1);
      var y = (H - botPad) - (v - min) / span * (H - topPad - botPad);
      return [x, y];
    });
    var line = pts.map(function (p, i) { return (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1); }).join(" ");
    var area = line + " L" + pts[pts.length - 1][0].toFixed(1) + " " + (H - 4) + " L" + pts[0][0].toFixed(1) + " " + (H - 4) + " Z";
    var step = st.N > 40 ? 20 : 6;
    var dots = pts.filter(function (_, i) { return i % step === 0 || i === pts.length - 1; })
      .map(function (p) { return '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="3.2" fill="#121C26" stroke="#D4A75B" stroke-width="1.8"/>'; }).join("");
    $("trend-chart").innerHTML =
      '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" height="100%" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">' +
      '<path d="M0 24H' + W + 'M0 60H' + W + 'M0 96H' + W + '" stroke="#FFFFFF" stroke-opacity="0.08" stroke-dasharray="3 4" fill="none"/>' +
      '<path d="' + area + '" fill="#D4A75B" fill-opacity="0.12" stroke="none"/>' +
      '<path d="' + line + '" fill="none" stroke="#D4A75B" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
      dots + "</svg>";
    $("trend-chart-note").textContent = "每期 5 个前区命中前区热号 Top10 的个数（" + rangeTxt + "，范围 " + min + "–" + max + " 个）";

    $("dim-grid").innerHTML =
      '<div class="dim-cell"><span class="dim-k">主流奇偶比（奇:偶）</span><span class="dim-v">' + st.par.key + '</span><span class="dim-s">出现占比 ' + st.par.pct + '%</span></div>' +
      '<div class="dim-cell"><span class="dim-k">主流大小比（大:小）</span><span class="dim-v">' + st.size.key + '</span><span class="dim-s">大 18–35 / 小 1–17 · ' + st.size.pct + '%</span></div>' +
      '<div class="dim-cell"><span class="dim-k">三区平均个数比</span><span class="dim-v" style="font-size:14px">' + st.zoneAvg.join(":") + '</span><span class="dim-s">1–12 / 13–24 / 25–35</span></div>' +
      '<div class="dim-cell"><span class="dim-k">连号出现率</span><span class="dim-v">' + st.connPct + '%</span><span class="dim-s">相邻期重号率 ' + st.repeatPct + '%</span></div>';

    var r5 = "";
    state.data.slice(0, 5).forEach(function (d) {
      var s = drawShape(d);
      r5 += '<div class="r5-row"><span class="r5-issue" title="第 ' + d.code + ' 期">' + d.code.slice(-3) + '</span><div class="r5-balls">';
      d.front.forEach(function (n) { r5 += '<span class="mini-ball-r">' + pad2(n) + "</span>"; });
      r5 += '<span class="mini-plus">+</span>';
      d.back.forEach(function (n) { r5 += '<span class="mini-ball-b">' + pad2(n) + "</span>"; });
      r5 += '</div><span class="r5-sum">和 ' + s.sum + "</span></div>";
    });
    $("recent5-rows").innerHTML = r5;

    $("miss-red-pills").innerHTML = st.fMissTop.map(function (x) { return '<span class="miss-pill r">' + pad2(x.n) + " 漏" + x.m + "期</span>"; }).join("");
    $("miss-blue-pills").innerHTML = st.bMissTop.map(function (x) { return '<span class="miss-pill b">' + pad2(x.n) + " 漏" + x.m + "期</span>"; }).join("");
  }

  // ===== 04 往期开奖 =====
  function filteredHistory() {
    var q = state.histQuery.trim();
    var list = q ? state.data : state.data.slice(0, state.histRange);
    if (q) list = list.filter(function (d) { return d.code.indexOf(q) >= 0 || d.date.indexOf(q) >= 0; });
    return list;
  }

  function renderHistory() {
    var list = filteredHistory();
    var box = $("history-list");
    var shown = list.slice(0, state.histLimit);

    if (!shown.length) {
      box.innerHTML = '<div class="empty-card glass">没有找到匹配的开奖记录<br><span style="font-size:10px;display:inline-block;margin-top:6px">可换个期号（如 26150）或日期（如 12-30）试试</span></div>';
    } else {
      box.innerHTML = shown.map(function (d) {
        var s = drawShape(d);
        var bh = "";
        d.front.forEach(function (n) { bh += '<span class="dlt-ball red">' + pad2(n) + "</span>"; });
        bh += '<span class="draw-plus">+</span>';
        d.back.forEach(function (n) { bh += '<span class="dlt-ball blue">' + pad2(n) + "</span>"; });
        return '<div class="hist-card glass" data-code="' + d.code + '">' +
          '<div class="row"><span class="hist-issue">第 ' + d.code + ' 期</span><span class="hist-date">' + d.date + "（周" + (d.week || "--") + "）</span></div>" +
          '<div class="hist-balls">' + bh + "</div>" +
          '<div class="row"><span class="hist-foot">一等奖 ' + d.p1.count + " 注 · 和值 " + s.sum + '</span><button class="link-gold hist-toggle" type="button" data-code="' + d.code + '">查看详情</button></div>' +
          '<div class="hist-detail">' +
            "<div>开奖日期：" + d.date + "（周" + (d.week || "--") + "） · 开奖号码：" + d.front.join(" ") + " + " + d.back.join(" ") + "</div>" +
            "<div>形态：跨度 " + s.span + " · 奇偶比 " + s.odd + ":" + (FRONT_PICK - s.odd) + " · 三区比 " + s.z0 + ":" + s.z1 + ":" + s.z2 + "</div>" +
            '<div class="prize-table">' +
              '<div class="prize-line"><span>一等奖（5+2）</span><span>' + d.p1.count + " 注 · 单注 " + moneyShort(d.p1.money) + "</span></div>" +
              '<div class="prize-line"><span>二等奖（5+1）</span><span>' + d.p2.count + " 注 · 单注 " + moneyShort(d.p2.money) + "</span></div>" +
            "</div>" +
          "</div></div>";
      }).join("");
    }
    var more = $("btn-more");
    more.style.display = state.histLimit < list.length ? "block" : "none";
    more.textContent = "查看更早开奖（剩余 " + Math.max(0, list.length - shown.length) + " 期）";
    $("filter-pill").textContent = state.histRange >= state.data.length ? "全部 " + state.data.length + " 期" : "近 " + state.histRange + " 期";
  }

  // ===== 汇总渲染 & 导航 =====
  function renderAll() {
    renderToday();
    renderPicker();
    renderTrend();
    renderHistory();
    updateFooter();
  }

  function switchTab(i) {
    state.tab = i;
    var screens = document.querySelectorAll(".screen");
    for (var k = 0; k < screens.length; k++) screens[k].classList.toggle("active", k === i);
    var tabs = $("tabbar").querySelectorAll(".tab");
    for (var t = 0; t < tabs.length; t++) tabs[t].classList.toggle("active", t === i);
    $("app").classList.toggle("picking", i === 1);
    $("scroll-area").scrollTop = 0;
    if (i === 0) renderMyPick();
    if (i === 1) renderPicker();
    try { history.replaceState(null, "", "#tab=" + i); } catch (e) {}
    refreshData("tab");
  }

  // ===== 检查更新（直接以当前运行代码版本 APP_VERSION 为准）=====
  function cleanVer(v) { return String(v || "").replace(/^v/i, "").trim(); }
  function dispVer(v) { return "v" + cleanVer(v); }
  function cmpVer(a, b) {
    var A = cleanVer(a).split(".").map(function (x) { return parseInt(x, 10) || 0; });
    var B = cleanVer(b).split(".").map(function (x) { return parseInt(x, 10) || 0; });
    var n = Math.max(A.length, B.length);
    for (var i = 0; i < n; i++) {
      var x = A[i] || 0, y = B[i] || 0;
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  }

  async function checkUpdate(manual) {
    if (updating) return;
    try {
      var r = await fetch("./version.json?t=" + Date.now(), { cache: "no-store" });
      if (!r.ok) throw new Error("version");
      var v = await r.json();
      var remote = cleanVer(v.version);
      if (!remote) throw new Error("empty");
      remoteVersion = remote;

      if (cmpVer(remote, APP_VERSION) > 0) {
        var dismissed = "";
        try { dismissed = localStorage.getItem(STORAGE_DISMISS) || ""; } catch (e) {}
        if (manual || dismissed !== remote) {
          $("update-banner-title").textContent = "发现新版本 " + dispVer(remote);
          $("update-banner-note").textContent = String(v.note || "点击立即更新到最新版");
          $("update-banner-cta").textContent = "立即更新 ›";
          $("update-banner").classList.add("show");
        }
        if (manual) toast("发现新版本 " + dispVer(remote) + "，点上方横幅更新");
      } else {
        $("update-banner").classList.remove("show");
        if (manual) toast("已是最新版本 " + dispVer(APP_VERSION));
      }
    } catch (e) {
      if (manual) toast("检查更新失败，请联网后重试");
    }
  }

  function doUpdate() {
    if (updating) return;
    updating = true;
    $("update-banner-title").textContent = "正在更新…";
    $("update-banner-note").textContent = "清理缓存并加载最新版本";
    $("update-banner-cta").textContent = "请稍候";
    try { if (remoteVersion) localStorage.setItem(STORAGE_DISMISS, ""); } catch (e) {}

    var settled = false;
    function reloadFresh() {
      if (settled) return;
      settled = true;
      var base = location.href.split("#")[0].split("?")[0];
      location.replace(base + "?_upd=" + Date.now() + (location.hash || ""));
    }
    var p = Promise.resolve();
    if ("caches" in window) {
      p = Promise.race([
        caches.keys().then(function (keys) { return Promise.all(keys.map(function (k) { return caches.delete(k); })); }),
        new Promise(function (res) { setTimeout(res, 800); })
      ]);
    }
    p.then(function () {
      if (window.registration && window.registration.update) {
        try { window.registration.update(); } catch (e) {}
      }
      reloadFresh();
    }, reloadFresh);
    setTimeout(reloadFresh, 1200);
  }

  // ===== 初始化 =====
  function init() {
    var tabs = $("tabbar").querySelectorAll(".tab");
    for (var i = 0; i < tabs.length; i++) {
      (function (idx) { tabs[idx].onclick = function () { switchTab(idx); }; })(i);
    }

    $("mode-row").querySelectorAll(".mode-btn").forEach(function (btn) {
      btn.onclick = function () {
        if (state.mode === btn.dataset.mode) return;
        state.mode = btn.dataset.mode;
        clearSelection();
        afterPickChange();
      };
    });
    $("dan-slot-dan").onclick = function () { state.danSlot = "dan"; renderPicker(); };
    $("dan-slot-tuo").onclick = function () { state.danSlot = "tuo"; renderPicker(); };
    $("red-matrix").addEventListener("click", function (e) {
      var b = e.target.closest("[data-num]");
      if (b) toggleFront(Number(b.getAttribute("data-num")));
    });
    $("blue-matrix").addEventListener("click", function (e) {
      var b = e.target.closest("[data-num]");
      if (b) toggleBack(Number(b.getAttribute("data-num")));
    });
    var clearFn = function () { clearSelection(); afterPickChange(); toast("已清空选号"); };
    $("sel-summary").onclick = clearFn;
    $("btn-reset-icon").onclick = clearFn;
    $("btn-quick").onclick = function () { quickPick(false); };
    $("preset-row").addEventListener("click", function (e) {
      var b = e.target.closest("[data-preset]");
      if (!b) return;
      var idx = Number(b.getAttribute("data-preset"));
      applyPreset(state.mode === "multi" ? MULTI_PRESETS[idx] : DAN_PRESETS[idx], false);
    });
    $("btn-generate").onclick = showResult;
    $("result-more-btn").onclick = function () { detailShown = !detailShown; renderDetailList(); };
    $("result-again").onclick = function () { showResult(); };
    $("result-close").onclick = function () { $("result-mask").classList.remove("show"); };
    $("result-mask").onclick = function (e) { if (e.target === $("result-mask")) $("result-mask").classList.remove("show"); };

    $("btn-home-quick").onclick = function () {
      quickPick(true);
      switchTab(1);
      toast("已机选 1 注单式（5 前区 + 2 后区）");
    };
    $("btn-home-trend").onclick = function () { switchTab(2); };
    $("card-my-pick").onclick = function () { switchTab(1); };
    $("btn-more-history").onclick = function () { switchTab(3); };
    $("btn-draw-info").onclick = function () { toast("大乐透每周一、三、六 21:25 开奖，节假日安排以官方公告为准"); };
    $("btn-refresh").onclick = function () { refreshData("manual"); };
    $("data-updated").onclick = function () { refreshData("manual"); };
    $("data-updated-2").onclick = function () { refreshData("manual"); };
    $("btn-check-update").onclick = function () { checkUpdate(true); };
    $("btn-check-update-2").onclick = function () { checkUpdate(true); };
    $("update-banner").onclick = doUpdate;
    $("update-banner-close").onclick = function (e) {
      e.stopPropagation();
      try { localStorage.setItem(STORAGE_DISMISS, remoteVersion); } catch (err) {}
      $("update-banner").classList.remove("show");
    };

    $("trend-range-btn").onclick = function () {
      state.trendRange = state.trendRange === 30 ? 120 : 30;
      renderTrend();
    };

    $("filter-pill").onclick = function () {
      state.histRange = state.histRange === 30 ? Math.min(120, state.data.length) : 30;
      state.histLimit = 4;
      $("hist-sub").textContent = (state.histRange === 30 ? "近 30 期" : "近 " + state.data.length + " 期") + " · 定时同步";
      renderHistory();
    };
    $("hist-search").addEventListener("input", function (e) {
      state.histQuery = e.target.value;
      state.histLimit = 6;
      renderHistory();
    });
    $("btn-more").onclick = function () { state.histLimit += 5; renderHistory(); };
    $("history-list").addEventListener("click", function (e) {
      var btn = e.target.closest(".hist-toggle");
      if (!btn) return;
      var card = btn.closest(".hist-card");
      var detail = card.querySelector(".hist-detail");
      var open = detail.classList.toggle("show");
      btn.textContent = open ? "收起详情" : "查看详情";
    });

    // 版本号标签展示当前实际运行的代码版本
    ["version-label", "version-label-2"].forEach(function (id) { var el = $(id); if (el) el.textContent = dispVer(APP_VERSION); });

    loadPick();
    tickCountdown();
    setInterval(tickCountdown, 1000);

    // 先用离线真实快照秒渲染，再后台拉取线上最新数据
    if (isValidData(window.DLT_FALLBACK)) {
      state.data = normalizeList(window.DLT_FALLBACK);
      computeMatrixHot();
      renderAll();
      updateFooter();
    }
    refreshData("boot");

    var m = /^#tab=([0-3])$/.exec(location.hash || "");
    switchTab(m ? Number(m[1]) : 0);

    checkUpdate(false);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) { refreshData("visible"); checkUpdate(false); }
    });
    window.addEventListener("online", function () { refreshData("visible"); });
    window.addEventListener("pageshow", function () { refreshData("visible"); });
    setInterval(function () { if (!document.hidden) checkUpdate(false); }, UPDATE_POLL_MS);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").then(function (reg) { window.registration = reg; }).catch(function () {});
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
