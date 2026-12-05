/* 아기 동요 50 — app */
(function () {
  "use strict";

  var SONGS = window.SONGS || [];
  var byId = {};
  SONGS.forEach(function (s) { byId[s.id] = s; });
  var ALL_IDS = SONGS.map(function (s) { return s.id; });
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
    video: false,
    view: "home",
    playing: false,
    elapsed: 0
  };
  if (!byId[state.currentId]) state.currentId = ALL_IDS[0];

  /* ─────────── 음계 ─────────── */
  var SEMI = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
  function freqOf(name) {
    var m = /^([a-g])(#|b)?(\d)$/.exec(name);
    if (!m) return 0;
    var n = SEMI[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
    var midi = (+m[3] + 1) * 12 + n;
    return 440 * Math.pow(2, (midi - 69) / 12);
  }
  function getMel(song) {
    if (song._mel) return song._mel;
    var beat = 60 / (song.bpm || 108), t = 0, notes = [];
    song.mel.split(/\s+/).forEach(function (tok) {
      if (!tok || tok === "|") return;
      var parts = tok.split(":");
      var dur = (parseFloat(parts[1]) || 1) * beat;
      var p = parts[0];
      if (p !== "r" && p !== "R") notes.push({ t: t, d: dur, f: freqOf(p) });
      t += dur;
    });
    song._mel = { notes: notes, length: Math.max(t, 1) };
    return song._mel;
  }
  function songTotal(song) {
    var mel = getMel(song);
    var perLine = song.k === "l" ? 3.8 : 3.3;
    var want = Math.max(song.ly.length * perLine, mel.length);
    var loops = Math.max(1, Math.round(want / mel.length));
    var total = mel.length * loops;
    if (total < want) total += mel.length;
    song._total = total;
    return total;
  }
  function fmt(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ":" + (s < 10 ? "0" : "") + s;
  }

  /* ─────────── 오르골 엔진 ─────────── */
  var Engine = {
    ctx: null, master: null, delay: null, wet: null,
    playing: false, startCtx: 0, offset: 0, timer: null, srcs: [],
    song: null, mel: null, totalVal: 0, loopsScheduled: 0, scheduledUntil: 0,

    init: function () {
      if (this.ctx) return;
      var C = window.AudioContext || window.webkitAudioContext;
      if (!C) return;
      this.ctx = new C();
      var ctx = this.ctx;
      this.master = ctx.createGain();
      this.master.gain.value = 0.0001;
      var shelf = ctx.createBiquadFilter();
      shelf.type = "highshelf"; shelf.frequency.value = 5200; shelf.gain.value = -4;
      this.delay = ctx.createDelay(1.2);
      this.delay.delayTime.value = 0.27;
      var fb = ctx.createGain(); fb.gain.value = 0.22;
      var damp = ctx.createBiquadFilter(); damp.type = "lowpass"; damp.frequency.value = 2400;
      this.wet = ctx.createGain(); this.wet.gain.value = 0.2;
      this.delay.connect(damp); damp.connect(fb); fb.connect(this.delay);
      this.delay.connect(this.wet); this.wet.connect(this.master);
      this.master.connect(shelf); shelf.connect(ctx.destination);
    },

    bell: function (when, freq, dur) {
      var ctx = this.ctx;
      if (!freq) return;
      var g = ctx.createGain();
      var f = ctx.createBiquadFilter();
      f.type = "lowpass"; f.frequency.value = 3800;
      var o1 = ctx.createOscillator(); o1.type = "sine"; o1.frequency.value = freq;
      var o2 = ctx.createOscillator(); o2.type = "triangle"; o2.frequency.value = freq * 2.002;
      var g2 = ctx.createGain(); g2.gain.value = 0.16;
      var o3 = ctx.createOscillator(); o3.type = "sine"; o3.frequency.value = freq / 2;
      var g3 = ctx.createGain(); g3.gain.value = 0.1;
      var peak = 0.22;
      var rel = Math.max(0.5, Math.min(dur * 1.9, 2.3));
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(peak, when + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0006, when + rel);
      o1.connect(f); o2.connect(g2); g2.connect(f); o3.connect(g3); g3.connect(f);
      f.connect(g); g.connect(this.master); g.connect(this.delay);
      [o1, o2, o3].forEach(function (o) { try { o.start(when); o.stop(when + rel + 0.1); } catch (e) {} });
      this.srcs.push(o1, o2, o3);
      if (this.srcs.length > 300) this.srcs.splice(0, 150);
    },

    pump: function () {
      if (!this.playing) return;
      var ctx = this.ctx, mel = this.mel;
      if (!ctx || !mel) return;
      var elapsed = ctx.currentTime - this.startCtx;
      var horizon = elapsed + 1.1;
      var guard = 0;
      while (this.scheduledUntil < horizon && this.scheduledUntil < this.totalVal && guard++ < 80) {
        var loopStart = this.loopsScheduled * mel.length;
        var loopEnd = Math.min(loopStart + mel.length, this.totalVal);
        for (var i = 0; i < mel.notes.length; i++) {
          var n = mel.notes[i];
          var at = loopStart + n.t;
          if (at >= this.scheduledUntil && at < loopEnd) {
            this.bell(this.startCtx + at, n.f, n.d);
          }
        }
        this.loopsScheduled++;
        this.scheduledUntil = this.loopsScheduled * mel.length;
      }
    },

    play: function (fromSec) {
      var song = byId[state.currentId];
      if (!song) return;
      this.init();
      if (!this.ctx) return;
      if (this.ctx.state === "suspended") this.ctx.resume();
      if (!this.playing) this.stopSources();
      this.song = song;
      this.mel = getMel(song);
      this.totalVal = songTotal(song);
      var start = (fromSec == null ? state.elapsed : fromSec) || 0;
      if (start >= this.totalVal - 0.15) start = 0;
      this.offset = start;
      this.startCtx = this.ctx.currentTime - start;
      this.loopsScheduled = Math.floor(start / this.mel.length);
      this.scheduledUntil = start;
      this.playing = true;
      var target = song.k === "l" ? 0.5 : 0.62;
      var t0 = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(t0);
      this.master.gain.setValueAtTime(Math.max(this.master.gain.value, 0.0001), t0);
      this.master.gain.exponentialRampToValueAtTime(target, t0 + 0.35);
      this.pump();
      clearInterval(this.timer);
      var self = this;
      this.timer = setInterval(function () { self.pump(); }, 240);
      state.playing = true;
    },

    pause: function () {
      if (!this.playing) return;
      state.elapsed = this.elapsedNow();
      this.playing = false;
      state.playing = false;
      clearInterval(this.timer);
      if (this.ctx) {
        var t = this.ctx.currentTime;
        this.master.gain.cancelScheduledValues(t);
        this.master.gain.setValueAtTime(Math.max(this.master.gain.value, 0.0001), t);
        this.master.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      }
      var self = this;
      setTimeout(function () { if (!self.playing) self.stopSources(); }, 200);
    },

    stopSources: function () {
      this.srcs.forEach(function (o) { try { o.stop(); } catch (e) {} });
      this.srcs = [];
    },

    elapsedNow: function () {
      if (!this.playing || !this.ctx) return this.offset;
      return Math.max(0, this.ctx.currentTime - this.startCtx);
    },

    seek: function (sec) {
      var wasPlaying = this.playing;
      if (wasPlaying) this.pause();
      state.elapsed = Math.max(0, Math.min(sec, songTotal(byId[state.currentId]) - 0.2));
      if (wasPlaying) this.play(state.elapsed);
    },

    restart: function () {
      this.stopSources();
      state.elapsed = 0;
      this.play(0);
    }
  };

  /* ─────────── DOM ─────────── */
  var el = {
    body: document.body,
    screenPlayer: $("#screenPlayer"),
    screenLull: $("#screenLull"),
    art: $("#art"),
    artEmoji: $("#artEmoji"),
    videoStage: $("#videoStage"),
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
    danceTip: $("#danceTip"),
    btnPlay: $("#btnPlay"),
    btnPrev: $("#btnPrev"),
    btnNext: $("#btnNext"),
    btnRepeat: $("#btnRepeat"),
    repeatLabel: $("#repeatLabel"),
    btnShuffle: $("#btnShuffle"),
    btnVideo: $("#btnVideo"),
    btnTimerJump: $("#btnTimerJump"),
    ytLinkRow: $("#ytLinkRow"),
    ytLink: $("#ytLink"),
    tabAll: $("#tabAll"),
    tabLull: $("#tabLull"),
    lullList: $("#lullList"),
    timerChips: $("#timerChips"),
    btnTimer: $("#btnTimer"),
    timerRemain: $("#timerRemain"),
    timerBadge: $("#timerBadge"),
    nowbar: $("#nowbar"),
    nowbarArt: $("#nowbarArt"),
    nowbarTitle: $("#nowbarTitle"),
    nowbarMeta: $("#nowbarMeta"),
    nowbarPlay: $("#nowbarPlay"),
    nowbarFill: $("#nowbarFill"),
    sheetList: $("#sheetList"),
    sheetTitle: $("#sheetTitle"),
    songList: $("#songList"),
    searchInput: $("#searchInput"),
    listChips: $("#listChips"),
    btnInstall: $("#btnInstall"),
    toast: $("#toast")
  };

  var toastTimer;
  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove("is-on"); }, 2400);
  }

  /* ─────────── 상태 helpers ─────────── */
  function queue() { return state.mode === "l" ? LULL_IDS : ALL_IDS; }
  function currentSong() { return byId[state.currentId]; }
  function usingVideo() { return state.video && yt.player && yt.ready; }

  /* ─────────── 렌더 ─────────── */
  function renderSong(animate) {
    var s = currentSong();
    if (!s) return;
    el.songTitle.textContent = s.t;
    el.songMeta.textContent = s.who + " · " + (s.k === "l" ? "자장가" : "동요");
    el.artEmoji.textContent = s.emoji;
    el.art.setAttribute("data-tone", s.tone || "butter");
    el.danceTip.textContent = s.tip;
    el.btnFav.setAttribute("aria-pressed", favs.has(s.id) ? "true" : "false");
    var url = "https://www.youtube.com/watch?v=" + s.yt;
    el.ytLink.href = url;
    el.btnYtOpen.href = url;
    renderLyrics(s);
    el.tDur.textContent = fmt(songTotal(s));
    el.tCur.textContent = fmt(state.elapsed);
    paintProgress(state.elapsed, songTotal(s));
    updateNowbar();
    if (state.video) mountVideo(s);
    if (animate) {
      el.art.style.transform = "scale(.965)";
      setTimeout(function () { el.art.style.transform = ""; }, 150);
    }
  }

  var lastLine = -1;
  function renderLyrics(s) {
    var frag = document.createDocumentFragment();
    s.ly.forEach(function (line, i) {
      var p = document.createElement("p");
      var gap = line.trim() === "";
      p.className = "lyric-line" + (gap ? " is-gap" : "");
      p.dataset.i = i;
      p.textContent = gap ? "" : line;
      frag.appendChild(p);
    });
    el.lyrics.innerHTML = "";
    el.lyrics.appendChild(frag);
    el.lyrics.scrollTop = 0;
    lastLine = -1;
    paintLyric(0, songTotal(s));
  }

  function paintLyric(elapsed, total) {
    var s = currentSong();
    if (!s || !el.lyrics.children.length) return;
    var lines = s.ly.length;
    var idx = Math.min(lines - 1, Math.max(0, Math.floor((elapsed / total) * lines)));
    if (idx === lastLine) return;
    var nodes = el.lyrics.children;
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].classList.remove("is-current");
      nodes[i].classList.toggle("is-past", i < idx);
    }
    var cur = nodes[idx];
    if (cur) {
      cur.classList.add("is-current");
      var cRect = cur.getBoundingClientRect();
      var lRect = el.lyrics.getBoundingClientRect();
      var top = el.lyrics.scrollTop + (cRect.top - lRect.top) - el.lyrics.clientHeight / 2 + cRect.height / 2;
      try { el.lyrics.scrollTo({ top: Math.max(0, top), behavior: "smooth" }); } catch (e) {}
    }
    lastLine = idx;
  }

  function paintProgress(elapsed, total) {
    var pct = Math.min(100, Math.max(0, (elapsed / total) * 100));
    el.fill.style.width = pct + "%";
    el.knob.style.left = pct + "%";
    el.tCur.textContent = fmt(elapsed);
    el.tDur.textContent = fmt(total);
    el.nowbarFill.style.width = pct + "%";
  }

  function setPlayingUI(on) {
    state.playing = on;
    el.body.classList.toggle("is-playing", on);
    var ip = $(".i-play", el.btnPlay), ipa = $(".i-pause", el.btnPlay);
    if (ip) { if (on) ip.setAttribute("hidden", ""); else ip.removeAttribute("hidden"); }
    if (ipa) { if (on) ipa.removeAttribute("hidden"); else ipa.setAttribute("hidden", ""); }
    el.btnPlay.setAttribute("aria-label", on ? "일시정지" : "재생");
    el.nowbarPlay.innerHTML = on
      ? '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><rect x="7" y="5" width="3.6" height="14" rx="1.4"/><rect x="13.4" y="5" width="3.6" height="14" rx="1.4"/></svg>'
      : '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M8 5.2v13.6L19 12z"/></svg>';
    renderLullList();
  }

  /* ─────────── 재생 ─────────── */
  function togglePlay() {
    if (state.video && !yt.ready) {
      var ss = currentSong();
      if (ss) window.open("https://www.youtube.com/watch?v=" + ss.yt, "_blank", "noopener");
      return;
    }
    if (state.video && yt.player && yt.ready) {
      var st = -1;
      try { st = yt.player.getPlayerState(); } catch (e) {}
      if (st === 1) { try { yt.player.pauseVideo(); } catch (e) {} }
      else { try { yt.player.playVideo(); } catch (e) {} }
      return;
    }
    if (Engine.playing) {
      Engine.pause();
      setPlayingUI(false);
      paintProgress(state.elapsed, songTotal(currentSong()));
    } else {
      Engine.play(state.elapsed);
      setPlayingUI(true);
    }
  }

  function playSong(id, opts) {
    opts = opts || {};
    var s = byId[id];
    if (!s) return;
    if (id !== state.currentId) {
      Engine.pause();
      setPlayingUI(false);
    }
    state.currentId = id;
    store.set("current", id);
    state.elapsed = 0;
    Engine.stopSources();
    if (state.video) { destroyVideo(); }
    renderSong(true);
    if (opts.autoplay !== false) {
      if (state.video) mountVideo(s);
      else { Engine.play(0); setPlayingUI(true); }
    }
    renderList();
    if (state.mode === "l") updateNowbar();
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
      if (state.video && yt.player && yt.ready) { try { yt.player.seekTo(0); yt.player.playVideo(); } catch (e) {} }
      else Engine.restart();
      return;
    }
    if (state.repeat === "all") { step(1); return; }
    if (state.video && yt.player && yt.ready) { try { yt.player.pauseVideo(); } catch (e) {} }
    else Engine.pause();
    state.elapsed = 0;
    setPlayingUI(false);
    paintProgress(0, songTotal(currentSong()));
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

  /* ─────────── 뷰 ─────────── */
  function setView(view) {
    state.view = view;
    var isLull = view === "lull";
    el.screenPlayer.hidden = isLull;
    el.screenLull.hidden = !isLull;
    el.body.classList.toggle("theme-night", isLull);
    el.tabAll.classList.toggle("is-active", !isLull);
    el.tabLull.classList.toggle("is-active", isLull);
    el.tabAll.setAttribute("aria-selected", String(!isLull));
    el.tabLull.setAttribute("aria-selected", String(isLull));
    state.mode = isLull ? "l" : "all";
    el.nowbar.hidden = true;
    $$(".tab").forEach(function (t) {
      var n = t.dataset.nav;
      t.classList.toggle("is-active", (n === "home" && !isLull) || (n === "lull" && isLull));
    });
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", isLull ? "#0E1329" : "#FFF9EC");
    if (isLull) {
      if (yt.player) { try { yt.player.pauseVideo(); } catch (e) {} }
      renderLullList(); updateNowbar();
    }
    else if (state.video) mountVideo(currentSong());
    try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (e) {}
  }

  function enterLull() {
    if (!currentSong() || currentSong().k !== "l") {
      var keepPlaying = state.playing;
      Engine.pause();
      setPlayingUI(false);
      state.currentId = LULL_IDS[0];
      state.elapsed = 0;
      renderSong(false);
      if (keepPlaying) { Engine.play(0); setPlayingUI(true); }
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
        if (isCur) { togglePlay(); setPlayingUI(state.playing); return; }
        state.mode = "l";
        playSong(id);
      });
      frag.appendChild(li);
    });
    el.lullList.innerHTML = "";
    el.lullList.appendChild(frag);
  }

  function updateNowbar() {
    var s = currentSong();
    if (!s) return;
    el.nowbarArt.textContent = s.emoji;
    el.nowbarTitle.textContent = s.t;
    el.nowbarMeta.textContent = (s.k === "l" ? "자장가" : "동요") + " · " + fmt(state.elapsed) + " / " + fmt(songTotal(s));
  }

  /* ─────────── 취침 타이머 ─────────── */
  var timer = { min: 30, ends: 0, handle: null, running: false };
  function paintTimer() {
    if (!timer.running) {
      el.timerRemain.hidden = true;
      el.timerBadge.hidden = true;
      el.btnTimer.textContent = "타이머 시작";
      el.btnTimer.classList.remove("is-running");
      return;
    }
    var left = Math.max(0, Math.round((timer.ends - Date.now()) / 1000));
    el.timerRemain.hidden = false;
    el.timerBadge.hidden = false;
    el.timerRemain.textContent = fmt(left);
    el.timerBadge.textContent = fmt(left);
    el.btnTimer.textContent = "타이머 취소";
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
        if (state.video && yt.player && yt.ready) { try { yt.player.pauseVideo(); } catch (e) {} }
        else if (Engine.playing) { Engine.pause(); setPlayingUI(false); }
        paintTimer();
        toast("취침 타이머가 끝났어요 · 음악을 멈췄어요");
        renderLullList();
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
  var listFilter = "all";
  function sheetTitleFor(f) {
    return f === "fav" ? "찜한 곡" : f === "l" ? "자장가 " + LULL_IDS.length + "곡" : "전체 동요 " + ALL_IDS.length;
  }
  function openSheet(filter) {
    listFilter = filter || "all";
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

  /* ─────────── 유튜브 ─────────── */
  var yt = { player: null, ready: false, loading: false, currentVid: null };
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
    el.videoFallback.hidden = false;
    el.videoFallbackText.textContent = msg ||
      "이 영상은 화면 안에서 재생할 수 없어요. 아래 버튼으로 유튜브에서 열면 바로 볼 수 있어요.";
    if (s) {
      el.videoFallback.style.backgroundImage =
        "linear-gradient(180deg,rgba(11,16,36,.55),rgba(11,16,36,.9)), url(https://i.ytimg.com/vi/" + s.yt + "/hqdefault.jpg)";
      el.videoFallback.style.backgroundSize = "cover";
      el.videoFallback.style.backgroundPosition = "center";
    }
  }
  function destroyVideo() {
    yt.ready = false;
    if (yt.player) { try { yt.player.destroy(); } catch (e) {} yt.player = null; }
    yt.currentVid = null;
    el.videoFallback.hidden = true;
  }
  function mountVideo(s) {
    if (!s) return;
    el.videoStage.hidden = false;
    el.ytLinkRow.hidden = false;
    el.videoFallback.hidden = true;
    if (yt.currentVid === s.yt && yt.player) return;
    destroyVideo();
    yt.currentVid = s.yt;
    var vid = s.yt;
    loadYT(function () {
      if (state.view !== "home" || !state.video || yt.currentVid !== vid) return;
      try {
        yt.player = new window.YT.Player("ytPlayer", {
          videoId: vid,
          playerVars: { autoplay: 1, rel: 0, playsinline: 1, modestbranding: 1 },
          events: {
            onReady: function (e) {
              yt.ready = true;
              try { e.target.playVideo(); } catch (err) {}
            },
            onStateChange: function (e) {
              if (e.data === 1) setPlayingUI(true);
              else if (e.data === 2) setPlayingUI(false);
              else if (e.data === 0) onEnded();
            },
            onError: function (e) { yt.ready = false; try { console.warn('yt-error', e && e.data); } catch (err) {} showFallback(); }
          }
        });
      } catch (err) { showFallback(); }
    });
  }
  function setVideo(on) {
    state.video = on;
    el.btnVideo.setAttribute("aria-checked", String(on));
    if (on) {
      Engine.pause();
      setPlayingUI(false);
      el.art.style.display = "none";
      mountVideo(currentSong());
    } else {
      destroyVideo();
      el.videoStage.hidden = true;
      el.ytLinkRow.hidden = true;
      el.art.style.display = "";
    }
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
  el.btnVideo.addEventListener("click", function () { setVideo(!state.video); });
  el.btnTimerJump.addEventListener("click", function () {
    enterLull();
    setTimeout(function () { try { el.btnTimer.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (e) {} }, 220);
  });
  el.nowbarPlay.addEventListener("click", function () { togglePlay(); });
  el.tabAll.addEventListener("click", function () { setView("home"); });
  el.tabLull.addEventListener("click", enterLull);

  el.progress.querySelector(".bar").addEventListener("pointerdown", function (e) {
    var rect = e.currentTarget.getBoundingClientRect();
    var ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    if (state.video && yt.player && yt.ready) {
      var d = 0; try { d = yt.player.getDuration(); } catch (err) {}
      if (d) { try { yt.player.seekTo(ratio * d, true); } catch (err) {} }
      return;
    }
    Engine.seek(ratio * songTotal(currentSong()));
    paintProgress(state.elapsed, songTotal(currentSong()));
    updateNowbar();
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
      else if (n === "list") openSheet("all");
      else if (n === "fav") openSheet("fav");
    });
  });
  $("#btnOpenList").addEventListener("click", function () { openSheet("all"); });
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
    if (state.video && yt.player && yt.ready) {
      try {
        var t = yt.player.getCurrentTime() || 0;
        var d = yt.player.getDuration() || 0;
        if (d > 0.5) {
          state.elapsed = t;
          paintProgress(t, d);
          paintLyric(t, d);
          if (state.view === "lull") updateNowbar();
        }
      } catch (e) {}
    } else if (Engine.playing) {
      var e2 = Engine.elapsedNow();
      var total = songTotal(currentSong());
      if (e2 >= total - 0.06) { onEnded(); }
      else {
        state.elapsed = e2;
        paintProgress(e2, total);
        paintLyric(e2, total);
        if (state.view === "lull") updateNowbar();
      }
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
  el.timerBadge.hidden = true;
  requestAnimationFrame(tick);

  /* 진단용 (재생 엔진 상태 확인) */
  window.__dongyo = { engine: Engine, state: state, songs: SONGS };
})();
