/* 아기 동요 50 — app */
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
    source: store.get("source", "yt") === "organ" ? "organ" : "yt",
    video: false,
    view: "home",
    playing: false,
    elapsed: 0
  };
  if (!byId[state.currentId]) state.currentId = ALL_IDS[0];

  /* ─────────── 사용자 싱크 저장 (v15) ───────────
     유튜브 원곡은 곡마다 앞 전주 길이가 달라 가사가 어긋난다.
     노래 첫 소절이 나오는 순간 '🎯 첫 소절'을 누르면 그 지점(초)을 곡별로 저장해
     다음 재생부터 그 초를 가사 시작점으로 쓴다.  → localStorage: dongyo:sync_v1
     값 예: { "nabiya": { off: 8.4, at: 1765000000000 } } */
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

  function playTotal(s) { return (state.source === "yt" && s && s.len) ? s.len : songTotal(s); }

  /* ─────────── 가사 싱크 ───────────
     예전에는 곡 길이를 가사 줄 수로 똑같이 나눠서(elapsed/total*줄수) 앞 전주·뒤 후주와
     줄마다 다른 길이를 무시했기 때문에 가사가 노래보다 먼저/늦게 넘어갔다.
     지금은 ① 노래가 시작되는 지점(off)과 끝나는 지점(len-out)을 두고
              ② 그 사이를 줄 길이(글자 수)에 비례해 나누고
              ③ 빈 줄은 간주로 보고 조금 길게 잡는다.
     곡별로 songs.js 에 off / out / rep(가사가 반복되는 횟수)를 넣으면 그 값이 우선한다. */
  function lyricTiming(s, total, reps) {
    var dur = total || s.len || songTotal(s);
    reps = Math.max(1, reps || s.rep || 1);
    /* 저장한 사용자 싱크는 유튜브 원곡 모드에서만 쓴다(오르골 반주는 멜로디가 0초부터 흐른다). */
    var uOff = state.source === "yt" ? savedOff(s) : null;
    var key = "_lt" + Math.round(dur) + "_" + reps + (uOff == null ? "" : "_u" + uOff);
    if (s[key]) return s[key];
    var start = uOff == null ? (s.off != null ? s.off : (s.k === "l" ? 5 : 1.2)) : uOff;
    var out = s.out != null ? s.out : (s.k === "l" ? 4.5 : 2.2);
    var end;
    if (uOff == null) {
      if (dur < 40) { start = Math.min(start, dur * 0.06); out = Math.min(out, dur * 0.06); }
      end = Math.max(start + 6, dur - out);
    } else {
      /* 사용자가 찍은 시작점은 그대로 살리고, 곡 끝은 넘지 않게만 막는다. */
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
    // 오르골 반주는 멜로디가 처음부터 끝까지 한 번 흐르므로 반복 없이(rep 1) 맞춘다.
    var reps = state.source === "yt" ? null : 1;
    var lt = lyricTiming(s, total, reps);
    var n = s.ly.length;
    if (!n) return -1;
    if (t < lt.start) return -1;
    if (t >= lt.end) return n - 1;
    var r = ((t - lt.start) % lt.pass) / lt.pass;
    for (var i = n - 1; i >= 0; i--) if (r >= lt.cum[i]) return i;
    return 0;
  }

  /* ─────────── 화음 데이터 ─────────── */
  var PITCH = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11 };
  var CHORD_DATA = window.SONG_CHORDS || {};

  function midiFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  /* 코드 이름 → 화음 음(midi). 멜로디(c4~a5)보다 아래에서 울리도록 3옥타브에 둔다. */
  function chordMidi(name, quality) {
    var pc = PITCH[name];
    if (pc == null) pc = 0;
    var base = 48 + pc;
    if (base > 59) base -= 12;
    var third = quality === "min" ? 3 : 4;
    return [base, base + third, base + 7, base + 12];
  }

  function progOf(song) {
    var d = CHORD_DATA[song.id];
    return d && d.prog && d.prog.length ? d.prog : [["C", "maj", 4]];
  }

  /* 곡 한 바퀴에 맞춘 반주(베이스 + 아르페지오) 이벤트 */
  function getAcc(song) {
    if (song._acc) return song._acc;
    var beat = 60 / (song.bpm || 108);
    var lull = song.k === "l";
    var ev = [], tb = 0;
    progOf(song).forEach(function (seg) {
      var tones = chordMidi(seg[0], seg[1]);
      var len = Math.max(1, seg[2] || 4);
      if (lull) {
        // 자장가: 낮게 깔리는 베이스 + 느린 오르골 아르페지오(4분음표)
        ev.push({ t: tb * beat, dur: len * beat * 0.94, midi: tones[0], vel: 0.9, type: "bass" });
        var q = Math.round(len);
        for (var i = 0; i < q; i++) {
          var idx = [0, 2, 3, 2][i % 4];
          ev.push({
            t: (tb + i) * beat, dur: beat * 2.6, midi: tones[idx],
            vel: i === 0 ? 0.85 : 0.58, type: "arp", pan: i % 2 ? 0.16 : -0.16
          });
        }
      } else {
        // 동요: 통통 튀는 베이스 + 8분음표 아르페지오
        ev.push({ t: tb * beat, dur: beat * 0.85, midi: tones[0], vel: 1, type: "bass" });
        if (len >= 4) ev.push({ t: (tb + 2) * beat, dur: beat * 0.7, midi: tones[0], vel: 0.62, type: "bass" });
        var steps = Math.round(len * 2);
        var pat = [0, 2, 1, 3, 2, 1, 2, 1];
        for (i = 0; i < steps; i++) {
          ev.push({
            t: (tb + i * 0.5) * beat, dur: beat * 0.85, midi: tones[pat[i % 8]],
            vel: i % 4 === 0 ? 0.9 : 0.55, type: "arp", pan: i % 2 ? 0.18 : -0.18
          });
        }
      }
      tb += len;
    });
    song._acc = { events: ev, length: tb * beat };
    return song._acc;
  }

  /* ─────────── 오르골 엔진 (멜로디 + 화음 반주) ─────────── */
  var Engine = {
    ctx: null, master: null, shelf: null, dry: null, wet: null, conv: null, delay: null, dWet: null,
    playing: false, startCtx: 0, offset: 0, timer: null, srcs: [],
    song: null, mel: null, acc: null, totalVal: 0, loopsScheduled: 0, scheduledUntil: 0,
    stats: { mel: 0, arp: 0, bass: 0 },

    init: function () {
      if (this.ctx) return;
      var C = window.AudioContext || window.webkitAudioContext;
      if (!C) return;
      this.ctx = new C();
      var ctx = this.ctx;

      this.master = ctx.createGain();
      this.master.gain.value = 0.0001;
      var shelf = ctx.createBiquadFilter();
      shelf.type = "highshelf"; shelf.frequency.value = 6200; shelf.gain.value = -3;
      this.shelf = shelf;
      this.master.connect(shelf);

      this.dry = ctx.createGain(); this.dry.gain.value = 1;
      shelf.connect(this.dry); this.dry.connect(ctx.destination);

      // 부드러운 잔향 — 짧은 노이즈 임펄스로 만든 리버브
      this.conv = ctx.createConvolver();
      this.conv.buffer = this.makeIR(2.5, 2.7);
      this.wet = ctx.createGain(); this.wet.gain.value = 0.32;
      shelf.connect(this.conv); this.conv.connect(this.wet); this.wet.connect(ctx.destination);

      // 은은한 딜레이(오르골 여운)
      this.delay = ctx.createDelay(1.0);
      this.delay.delayTime.value = 0.26;
      var fb = ctx.createGain(); fb.gain.value = 0.16;
      var damp = ctx.createBiquadFilter(); damp.type = "lowpass"; damp.frequency.value = 1900;
      this.dWet = ctx.createGain(); this.dWet.gain.value = 0.1;
      shelf.connect(this.delay);
      this.delay.connect(damp); damp.connect(fb); fb.connect(this.delay);
      this.delay.connect(this.dWet); this.dWet.connect(ctx.destination);
    },

    makeIR: function (seconds, decay) {
      var ctx = this.ctx, rate = ctx.sampleRate;
      var len = Math.max(1, Math.floor(rate * seconds));
      var buf = ctx.createBuffer(2, len, rate);
      for (var ch = 0; ch < 2; ch++) {
        var d = buf.getChannelData(ch), last = 0;
        for (var i = 0; i < len; i++) {
          var t = i / len;
          var white = Math.random() * 2 - 1;
          last = last * 0.72 + white * 0.28;
          d[i] = last * Math.pow(1 - t, decay);
        }
      }
      return buf;
    },

    /* 부드러운 어택/긴 여운을 가진 기본 음색 */
    voice: function (when, freq, dur, o) {
      var ctx = this.ctx;
      if (!ctx || !freq) return;
      o = o || {};
      var g = ctx.createGain();
      var f = ctx.createBiquadFilter();
      f.type = "lowpass"; f.frequency.value = o.lp || 3400; f.Q.value = 0.4;
      var pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      if (pan) pan.pan.value = o.pan || 0;
      var peak = Math.max(0.0006, o.vel || 0.15);
      var atk = o.atk || 0.016;
      var rel = Math.max(0.2, o.rel || Math.min(dur * 2, 2.4));
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(peak, when + atk);
      g.gain.exponentialRampToValueAtTime(0.0006, when + rel);
      f.connect(g);
      if (pan) { g.connect(pan); pan.connect(this.master); }
      else g.connect(this.master);

      var parts = o.parts || [[1, "sine", 1]];
      var oscs = [];
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        var osc = ctx.createOscillator();
        osc.type = p[1];
        osc.frequency.value = freq * p[0];
        var pg = ctx.createGain(); pg.gain.value = p[2];
        osc.connect(pg); pg.connect(f);
        oscs.push(osc);
      }
      var stopAt = when + rel + 0.15;
      oscs.forEach(function (osc) { try { osc.start(when); osc.stop(stopAt); } catch (e) {} });
      this.srcs.push.apply(this.srcs, oscs);
      if (this.srcs.length > 600) this.srcs.splice(0, 300);
    },

    /* 멜로디: 부드러운 벨/일렉트릭 피아노 */
    bell: function (when, freq, dur) {
      this.stats.mel++;
      this.voice(when, freq, dur, {
        vel: 0.2, atk: 0.02, lp: 4600,
        rel: Math.max(0.8, Math.min(dur * 2.6, 3.4)),
        parts: [[1, "sine", 1], [2.002, "triangle", 0.13], [3.01, "sine", 0.04], [0.5, "sine", 0.06]]
      });
    },

    /* 반주 아르페지오: 맑고 둥근 톤 */
    arp: function (when, freq, dur, vel, pan) {
      this.stats.arp++;
      this.voice(when, freq, dur, {
        vel: 0.062 * (vel || 1), atk: 0.012, lp: 2400, pan: pan || 0,
        rel: Math.min(Math.max(dur, 0.3), 2.4),
        parts: [[1, "triangle", 1], [2, "sine", 0.22]]
      });
    },

    /* 저음 베이스: 따뜻한 받침 */
    bass: function (when, freq, dur, vel) {
      this.stats.bass++;
      this.voice(when, freq, dur, {
        vel: 0.08 * (vel || 1), atk: 0.03, lp: 420,
        rel: Math.min(Math.max(dur * 1.1, 0.45), 3.2),
        parts: [[1, "sine", 1], [2, "triangle", 0.18]]
      });
    },

    pump: function () {
      if (!this.playing) return;
      var ctx = this.ctx, mel = this.mel, acc = this.acc;
      if (!ctx || !mel) return;
      var elapsed = ctx.currentTime - this.startCtx;
      var horizon = elapsed + 1.2;
      var guard = 0;
      while (this.scheduledUntil < horizon && this.scheduledUntil < this.totalVal && guard++ < 60) {
        var loopStart = this.loopsScheduled * mel.length;
        var loopEnd = Math.min(loopStart + mel.length, this.totalVal);
        var i;
        for (i = 0; i < mel.notes.length; i++) {
          var n = mel.notes[i];
          var at = loopStart + n.t;
          if (at >= this.scheduledUntil && at < loopEnd) this.bell(this.startCtx + at, n.f, n.d);
        }
        if (acc) {
          for (i = 0; i < acc.events.length; i++) {
            var a = acc.events[i];
            var at2 = loopStart + a.t;
            if (at2 >= this.scheduledUntil && at2 < loopEnd) {
              var when = this.startCtx + at2;
              if (a.type === "bass") this.bass(when, midiFreq(a.midi), a.dur, a.vel);
              else this.arp(when, midiFreq(a.midi), a.dur, a.vel, a.pan);
            }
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
      this.acc = getAcc(song);
      this.stats = { mel: 0, arp: 0, bass: 0 };
      this.totalVal = songTotal(song);
      var start = (fromSec == null ? state.elapsed : fromSec) || 0;
      if (start >= this.totalVal - 0.15) start = 0;
      this.offset = start;
      this.startCtx = this.ctx.currentTime - start;
      this.loopsScheduled = Math.floor(start / this.mel.length);
      this.scheduledUntil = start;
      this.playing = true;
      var target = song.k === "l" ? 0.76 : 0.82;
      var t0 = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(t0);
      this.master.gain.setValueAtTime(Math.max(this.master.gain.value, 0.0001), t0);
      this.master.gain.exponentialRampToValueAtTime(target, t0 + 0.35);
      this.pump();
      clearInterval(this.timer);
      var self = this;
      this.timer = setInterval(function () { self.pump(); }, 200);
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
        this.master.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      }
      var self = this;
      setTimeout(function () { if (!self.playing) self.stopSources(); }, 260);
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
    videoFrame: $("#videoFrame"),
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
    btnBigVideo: $("#btnBigVideo"),
    btnOrgan: $("#btnOrgan"),
    lnVideo: $("#lnVideo"),
    btnTimerJump: $("#btnTimerJump"),
    ytLinkRow: $("#ytLinkRow"),
    ytLink: $("#ytLink"),
    tabAll: $("#tabAll"),
    tabLull: $("#tabLull"),
    lullList: $("#lullList"),
    lullNow: $("#lullNow"),
    lnEmoji: $("#lnEmoji"),
    lnTitle: $("#lnTitle"),
    lnMeta: $("#lnMeta"),
    lnLyrics: $("#lnLyrics"),
    lnFill: $("#lnFill"),
    lnCur: $("#lnCur"),
    lnDur: $("#lnDur"),
    lnPlay: $("#lnPlay"),
    lnPrev: $("#lnPrev"),
    lnNext: $("#lnNext"),
    lnFav: $("#lnFav"),
    lnExpand: $("#lnExpand"),
    lnOrgan: $("#lnOrgan"),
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
    verChip: $("#verChip"),
    syncState: $("#syncState"),
    btnSyncFirst: $("#btnSyncFirst"),
    btnSyncMinus: $("#btnSyncMinus"),
    btnSyncPlus: $("#btnSyncPlus"),
    btnSyncReset: $("#btnSyncReset"),
    lnSyncState: $("#lnSyncState"),
    lnSyncFirst: $("#lnSyncFirst"),
    lnSyncMinus: $("#lnSyncMinus"),
    lnSyncPlus: $("#lnSyncPlus"),
    lnSyncReset: $("#lnSyncReset"),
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
  function queue() { return state.mode === "l" ? LULL_IDS : DONGYO_IDS; }
  function currentSong() { return byId[state.currentId]; }

  /* ─────────── 싱크 맞춤 UI ─────────── */
  function refreshSyncUI() {
    var s = currentSong();
    if (!s) return;
    var u = savedOff(s);
    var isYT = state.source === "yt";
    var label = !isYT ? "원곡에서 맞춤" : (u == null ? "기본 싱크" : "맞춤 " + u.toFixed(1) + "초");
    var rows = [
      { first: el.btnSyncFirst, minus: el.btnSyncMinus, plus: el.btnSyncPlus, reset: el.btnSyncReset, state: el.syncState },
      { first: el.lnSyncFirst, minus: el.lnSyncMinus, plus: el.lnSyncPlus, reset: el.lnSyncReset, state: el.lnSyncState }
    ];
    rows.forEach(function (r) {
      if (!r.first) return;
      [r.first, r.minus, r.plus].forEach(function (b) {
        if (!b) return;
        b.classList.toggle("is-off", !isYT);
        b.setAttribute("aria-disabled", String(!isYT));
        b.setAttribute("title", isYT
          ? "노래 첫 소절이 나오는 순간 누르면 그 지점으로 맞춰져요"
          : "유튜브 원곡으로 들을 때 맞출 수 있어요");
      });
      if (r.reset) {
        var canReset = isYT && u != null;
        r.reset.classList.toggle("is-off", !canReset);
        r.reset.setAttribute("aria-disabled", String(!canReset));
      }
      if (r.state) {
        r.state.textContent = label;
        r.state.classList.toggle("is-set", u != null && isYT);
        r.state.hidden = !(u != null && isYT);  // 맞춰 둔 값이 있을 때만 표시
      }
    });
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
    viewPlayer.last = -1;
    viewLull.last = -1;
    paintLyric(typeof t === "number" ? t : (state.elapsed || 0), playTotal(s));
  }

  function markFirstLine() {
    var s = currentSong();
    if (!s) return;
    if (state.source !== "yt") { toast("유튜브 원곡으로 들을 때 맞출 수 있어요"); return; }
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
    if (state.source !== "yt") { toast("유튜브 원곡으로 들을 때 맞출 수 있어요"); return; }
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
  function renderSong(animate) {
    var s = currentSong();
    if (!s) return;
    el.songTitle.textContent = s.t;
    el.songMeta.textContent = s.who + " · " + (s.k === "l" ? "자장가" : "동요");
    el.artEmoji.textContent = s.emoji;
    var poster = "url(https://i.ytimg.com/vi/" + s.yt + "/mqdefault.jpg)";
    if (el.videoFrame) el.videoFrame.style.backgroundImage = poster;
    if (el.lnVideo) el.lnVideo.style.backgroundImage = poster;
    el.art.setAttribute("data-tone", s.tone || "butter");
    el.danceTip.textContent = s.tip;
    el.btnFav.setAttribute("aria-pressed", favs.has(s.id) ? "true" : "false");
    var url = "https://www.youtube.com/watch?v=" + s.yt;
    el.ytLink.href = url;
    el.btnYtOpen.href = url;
    viewPlayer.root = el.lyrics; viewPlayer.last = -1;
    viewLull.root = el.lnLyrics; viewLull.last = -1;
    buildLyrics(el.lyrics, s);
    buildLyrics(el.lnLyrics, s);
    renderLullNow();
    paintLyric(0, (state.source === "yt" && s.len) ? s.len : songTotal(s));
    el.tDur.textContent = fmt((state.source === "yt" && s.len) ? s.len : songTotal(s));
    el.tCur.textContent = fmt(state.elapsed);
    paintProgress(state.elapsed, (state.source === "yt" && s.len) ? s.len : songTotal(s));
    updateNowbar();
    applySource();
    if (state.source === "yt" && state.playing) ytMount(s, true);
    if (animate) {
      el.art.style.transform = "scale(.965)";
      setTimeout(function () { el.art.style.transform = ""; }, 150);
    }
  }

  var viewPlayer = { root: null, last: -1 };
  var viewLull = { root: null, last: -1 };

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

  function paintView(view, elapsed, total) {
    var s = currentSong();
    var root = view.root;
    if (!s || !root || !root.children.length) return;
    var idx = lyricIndex(s, elapsed, total);
    if (idx === view.last) return;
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
    view.last = idx;
  }

  function paintLyric(elapsed, total) {
    if (state.view === "lull") paintView(viewLull, elapsed, total);
    else paintView(viewPlayer, elapsed, total);
  }

  function paintProgress(elapsed, total) {
    var pct = Math.min(100, Math.max(0, (elapsed / total) * 100));
    el.fill.style.width = pct + "%";
    el.knob.style.left = pct + "%";
    el.tCur.textContent = fmt(elapsed);
    el.tDur.textContent = fmt(total);
    el.nowbarFill.style.width = pct + "%";
    if (el.lnFill) el.lnFill.style.width = pct + "%";
    if (el.lnCur) el.lnCur.textContent = fmt(elapsed);
    if (el.lnDur) el.lnDur.textContent = fmt(total);
  }

  function setPlayingUI(on) {
    state.playing = on;
    el.body.classList.toggle("is-playing", on);
    var ip = $(".i-play", el.btnPlay), ipa = $(".i-pause", el.btnPlay);
    if (ip) { if (on) ip.setAttribute("hidden", ""); else ip.removeAttribute("hidden"); }
    if (ipa) { if (on) ipa.removeAttribute("hidden"); else ipa.setAttribute("hidden", ""); }
    el.btnPlay.setAttribute("aria-label", on ? "일시정지" : "재생");
    var iconPause = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><rect x="7" y="5" width="3.6" height="14" rx="1.4"/><rect x="13.4" y="5" width="3.6" height="14" rx="1.4"/></svg>';
    var iconPlay = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M8 5.2v13.6L19 12z"/></svg>';
    el.nowbarPlay.innerHTML = on ? iconPause : iconPlay;
    if (el.lnPlay) {
      el.lnPlay.innerHTML = on
        ? '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><rect x="7" y="5" width="3.6" height="14" rx="1.4"/><rect x="13.4" y="5" width="3.6" height="14" rx="1.4"/></svg>'
        : '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><path d="M8 5.2v13.6L19 12z"/></svg>';
      el.lnPlay.setAttribute("aria-label", on ? "일시정지" : "재생");
    }
    if (el.lullNow) el.lullNow.classList.toggle("is-on", on);
    renderLullList();
  }

  /* ─────────── 재생 ─────────── */
  function togglePlay() {
    if (state.source === "yt") {
      if (!yt.player || !yt.ready) { ytMount(currentSong(), true); return; }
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
    Engine.pause();
    Engine.stopSources();
    setPlayingUI(false);
    state.currentId = id;
    store.set("current", id);
    state.elapsed = 0;
    renderSong(true);
    if (opts.autoplay !== false) {
      if (state.source === "yt") ytMount(s, true);
      else { Engine.play(0); setPlayingUI(true); }
    }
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
      else Engine.restart();
      return;
    }
    if (state.repeat === "all") { step(1); return; }
    if (usingYT()) { try { yt.player.pauseVideo(); } catch (e) {} }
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
    var prevView = state.view;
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
    var wasPlaying = state.playing;
    var t = state.elapsed;
    if (yt.player) { try { t = yt.player.getCurrentTime() || t; } catch (e) {} }
    state.elapsed = t;
    if (isLull) {
      renderLullList(); renderLullNow(); updateNowbar();
      var tot = (state.source === "yt" && currentSong() && currentSong().len) ? currentSong().len : songTotal(currentSong());
      paintProgress(t, tot);
      paintLyric(t, tot);
    }
    if (state.source === "yt" && prevView !== view && (wasPlaying || yt.player)) {
      destroyYT();
      yt.resume = t;
      ytMount(currentSong(), wasPlaying);
    }
    try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (e) {}
  }

  function enterLull() {
    var needSwitch = !currentSong() || currentSong().k !== "l";
    var keepPlaying = state.playing;
    if (needSwitch) {
      Engine.pause();
      setPlayingUI(false);
      if (yt.player) { try { yt.player.pauseVideo(); } catch (e) {} }
      state.currentId = LULL_IDS[0];
      state.elapsed = 0;
      renderSong(false);
    }
    setView("lull");
    if (needSwitch && keepPlaying) {
      if (state.source === "yt") ytMount(currentSong(), true);
      else { Engine.play(0); setPlayingUI(true); }
    }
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
        if (isCur) { toggleLullPlay(); return; }
        state.mode = "l";
        playSong(id);
        revealLullNow();
      });
      frag.appendChild(li);
    });
    el.lullList.innerHTML = "";
    el.lullList.appendChild(frag);
  }

  /* ─────────── 자장가 가사 패널 ─────────── */
  function renderLullNow() {
    var s = currentSong();
    if (!s || !el.lullNow) return;
    el.lnEmoji.textContent = s.emoji;
    el.lnTitle.textContent = s.t;
    el.lnMeta.textContent = s.who;
    el.lnFav.setAttribute("aria-pressed", favs.has(s.id) ? "true" : "false");
    el.lnDur.textContent = fmt(playTotal(s));
    el.lnCur.textContent = fmt(state.elapsed);
  }

  function revealLullNow() {
    if (!el.lullNow) return;
    try { el.lullNow.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (e) {}
  }

  function toggleLullPlay() {
    togglePlay();
  }

  function updateNowbar() {
    var s = currentSong();
    if (!s) return;
    el.nowbarArt.textContent = s.emoji;
    el.nowbarTitle.textContent = s.t;
    el.nowbarMeta.textContent = (s.k === "l" ? "자장가" : "동요") + " · " + fmt(state.elapsed) + " / " + fmt(playTotal(s));
  }

  /* ─────────── 취침 타이머 ─────────── */
  var timer = { min: 30, ends: 0, handle: null, running: false };
  function paintTimer() {
    if (!timer.running) {
      el.timerRemain.hidden = true;
      el.timerBadge.hidden = true;
      el.btnTimer.textContent = "시작";
      el.btnTimer.classList.remove("is-running");
      return;
    }
    var left = Math.max(0, Math.round((timer.ends - Date.now()) / 1000));
    el.timerRemain.hidden = false;
    el.timerBadge.hidden = false;
    el.timerRemain.textContent = fmt(left);
    el.timerBadge.textContent = fmt(left);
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
        if (usingYT()) { try { yt.player.pauseVideo(); } catch (e) {} setPlayingUI(false); }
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

  /* ─────────── 유튜브 원곡 재생 ─────────── */
  var yt = {
    player: null, ready: false, loading: false, currentVid: null,
    where: null, wantPlay: false, errored: false, resume: 0
  };

  function ytTarget() { return state.view === "lull" ? "lull" : "player"; }
  function ytElId(where) { return where === "lull" ? "ytMiniLull" : "ytPlayer"; }
  function usingYT() { return state.source === "yt" && yt.player && yt.ready; }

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
      "이 곡은 화면 안에서 재생할 수 없어요. 아래 버튼으로 유튜브에서 열면 바로 들을 수 있어요.";
    if (s) {
      el.videoFallback.style.backgroundImage =
        "linear-gradient(180deg,rgba(11,16,36,.55),rgba(11,16,36,.9)), url(https://i.ytimg.com/vi/" + s.yt + "/hqdefault.jpg)";
      el.videoFallback.style.backgroundSize = "cover";
      el.videoFallback.style.backgroundPosition = "center";
    }
  }
  function hideFallback() { el.videoFallback.hidden = true; }

  function destroyYT() {
    yt.ready = false;
    yt.wantPlay = false;
    if (yt.player) { try { yt.player.destroy(); } catch (e) {} yt.player = null; }
    yt.currentVid = null;
    yt.where = null;
    hideFallback();
  }

  function ytMount(s, autoplay) {
    if (!s || state.source !== "yt") return;
    var where = ytTarget();
    if (yt.player && yt.currentVid === s.yt && yt.where === where) {
      if (autoplay) {
        yt.wantPlay = true;
        if (yt.ready) { try { yt.player.playVideo(); } catch (e) {} }
      }
      return;
    }
    var resume = yt.resume || 0;
    if (yt.player && yt.currentVid === s.yt) {
      try { resume = yt.player.getCurrentTime() || resume; } catch (e) {}
    }
    destroyYT();
    yt.resume = 0;
    yt.currentVid = s.yt;
    yt.where = where;
    yt.wantPlay = !!autoplay;
    yt.errored = false;
    var vid = s.yt, start = s.start || 0;
    loadYT(function () {
      if (yt.currentVid !== vid || state.source !== "yt") return;
      try {
        yt.player = new window.YT.Player(ytElId(where), {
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
              try { if (resume > 0.6) e.target.seekTo(resume, true); } catch (err) {}
              if (yt.wantPlay) { try { e.target.playVideo(); } catch (err) {} }
            },
            onStateChange: function (e) {
              if (e.data === 1) { yt.errored = false; setPlayingUI(true); }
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

  /* 유튜브가 막힌 영상이면 소리가 나지 않으니 오르골 반주로 자동 전환한다. */
  function onYTBlocked(code) {
    showFallback(code === 100
      ? "이 영상은 삭제되었어요. 유튜브에서 다른 영상을 찾아 주세요."
      : "이 곡은 화면 안에서 재생할 수 없어요.");
    var wantSound = state.playing || yt.wantPlay;
    yt.wantPlay = false;
    if (wantSound) {
      setSource("organ", { silent: true, play: true, persist: false });
      toast("유튜브 재생이 막혀 있어서 오르골 반주로 들려드려요");
    }
  }

  function applySource() {
    var isYT = state.source === "yt";
    el.body.classList.toggle("src-organ", !isYT);
    el.art.style.display = isYT ? "none" : "";
    el.videoStage.hidden = !isYT;
    el.videoStage.classList.toggle("is-mini", !state.video);
    el.ytLinkRow.hidden = !isYT;
    if (el.lnVideo) el.lnVideo.hidden = !isYT;
    if (el.lnEmoji) el.lnEmoji.hidden = isYT;
    el.btnBigVideo.setAttribute("aria-pressed", String(state.video && isYT));
    el.btnBigVideo.classList.toggle("is-off", !isYT);
    el.btnOrgan.setAttribute("aria-pressed", String(!isYT));
    if (el.lnOrgan) el.lnOrgan.textContent = isYT ? "오르골 반주로 듣기" : "유튜브 원곡으로 듣기";
    el.body.classList.toggle("big-video", isYT && state.video);
    if (!isYT) hideFallback();
    refreshSyncUI();
  }

  /* 재생 소스 바꾸기: 유튜브 원곡 ↔ 오르골 반주 */
  function setSource(src, opts) {
    opts = opts || {};
    if (src !== "yt" && src !== "organ") src = "yt";
    if (src === state.source) { applySource(); return; }
    var wasPlaying = state.playing;
    if (src === "organ") {
      if (yt.player) { try { state.elapsed = yt.player.getCurrentTime() || state.elapsed; } catch (e) {} }
      destroyYT();
      state.source = "organ";
      applySource();
      if (wasPlaying || opts.play) {
        state.elapsed = 0;
        Engine.play(0);
        setPlayingUI(true);
      }
    } else {
      Engine.pause();
      Engine.stopSources();
      state.source = "yt";
      applySource();
      if (wasPlaying || opts.play) ytMount(currentSong(), true);
    }
    if (opts.persist !== false) store.set("source", state.source);
    if (!opts.silent) toast(src === "organ" ? "오르골 반주로 들어요" : "유튜브 원곡으로 들어요");
  }

  /* 영상 크게/작게 — 같은 플레이어를 키우기만 한다(재생 끊김 없음) */
  function setBigVideo(on) {
    if (state.source !== "yt") { toast("유튜브 원곡 모드에서 볼 수 있어요"); return; }
    state.video = !!on;
    applySource();
    if (!state.video) { try { el.screenPlayer.scrollTo({ top: 0, behavior: "smooth" }); } catch (e) {} }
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
  el.btnBigVideo.addEventListener("click", function () { setBigVideo(!state.video); });
  el.btnOrgan.addEventListener("click", function () { setSource(state.source === "organ" ? "yt" : "organ"); });
  el.btnTimerJump.addEventListener("click", function () {
    enterLull();
    setTimeout(function () { try { el.btnTimer.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (e) {} }, 220);
  });
  el.nowbarPlay.addEventListener("click", function () { togglePlay(); });
  el.lnPlay.addEventListener("click", toggleLullPlay);
  el.lnOrgan.addEventListener("click", function () { setSource(state.source === "organ" ? "yt" : "organ"); });
  el.lnPrev.addEventListener("click", function () { step(-1); revealLullNow(); });
  el.lnNext.addEventListener("click", function () { step(1); revealLullNow(); });
  el.lnFav.addEventListener("click", function () { toggleFav(); renderLullNow(); });
  el.lnExpand.addEventListener("click", function () {
    var on = el.lullNow.classList.toggle("is-expanded");
    el.screenLull.classList.toggle("lyrics-focus", on);
    el.lnExpand.textContent = on ? "가사 접기" : "가사 크게";
    el.lnExpand.setAttribute("aria-expanded", String(on));
  });

  /* 싱크 맞춤 버튼 — 동요 화면과 자장가 화면 모두 같은 곡 설정을 쓴다 */
  [el.btnSyncFirst, el.lnSyncFirst].forEach(function (b) { if (b) b.addEventListener("click", markFirstLine); });
  [el.btnSyncMinus, el.lnSyncMinus].forEach(function (b) { if (b) b.addEventListener("click", function () { nudgeSync(-1); }); });
  [el.btnSyncPlus, el.lnSyncPlus].forEach(function (b) { if (b) b.addEventListener("click", function () { nudgeSync(1); }); });
  [el.btnSyncReset, el.lnSyncReset].forEach(function (b) { if (b) b.addEventListener("click", resetSync); });
  el.tabAll.addEventListener("click", function () { setView("home"); });
  el.tabLull.addEventListener("click", enterLull);

  el.progress.querySelector(".bar").addEventListener("pointerdown", function (e) {
    var rect = e.currentTarget.getBoundingClientRect();
    var ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    if (usingYT()) {
      var sg = currentSong();
      var d = 0; try { d = yt.player.getDuration(); } catch (err) {}
      if (sg && sg.len && d && Math.abs(d - sg.len) > 12) d = sg.len; // 광고 길이로는 이동하지 않는다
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
  applySource();
  renderSong();
  renderLullList();
  setView(location.hash === "#lull" ? "lull" : "home");
  paintTimer();
  el.timerBadge.hidden = true;
  requestAnimationFrame(tick);

  /* 진단용 (재생 엔진 상태 확인) */
  window.__dongyo = { engine: Engine, state: state, songs: SONGS, getAcc: getAcc, progOf: progOf, chordMidi: chordMidi, midiFreq: midiFreq, lyricIndex: lyricIndex, lyricTiming: lyricTiming, savedOff: savedOff, syncStore: userSync, markFirstLine: markFirstLine, refreshSyncUI: refreshSyncUI };
  el.verChip.textContent = "v15";
})();
