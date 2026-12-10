/* 아기 동요 50 — app (v16 · 시안 C2)
   · 유튜브 원곡 하나로 재생한다(오르골 반주 엔진 제거)
   · 동요·자장가가 같은 카드·같은 #ytPlayer 를 쓴다(플레이어는 늘 화면에 있다)
   · 16:9 와이드 플레이어 아래 슬림 정보줄 → 가사 → 컨트롤 5개
   · 싱크 줄은 '완료 ×'로 접고, '가사' 옆 시계 아이콘으로 다시 연다(곡별 저장) */
(function () {
  "use strict";

  var SONGS = window.SONGS || [];
  var byId = {};
  SONGS.forEach(function (s) { byId[s.id] = s; });
  var ALL_IDS = SONGS.map(function (s) { return s.id; });
  var DONGYO_IDS = SONGS.filter(function (s) { return s.k === "d"; }).map(function (s) { return s.id; });
  var LULL_IDS = SONGS.filter(function (s) { return s.k === "l"; }).map(function (s) { return s.id; });

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  var store = {
    get: function (k, d) { try { var v = localStorage.getItem("dongyo:" + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem("dongyo:" + k, JSON.stringify(v)); } catch (e) {} }
  };

  var favs = new Set(store.get("favs", []));
  var state = {
    mode: "all",
    currentId: store.get("current", ALL_IDS[0]),
    repeat: store.get("repeat", "all"),
    shuffle: !!store.get("shuffle", false),
    view: "home",
    playing: false,
    elapsed: 0
  };
  if (!byId[state.currentId]) state.currentId = ALL_IDS[0];

  /* ─────────── 사용자 싱크 저장 (v15) ───────────
     유튜브 원곡은 곡마다 앞 전주 길이가 달라 가사가 어긋난다.
     노래 첫 소절이 나오는 순간 '🎯 첫 소절'을 누르면 그 지점(초)을 곡별로 저장해
     다음 재생부터 그 초를 가사 시작점으로 쓴다.  → localStorage: dongyo:sync_v1 */
  var SYNC_KEY = "sync_v1";
  var userSync = store.get(SYNC_KEY, {});
  if (!userSync || typeof userSync !== "object" || Array.isArray(userSync)) userSync = {};

  function savedOff(s) {
    if (!s) return null;
    var v = userSync[s.id];
    return (v && typeof v.off === "number" && isFinite(v.off)) ? v.off : null;
  }
  function defaultStart(s) { return s.off != null ? s.off : (s.k === "l" ? 5 : 1.2); }
  function writeOff(s, off) {
    if (!s) return;
    if (off == null || !isFinite(off)) delete userSync[s.id];
    else userSync[s.id] = { off: Math.round(Math.max(0, off) * 10) / 10, at: Date.now() };
    store.set(SYNC_KEY, userSync);
  }

  /* ─────────── 싱크 줄 접힘 저장 (v16) ───────────
     '완료 ×'를 누르면 곡별로 싱크 줄을 접고 시계 아이콘만 남긴다.
     → localStorage: dongyo:sync_hidden_v1  값 예: { "nabiya": 1 } */
  var HIDE_KEY = "sync_hidden_v1";
  var syncHidden = store.get(HIDE_KEY, {});
  if (!syncHidden || typeof syncHidden !== "object" || Array.isArray(syncHidden)) syncHidden = {};

  function fmt(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  /* 곡 길이 — 유튜브 원곡 기준(songs.js 의 len) */
  function playTotal(s) {
    if (s && s.len) return s.len;
    return s ? Math.max(60, s.ly.length * 4) : 60;
  }

  /* ─────────── 가사 싱크 ───────────
     ① 노래가 시작되는 지점(off)과 끝나는 지점(len-out)을 두고
     ② 그 사이를 줄 길이(글자 수)에 비례해 나누고
     ③ 빈 줄은 간주로 보고 조금 길게 잡는다.
     사용자가 '🎯 첫 소절'로 저장한 지점이 있으면 그 값을 우선한다. */
  function lyricTiming(s, total, reps) {
    var dur = total || playTotal(s);
    reps = Math.max(1, reps || s.rep || 1);
    var uOff = savedOff(s);
    var key = "_lt" + Math.round(dur) + "_" + reps + (uOff == null ? "" : "_u" + uOff);
    if (s[key]) return s[key];
    var start = uOff == null ? defaultStart(s) : uOff;
    var out = s.out != null ? s.out : (s.k === "l" ? 4.5 : 2.2);
    var end;
    if (uOff == null) {
      if (dur < 40) { start = Math.min(start, dur * 0.06); out = Math.min(out, dur * 0.06); }
      end = Math.max(start + 6, dur - out);
    } else {
      end = Math.min(Math.max(start + 2, dur - out), Math.max(start + 0.5, dur - 0.3));
    }
    var weights = s.ly.map(function (line) {
      var chars = line.replace(/\s/g, "").length;
      return line.trim() === "" ? 2.2 : Math.max(1.2, chars / 8);
    });
    var sum = weights.reduce(function (a, b) { return a + b; }, 0) || 1;
    var cum = [], acc = 0;
    weights.forEach(function (w) { cum.push(acc); acc += w / sum; });
    s[key] = { start: start, end: end, reps: reps, cum: cum, pass: (end - start) / reps };
    return s[key];
  }

  function lyricIndex(s, t, total) {
    var lt = lyricTiming(s, total, s.rep);
    var n = s.ly.length;
    if (!n) return -1;
    if (t < lt.start) return -1;
    if (t >= lt.end) return n - 1;
    var r = ((t - lt.start) % lt.pass) / lt.pass;
    for (var i = n - 1; i >= 0; i--) if (r >= lt.cum[i]) return i;
    return 0;
  }

  /* ─────────── DOM ─────────── */
  var el = {
    body: document.body,
    main: $("#main"),
    playerCard: $("#playerCard"),
    ytStage: $("#ytStage"),
    videoFallback: $("#videoFallback"),
    videoFallbackText: $("#videoFallbackText"),
    btnYtOpen: $("#btnYtOpen"),
    songTitle: $("#songTitle"),
    songMeta: $("#songMeta"),
    btnFav: $("#btnFav"),
    fill: $("#fill"),
    knob: $("#knob"),
    progress: $("#progress"),
    tCur: $("#tCur"),
    tDur: $("#tDur"),
    lyrics: $("#lyrics"),
    syncRow: $("#syncRow"),
    btnSyncFirst: $("#btnSyncFirst"),
    btnSyncMinus: $("#btnSyncMinus"),
    btnSyncPlus: $("#btnSyncPlus"),
    btnSyncReset: $("#btnSyncReset"),
    btnSyncDone: $("#btnSyncDone"),
    btnSyncClock: $("#btnSyncClock"),
    btnPlay: $("#btnPlay"),
    btnPrev: $("#btnPrev"),
    btnNext: $("#btnNext"),
    btnRepeat: $("#btnRepeat"),
    repeatLabel: $("#repeatLabel"),
    btnShuffle: $("#btnShuffle"),
    btnTimerJump: $("#btnTimerJump"),
    timerLabel: $("#timerLabel"),
    ytLink: $("#ytLink"),
    tabAll: $("#tabAll"),
    tabLull: $("#tabLull"),
    lullExtra: $("#lullExtra"),
    lullList: $("#lullList"),
    timerChips: $("#timerChips"),
    btnTimer: $("#btnTimer"),
    timerRemain: $("#timerRemain"),
    sheetList: $("#sheetList"),
    sheetTitle: $("#sheetTitle"),
    songList: $("#songList"),
    searchInput: $("#searchInput"),
    listChips: $("#listChips"),
    btnInstall: $("#btnInstall"),
    verChip: $("#verChip"),
    toast: $("#toast")
  };

  var toastTimer;
  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove("is-on"); }, 2400);
  }

  function queue() { return state.mode === "l" ? LULL_IDS : DONGYO_IDS; }
  function currentSong() { return byId[state.currentId]; }

  /* ─────────── 싱크 줄 접기/펴기 ─────────── */
  function applySyncVisibility() {
    var s = currentSong();
    if (!s) return;
    var hidden = !!syncHidden[s.id];
    el.syncRow.hidden = hidden;
    el.btnSyncClock.hidden = !hidden;
  }

  function hideSyncRow() {
    var s = currentSong();
    if (!s) return;
    syncHidden[s.id] = 1;
    store.set(HIDE_KEY, syncHidden);
    applySyncVisibility();
    toast("싱크 줄을 접었어요 · 가사 옆 시계를 누르면 다시 열려요");
  }

  function showSyncRow() {
    var s = currentSong();
    if (!s) return;
    delete syncHidden[s.id];
    store.set(HIDE_KEY, syncHidden);
    applySyncVisibility();
  }

  function refreshSyncUI() {
    var s = currentSong();
    if (!s) return;
    var has = savedOff(s) != null;
    el.btnSyncReset.classList.toggle("is-off", !has);
    el.btnSyncReset.setAttribute("aria-disabled", String(!has));
    el.btnSyncFirst.setAttribute("title", "노래 첫 소절이 나오는 순간 누르면 그 지점으로 맞춰져요");
    applySyncVisibility();
  }

  /* 지금 유튜브 재생 위치(초). 광고 중이거나 플레이어가 없으면 null */
  function syncYTTime() {
    if (!usingYT()) return null;
    try {
      var t = yt.player.getCurrentTime();
      var d = yt.player.getDuration() || 0;
      var s = currentSong();
      var span = s && s.len ? s.len : d;
      if (span > 60 && d > 0 && Math.abs(d - span) > 12) return null; // 프리롤 광고 재생 중
      if (typeof t !== "number" || !isFinite(t) || t < 0) return null;
      return t;
    } catch (e) { return null; }
  }

  function repaintSync(t) {
    var s = currentSong();
    if (!s) return;
    paintView.last = -1;
    paintLyric(typeof t === "number" ? t : (state.elapsed || 0), playTotal(s));
  }

  function markFirstLine() {
    var s = currentSong();
    if (!s) return;
    if (!usingYT()) { toast("유튜브 원곡을 재생한 뒤에 눌러 주세요"); return; }
    var t = syncYTTime();
    if (t == null) { toast("광고가 끝나고 첫 소절이 나올 때 눌러 주세요"); return; }
    writeOff(s, t);
    state.elapsed = t;
    refreshSyncUI();
    repaintSync(t);               // 첫 줄부터 바로 하이라이트
    toast("첫 소절 " + t.toFixed(1) + "초로 저장됐어요");
  }

  function nudgeSync(delta) {
    var s = currentSong();
    if (!s) return;
    var u = savedOff(s);
    var next = Math.round(Math.max(0, (u == null ? defaultStart(s) : u) + delta) * 10) / 10;
    writeOff(s, next);
    refreshSyncUI();
    repaintSync();
    toast("가사 싱크 " + (delta > 0 ? "+1" : "−1") + "초 · 첫 소절 " + next.toFixed(1) + "초");
  }

  function resetSync() {
    var s = currentSong();
    if (!s) return;
    if (savedOff(s) == null) { toast("지금은 기본 싱크로 맞춰져 있어요"); return; }
    writeOff(s, null);
    refreshSyncUI();
    repaintSync();
    toast("가사 싱크를 기본값으로 되돌렸어요");
  }

  /* ─────────── 렌더 ─────────── */
  var paintView = { last: -1 };

  function renderSong(animate) {
    var s = currentSong();
    if (!s) return;
    el.songTitle.textContent = s.t;
    el.songMeta.textContent = s.who + " · " + (s.k === "l" ? "자장가" : "동요");
    var poster = "url(https://i.ytimg.com/vi/" + s.yt + "/mqdefault.jpg)";
    el.ytStage.style.backgroundImage = poster;
    el.ytStage.style.backgroundSize = "cover";
    el.ytStage.style.backgroundPosition = "center";
    el.btnFav.setAttribute("aria-pressed", favs.has(s.id) ? "true" : "false");
    var url = "https://www.youtube.com/watch?v=" + s.yt;
    el.ytLink.href = url;
    el.btnYtOpen.href = url;
    paintView.last = -1;
    buildLyrics(el.lyrics, s);
    var total = playTotal(s);
    paintLyric(0, total);
    paintProgress(state.elapsed, total);
    refreshSyncUI();
    renderLullList();
    if (animate) {
      el.playerCard.style.transform = "scale(.992)";
      setTimeout(function () { el.playerCard.style.transform = ""; }, 150);
    }
  }

  function buildLyrics(root, s) {
    if (!root) return;
    var frag = document.createDocumentFragment();
    s.ly.forEach(function (line, i) {
      var p = document.createElement("p");
      var gap = line.trim() === "";
      p.className = "lyric-line" + (gap ? " is-gap" : "");
      p.dataset.i = i;
      p.textContent = gap ? "" : line;
      frag.appendChild(p);
    });
    root.innerHTML = "";
    root.appendChild(frag);
    root.scrollTop = 0;
  }

  function paintLyric(elapsed, total) {
    var s = currentSong();
    var root = el.lyrics;
    if (!s || !root || !root.children.length) return;
    var idx = lyricIndex(s, elapsed, total);
    if (idx === paintView.last) return;
    var nodes = root.children;
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].classList.remove("is-current");
      nodes[i].classList.toggle("is-past", idx >= 0 && i < idx);
    }
    if (idx >= 0) {
      var cur = nodes[idx];
      if (cur) {
        cur.classList.add("is-current");
        var cRect = cur.getBoundingClientRect();
        var lRect = root.getBoundingClientRect();
        var top = root.scrollTop + (cRect.top - lRect.top) - root.clientHeight / 2 + cRect.height / 2;
        try { root.scrollTo({ top: Math.max(0, top), behavior: "smooth" }); } catch (e) {}
      }
    }
    paintView.last = idx;
  }

  function paintProgress(elapsed, total) {
    var pct = Math.min(100, Math.max(0, (elapsed / total) * 100));
    el.fill.style.width = pct + "%";
    el.knob.style.left = pct + "%";
    el.tCur.textContent = fmt(elapsed);
    el.tDur.textContent = fmt(total);
    el.progress.setAttribute("aria-valuenow", String(Math.round(pct)));
  }

  function setPlayingUI(on) {
    state.playing = on;
    el.body.classList.toggle("is-playing", on);
    var ip = $(".i-play", el.btnPlay), ipa = $(".i-pause", el.btnPlay);
    if (ip) { if (on) ip.setAttribute("hidden", ""); else ip.removeAttribute("hidden"); }
    if (ipa) { if (on) ipa.removeAttribute("hidden"); else ipa.setAttribute("hidden", ""); }
    el.btnPlay.setAttribute("aria-label", on ? "일시정지" : "재생");
    renderLullList();
  }

  /* ─────────── 재생 ─────────── */
  function togglePlay() {
    if (!yt.player || !yt.ready) { ytPlay(currentSong(), true); return; }
    var st = -1;
    try { st = yt.player.getPlayerState(); } catch (e) {}
    if (st === 1) { try { yt.player.pauseVideo(); } catch (e) {} }
    else { try { yt.player.playVideo(); } catch (e) {} }
  }

  function playSong(id, opts) {
    opts = opts || {};
    var s = byId[id];
    if (!s) return;
    setPlayingUI(false);
    state.currentId = id;
    store.set("current", id);
    state.elapsed = 0;
    renderSong(true);
    if (opts.autoplay !== false) ytPlay(s, true);
    renderList();
  }

  function step(dir) {
    var ids = queue();
    if (state.shuffle) {
      var pool = ids.filter(function (id) { return id !== state.currentId; });
      var pick = pool[Math.floor(Math.random() * pool.length)] || ids[0];
      playSong(pick);
      return;
    }
    var pos = ids.indexOf(state.currentId);
    if (pos < 0) pos = 0;
    playSong(ids[(pos + dir + ids.length) % ids.length]);
  }

  function onEnded() {
    if (state.repeat === "one") {
      if (usingYT()) { try { yt.player.seekTo(0); yt.player.playVideo(); } catch (e) {} }
      return;
    }
    if (state.repeat === "all") { step(1); return; }
    if (usingYT()) { try { yt.player.pauseVideo(); } catch (e) {} }
    state.elapsed = 0;
    setPlayingUI(false);
    paintProgress(0, playTotal(currentSong()));
  }

  /* ─────────── 반복 / 셔플 / 찜 ─────────── */
  function applyRepeat() {
    var labels = { all: "전체", one: "한 곡", off: "없음" };
    el.repeatLabel.textContent = labels[state.repeat];
    el.btnRepeat.setAttribute("data-on", state.repeat !== "off" ? "true" : "false");
    el.btnRepeat.setAttribute("title", "반복: " + labels[state.repeat]);
    store.set("repeat", state.repeat);
  }
  function cycleRepeat() {
    state.repeat = state.repeat === "all" ? "one" : state.repeat === "one" ? "off" : "all";
    applyRepeat();
    toast("반복: " + el.repeatLabel.textContent);
  }
  function applyShuffle() {
    el.btnShuffle.setAttribute("aria-pressed", state.shuffle ? "true" : "false");
    store.set("shuffle", state.shuffle);
  }
  function toggleFav() {
    var id = state.currentId;
    if (favs.has(id)) { favs.delete(id); toast("찜에서 뺐어요"); }
    else { favs.add(id); toast("찜한 곡에 담았어요"); }
    store.set("favs", Array.from(favs));
    el.btnFav.setAttribute("aria-pressed", favs.has(id) ? "true" : "false");
    renderList();
  }

  /* ─────────── 뷰 (동요/자장가 — 같은 카드, 테마만 바뀐다) ─────────── */
  function segLabels(isLull) {
    el.tabAll.innerHTML = "동요" + (isLull ? "" : " <b>" + DONGYO_IDS.length + "</b>");
    el.tabLull.innerHTML = "자장가" + (isLull ? " <b>" + LULL_IDS.length + "</b>" : "");
  }

  function setView(view) {
    state.view = view;
    var isLull = view === "lull";
    el.body.classList.toggle("theme-night", isLull);
    el.main.classList.toggle("has-extra", isLull);
    el.lullExtra.hidden = !isLull;
    state.mode = isLull ? "l" : "all";
    el.tabAll.classList.toggle("is-active", !isLull);
    el.tabLull.classList.toggle("is-active", isLull);
    el.tabAll.setAttribute("aria-selected", String(!isLull));
    el.tabLull.setAttribute("aria-selected", String(isLull));
    segLabels(isLull);
    $$(".tab").forEach(function (t) {
      var n = t.dataset.nav;
      t.classList.toggle("is-active", (n === "home" && !isLull) || (n === "lull" && isLull));
    });
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", isLull ? "#0E1329" : "#FFF9EC");
    if (isLull) renderLullList();
    el.main.scrollTop = 0;
    try { window.scrollTo(0, 0); } catch (e) {}
  }

  function enterLull() {
    var needSwitch = !currentSong() || currentSong().k !== "l";
    var keepPlaying = state.playing;
    if (needSwitch) {
      if (yt.player) { try { yt.player.pauseVideo(); } catch (e) {} }
      setPlayingUI(false);
      state.currentId = LULL_IDS[0];
      state.elapsed = 0;
      renderSong(false);
      if (keepPlaying) ytPlay(currentSong(), true);
    }
    setView("lull");
  }

  /* ─────────── 자장가 목록 ─────────── */
  function renderLullList() {
    if (!el.lullList) return;
    var frag = document.createDocumentFragment();
    LULL_IDS.forEach(function (id) {
      var s = byId[id];
      var li = document.createElement("li");
      var isCur = id === state.currentId;
      li.className = "lull-row" + (isCur && state.playing ? " is-playing" : "");
      li.innerHTML =
        '<div class="lull-thumb">' + s.emoji + "</div>" +
        '<div class="lull-text"><strong>' + s.t + "</strong><span>" + s.who + "</span></div>" +
        '<button class="lull-play" aria-label="' + s.t + ' 재생">' +
        (isCur && state.playing
          ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="7" y="5" width="3.4" height="14" rx="1.3"/><rect x="13.6" y="5" width="3.4" height="14" rx="1.3"/></svg>'
          : '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5.2v13.6L19 12z"/></svg>') +
        "</button>";
      li.addEventListener("click", function () {
        if (isCur) { togglePlay(); return; }
        state.mode = "l";
        playSong(id);
        el.main.scrollTop = 0;
      });
      frag.appendChild(li);
    });
    el.lullList.innerHTML = "";
    el.lullList.appendChild(frag);
  }

  /* ─────────── 취침 타이머 ─────────── */
  var timer = { min: 30, ends: 0, handle: null, running: false };
  function paintTimer() {
    if (!timer.running) {
      el.timerRemain.hidden = true;
      el.btnTimer.textContent = "시작";
      el.btnTimer.classList.remove("is-running");
      el.timerLabel.textContent = "타이머";
      return;
    }
    var left = Math.max(0, Math.round((timer.ends - Date.now()) / 1000));
    el.timerRemain.hidden = false;
    el.timerRemain.textContent = fmt(left);
    el.timerLabel.textContent = fmt(left);
    el.btnTimer.textContent = "취소";
    el.btnTimer.classList.add("is-running");
  }
  function startTimer(min) {
    timer.min = min;
    timer.ends = Date.now() + min * 60000;
    timer.running = true;
    clearInterval(timer.handle);
    timer.handle = setInterval(function () {
      if (timer.ends - Date.now() <= 0) {
        clearInterval(timer.handle);
        timer.running = false;
        if (usingYT()) { try { yt.player.pauseVideo(); } catch (e) {} }
        setPlayingUI(false);
        paintTimer();
        toast("취침 타이머가 끝났어요 · 음악을 멈췄어요");
        return;
      }
      paintTimer();
    }, 1000);
    paintTimer();
  }
  function cancelTimer() {
    timer.running = false;
    clearInterval(timer.handle);
    paintTimer();
  }

  /* ─────────── 목록 ─────────── */
  var listFilter = "d";
  function sheetTitleFor(f) {
    return f === "fav" ? "찜한 곡" : f === "l" ? "자장가 " + LULL_IDS.length + "곡" : "동요 " + DONGYO_IDS.length + "곡";
  }
  function openSheet(filter) {
    listFilter = filter || "d";
    el.sheetList.setAttribute("aria-hidden", "false");
    el.sheetTitle.textContent = sheetTitleFor(listFilter);
    $$(".chip", el.listChips).forEach(function (c) { c.classList.toggle("is-active", c.dataset.filter === listFilter); });
    renderList();
    setTimeout(function () { try { el.searchInput.focus(); } catch (e) {} }, 260);
  }
  function closeSheet() {
    el.sheetList.setAttribute("aria-hidden", "true");
    el.searchInput.value = "";
    try { el.searchInput.blur(); } catch (e) {}
  }
  function renderList() {
    if (!el.songList) return;
    var q = (el.searchInput.value || "").trim().toLowerCase();
    var items = SONGS.filter(function (s) {
      if (listFilter === "d" && s.k !== "d") return false;
      if (listFilter === "l" && s.k !== "l") return false;
      if (listFilter === "fav" && !favs.has(s.id)) return false;
      if (q && s.t.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var frag = document.createDocumentFragment();
    if (!items.length) {
      var empty = document.createElement("li");
      empty.className = "empty";
      empty.innerHTML = (listFilter === "fav" && !q)
        ? "아직 찜한 곡이 없어요.<br>마음에 드는 곡의 ♥를 눌러 담아 보세요."
        : "찾는 곡이 없어요. 다른 낱말로 찾아보세요.";
      frag.appendChild(empty);
    }
    items.forEach(function (s) {
      var li = document.createElement("li");
      li.className = "song-row" + (s.id === state.currentId ? " is-current" : "");
      li.dataset.kind = s.k;
      li.innerHTML =
        '<div class="song-emoji">' + s.emoji + "</div>" +
        '<div class="song-text"><strong>' + s.t + "</strong><span>" + s.who + " · " + (s.k === "l" ? "자장가" : "동요") + "</span></div>" +
        '<div class="row-play"><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5.2v13.6L19 12z"/></svg></div>';
      li.addEventListener("click", function () {
        closeSheet();
        if (s.k === "l") { setView("lull"); state.mode = "l"; playSong(s.id); }
        else { setView("home"); state.mode = "all"; playSong(s.id); }
      });
      frag.appendChild(li);
    });
    el.songList.innerHTML = "";
    el.songList.appendChild(frag);
  }

  /* ─────────── 유튜브 원곡 재생 (플레이어 하나) ─────────── */
  var yt = { player: null, ready: false, loading: false, currentVid: null, wantPlay: false, errored: false };
  function usingYT() { return !!(yt.player && yt.ready); }

  function loadYT(cb) {
    if (window.YT && window.YT.Player) { cb(); return; }
    if (!yt.loading) {
      yt.loading = true;
      window.onYouTubeIframeAPIReady = function () {
        yt.apiReady = true;
        (yt.waiters || []).forEach(function (fn) { try { fn(); } catch (e) {} });
        yt.waiters = [];
      };
      var tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      document.head.appendChild(tag);
    }
    yt.waiters = yt.waiters || [];
    yt.waiters.push(cb);
    if (yt.apiReady) { try { cb(); } catch (e) {} }
  }

  function showFallback(msg) {
    var s = currentSong();
    el.videoFallbackText.textContent = msg ||
      "이 곡은 화면 안에서 재생할 수 없어요. 아래 버튼으로 유튜브에서 열면 바로 들을 수 있어요.";
    el.videoFallback.hidden = false;
    if (s) el.videoFallback.style.backgroundImage = "url(https://i.ytimg.com/vi/" + s.yt + "/hqdefault.jpg)";
  }
  function hideFallback() { el.videoFallback.hidden = true; }

  /* destroy()는 iframe을 지우므로 다시 만들 자리를 남겨 둔다 */
  function ensurePlayerSlot() {
    if (document.getElementById("ytPlayer")) return;
    var d = document.createElement("div");
    d.id = "ytPlayer";
    el.ytStage.insertBefore(d, el.videoFallback);
  }

  function destroyYT() {
    yt.ready = false;
    yt.wantPlay = false;
    yt.currentVid = null;
    if (yt.player) { try { yt.player.destroy(); } catch (e) {} yt.player = null; }
    ensurePlayerSlot();
    hideFallback();
  }

  function mountYT(s, autoplay) {
    yt.wantPlay = !!autoplay;
    yt.currentVid = s.yt;
    yt.errored = false;
    var vid = s.yt, start = s.start || 0;
    loadYT(function () {
      if (yt.currentVid !== vid) return;
      ensurePlayerSlot();
      try {
        yt.player = new window.YT.Player("ytPlayer", {
          videoId: vid,
          width: "100%", height: "100%",
          playerVars: {
            autoplay: 0, rel: 0, playsinline: 1, modestbranding: 1,
            controls: 0, disablekb: 1, iv_load_policy: 3,
            start: start, origin: location.origin
          },
          events: {
            onReady: function (e) {
              yt.ready = true;
              hideFallback();
              if (yt.wantPlay) { try { e.target.playVideo(); } catch (err) {} }
            },
            onStateChange: function (e) {
              if (e.data === 1) { yt.errored = false; hideFallback(); setPlayingUI(true); }
              else if (e.data === 2) setPlayingUI(false);
              else if (e.data === 0) onEnded();
            },
            onError: function (e) {
              yt.ready = false;
              yt.errored = true;
              try { console.warn("yt-error", e && e.data); } catch (err) {}
              onYTBlocked(e && e.data);
            }
          }
        });
      } catch (err) { onYTBlocked(0); }
    });
  }

  /* 같은 플레이어에서 곡만 갈아 끼운다(탭 전환·곡 이동 모두) */
  function ytPlay(s, autoplay) {
    if (!s) return;
    if (yt.player && yt.ready) {
      if (yt.currentVid === s.yt) {
        if (autoplay) { try { yt.player.playVideo(); } catch (e) {} }
        return;
      }
      yt.currentVid = s.yt;
      yt.errored = false;
      hideFallback();
      try {
        if (autoplay) yt.player.loadVideoById({ videoId: s.yt, startSeconds: s.start || 0 });
        else yt.player.cueVideoById({ videoId: s.yt, startSeconds: s.start || 0 });
        return;
      } catch (e) { /* 플레이어가 죽었으면 새로 만든다 */ }
    }
    mountYT(s, autoplay);
  }

  function onYTBlocked(code) {
    yt.ready = false;
    yt.wantPlay = false;
    setPlayingUI(false);
    showFallback(code === 100
      ? "이 영상은 삭제되었어요. 유튜브에서 다른 영상을 찾아 주세요."
      : "이 곡은 화면 안에서 재생할 수 없어요. 아래 버튼으로 유튜브에서 열면 바로 들을 수 있어요.");
    toast("이 곡은 화면에서 재생할 수 없어요 · '유튜브에서 열기'로 들을 수 있어요");
    /* 다음 곡에서 깨끗하게 새로 만들 수 있게 플레이어를 정리한다. */
    var old = yt.player;
    yt.player = null;
    yt.errored = true;
    setTimeout(function () {
      try { if (old && old.destroy) old.destroy(); } catch (e) {}
      yt.currentVid = null;
      ensurePlayerSlot();
    }, 0);
  }

  /* ─────────── 이벤트 ─────────── */
  el.btnPlay.addEventListener("click", togglePlay);
  el.btnPrev.addEventListener("click", function () { step(-1); });
  el.btnNext.addEventListener("click", function () { step(1); });
  el.btnRepeat.addEventListener("click", cycleRepeat);
  el.btnFav.addEventListener("click", toggleFav);
  el.btnShuffle.addEventListener("click", function () {
    state.shuffle = !state.shuffle;
    applyShuffle();
    toast(state.shuffle ? "랜덤 재생을 켰어요" : "랜덤 재생을 껐어요");
    if (state.shuffle) step(1);
  });
  el.btnTimerJump.addEventListener("click", function () {
    enterLull();
    setTimeout(function () {
      try { el.btnTimer.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (e) {}
    }, 240);
  });

  /* 싱크 맞춤 — 곡 하나에 설정 하나(동요·자장가 화면 공통) */
  el.btnSyncFirst.addEventListener("click", markFirstLine);
  el.btnSyncMinus.addEventListener("click", function () { nudgeSync(-1); });
  el.btnSyncPlus.addEventListener("click", function () { nudgeSync(1); });
  el.btnSyncReset.addEventListener("click", resetSync);
  el.btnSyncDone.addEventListener("click", hideSyncRow);
  el.btnSyncClock.addEventListener("click", showSyncRow);

  el.tabAll.addEventListener("click", function () { setView("home"); });
  el.tabLull.addEventListener("click", enterLull);

  el.progress.querySelector(".bar").addEventListener("pointerdown", function (e) {
    if (!usingYT()) return;
    var rect = e.currentTarget.getBoundingClientRect();
    var ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    var sg = currentSong();
    var d = 0;
    try { d = yt.player.getDuration(); } catch (err) {}
    if (sg && sg.len && d && Math.abs(d - sg.len) > 12) d = sg.len; // 광고 길이로는 이동하지 않는다
    if (d) { try { yt.player.seekTo(ratio * d, true); } catch (err) {} }
  });

  el.timerChips.addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b) return;
    timer.min = +b.dataset.min;
    $$("button", el.timerChips).forEach(function (x) { x.classList.toggle("is-active", x === b); });
    if (timer.running) startTimer(timer.min);
  });
  el.btnTimer.addEventListener("click", function () {
    if (timer.running) { cancelTimer(); toast("취침 타이머를 껐어요"); return; }
    if (!state.playing) togglePlay();
    startTimer(timer.min);
    toast(timer.min + "분 뒤에 음악이 멈춰요");
  });

  $$(".tab").forEach(function (t) {
    t.addEventListener("click", function () {
      var n = t.dataset.nav;
      if (n === "home") setView("home");
      else if (n === "lull") enterLull();
      else if (n === "list") openSheet("d");
      else if (n === "fav") openSheet("fav");
    });
  });
  $("#btnOpenList").addEventListener("click", function () { openSheet("d"); });
  $$("[data-close-sheet]").forEach(function (b) { b.addEventListener("click", closeSheet); });
  el.listChips.addEventListener("click", function (e) {
    var c = e.target.closest(".chip");
    if (!c) return;
    listFilter = c.dataset.filter;
    $$(".chip", el.listChips).forEach(function (x) { x.classList.toggle("is-active", x === c); });
    el.sheetTitle.textContent = sheetTitleFor(listFilter);
    renderList();
  });
  el.searchInput.addEventListener("input", renderList);

  document.addEventListener("keydown", function (e) {
    if (e.target.tagName === "INPUT") return;
    if (e.code === "Space") { e.preventDefault(); togglePlay(); }
    else if (e.code === "ArrowRight") step(1);
    else if (e.code === "ArrowLeft") step(-1);
  });

  /* ─────────── 진행 루프 ─────────── */
  function tick() {
    if (usingYT()) {
      try {
        var s = currentSong();
        var t = yt.player.getCurrentTime() || 0;
        var d = yt.player.getDuration() || 0;
        var span = s && s.len ? s.len : d;
        /* 유튜브 프리롤 광고가 나오는 동안에는 getDuration() 이 곡 길이가 아니라 광고 길이를 돌려준다.
           그때 getCurrentTime() 을 그대로 쓰면 광고 30초 사이에 곡 가사가 다 지나가 버린다. */
        var adPlaying = span > 60 && d > 0 && Math.abs(d - span) > 12;
        if (d > 0.5 && !adPlaying) {
          state.elapsed = t;
          paintProgress(t, span || d);
          paintLyric(t, span || d);
        }
      } catch (e) {}
    }
    requestAnimationFrame(tick);
  }

  /* ─────────── 설치 / SW ─────────── */
  var deferredPrompt = null;
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferredPrompt = e;
    el.btnInstall.hidden = false;
  });
  el.btnInstall.addEventListener("click", function () {
    if (!deferredPrompt) { toast("브라우저 메뉴에서 '홈 화면에 추가'를 눌러 주세요"); return; }
    deferredPrompt.prompt();
    deferredPrompt.userChoice.then(function (c) {
      if (c.outcome === "accepted") toast("앱을 설치했어요!");
      deferredPrompt = null;
      el.btnInstall.hidden = true;
    });
  });
  window.addEventListener("appinstalled", function () {
    el.btnInstall.hidden = true;
    toast("아기 동요 50을 설치했어요");
  });
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () {});
    });
  }

  /* ─────────── 시작 ─────────── */
  applyRepeat();
  applyShuffle();
  renderSong();
  renderLullList();
  setView(location.hash === "#lull" ? "lull" : "home");
  paintTimer();
  requestAnimationFrame(tick);

  /* 진단용 */
  window.__dongyo = {
    state: state, songs: SONGS, lyricIndex: lyricIndex, lyricTiming: lyricTiming,
    savedOff: savedOff, syncHidden: syncHidden, markFirstLine: markFirstLine,
    refreshSyncUI: refreshSyncUI, yt: yt, playTotal: playTotal
  };
  el.verChip.textContent = "v16";
})();
