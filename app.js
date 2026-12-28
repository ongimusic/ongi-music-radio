/* ═══════════════════════════════════════════
   온기 플레이어 — 노래 보관함과 라디오 · app.js
   단일 <audio> 엘리먼트로 노래와 라디오를 함께 재생.
   라디오는 hls.js(로컬 번들)로, 외부 스트림을 AudioContext에 절대 연결하지 않음.
   ═══════════════════════════════════════════ */
(function () {
  'use strict';

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const LS_PREFIX = 'onggi.v1.';
  const store = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem(LS_PREFIX + key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch (e) { return fallback; }
    },
    set(key, val) {
      try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(val)); } catch (e) {}
    }
  };

  // ── 버전 · 업데이트 내역 ──
  // 버전은 기능이 바뀔 때만 올린다. 새 버전을 낼 때는 아래 CHANGELOG 맨 앞에 { version, date, items } 항목 하나만 추가한다.
  // 앱 현재 버전(APP_VERSION)·푸터의 버전 표시·업데이트 안내 팝업이 모두 이 배열 하나를 본다.
  // 노래 추가·교체는 버전을 올리지 않고 아래 NEW_SONGS(새 노래 소식)에만 적는다.
  const CHANGELOG = [
    { version: 2, date: '2026-12-29', items: ['관리자(온기 운영자)가 곡을 모두의 목록에서 삭제하고 ‘숨긴 곡’에서 되살리기 — 삭제 전에 확인 창을 한 번 거쳐요', '가사가 없는 곡은 가사 화면과 자막에 안내 문구가 나와요'] },
    { version: 1, date: '2026-12-22', items: ['첫 버전 공개'] }
  ];
  // ── 새 노래 소식 (버전 번호 없음) ──
  // 노래가 추가되면 아래 맨 앞에 { date, items } 항목만 추가한다. 처음 보는 소식이 있으면 가벼운 안내 팝업으로 알려 준다.
  const NEW_SONGS = [
    { date: '2026-12-28', items: ['「어른이 된다는 건」(강산)', '「일단 뛰어」(이든)', '「천천히 떠올라」(하루)'] },
    { date: '2026-12-25', items: ['「올 한 해, 고생했어」(강산) 두 가지 버전'] }
  ];
  const APP_VERSION = CHANGELOG.reduce((m, e) => Math.max(m, e.version), 0);
  const VERSION_SEEN_KEY = 'versionSeen'; // 사용자가 마지막으로 확인한 버전(숫자)
  const SONGS_SEEN_KEY = 'songsSeen';     // 사용자가 마지막으로 확인한 새 노래 소식 날짜('YYYY-MM-DD')

  const audio = $('#audio');

  const state = {
    songs: [], radios: [], characters: {},
    favs: new Set(), hidden: new Set(), serverHidden: new Set(), radioFavs: new Set(),
    versionSel: {},
    filter: 'all',
    artist: 'all',       // 가수 필터: 'all' 또는 characters.json의 캐릭터 id
    query: '',           // 검색어 (제목·가수·장르·분위기)
    repeat: 'off',       // 'off' 반복 없음 | 'all' 전체 반복 | 'one' 한 곡 반복
    shuffle: false,      // 순서대로(false) / 무작위(true)
    radioFavOnly: false,
    tab: 'library',
    // 재생 상태
    mode: null,          // 'song' | 'radio' | null
    songId: null,
    versionId: null,
    queue: [],
    radioId: null,
    playing: false,
    radioLoading: false,
    radioError: false,
    playerOpen: false,
    // 볼륨 · 음소거 (volume 은 음소거 중에도 기억해 둘 마지막 볼륨 0~1)
    volume: 0.8,
    muted: false
  };

  // 라디오 재생 엔진 상태
  let hls = null;
  let radioSession = 0;
  let radioAttempt = 0;
  let radioRetried = false;

  // ═════════ 유틸 ═════════
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (sec) => {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const s = Math.floor(sec);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };
  const setUse = (sel, href) => { const u = $(sel); if (u) u.setAttribute('href', href); };
  const hexToRgba = (hex, a) => {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };

  const songById = (id) => state.songs.find((s) => s.id === id) || null;
  const radioById = (id) => state.radios.find((r) => r.id === id) || null;

  // 초안처럼 hidden 처리된 버전은 노출·선택 대상에서 뺀다(데이터에는 남겨 둔다).
  const shownVersions = (song) => (song && song.versions ? song.versions.filter((v) => !v.hidden) : []);

  function selectedVersion(song) {
    if (!song) return null;
    const vs = shownVersions(song);
    const vid = state.versionSel[song.id];
    return vs.find((v) => v.id === vid) || vs.find((v) => v.default) || vs[0] || null;
  }
  function versionOf(song, vid) {
    return shownVersions(song).find((v) => v.id === vid) || selectedVersion(song);
  }
  const currentSong = () => (state.mode === 'song' && state.songId ? songById(state.songId) : null);
  const currentVersion = () => { const s = currentSong(); return s ? selectedVersion(s) : null; };

  // 보컬 캐릭터 — tracks.json 버전의 `vocal` 은 characters.json 의 캐릭터 id(eiden · haru …).
  // 값이 배열이면 듀엣(두 사람 사진을 나란히). 예전 데이터처럼 이름('이든')이 오거나
  // characters.json 을 못 불러와도 이름만이라도 보이게 안전하게 처리한다.
  const VOCAL_FALLBACK_NAME = { eiden: '이든', haru: '하루', gangsan: '강산', hanseoa: '한서아', seoseonghun: '서성훈', chaeunju: '차은주', group: '단체곡' };
  function vocalTokens(v) {
    if (!v) return [];
    const raw = v.vocal;
    const arr = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(/[&,·\/]+/) : []);
    return arr.map((x) => (x == null ? '' : String(x).trim())).filter(Boolean);
  }
  function findCharacter(token) {
    const chars = state.characters || {};
    if (Object.prototype.hasOwnProperty.call(chars, token)) return chars[token];
    return Object.keys(chars).map((k) => chars[k]).find((c) => c && c.name === token) || null;
  }
  function vocalMembers(v) {
    const sel = v && v.vocalVariant;
    return vocalTokens(v).map((tok) => {
      const c = findCharacter(tok);
      if (!c) return { id: tok, name: VOCAL_FALLBACK_NAME[tok] || tok, photo: '', pos: '', lyricsBg: '', lyricsPos: '' };
      const vr = (sel && c.variants && c.variants[sel]) || null;
      return {
        id: c.id || tok,
        name: c.name || VOCAL_FALLBACK_NAME[tok] || tok,
        photo: (vr && vr.photo) || c.photo || '',
        pos: (vr && vr.pos) || c.pos || '50% 30%',
        lyricsBg: (vr && vr.lyricsBg) || c.lyricsBg || '',
        lyricsPos: (vr && vr.lyricsPos) || c.lyricsPos || '50% 35%'
      };
    });
  }
  // 가사 화면 뒷배경: 그 버전의 첫 보컬 캐릭터 화보(듀엣이면 첫 번째). 없으면 null → 기존 어두운 배경.
  function lyricsBackground(v) {
    const m = vocalMembers(v).find((x) => x.lyricsBg);
    return m ? { src: m.lyricsBg, pos: m.lyricsPos || '50% 35%' } : null;
  }
  // 전체 가사 패널(#lyricsPanel)과 메인 재생 화면 아트(.player-art)가 --ly-bg·--ly-pos 를 공유한다.
  function applyLyricsBg(el, bg) {
    if (!el) return;
    if (bg) {
      el.style.setProperty('--ly-bg', `url("${bg.src}")`);
      el.style.setProperty('--ly-pos', bg.pos);
      el.classList.add('has-bg');
    } else {
      el.style.removeProperty('--ly-bg');
      el.style.removeProperty('--ly-pos');
      el.classList.remove('has-bg');
    }
  }
  // 보컬 이름: '이든' (듀엣이면 '이든 & 하루')
  function vocalText(v) {
    return vocalMembers(v).map((m) => m.name).filter(Boolean).join(' & ');
  }
  // 만든 AI 짧은 이름: '제미나이 1차'
  function verShort(v) {
    if (!v) return '';
    const sub = v.sub ? String(v.sub).split(' · ')[0].trim() : '';
    return [v.label, sub].filter(Boolean).join(' ');
  }
  // 보컬이 먼저: '이든 · 제미나이 1차' (보컬이 없으면 '제미나이 1차'만)
  function verDisplay(v) {
    const vt = vocalText(v), vs = verShort(v);
    return vt && vs ? `${vt} · ${vs}` : (vt || vs);
  }
  function vocalBadgeHTML(v) {
    const vt = vocalText(v);
    return vt ? `<span class="vocal-badge">${esc(vt)}</span>` : '';
  }
  // 원형 아바타(곡 카드 sm · 재생 화면 lg). 사진이 없으면 빈 문자열(이름만 표시).
  function vocalAvatarsHTML(v, size) {
    const mem = vocalMembers(v).filter((m) => m.photo);
    if (!mem.length) return '';
    const imgs = mem.map((m) => `<img class="vocal-avatar" src="${esc(m.photo)}" alt="" aria-hidden="true" loading="lazy" decoding="async" style="object-position:${esc(m.pos)}">`).join('');
    return `<span class="vocal-avatars ${size || 'sm'}${mem.length > 1 ? ' duet' : ''}" aria-hidden="true">${imgs}</span>`;
  }
  function vocalLineHTML(v) {
    const vt = vocalText(v), vs = verShort(v);
    if (!vt) return `<span class="vocal-ai">${esc(vs)}</span>`;
    return `${vocalAvatarsHTML(v, 'sm')}${vocalBadgeHTML(v)}${vs ? `<span class="vocal-ai">· ${esc(vs)}</span>` : ''}`;
  }
  // 사진 로드 실패 시 그 사진만 숨겨 이름 배지만 남긴다.
  document.addEventListener('error', (e) => {
    const t = e.target;
    if (t && t.tagName === 'IMG' && t.classList && t.classList.contains('vocal-avatar')) t.remove();
  }, true);

  // ═════════ 검색 · 가수 필터 · 재생 큐 ═════════
  const normText = (s) => String(s == null ? '' : s).toLowerCase().replace(/\s+/g, '');
  const queryNorm = () => normText(state.query);

  // 가수(보컬 캐릭터) 목록 — characters.json에서 자동으로 만든다. 새 캐릭터가 characters.json에 추가되면
  // 필터에 저절로 나타난다. 곡이 하나도 없는 캐릭터는 칩을 만들지 않는다(곡을 지운 뒤 빈 칩이 남지 않게).
  // 곡에만 있는 보컬 토큰도 뒤에 붙인다.
  function artistOptions() {
    const chars = state.characters || {};
    const songTokens = new Set();
    state.songs.forEach((s) => shownVersions(s).forEach((v) => vocalTokens(v).forEach((tok) => songTokens.add(tok))));
    const used = new Set();
    songTokens.forEach((tok) => {
      if (Object.prototype.hasOwnProperty.call(chars, tok)) { used.add(tok); return; }
      const hit = Object.keys(chars).find((k) => chars[k] && chars[k].name === tok);
      used.add(hit || tok);
    });
    const out = [];
    Object.keys(chars).forEach((k) => {
      if (!used.has(k)) return; // 이 캐릭터로 부른 곡이 없으면 칩을 만들지 않는다
      const c = chars[k] || {};
      out.push({ id: k, name: c.name || VOCAL_FALLBACK_NAME[k] || k });
    });
    used.forEach((tok) => {
      if (out.some((a) => a.id === tok)) return;
      const c = findCharacter(tok);
      out.push({ id: tok, name: (c && c.name) || VOCAL_FALLBACK_NAME[tok] || tok });
    });
    return out;
  }
  function sanitizeArtist() {
    if (state.artist !== 'all' && !artistOptions().some((a) => a.id === state.artist)) state.artist = 'all';
  }
  function songHasArtist(s, artistId) {
    if (!artistId || artistId === 'all') return true;
    return shownVersions(s).some((v) => vocalTokens(v).some((tok) => {
      if (tok === artistId) return true;
      const c = findCharacter(tok);
      return !!(c && c.name === artistId);
    }));
  }
  function songMatchesQuery(s, q) {
    if (!q) return true;
    const parts = [s.title, s.category, s.mood];
    shownVersions(s).forEach((v) => vocalMembers(v).forEach((m) => { if (m.name) parts.push(m.name); }));
    return normText(parts.filter(Boolean).join(' ')).includes(q);
  }
  // 보이지 않는 곡: 내 브라우저에서 숨긴 곡(state.hidden) + 관리자가 모두의 목록에서 삭제한 곡(state.serverHidden)
  function visibleSongs() { return state.songs.filter((s) => !state.hidden.has(s.id) && !state.serverHidden.has(s.id)); }
  // 검색어·가수 필터만 적용한 목록 (분류 칩은 아직 보지 않음)
  function searchedSongs() {
    const q = queryNorm();
    let list = visibleSongs();
    if (q) list = list.filter((s) => songMatchesQuery(s, q));
    if (state.artist !== 'all') list = list.filter((s) => songHasArtist(s, state.artist));
    return list;
  }
  function filteredSongs() {
    const list = searchedSongs();
    if (state.filter === 'fav') return list.filter((s) => state.favs.has(s.id));
    if (state.filter === 'all') return list;
    return list.filter((s) => s.category === state.filter);
  }
  // 재생 큐 = 지금 화면에 걸러진 목록. 무작위면 한 번 섞어 그 순서를 쓴다.
  function shuffleIds(ids) {
    const a = ids.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function buildQueue(songId) {
    const ids = filteredSongs().map((s) => s.id);
    if (!state.shuffle) return ids;
    if (songId && ids.includes(songId)) return [songId].concat(shuffleIds(ids.filter((id) => id !== songId)));
    return shuffleIds(ids);
  }
  function defaultQueue(id) { return buildQueue(id); }
  // 필터·검색을 바꾸면 재생 큐도 그 목록 기준으로 다시 잡는다.
  // (재생 중인 곡이 새 목록에 없어도 그 곡은 끝까지 재생되고, 다음 곡부터 새 목록을 따른다)
  function syncQueueWithFilter() {
    if (state.mode !== 'song' || !state.songId) return;
    state.queue = buildQueue(state.songId);
  }
  // 전체 반복으로 목록 끝에 닿았을 때 무작위면 새로 섞는다(지금 곡이 바로 뒤에 오지 않게).
  function reshuffleForNextCycle() {
    const ids = filteredSongs().map((s) => s.id);
    const next = shuffleIds(ids);
    if (next.length > 1 && next[0] === state.songId) {
      const j = 1 + Math.floor(Math.random() * (next.length - 1));
      const t = next[0]; next[0] = next[j]; next[j] = t;
    }
    state.queue = next;
    return next;
  }
  const audioDur = () => {
    if (isFinite(audio.duration) && audio.duration > 0) return audio.duration;
    if (state.mode === 'song') { const v = currentVersion(); return v ? v.duration : 0; }
    return 0;
  };

  // ═════════ 볼륨 · 음소거 ═════════
  // 모바일 브라우저(특히 iOS)는 OS 정책상 audio.volume 변경을 무시할 수 있다.
  // 그래서 음소거는 audio.muted 로 확실히 처리하고, UI 상태는 항상 state 값으로 그린다.
  function applyVolume() {
    const v = state.muted ? 0 : state.volume;
    try { audio.volume = v; } catch (e) {}
    try { audio.muted = !!state.muted || v <= 0.001; } catch (e) {}
  }

  function volIcon() {
    if (state.muted) return '#i-mute';
    if (state.volume < 0.5) return '#i-vollow';
    return '#i-vol';
  }

  function refreshVolumeUI() {
    const pct = state.muted ? 0 : Math.round(state.volume * 100);
    $$('[data-vol-group]').forEach((g) => {
      g.classList.toggle('muted', state.muted);
      const range = $('.vol-range', g);
      if (range) {
        range.value = String(pct);
        range.style.setProperty('--p', pct + '%');
        range.setAttribute('aria-valuetext', state.muted ? '음소거' : pct + '%');
      }
      const num = $('.vol-num', g);
      if (num) num.textContent = state.muted ? '—' : String(pct);
      const btn = $('.vol-btn', g);
      if (btn) {
        const u = $('use', btn);
        if (u) u.setAttribute('href', volIcon());
        btn.setAttribute('aria-pressed', String(state.muted));
        btn.setAttribute('aria-label', state.muted ? '음소거 해제' : '음소거');
      }
    });
    const miniMute = $('#miniMute');
    if (miniMute) {
      const u = $('use', miniMute);
      if (u) u.setAttribute('href', volIcon());
      miniMute.setAttribute('aria-pressed', String(state.muted));
      miniMute.setAttribute('aria-label', state.muted ? '음소거 해제' : '음소거');
    }
  }

  function saveVolume() {
    store.set('volume', state.volume);
    store.set('muted', state.muted);
  }

  // 슬라이더 값(0~100)을 그대로 적용. 0으로 내리면 음소거로 보고, 마지막 볼륨은 남겨 둔다.
  function setVolumePct(pct) {
    const n = Math.max(0, Math.min(1, (Number(pct) || 0) / 100));
    if (n <= 0.001) {
      state.muted = true;
    } else {
      state.volume = n;
      state.muted = false;
    }
    applyVolume();
    saveVolume();
    refreshVolumeUI();
  }

  function toggleMute() {
    state.muted = !state.muted;
    if (!state.muted && state.volume <= 0.001) state.volume = 0.7; // 안전장치
    applyVolume();
    saveVolume();
    refreshVolumeUI();
  }

  // ═════════ 저장소 불러오기 ═════════
  function loadStore() {
    const favs = store.get('favs', []); if (Array.isArray(favs)) state.favs = new Set(favs);
    const hidden = store.get('hidden', []); if (Array.isArray(hidden)) state.hidden = new Set(hidden);
    const rfavs = store.get('radioFavs', []); if (Array.isArray(rfavs)) state.radioFavs = new Set(rfavs);
    const vs = store.get('versions', {}); if (vs && typeof vs === 'object') state.versionSel = vs;
    const vol = store.get('volume', 0.8);
    state.volume = (typeof vol === 'number' && isFinite(vol) && vol > 0) ? Math.max(0.01, Math.min(1, vol)) : 0.8;
    state.muted = !!store.get('muted', false);
    const rep = store.get('repeat', 'off');
    state.repeat = (rep === 'all' || rep === 'one') ? rep : 'off';
    state.shuffle = !!store.get('shuffle', false);
  }
  function sanitizeStore() {
    const songIds = new Set(state.songs.map((s) => s.id));
    state.favs.forEach((id) => { if (!songIds.has(id)) state.favs.delete(id); });
    state.hidden.forEach((id) => { if (!songIds.has(id)) state.hidden.delete(id); });
    const rid = new Set(state.radios.map((r) => r.id));
    state.radioFavs.forEach((id) => { if (!rid.has(id)) state.radioFavs.delete(id); });
    Object.keys(state.versionSel).forEach((sid) => {
      const s = songById(sid);
      if (!s || !shownVersions(s).some((v) => v.id === state.versionSel[sid])) delete state.versionSel[sid];
    });
  }

  // ═════════ 토스트 ═════════
  let toastTimer = null;
  function toast(text, actionLabel, actionFn) {
    const t = $('#toast');
    t.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = text;
    t.appendChild(span);
    if (actionLabel && actionFn) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = actionLabel;
      b.addEventListener('click', () => { t.classList.remove('show'); actionFn(); });
      t.appendChild(b);
    }
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), actionLabel ? 4600 : 2400);
  }

  // ═════════ 캔버스 ═════════
  function fitCanvas(cv) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return null;
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h, dpr };
  }
  function rr(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    if (r < 0) r = 0;
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // 곡 카드의 작은 파형
  function drawMiniWave(cv, peaks, progress, palette, activeBeat) {
    const f = fitCanvas(cv); if (!f) return;
    const { ctx, w, h } = f;
    ctx.clearRect(0, 0, w, h);
    const n = peaks.length;
    const gap = Math.max(1, (w / n) * 0.36);
    const bw = (w - gap * (n - 1)) / n;
    const mid = h / 2;
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, palette[0]);
    grad.addColorStop(1, palette[1]);
    const playedCount = progress * n;
    for (let i = 0; i < n; i++) {
      const x = i * (bw + gap);
      let bh = Math.max(2.2, (peaks[i] / 100) * (h - 5));
      const played = (i + 0.5) <= playedCount;
      if (played) {
        if (activeBeat && Math.abs((i + 0.5) - playedCount) < 0.9) bh = Math.min(h - 1, bh * 1.18);
        ctx.fillStyle = grad;
        ctx.shadowColor = palette[1];
        ctx.shadowBlur = 7;
      } else {
        ctx.fillStyle = 'rgba(255,255,255,.17)';
        ctx.shadowBlur = 0;
      }
      rr(ctx, x + bw * 0.06, mid - bh / 2, bw * 0.88, bh, bw * 0.45);
      ctx.fill();
    }
    ctx.shadowBlur = 0;
  }

  function paintCardWaves() {
    const cvList = $$('#songList canvas.mini-wave');
    cvList.forEach((cv) => {
      const s = songById(cv.dataset.song); if (!s) return;
      const v = selectedVersion(s);
      const isCur = state.mode === 'song' && state.songId === s.id;
      const dur = isCur ? audioDur() : v.duration;
      const prog = isCur && dur > 0 ? Math.min(1, (audio.currentTime || 0) / dur) : 0;
      drawMiniWave(cv, v.peaks, prog, s.palette, isCur && state.playing);
    });
  }

  // ═════════ 실시간 싱크 가사 자막 (메인 재생 화면: 영화 자막형 하단 2~3줄) ═════════
  // timedLyrics 와 곡 길이로 자막 줄 목록(전주·간주 안내 포함)을 만든다. (전체 가사 패널과 같은 기준)
  const LY_GAP = 3.0;          // 다음 줄까지 이만큼 비면 전주/간주 안내를 띄운다
  let lyricKey = '';
  let lyricEntries = [];
  let lyricActive = -1;
  let lyricSection = '';       // 마지막으로 보여 준 절(라벨 칩은 절이 바뀔 때만 잠깐)
  let lyricChipTimer = 0;

  // timedLyrics 와 곡 길이로 자막 줄 목록(전주·간주 안내 포함)을 만든다.
  function buildLyricEntries(timed, dur) {
    const out = [];
    if (!Array.isArray(timed) || !timed.length) return out;
    const first = timed[0];
    out.push({ type: 'intro', t: 0, end: first.t, label: first.t >= LY_GAP ? '♪ 전주 중' : '♪', preview: first.text, jump: first.t });
    for (let i = 0; i < timed.length; i++) {
      const cur = timed[i], nxt = timed[i + 1];
      out.push({ type: 'line', t: cur.t, end: cur.end, text: cur.text, section: cur.section || '', jump: cur.t });
      const nextStart = nxt ? nxt.t : dur;
      if (nextStart - cur.end >= LY_GAP) {
        if (nxt) out.push({ type: 'interlude', t: cur.end, end: nxt.t, label: '♪ 간주 중', preview: nxt.text, jump: nxt.t });
        else out.push({ type: 'outro', t: cur.end, end: dur, label: '♪ 아웃트로', preview: '', jump: null });
      }
    }
    return out;
  }

  // 한 줄(직전·현재·다음)에 글자를 넣고 짧은 페이드-업 전환을 다시 재생한다.
  function setLyricLine(el, text) {
    if (!el || el.textContent === text) return;
    el.textContent = text;
    el.classList.remove('swap-in');
    void el.offsetWidth;
    if (text) el.classList.add('swap-in');
  }

  // 절이 바뀔 때만 작은 라벨 칩을 0.6초쯤 띄운다(상시 고정 아님).
  function showLyricChip(text) {
    const chip = $('#lyChip');
    if (!chip) return;
    chip.textContent = text;
    chip.classList.add('show');
    clearTimeout(lyricChipTimer);
    lyricChipTimer = setTimeout(() => chip.classList.remove('show'), 650);
  }

  // 현재 위치 기준으로 가장 가까운 '노래 가사'(전주·간주 안내 제외)를 위/아래 방향으로 찾는다.
  function lyricLineNear(idx, dir) {
    for (let i = idx + dir; i >= 0 && i < lyricEntries.length; i += dir) {
      if (lyricEntries[i].type === 'line') return lyricEntries[i];
    }
    return null;
  }

  function renderPlayerLyrics(force) {
    if (state.mode !== 'song') return;
    const s = currentSong(), v = currentVersion();
    if (!s || !v) return;
    const key = s.id + ':' + v.id;
    if (!force && key === lyricKey) return;
    lyricKey = key;
    lyricActive = -1;
    lyricSection = '';
    lyricEntries = buildLyricEntries(v.timedLyrics, v.duration || audioDur());
    const stage = $('#lyStage');
    if (!stage) return;
    clearTimeout(lyricChipTimer);
    const chip = $('#lyChip');
    if (chip) { chip.classList.remove('show'); chip.textContent = ''; }
    for (const sel of ['#lyPrev', '#lyCur', '#lyNext']) {
      const el = $(sel);
      if (el) { el.textContent = ''; el.classList.remove('swap-in', 'dots', 'note'); }
    }
    const curEl = $('#lyCur');
    if (!lyricEntries.length) {
      // timedLyrics 가 없는 버전(초안 · 가사 미등록 AI 생성 음원): 자막 줄 대신 안내만 (배경 화보는 그대로)
      if (curEl) { curEl.textContent = v.lyricsNote || '이 곡은 자막 준비 중이에요'; curEl.classList.add('note'); }
      return;
    }
    requestAnimationFrame(() => updateLyrics(true));
  }

  function lyricIndexAt(t) {
    let lo = 0, hi = lyricEntries.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lyricEntries[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function updateLyrics(force) {
    if (state.mode !== 'song' || !state.playerOpen) return;
    if (!lyricEntries.length) return;
    const stage = $('#lyStage');
    if (!stage) return;
    const t = audio.currentTime || 0;
    const idx = lyricIndexAt(t);
    if (!force && idx === lyricActive) return;
    lyricActive = idx;
    const cur = lyricEntries[idx];
    if (!cur) return;
    const isLine = cur.type === 'line';
    const prev = lyricLineNear(idx, -1);
    const next = lyricLineNear(idx, 1);
    const curEl = $('#lyCur');
    setLyricLine($('#lyPrev'), prev ? prev.text : '');
    setLyricLine($('#lyNext'), next ? next.text : '');
    if (curEl) {
      curEl.classList.remove('note');
      if (isLine) curEl.classList.remove('dots'); else curEl.classList.add('dots');
      // 전주·간주 안내는 영화 자막처럼 점 세 개로 조용히
      setLyricLine(curEl, isLine ? cur.text : '· · ·');
    }
    // 절이 바뀔 때만(1절→후렴 등) 라벨 칩을 잠깐 띄운다
    if (isLine && cur.section && cur.section !== lyricSection) {
      lyricSection = cur.section;
      showLyricChip(cur.section);
    }
  }

  // 라디오용 장식 네온 파동 (실제 소리 분석 아님)
  function drawRadioWave(ts) {
    const cv = $('#radioWave'); if (!cv) return;
    const f = fitCanvas(cv); if (!f) return;
    const { ctx, w, h } = f;
    ctx.clearRect(0, 0, w, h);
    const radioLive = state.mode === 'radio' && state.playing;
    const loading = state.mode === 'radio' && state.radioLoading;
    const energy = radioLive ? 1 : loading ? 0.55 : 0.3;
    const t = (ts || 0) / 1000;
    const waves = [
      { amp: h * 0.24, k: 0.042, sp: 1.5, y: h * 0.52, alpha: 0.9, lw: 2.1, ph: 0, col: '#ffd89a' },
      { amp: h * 0.17, k: 0.058, sp: -1.05, y: h * 0.54, alpha: 0.5, lw: 1.6, ph: 1.4, col: '#ff9b6a' },
      { amp: h * 0.11, k: 0.08, sp: 0.8, y: h * 0.58, alpha: 0.4, lw: 1.2, ph: 2.7, col: '#ff6b52' }
    ];
    for (const wv of waves) {
      ctx.beginPath();
      for (let x = 0; x <= w; x += 3) {
        const env = Math.sin(Math.PI * (x / w));
        const y = wv.y + Math.sin(x * wv.k + t * wv.sp + wv.ph) * wv.amp * env * energy * (radioLive ? (0.82 + 0.18 * Math.sin(t * 2.4 + wv.ph)) : 1);
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = wv.col;
      ctx.globalAlpha = wv.alpha * (radioLive ? 0.95 : 0.5);
      ctx.lineWidth = wv.lw;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.shadowColor = wv.col;
      ctx.shadowBlur = radioLive ? 14 : 4;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
  }

  // ═════════ rAF 루프 ═════════
  let rafId = null;
  function needAnimation() {
    return (state.mode === 'song' && state.playerOpen) || (state.mode === 'radio' && state.tab === 'radio');
  }
  function loop(ts) {
    rafId = null;
    if (document.hidden) return;
    if (state.mode === 'song' && state.playerOpen) updateLyrics(false);
    if (state.mode === 'radio' && state.tab === 'radio') drawRadioWave(ts);
    if (state.playing && needAnimation()) rafId = requestAnimationFrame(loop);
  }
  function kick() {
    if (rafId == null && !document.hidden && needAnimation()) rafId = requestAnimationFrame(loop);
  }
  function paintIdleFrames() {
    if (state.mode === 'song' && state.playerOpen) updateLyrics(true);
    if (state.tab === 'radio') drawRadioWave(performance.now());
  }

  // ═════════ 보관함 렌더 ═════════
  function updateSummary() {
    const totalV = state.songs.reduce((n, s) => n + shownVersions(s).length, 0);
    const favN = visibleSongs().filter((s) => state.favs.has(s.id)).length;
    const el = $('#libSummary');
    if (state.query.trim() || state.artist !== 'all') {
      el.textContent = `${filteredSongs().length}곡 찾음 · 전체 ${state.songs.length}곡 · ${totalV}버전`;
    } else {
      el.textContent = `${state.songs.length}곡 · ${totalV}버전 · 즐겨찾기 ${favN}개`;
    }
  }
  function updateHiddenCount() {
    // 일반 사용자는 내가 숨긴 곡 수, 관리자는 관리자 삭제 곡까지 합친 수(트리그 시트에 함께 뜨므로)
    const ids = new Set(state.hidden);
    if (isAdminUser()) state.serverHidden.forEach((id) => ids.add(id));
    let n = 0;
    ids.forEach((id) => { if (state.songs.some((s) => s.id === id)) n++; });
    const el = $('#hiddenCount');
    if (el) el.textContent = String(n);
  }

  function renderChips() {
    // 분류 칩 숫자: 검색·가수 필터가 걸린 목록 기준
    const base = searchedSongs();
    const cats = [];
    state.songs.forEach((s) => { if (!cats.includes(s.category)) cats.push(s.category); });
    const favN = base.filter((s) => state.favs.has(s.id)).length;
    let html = `<button class="chip ${state.filter === 'all' ? 'active' : ''}" type="button" role="tab" aria-selected="${state.filter === 'all'}" data-filter="all">전체 <b>${base.length}</b></button>`;
    cats.forEach((c) => {
      const n = base.filter((s) => s.category === c).length;
      html += `<button class="chip ${state.filter === c ? 'active' : ''}" type="button" role="tab" aria-selected="${state.filter === c}" data-filter="${esc(c)}">${esc(c)} <b>${n}</b></button>`;
    });
    html += `<button class="chip ${state.filter === 'fav' ? 'active' : ''}" type="button" role="tab" aria-selected="${state.filter === 'fav'}" data-filter="fav"><svg class="ic"><use href="#i-star"></use></svg> 즐겨찾기 <b>${favN}</b></button>`;
    $('#catChips').innerHTML = html;

    // 가수 칩 — characters.json에서 자동 생성 (숫자는 검색 + 분류 필터가 걸린 목록 기준)
    const catFiltered = base.filter((s) => {
      if (state.filter === 'all') return true;
      if (state.filter === 'fav') return state.favs.has(s.id);
      return s.category === state.filter;
    });
    let ahtml = `<button class="chip ${state.artist === 'all' ? 'active' : ''}" type="button" role="tab" aria-selected="${state.artist === 'all'}" data-artist="all">전체 <b>${catFiltered.length}</b></button>`;
    artistOptions().forEach((a) => {
      const n = catFiltered.filter((s) => songHasArtist(s, a.id)).length;
      const on = state.artist === a.id;
      ahtml += `<button class="chip ${on ? 'active' : ''}" type="button" role="tab" aria-selected="${on}" data-artist="${esc(a.id)}">${esc(a.name)} <b>${n}</b></button>`;
    });
    $('#artistChips').innerHTML = ahtml;

    const favRow = $('#favPlayRow');
    favRow.hidden = !(state.filter === 'fav' && favN > 0);
  }

  function cardHTML(s, idx) {
    const v = selectedVersion(s);
    const fav = state.favs.has(s.id);
    const isCur = state.mode === 'song' && state.songId === s.id;
    const verHTML = shownVersions(s).map((x) => {
      const active = x.id === v.id;
      return `<button class="ver-pill ${active ? 'active' : ''}" type="button" data-act="ver" data-ver="${esc(x.id)}" aria-pressed="${active}">${esc(x.label)}${x.sub ? `<small>${esc(x.sub)}</small>` : ''}${x.badge ? `<span class="draft">${esc(x.badge)}</span>` : ''}</button>`;
    }).join('');
    const admin = isAdminUser();
    return `<article class="song-card ${isCur ? 'current' : ''} ${isCur && state.playing ? 'playing' : ''} ${isCur && !state.playing ? 'paused' : ''}" data-song="${esc(s.id)}" style="--a:${s.palette[0]};--b:${s.palette[1]}">
      <div class="song-top">
        <div class="cover">
          <span class="cover-num">${String(idx + 1).padStart(2, '0')}</span>
          <button class="play-btn" type="button" data-act="play" aria-label="${esc(s.title)} ${isCur && state.playing ? '일시정지' : '바로 듣기'}"><svg class="ic"><use href="${isCur && state.playing ? '#i-pause' : '#i-play'}"></use></svg></button>
        </div>
        <div class="song-info" data-act="open" role="button" tabindex="0" aria-label="${esc(s.title)} 재생 화면 열기">
          <h3>${esc(s.title)}</h3>
          <p class="vocal-line">${vocalLineHTML(v)}</p>
          <p class="mood">${esc(s.mood)} · ${fmt(v.duration)}</p>
        </div>
        <button class="star-btn ${fav ? 'on' : ''}" type="button" data-act="fav" aria-label="${esc(s.title)} 즐겨찾기" aria-pressed="${fav}"><svg class="ic"><use href="#i-star"></use></svg></button>
      </div>
      <canvas class="mini-wave" data-song="${esc(s.id)}" aria-hidden="true"></canvas>
      <div class="song-foot">
        <div class="vers" role="group" aria-label="버전 선택">${verHTML}</div>
        <div class="song-actions">
          ${admin
            ? `<button class="hide-btn admin-del" type="button" data-act="hide" aria-label="${esc(s.title)} 모두의 목록에서 삭제" title="모두의 목록에서 삭제"><svg class="ic" aria-hidden="true"><use href="#i-globe-x"></use></svg><span class="hide-btn-txt">모두 삭제</span></button>`
            : `<button class="hide-btn" type="button" data-act="hide" aria-label="${esc(s.title)} 목록에서 숨기기"><svg class="ic"><use href="#i-trash"></use></svg></button>`}
        </div>
      </div>
    </article>`;
  }

  function renderSongs() {
    sanitizeArtist();
    const list = filteredSongs();
    const wrap = $('#songList');
    wrap.innerHTML = list.map((s, i) => cardHTML(s, state.songs.indexOf(s))).join('');
    const empty = $('#emptyList');
    const searching = !!(state.query.trim() || state.artist !== 'all');
    if (list.length === 0) {
      empty.hidden = false;
      if (visibleSongs().length === 0) empty.textContent = '보관함이 비어 있어요. 오른쪽 위 "숨긴 곡"에서 되살릴 수 있어요.';
      else if (searching) empty.textContent = '찾는 곡이 없습니다. 다른 검색어나 가수를 골라 보세요.';
      else if (state.filter === 'fav') empty.textContent = '아직 즐겨찾기한 노래가 없어요. 카드의 별을 눌러 보세요.';
      else empty.textContent = '이 분류에 남은 노래가 없어요.';
    } else empty.hidden = true;
    renderChips();
    updateSummary();
    syncQueueWithFilter();
    requestAnimationFrame(paintCardWaves);
  }

  // 목록 전체를 다시 그리지 않고 상태만 반영
  function refreshSongCards() {
    $$('#songList .song-card').forEach((card) => {
      const s = songById(card.dataset.song); if (!s) return;
      const v = selectedVersion(s);
      const isCur = state.mode === 'song' && state.songId === s.id;
      card.classList.toggle('current', isCur);
      card.classList.toggle('playing', isCur && state.playing);
      card.classList.toggle('paused', isCur && !state.playing);
      setUse(`#songList .song-card[data-song="${s.id}"] .play-btn use`, isCur && state.playing ? '#i-pause' : '#i-play');
      const playBtn = $(`#songList .song-card[data-song="${s.id}"] .play-btn`);
      if (playBtn) playBtn.setAttribute('aria-label', `${s.title} ${isCur && state.playing ? '일시정지' : '바로 듣기'}`);
      $$('.ver-pill', card).forEach((p) => {
        const on = p.dataset.ver === v.id;
        p.classList.toggle('active', on);
        p.setAttribute('aria-pressed', String(on));
      });
      const vline = $('.vocal-line', card);
      if (vline) vline.innerHTML = vocalLineHTML(v);
      const mood = $('.mood', card);
      if (mood) mood.textContent = `${s.mood} · ${fmt(v.duration)}`;
      const star = $('.star-btn', card);
      if (star) {
        const fav = state.favs.has(s.id);
        star.classList.toggle('on', fav);
        star.setAttribute('aria-pressed', String(fav));
      }
    });
  }

  // ═════════ 즐겨찾기·숨김 ═════════
  function toggleFav(id) {
    const s = songById(id); if (!s) return;
    const on = !state.favs.has(id);
    if (on) state.favs.add(id); else state.favs.delete(id);
    store.set('favs', [...state.favs]);
    if (state.filter === 'fav') renderSongs(); else { refreshSongCards(); renderChips(); }
    updateSummary();
    refreshPlayerStar();
    toast(on ? '즐겨찾기에 담았어요' : '즐겨찾기에서 뺐어요');
  }

  function hideSong(id) {
    state.hidden.add(id);
    store.set('hidden', [...state.hidden]);
    updateHiddenCount();
    renderSongs();
    if (state.mode === 'song' && state.songId === id) { /* 재생은 그대로 이어 감 */ }
    toast('목록에서 숨겼어요', '되돌리기', () => restoreSong(id));
  }
  function restoreSong(id) {
    if (!state.hidden.has(id)) return;
    state.hidden.delete(id);
    store.set('hidden', [...state.hidden]);
    updateHiddenCount();
    renderSongs();
    if ($('#trashSheet').classList.contains('open')) renderTrash();
    toast('보관함에 되살렸어요');
  }

  // ── 관리자(보스)의 ‘모두의 목록에서 삭제’ — 워커 USER_KV(meta:hidden-songs)에 기록한다 ──
  // 일반 사용자·비로그인은 기존처럼 내 브라우저에서만 숨긴다(localStorage). 관리자만 서버 목록을 바꾼다.
  function applyServerHidden(ids) {
    const next = new Set((Array.isArray(ids) ? ids : []).filter((x) => typeof x === 'string'));
    let changed = next.size !== state.serverHidden.size;
    if (!changed) { for (const id of next) { if (!state.serverHidden.has(id)) { changed = true; break; } } }
    state.serverHidden = next;
    if (changed) {
      updateHiddenCount();
      renderSongs();
      if ($('#trashSheet').classList.contains('open')) renderTrash();
    }
    return changed;
  }
  async function fetchServerHidden() {
    try {
      const res = await fetch(`${AUDIO_PROXY_BASE}/tracks/hidden`, { cache: 'no-store', credentials: 'omit' });
      if (!res.ok) return;
      const j = await res.json();
      if (j && Array.isArray(j.ids)) applyServerHidden(j.ids);
    } catch (e) { /* 못 받아도 앱은 그대로 동작(fail-open) */ }
  }
  async function handleHideClick(id) {
    if (!isAdminUser()) { hideSong(id); return; }
    const s = songById(id); if (!s) return;
    const ok = await askConfirm({
      kicker: '관리자 삭제',
      title: '이 곡을 모두의 목록에서 삭제할까요?',
      desc: `‘${s.title}’ 곡이 모든 사람의 보관함에서 사라져요. 지운 곡은 오른쪽 위 ‘숨긴 곡’에서 되살릴 수 있어요.`,
      okLabel: '모두에게서 삭제', cancelLabel: '취소', danger: true
    });
    if (!ok) return;
    await adminSetTrackHidden(id, true);
  }
  async function adminSetTrackHidden(id, hidden) {
    const r = await api('/admin/tracks/hide', { method: 'POST', body: { id, hidden } });
    if (!r.ok) {
      if (r.status === 401) { refreshAuth(); toast('관리자 권한을 확인하지 못했어요'); return false; }
      toast(hidden ? '삭제하지 못했어요. 잠시 뒤 다시 시도해 주세요' : '되살리지 못했어요. 잠시 뒤 다시 시도해 주세요');
      return false;
    }
    applyServerHidden(r.data.ids);
    // 관리자 삭제·되살리기는 내 로컬 숨김과도 겹치지 않게 정리한다
    if (state.hidden.has(id)) { state.hidden.delete(id); store.set('hidden', [...state.hidden]); }
    updateHiddenCount();
    renderSongs();
    if ($('#trashSheet').classList.contains('open')) renderTrash();
    toast(hidden
      ? '모두의 목록에서 삭제했어요. ‘숨긴 곡’에서 되살릴 수 있어요'
      : '모두의 목록에 되살렸어요');
    return true;
  }
  // 숨긴 곡 시트 — 일반 사용자: 내가 숨긴 곡 / 관리자: 관리자 삭제 곡 + 내가 숨긴 곡
  function trashItemHTML(s, adminDeleted) {
    return `<div class="trash-item ${adminDeleted ? 'admin-del' : ''}" data-song="${esc(s.id)}">
        <div class="t-cover" style="--a:${s.palette[0]};--b:${s.palette[1]}">${esc(s.title.slice(0, 1))}</div>
        <div class="t-info"><b>${esc(s.title)}</b><span>${adminDeleted ? '관리자 삭제 · 모두의 목록에서 빠짐' : `${esc(s.category)} · ${shownVersions(s).length}버전`}</span></div>
        <button class="restore-btn${adminDeleted ? ' server' : ''}" type="button" data-act="${adminDeleted ? 'restore-server' : 'restore'}">되살리기</button>
      </div>`;
  }
  function renderTrash() {
    const admin = isAdminUser();
    const sub = $('#trashSub');
    if (sub) sub.textContent = admin
      ? '관리자가 삭제한 곡과 내가 숨긴 곡을 되살릴 수 있어요'
      : '목록에서 숨긴 노래를 되살릴 수 있어요';
    const serverDel = admin ? state.songs.filter((s) => state.serverHidden.has(s.id)) : [];
    const local = state.songs.filter((s) => state.hidden.has(s.id) && !serverDel.some((x) => x.id === s.id));
    const el = $('#trashList');
    if (serverDel.length === 0 && local.length === 0) {
      el.innerHTML = `<p class="sheet-empty">숨긴 노래가 없어요.<br>${admin ? '카드의 ‘모두 삭제’를 누르면 여기로 옮겨집니다.' : '카드의 휴지통을 누르면 여기로 옮겨집니다.'}</p>`;
      return;
    }
    let html = '';
    if (serverDel.length) {
      html += `<p class="trash-group">관리자 삭제 <b>${serverDel.length}</b></p>` + serverDel.map((s) => trashItemHTML(s, true)).join('');
    }
    if (local.length) {
      if (serverDel.length) html += `<p class="trash-group">내가 숨긴 곡 <b>${local.length}</b></p>`;
      html += local.map((s) => trashItemHTML(s, false)).join('');
    }
    el.innerHTML = html;
  }
  function openTrash() {
    renderTrash();
    $('#trashBackdrop').hidden = false;
    const sh = $('#trashSheet');
    sh.classList.add('open');
    sh.setAttribute('aria-hidden', 'false');
    fetchServerHidden(); // 다른 곳에서 바뀐 관리자 삭제 목록을 맞춘다
  }
  function closeTrash() {
    $('#trashBackdrop').hidden = true;
    const sh = $('#trashSheet');
    sh.classList.remove('open');
    sh.setAttribute('aria-hidden', 'true');
  }

  // ── 확인 대화상자 — 관리자 삭제처럼 되돌리기 어려운 동작 앞에 한 번 묻는다 ──
  let confirmResolver = null;
  let confirmReturnFocus = null;
  function askConfirm(opts) {
    const o = opts || {};
    const modal = $('#confirmModal');
    if (!modal) return Promise.resolve(window.confirm(o.title || '확인'));
    if (confirmResolver) { const prev = confirmResolver; confirmResolver = null; prev(false); }
    $('#confirmKicker').textContent = o.kicker || '확인';
    $('#confirmTitle').textContent = o.title || '확인';
    $('#confirmDesc').textContent = o.desc || '';
    const okBtn = $('#confirmOk'), cancelBtn = $('#confirmCancel');
    okBtn.textContent = o.okLabel || '확인';
    cancelBtn.textContent = o.cancelLabel || '취소';
    okBtn.classList.toggle('danger', !!o.danger);
    confirmReturnFocus = document.activeElement;
    modal.hidden = false;
    document.body.classList.add('confirm-open');
    // 실수로 지우지 않게 ‘취소’에 먼저 초점을 둔다
    try { cancelBtn.focus({ preventScroll: true }); } catch (e) { try { cancelBtn.focus(); } catch (e2) {} }
    return new Promise((resolve) => { confirmResolver = resolve; });
  }
  function resolveConfirm(ok) {
    const modal = $('#confirmModal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    document.body.classList.remove('confirm-open');
    const r = confirmResolver; confirmResolver = null;
    if (confirmReturnFocus && typeof confirmReturnFocus.focus === 'function') {
      try { confirmReturnFocus.focus({ preventScroll: true }); } catch (e) {}
    }
    if (r) r(!!ok);
  }

  // ═════════ 라디오 튜너 UI ═════════
  function buildTunerScale() {
    const el = $('#tunerScale');
    el.innerHTML = '';
    const min = 87.5, max = 108;
    for (let f = 88; f <= 108; f += 0.5) {
      const pct = ((f - min) / (max - min)) * 100;
      const major = Number.isInteger(f);
      const tick = document.createElement('i');
      tick.className = 'tick' + (major ? ' major' : '');
      tick.style.left = pct + '%';
      el.appendChild(tick);
      if (major && f % 4 === 0) {
        const lab = document.createElement('span');
        lab.className = 'tick-label';
        lab.style.left = pct + '%';
        lab.textContent = String(f);
        el.appendChild(lab);
      }
    }
    const needle = document.createElement('i');
    needle.className = 'needle';
    needle.id = 'tunerNeedle';
    el.appendChild(needle);
  }

  function updateTunerDisplay(r) {
    if (!r) return;
    const fr = parseFloat(r.freq);
    $('#tunerFreq').textContent = r.freq;
    $('#tunerName').textContent = r.name;
    $('#tunerDesc').textContent = r.desc;
    const needle = $('#tunerNeedle');
    const pct = Math.max(0, Math.min(100, ((fr - 87.5) / (108 - 87.5)) * 100));
    if (needle) needle.style.left = pct + '%';
  }

  function refreshTuner() {
    const card = $('#tunerCard');
    const r = radioById(state.radioId);
    const isRadio = state.mode === 'radio';
    const live = isRadio && state.playing;
    const loading = isRadio && state.radioLoading;
    const err = isRadio && state.radioError;
    card.classList.toggle('live', !!live);
    card.classList.toggle('loading', !!loading);
    card.classList.toggle('error', !!err);
    if (live) $('#liveText').textContent = '지금 방송 중';
    else if (loading) $('#liveText').textContent = '연결 중…';
    else if (err) $('#liveText').textContent = '연결 실패';
    else if (isRadio) $('#liveText').textContent = '일시정지됨';
    else $('#liveText').textContent = '채널을 골라 보세요';

    if (live) $('#tunerStatus').textContent = `${r ? r.name : ''} · 실시간 방송을 듣는 중`;
    else if (loading) $('#tunerStatus').textContent = '방송 주소를 확인하는 중…';
    else if (err) $('#tunerStatus').textContent = '지금은 연결이 안 돼요. 아래 ‘다시 시도’를 눌러 주세요.';
    else if (isRadio) $('#tunerStatus').textContent = '재생 버튼을 누르면 이어서 들려요';
    else $('#tunerStatus').textContent = '재생 버튼을 누르면 바로 들려요';
    $('#tnRetry').hidden = !err;

    const icon = live || loading ? '#i-stop' : '#i-play';
    setUse('#tnPlayIcon use', icon);
    $('#tnPlay').setAttribute('aria-label', live || loading ? '라디오 정지' : '라디오 재생');
    updateChannelRows();
  }

  function radioFavHTML(r) {
    const fav = state.radioFavs.has(r.id);
    return `<button class="ch-star ${fav ? 'on' : ''}" type="button" data-act="rfav" aria-label="${esc(r.name)} 즐겨찾기" aria-pressed="${fav}"><svg class="ic"><use href="#i-star"></use></svg></button>`;
  }

  function channelHTML(r) {
    return `<div class="channel" role="button" tabindex="0" data-radio="${esc(r.id)}" aria-label="${esc(r.name)} ${esc(r.freq)} ${esc(r.band)}, 듣기">
      <div class="ch-freq"><b>${esc(r.freq)}</b><small>${esc(r.band)}</small></div>
      <div class="ch-info">
        <b>${esc(r.name)}${r.region ? `<em class="region-tag">${esc(r.region)}</em>` : ''}</b>
        <small>${esc(r.desc)}</small>
      </div>
      <div class="ch-side">
        <span class="ch-eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
        ${radioFavHTML(r)}
      </div>
    </div>`;
  }

  function renderRadios() {
    const list = $('#radioList');
    const groups = [];
    state.radios.forEach((r) => { if (!groups.includes(r.group)) groups.push(r.group); });
    let html = '';
    groups.forEach((g) => {
      const items = state.radios.filter((r) => r.group === g && (!state.radioFavOnly || state.radioFavs.has(r.id)));
      if (!items.length) return;
      html += `<div class="group-label">${esc(g)}</div>` + items.map(channelHTML).join('');
    });
    list.innerHTML = html;
    $('#emptyRadio').hidden = html !== '';
    $('#radioCount').textContent = `${state.radios.length}개`;
    $('#radioFavFilter').setAttribute('aria-pressed', String(state.radioFavOnly));
    updateChannelRows();
  }

  function updateChannelRows() {
    $$('#radioList .channel').forEach((row) => {
      const id = row.dataset.radio;
      row.classList.toggle('tuned', id === state.radioId);
      const live = state.mode === 'radio' && state.radioId === id && state.playing;
      row.classList.toggle('playing', live);
      const r = radioById(id);
      const star = $('.ch-star', row);
      if (r && star) {
        const fav = state.radioFavs.has(id);
        star.classList.toggle('on', fav);
        star.setAttribute('aria-pressed', String(fav));
      }
    });
  }

  function toggleRadioFav(id) {
    const on = !state.radioFavs.has(id);
    if (on) state.radioFavs.add(id); else state.radioFavs.delete(id);
    store.set('radioFavs', [...state.radioFavs]);
    toast(on ? '라디오 즐겨찾기에 담았어요' : '라디오 즐겨찾기에서 뺐어요');
    renderRadios();
  }

  function selectTuned(radioId) {
    const r = radioById(radioId); if (!r) return;
    state.radioId = radioId;
    store.set('lastRadio', radioId);
    updateTunerDisplay(r);
    refreshTuner();
  }

  // ═════════ 라디오 재생 (hls.js) ═════════
  function destroyHls() {
    if (hls) { try { hls.destroy(); } catch (e) {} hls = null; }
  }

  // 자체 프록시(보스 계정의 Cloudflare Worker) — KBS 공식 API에서 받은 방송 주소를 돌려준다.
  // KBS API 는 국내 회선에서만 service_url 을 채워 주므로, 프록시가 국내 엣지에서 조회·캐시한다.
  const KBS_PROXY_BASE = 'https://ongi-kbs-proxy.ongimusic.workers.dev';

  // ═════════ 구글 로그인 · 승인제 · 의견 · 관리 (2026-12-20) ═════════
  // 로그인: Google Identity Services(버튼) → ID 토큰 → Worker 가 구글 JWKS 로 검증 → 30일 세션(localStorage).
  // 승인 상태(pending/allowed/blocked)는 Worker(USER_KV)가 정하고, 앱은 /auth/me 로 다시 확인한다.
  // 노래(mp3)는 allowed 인 사용자만 /audio-token 을 받아 들을 수 있다. 라디오 12채널은 로그인 없이 그대로.
  const GOOGLE_CLIENT_ID = '874013469050-ffcvhk8e4l6niqb4l5a9i1kb30e2gm0t.apps.googleusercontent.com';
  const ADMIN_EMAIL = 'q01075121269@gmail.com';
  const auth = {
    session: null, exp: 0, user: null, checked: false,
    gsiPromise: null, gsiInit: false, prompted: false, refreshing: null, lastCheck: 0
  };
  const canPlaySongs = () => !!(auth.session && auth.user && auth.user.status === 'allowed');
  const isAdminUser = () => !!(auth.user && auth.user.role === 'admin' && auth.user.status === 'allowed');
  let lastTokenAttempt = 0;

  function loadSessionFromStore() {
    const s = store.get('session', null);
    if (s && typeof s.token === 'string' && s.token) {
      auth.session = s.token;
      auth.exp = Number(s.exp) || 0;
    }
  }

  async function api(path, opts) {
    const o = opts || {};
    const headers = {};
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    if (auth.session && o.auth !== false) headers['Authorization'] = 'Bearer ' + auth.session;
    let res;
    try {
      res = await fetch(`${AUDIO_PROXY_BASE}${path}`, {
        method: o.method || 'GET', headers,
        body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
        cache: 'no-store', credentials: 'omit'
      });
    } catch (e) {
      return { ok: false, status: 0, network: true, data: {} };
    }
    let data = {};
    try { data = await res.json(); } catch (e) {}
    if (!data || typeof data !== 'object') data = {};
    return { ok: res.ok && data.ok !== false, status: res.status, data };
  }

  function clearSession() {
    auth.session = null; auth.exp = 0; auth.user = null;
    store.set('session', null);
    audioToken = null; audioTokenPending = null;
  }

  function stopSongForAuth() {
    if (state.mode !== 'song') return;
    try { audio.pause(); audio.removeAttribute('src'); audio.load(); } catch (e) {}
    state.mode = null; state.songId = null; state.playing = false;
    if (state.playerOpen) closePlayer();
    refreshNowPlayingUI();
  }

  function fmtDateTime(tsSec) {
    if (!tsSec) return '';
    try {
      const d = new Date(tsSec * 1000);
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getMonth() + 1}.${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
    } catch (e) { return ''; }
  }

  // ── 화면 상태: 승인 전에는 노래 대신 게이트 카드 ──
  let adminCardsRendered = false;
  function syncAdminCardUI() {
    const admin = isAdminUser();
    if (admin === adminCardsRendered) return;
    adminCardsRendered = admin;
    if (state.songs.length) renderSongs();
    updateHiddenCount();
    if ($('#trashSheet') && $('#trashSheet').classList.contains('open')) renderTrash();
    if (admin) fetchServerHidden();
  }
  function refreshAuthUI(note) {
    syncAdminCardUI();
    const gate = $('#authGate'), body = $('#libraryBody');
    if (!gate || !body) return;
    const ok = canPlaySongs();
    gate.hidden = ok;
    body.hidden = !ok;

    const acctBar = $('#acctBar'), fbSec = $('#feedbackSection'), adminSec = $('#adminSection');
    if (ok) {
      acctBar.hidden = false;
      $('#acctName').textContent = auth.user.name || auth.user.email.split('@')[0];
      $('#acctEmail').textContent = auth.user.email;
      const badge = $('#acctBadge');
      badge.textContent = isAdminUser() ? '관리자' : '승인됨';
      badge.classList.toggle('admin', isAdminUser());
      fbSec.hidden = false;
      adminSec.hidden = !isAdminUser();
      if (isAdminUser()) loadAdmin();
      loadMyFeedback();
      requestAnimationFrame(paintCardWaves);
      if (!audioToken && !audioTokenPending && Date.now() - lastTokenAttempt > 10000) {
        lastTokenAttempt = Date.now();
        fetchAudioToken();
      } else if (audioToken && audioToken.exp * 1000 < Date.now() + 120000) fetchAudioToken(true);
      return;
    }

    acctBar.hidden = true; fbSec.hidden = true; adminSec.hidden = true;
    const kicker = $('#authKicker'), title = $('#authTitle'), text = $('#authText'), hint = $('#authHint');
    const gsi = $('#gsiButton'), retry = $('#authRetry'), logoutBtn = $('#authLogout');
    hint.hidden = true; hint.textContent = '';
    retry.hidden = true; logoutBtn.hidden = true; gsi.hidden = false; gsi.innerHTML = '';
    const st = auth.session && auth.user ? auth.user.status : null;

    if (auth.session && !auth.checked) {
      kicker.textContent = '확인 중';
      title.textContent = '로그인을 확인하고 있어요';
      text.textContent = '잠시만 기다려 주세요.';
      gsi.hidden = true;
    } else if (auth.session && !auth.user) {
      if (note === 'offline') {
        kicker.textContent = '연결 확인';
        title.textContent = '승인 상태를 확인하지 못했어요';
        text.textContent = '인터넷 연결을 확인한 뒤 [다시 확인]을 눌러 주세요.';
        retry.hidden = false; logoutBtn.hidden = false; gsi.hidden = true;
      } else {
        kicker.textContent = '로그인 필요';
        title.textContent = '다시 로그인해 주세요';
        text.textContent = '로그인이 끝났어요. 구글 계정으로 다시 들어가면 돼요.';
        logoutBtn.hidden = true;
      }
    } else if (st === 'pending') {
      kicker.textContent = '승인 대기';
      title.textContent = '보스 승인을 기다리는 중이에요';
      text.textContent = `신청한 계정: ${auth.user.email} · 보스가 승인하면 이 화면이 바로 노래 보관함으로 바뀌어요.`;
      gsi.hidden = true;
      retry.hidden = false; logoutBtn.hidden = false;
    } else if (st === 'blocked') {
      kicker.textContent = '이용 제한';
      title.textContent = '지금은 이용할 수 없어요';
      text.textContent = '보스가 이 계정의 이용을 막았어요. 문의는 보스에게 직접 해 주세요.';
      gsi.hidden = true;
      retry.hidden = true; logoutBtn.hidden = false;
    } else {
      kicker.textContent = '지인 승인제';
      title.textContent = '구글 계정으로 들어가기';
      text.textContent = '승인된 지인만 노래를 들을 수 있어요. 구글 계정으로 들어가면 보스 승인 뒤에 열려요.';
      renderGsiButton();
    }
  }

  // ── 최초 방문자용 구글 로그인 안내 팝업 ──
  // 비로그인 상태로 처음 들어온 사람에게 1회 자동으로 띄우고, [확인했어요]를 누르면 본 기록(localStorage)을 남긴다.
  // 로그인 게이트의 [처음 로그인 안내 다시 보기]로 언제든 다시 열 수 있다.
  const LOGIN_GUIDE_KEY = 'loginGuideSeen';
  let loginGuideAutoShown = false;
  let loginGuideReturnFocus = null;
  const loginGuideSeen = () => store.get(LOGIN_GUIDE_KEY, false) === true;

  function openLoginGuide() {
    const modal = $('#loginGuide');
    if (!modal || !modal.hidden) return;
    loginGuideReturnFocus = document.activeElement;
    modal.hidden = false;
    document.body.classList.add('guide-open');
    const okBtn = $('#loginGuideOk');
    if (okBtn) { try { okBtn.focus({ preventScroll: true }); } catch (e) { try { okBtn.focus(); } catch (e2) {} } }
  }

  function closeLoginGuide(save) {
    const modal = $('#loginGuide');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    document.body.classList.remove('guide-open');
    if (save !== false) store.set(LOGIN_GUIDE_KEY, true);
    const back = loginGuideReturnFocus;
    loginGuideReturnFocus = null;
    if (back && typeof back.focus === 'function' && document.contains(back)) {
      try { back.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  // 페이지를 열었을 때 비로그인 상태로 로그인 게이트가 보이고, 아직 안내를 본 적이 없을 때만 한 번 띄운다.
  function maybeAutoLoginGuide() {
    const gate = $('#authGate');
    if (loginGuideAutoShown) return;
    const verModal = $('#versionModal');
    if (verModal && !verModal.hidden) return; // 업데이트 안내·새 노래 소식 팝업을 닫은 뒤에 띄운다
    loginGuideAutoShown = true;
    if (auth.session || !gate || gate.hidden || loginGuideSeen()) return;
    openLoginGuide();
  }

  // ── 버전 표시 · 업데이트 안내 팝업 · 새 노래 소식 팝업 ──
  // 로그인 게이트 화면·로그인 후 화면 어느 쪽에서도 boot()에서 로그인 상태와 상관없이 띄운다.
  //  · 저장된 "이미 본 버전"이 없으면 현재 버전과 새 노래 소식을 팝업 없이 조용히 기록만 한다(첫 방문).
  //  · 저장값보다 현재 버전이 높으면 "버전 N 업데이트" 팝업을 띄우고, 닫으면 본 버전을 저장한다.
  //  · 확인하지 않은 새 노래 소식(NEW_SONGS)이 있으면 버전 번호 없는 "새 노래가 추가됐어요" 팝업을 띄운다(닫으면 본 날짜를 저장).
  //  · 푸터의 버전 버튼을 누르면 같은 모달로 전체 업데이트 내역을 연다(버전별 기능 + 새 노래 소식, 이때는 본 버전을 바꾸지 않는다).
  let versionReturnFocus = null;
  let versionModalMode = null; // 'notice' | 'songs' | 'history'
  const changelogNewestFirst = () => CHANGELOG.slice().sort((a, b) => b.version - a.version);
  const newSongsNewestFirst = () => NEW_SONGS.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const latestNewSongDate = () => { const list = newSongsNewestFirst(); return list.length ? String(list[0].date) : null; };
  const versionLabel = (n) => '버전 ' + n;
  const versionDateText = (d) => String(d || '').replace(/-/g, '.');

  // 버전 그룹(withHead → '버전 N' 배지)과 새 노래 소식 그룹(배지 없음 · 날짜만)이 같은 모양을 쓴다.
  function renderNoticeGroups(entries, withHead, badgeFn) {
    return entries.map((e) => {
      const badge = withHead && badgeFn ? badgeFn(e) : '';
      const head = '<div class="version-group-head">'
        + (badge ? '<span class="version-badge">' + esc(badge) + '</span>' : '')
        + '<span class="version-date">' + esc(versionDateText(e.date)) + '</span></div>';
      const items = (e.items || []).map((t) => '<li>' + esc(t) + '</li>').join('');
      return '<div class="version-group">' + head + '<ul class="version-items">' + items + '</ul></div>';
    }).join('');
  }

  function showVersionModal(modal) {
    versionReturnFocus = document.activeElement;
    modal.hidden = false;
    document.body.classList.add('version-open');
    const ok = $('#versionOk');
    if (ok) { try { ok.focus({ preventScroll: true }); } catch (e) { try { ok.focus(); } catch (e2) {} } }
  }

  function openVersionNotice(unseen) {
    const modal = $('#versionModal');
    if (!modal) return;
    const top = unseen[0];
    versionModalMode = 'notice';
    $('#versionKicker').textContent = '업데이트 안내';
    $('#versionTitle').textContent = versionLabel(top.version) + ' 업데이트';
    $('#versionDesc').textContent = unseen.length > 1 ? '확인하지 않은 업데이트 내용을 모두 보여 드려요.' : '이번 버전에서 달라진 내용이에요.';
    $('#versionList').innerHTML = renderNoticeGroups(unseen, unseen.length > 1, (e) => versionLabel(e.version));
    $('#versionOk').textContent = '확인';
    showVersionModal(modal);
  }

  // 새 노래 소식 팝업 — 버전 번호 없이, 추가된 노래 이름만 보여 준다.
  function openSongNotice(unseen) {
    const modal = $('#versionModal');
    if (!modal) return;
    versionModalMode = 'songs';
    $('#versionKicker').textContent = '새 노래 소식';
    $('#versionTitle').textContent = '새 노래가 추가됐어요';
    $('#versionDesc').textContent = '새로 들어온 노래를 확인해 보세요.';
    $('#versionList').innerHTML = renderNoticeGroups(unseen, false);
    $('#versionOk').textContent = '확인';
    showVersionModal(modal);
  }

  function openVersionHistory() {
    const modal = $('#versionModal');
    if (!modal) return;
    versionModalMode = 'history';
    $('#versionKicker').textContent = '업데이트 내역';
    $('#versionTitle').textContent = '온기 플레이어 업데이트 내역';
    $('#versionDesc').textContent = '기능이 바뀔 때만 버전이 올라갑니다. 새 노래 소식은 버전과 따로 모아 두었어요.';
    const verHTML = renderNoticeGroups(changelogNewestFirst(), true, (e) => versionLabel(e.version));
    const songHTML = NEW_SONGS.length
      ? '<p class="version-desc" role="heading" aria-level="3">새 노래 소식</p>' + renderNoticeGroups(newSongsNewestFirst(), false)
      : '';
    $('#versionList').innerHTML = verHTML + songHTML;
    $('#versionOk').textContent = '닫기';
    showVersionModal(modal);
  }

  // 확인하지 않은 새 노래 소식 — 저장한 날짜(songsSeen)보다 뒤에 추가된 항목
  function unseenSongEntries() {
    const list = newSongsNewestFirst();
    if (!list.length) return [];
    const saved = store.get(SONGS_SEEN_KEY, null);
    const seen = (typeof saved === 'string' && saved) ? saved : null;
    if (seen == null) return list; // 소식 기록이 없는 기존 사용자에게는 지금까지의 소식을 모두 보여 준다
    return list.filter((e) => String(e.date) > seen);
  }

  function closeVersionModal(save) {
    const modal = $('#versionModal');
    if (!modal || modal.hidden) return;
    const mode = versionModalMode;
    modal.hidden = true;
    versionModalMode = null;
    document.body.classList.remove('version-open');
    if (save !== false && mode === 'notice') store.set(VERSION_SEEN_KEY, APP_VERSION);
    if (save !== false && mode === 'songs') { const latest = latestNewSongDate(); if (latest) store.set(SONGS_SEEN_KEY, latest); }
    const back = versionReturnFocus;
    versionReturnFocus = null;
    if (back && typeof back.focus === 'function' && document.contains(back)) {
      try { back.focus({ preventScroll: true }); } catch (e) {}
    }
    if (mode === 'notice' || mode === 'songs') {
      // 기능 안내를 닫으면 확인하지 않은 새 노래 소식을 이어서 보여 주고, 그것도 없으면 로그인 안내로 넘어간다.
      if (mode === 'notice' && save !== false) {
        const unseenSongs = unseenSongEntries();
        if (unseenSongs.length) { openSongNotice(unseenSongs); return; }
      }
      maybeAutoLoginGuide();
    }
  }

  function initVersionUI() {
    const badge = $('#versionBadge');
    if (badge) badge.textContent = versionLabel(APP_VERSION);
    const btn = $('#versionBtn');
    if (btn) btn.setAttribute('aria-label', versionLabel(APP_VERSION) + ' · 업데이트 내역 보기');

    const saved = store.get(VERSION_SEEN_KEY, null);
    const seen = (typeof saved === 'number' && isFinite(saved)) ? saved : null;
    if (seen == null) {
      // 처음 온 사람: 지금 버전과 새 노래 소식을 조용히 기록만 한다(팝업 없음).
      store.set(VERSION_SEEN_KEY, APP_VERSION);
      const latest = latestNewSongDate();
      if (latest) store.set(SONGS_SEEN_KEY, latest);
      return;
    }
    if (seen > APP_VERSION) {
      // 저장값이 현재 버전보다 높으면 현재 버전으로 맞춘다(버전을 되돌릴 때 등).
      store.set(VERSION_SEEN_KEY, APP_VERSION);
    } else if (APP_VERSION > seen) {
      const unseen = changelogNewestFirst().filter((e) => e.version > seen);
      if (unseen.length) { openVersionNotice(unseen); return; }
    }
    // 기능 안내가 없으면 새 노래 소식(있으면)을 띄운다.
    const unseenSongs = unseenSongEntries();
    if (unseenSongs.length) openSongNotice(unseenSongs);
  }

  // ── 온기 초대하기 (초대 링크 · QR · 한 번에 보내기) ──
  // 로그인 여부와 상관없이 누구나 쓰는 소개용 창. 외부 서비스 없이 vendor/qrcode-generator.js로 QR을 그린다.
  const INVITE_URL = 'https://ongimusic.github.io/ongi-music-radio/';
  const INVITE_SHARE_TEXT = 'AI로 만든 노래와 인터넷 라디오를 한곳에서 듣는 온기 플레이어예요.';
  const INVITE_FILE_NAME = '온기-초대-QR.png';
  let inviteReturnFocus = null;
  let inviteCopyTimer = null;

  function renderInviteQr() {
    const cv = $('#inviteQr');
    if (!cv || cv.dataset.ready === '1') return;
    if (typeof qrcode !== 'function') return;
    try {
      const qr = qrcode(0, 'M');
      qr.addData(INVITE_URL);
      qr.make();
      const n = qr.getModuleCount();
      const quiet = 4, scale = 8; // 조용한 여백 4칸 · 모듈당 8px(정수 배율로 또렷하게)
      const size = (n + quiet * 2) * scale;
      cv.width = size; cv.height = size;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#000000';
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
      cv.dataset.ready = '1';
    } catch (e) {}
  }

  function inviteQrBlob() {
    return new Promise((resolve) => {
      const cv = $('#inviteQr');
      if (!cv || cv.dataset.ready !== '1' || typeof cv.toBlob !== 'function') { resolve(null); return; }
      try { cv.toBlob((b) => resolve(b || null), 'image/png'); } catch (e) { resolve(null); }
    });
  }

  function refreshInviteShareButton() {
    const shareBtn = $('#inviteShare'), copyBtn = $('#inviteCopy');
    const canShare = typeof navigator.share === 'function';
    if (shareBtn) shareBtn.hidden = !canShare;
    // 공유 시트를 못 쓰는 브라우저에서는 '링크 복사'를 주 버튼으로
    if (copyBtn) copyBtn.className = (canShare ? 'pill-btn' : 'gold-btn') + ' invite-btn';
  }

  function openInvite() {
    const modal = $('#inviteModal');
    if (!modal || !modal.hidden) return;
    renderInviteQr();
    refreshInviteShareButton();
    inviteReturnFocus = document.activeElement;
    modal.hidden = false;
    document.body.classList.add('invite-open');
    const closeBtn = $('#inviteClose');
    if (closeBtn) { try { closeBtn.focus({ preventScroll: true }); } catch (e) { try { closeBtn.focus(); } catch (e2) {} } }
  }

  function closeInvite() {
    const modal = $('#inviteModal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    document.body.classList.remove('invite-open');
    const back = inviteReturnFocus;
    inviteReturnFocus = null;
    if (back && typeof back.focus === 'function' && document.contains(back)) {
      try { back.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  async function copyInviteLink() {
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(INVITE_URL);
        ok = true;
      }
    } catch (e) {}
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = INVITE_URL;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0';
        document.body.appendChild(ta);
        ta.focus(); ta.select(); ta.setSelectionRange(0, INVITE_URL.length);
        ok = document.execCommand('copy');
        ta.remove();
      } catch (e) {}
    }
    if (!ok) { toast('복사하지 못했어요. 링크를 길게 눌러 복사해 주세요'); return; }
    const btn = $('#inviteCopy');
    if (btn) {
      const label = btn.dataset.label || btn.textContent;
      btn.dataset.label = label;
      btn.textContent = '복사했어요 ✓';
      clearTimeout(inviteCopyTimer);
      inviteCopyTimer = setTimeout(() => { btn.textContent = label; }, 2200);
    }
    toast('초대 링크를 복사했어요');
  }

  async function saveInviteQr() {
    renderInviteQr();
    const blob = await inviteQrBlob();
    if (!blob) { toast('QR 이미지를 만들지 못했어요'); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = INVITE_FILE_NAME;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 3000);
    toast('QR 이미지를 저장했어요');
  }

  async function shareInvite() {
    if (typeof navigator.share !== 'function') return;
    renderInviteQr();
    let file = null;
    try {
      const blob = await inviteQrBlob();
      if (blob && typeof File === 'function') {
        const f = new File([blob], INVITE_FILE_NAME, { type: 'image/png' });
        if (!navigator.canShare || navigator.canShare({ files: [f] })) file = f;
      }
    } catch (e) { file = null; }
    try {
      if (file) {
        // QR 이미지와 링크를 한 번에: 공유 시트에 사진 + 글(링크)이 함께 담긴다.
        await navigator.share({ files: [file], title: '온기 플레이어', text: INVITE_SHARE_TEXT + '\n' + INVITE_URL });
      } else {
        await navigator.share({ title: '온기 플레이어', text: INVITE_SHARE_TEXT, url: INVITE_URL });
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      if (file) {
        // 이미지 첨부가 막히는 공유 대상이면 링크만이라도 공유 시트로 보낸다.
        try { await navigator.share({ title: '온기 플레이어', text: INVITE_SHARE_TEXT, url: INVITE_URL }); return; }
        catch (err2) { if (err2 && err2.name === 'AbortError') return; }
      }
      toast('공유 창을 열지 못했어요. 링크 복사나 QR 저장을 이용해 주세요');
    }
  }

  // ── Google Identity Services ──
  function loadGsi() {
    if (window.google && window.google.accounts && window.google.accounts.id) return Promise.resolve(true);
    if (auth.gsiPromise) return auth.gsiPromise;
    auth.gsiPromise = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true; s.defer = true;
      s.onload = () => resolve(true);
      s.onerror = () => { auth.gsiPromise = null; resolve(false); };
      document.head.appendChild(s);
    });
    return auth.gsiPromise;
  }

  function renderGsiButton() {
    const slot = $('#gsiButton'), hint = $('#authHint');
    if (!slot) return;
    slot.innerHTML = '';
    loadGsi().then((loaded) => {
      const ok = loaded && window.google && window.google.accounts && google.accounts.id;
      if (!ok) {
        hint.hidden = false;
        hint.textContent = '구글 로그인 버튼을 불러오지 못했어요. 인터넷 연결을 확인한 뒤 [다시 확인]을 눌러 주세요.';
        return;
      }
      if (!auth.gsiInit) {
        try {
          google.accounts.id.initialize({
            client_id: GOOGLE_CLIENT_ID,
            callback: onGoogleCredential,
            auto_select: true,
            cancel_on_tap_outside: true,
            context: 'signin',
            ux_mode: 'popup',
            itp_support: true
          });
          auth.gsiInit = true;
        } catch (e) { auth.gsiInit = false; }
      }
      try {
        google.accounts.id.renderButton(slot, {
          type: 'standard', theme: 'filled_black', size: 'large', shape: 'pill',
          text: 'continue_with', locale: 'ko', width: 280
        });
      } catch (e) {}
      try {
        // 첫 1회 구글 계정을 고른 뒤에는 GSI 자동 선택으로 바로 들어올 수 있게 한 번만 요청한다.
        if (!auth.prompted) { auth.prompted = true; google.accounts.id.prompt(); }
      } catch (e) {}
    });
  }

  async function onGoogleCredential(resp) {
    const credential = resp && resp.credential;
    if (!credential) return;
    toast('구글 로그인을 확인하고 있어요…');
    const r = await api('/auth/google', { method: 'POST', body: { credential }, auth: false });
    if (!r.ok || typeof r.data.session !== 'string') {
      toast('구글 로그인을 확인하지 못했어요. 다시 시도해 주세요');
      refreshAuthUI();
      return;
    }
    auth.session = r.data.session;
    auth.exp = Number(r.data.expires) || 0;
    store.set('session', { token: auth.session, exp: auth.exp });
    audioToken = null; audioTokenPending = null;
    auth.user = r.data.user || null;
    auth.checked = true;
    auth.lastCheck = Date.now();
    refreshAuthUI();
    if (canPlaySongs()) toast(`${auth.user.name || '반가워요'}님, 들어오세요!`);
  }

  function refreshAuth(opts) {
    const o = opts || {};
    if (auth.refreshing) return auth.refreshing;
    auth.refreshing = (async () => {
      try {
        if (!auth.session) { auth.user = null; auth.checked = true; refreshAuthUI(); return; }
        if (auth.exp && auth.exp * 1000 < Date.now() + 30000) { clearSession(); auth.checked = true; refreshAuthUI(); return; }
        if (!o.silent) { auth.checked = false; refreshAuthUI(); }
        const r = await api('/auth/me');
        auth.lastCheck = Date.now();
        if (r.status === 401) { clearSession(); auth.checked = true; stopSongForAuth(); refreshAuthUI(); return; }
        if (r.network) { auth.checked = true; if (!auth.user) refreshAuthUI('offline'); return; }
        if (r.ok && r.data.user) {
          const prevStatus = auth.user ? auth.user.status : null;
          auth.user = r.data.user;
          auth.checked = true;
          if (prevStatus !== auth.user.status) { audioToken = null; audioTokenPending = null; }
          if (auth.user.status !== 'allowed') stopSongForAuth();
          if (prevStatus !== auth.user.status || !o.silent) refreshAuthUI();
        } else {
          auth.checked = true;
          refreshAuthUI();
        }
      } finally { auth.refreshing = null; }
    })();
    return auth.refreshing;
  }

  async function logoutAuth() {
    if (auth.session) { try { await api('/auth/logout', { method: 'POST', body: {} }); } catch (e) {} }
    clearSession();
    auth.checked = true;
    stopSongForAuth();
    refreshAuthUI();
    toast('로그아웃했어요. 라디오는 그대로 들을 수 있어요');
  }

  // ── 평가·개선 의견 ──
  function updateFbCount() {
    const t = $('#fbText'); if (!t) return;
    $('#fbCount').textContent = String(Array.from(t.value).length);
  }

  function fbItemHTML(it, admin) {
    const who = it.anon ? '익명' : (it.nick || it.authorName || '이름 없음');
    const meta = admin
      ? `<b>${esc(who)}</b><span class="fb-email">${esc(it.authorEmail || '')}</span><span>${esc(fmtDateTime(it.ts))}</span>`
      : `<b>${esc(who)}</b><span>${esc(fmtDateTime(it.ts))}</span>`;
    const del = admin ? `<button class="fb-del" type="button" data-act="fb-del" data-id="${esc(it.id)}">삭제</button>` : '';
    return `<div class="fb-item" data-id="${esc(it.id)}"><div class="fb-meta">${meta}${del}</div><p>${esc(it.text)}</p></div>`;
  }

  async function loadMyFeedback() {
    const wrap = $('#fbMineWrap'), box = $('#fbMine');
    if (!wrap || !box) return;
    const r = await api('/feedback/mine');
    if (!r.ok) { wrap.hidden = true; return; }
    const items = Array.isArray(r.data.items) ? r.data.items : [];
    wrap.hidden = items.length === 0;
    box.innerHTML = items.map((it) => fbItemHTML(it, false)).join('');
  }

  async function submitFeedback(e) {
    if (e) e.preventDefault();
    const textEl = $('#fbText'), nickEl = $('#fbNick'), btn = $('#fbSubmit');
    const text = textEl.value.trim();
    if (Array.from(text).length < 2) { toast('내용을 두 글자 이상 적어 주세요'); textEl.focus(); return; }
    const nick = nickEl.value.trim();
    btn.disabled = true;
    const r = await api('/feedback', { method: 'POST', body: { text, nick } });
    btn.disabled = false;
    if (!r.ok) {
      if (r.status === 401) { refreshAuth(); toast('다시 로그인해 주세요'); return; }
      if (r.status === 403) { refreshAuth({ silent: true }); toast('승인 상태가 바뀌었어요'); return; }
      if (r.status === 429) { toast('잠시 뒤에 다시 보내 주세요'); return; }
      if (r.data && r.data.error === 'too_long') { toast('1,000자까지 적을 수 있어요'); return; }
      toast('의견을 보내지 못했어요. 잠시 뒤 다시 시도해 주세요');
      return;
    }
    textEl.value = ''; updateFbCount();
    toast('의견을 보냈어요. 고마워요!');
    loadMyFeedback();
    if (isAdminUser()) loadAdmin();
  }

  // ── 관리자(보스) 전용: 승인·차단·삭제·의견 삭제 ──
  let adminLoading = false;
  async function loadAdmin() {
    if (!isAdminUser() || adminLoading) return;
    adminLoading = true;
    try {
      const [u, f] = await Promise.all([api('/admin/users'), api('/admin/feedback')]);
      if (u.status === 401) { refreshAuth({ silent: true }); return; }
      if (u.ok) renderAdminUsers(u.data);
      if (f.ok) renderAdminFeedback(f.data);
    } finally { adminLoading = false; }
  }

  function renderAdminUsers(data) {
    const users = Array.isArray(data.users) ? data.users : [];
    const pending = Number.isFinite(data.pending) ? data.pending : users.filter((x) => x.status === 'pending').length;
    $('#adminPendingCount').textContent = String(pending);
    $('#adminSummary').textContent = `대기 ${pending}명 · 전체 ${users.length}명 · 새 신청이 있으면 여기서 승인·차단해요.`;
    const box = $('#adminUsers');
    if (!users.length) { box.innerHTML = '<p class="u-none">아직 신청한 사람이 없어요.</p>'; return; }
    box.innerHTML = users.map((u) => {
      const adminRow = u.role === 'admin' || String(u.email || '').toLowerCase() === ADMIN_EMAIL;
      const st = adminRow ? 'admin' : u.status;
      const stLabel = adminRow ? '관리자(보스)' : ({ pending: '대기', allowed: '허용', blocked: '차단' }[u.status] || u.status);
      const btns = [];
      if (!adminRow) {
        if (u.status !== 'allowed') btns.push(`<button class="u-btn ok" type="button" data-act="user-status" data-sub="${esc(u.sub)}" data-status="allowed">승인</button>`);
        if (u.status !== 'blocked') btns.push(`<button class="u-btn warn" type="button" data-act="user-status" data-sub="${esc(u.sub)}" data-status="blocked">차단</button>`);
        if (u.status !== 'pending') btns.push(`<button class="u-btn" type="button" data-act="user-status" data-sub="${esc(u.sub)}" data-status="pending">허용 취소</button>`);
        btns.push(`<button class="u-btn danger" type="button" data-act="user-delete" data-sub="${esc(u.sub)}">삭제</button>`);
      }
      return `<div class="admin-user" data-sub="${esc(u.sub)}">
        <div class="admin-user-top"><b>${esc(u.name || '이름 없음')}</b><span class="u-status ${esc(st)}">${esc(stLabel)}</span>
        <span class="u-mail">${esc(u.email || '')}</span>
        <span class="u-time">신청 ${esc(fmtDateTime(u.createdAt) || '—')} · 최근 로그인 ${esc(fmtDateTime(u.lastLoginAt) || '—')}</span></div>
        ${btns.length ? `<div class="u-actions">${btns.join('')}</div>` : ''}
      </div>`;
    }).join('');
  }

  function renderAdminFeedback(data) {
    const items = Array.isArray(data.items) ? data.items : [];
    $('#adminFbCount').textContent = String(items.length);
    const box = $('#adminFb');
    box.innerHTML = items.length ? items.map((it) => fbItemHTML(it, true)).join('') : '<p class="fb-empty">아직 받은 의견이 없어요.</p>';
  }

  async function adminSetUserStatus(sub, status) {
    const r = await api('/admin/user', { method: 'POST', body: { sub, status } });
    if (!r.ok) {
      if (r.status === 401) { refreshAuth(); toast('관리자 권한을 확인하지 못했어요'); return; }
      toast('변경하지 못했어요'); return;
    }
    const label = { allowed: '승인했어요', blocked: '차단했어요', pending: '허용을 취소했어요' }[status] || '변경했어요';
    const nm = r.data.user && r.data.user.name ? `${r.data.user.name} 님을 ` : '';
    toast(`${nm}${label}`);
    loadAdmin();
  }

  async function adminDeleteUser(sub, email, name) {
    if (!window.confirm(`${name || email || '이 사용자'}의 기록과 보낸 의견을 모두 지울까요? 되돌릴 수 없어요.`)) return;
    const r = await api('/admin/user', { method: 'POST', body: { sub, action: 'delete' } });
    if (!r.ok) { toast('삭제하지 못했어요'); return; }
    toast('사용자 기록과 의견을 지웠어요');
    loadAdmin();
  }

  async function adminDeleteFeedback(id) {
    if (!window.confirm('이 의견을 지울까요? 되돌릴 수 없어요.')) return;
    const r = await api('/admin/feedback/delete', { method: 'POST', body: { id } });
    if (!r.ok) { toast('삭제하지 못했어요'); return; }
    toast('의견을 지웠어요');
    loadAdmin();
    loadMyFeedback();
  }

  // ═════════ 라디오 재생 (hls.js) ═════════

  // ── 온기 음원 중계 ──
  // mp3 는 공개 저장소에 두지 않고 같은 Worker(ongi-kbs-proxy)의 KV 에서 단기 토큰으로만 받는다.
  // 토큰은 메모리에만 두고(저장 안 함), 만료 전까지 재사용. 거절(403)·만료로 실패하면 한 번 새로 받아 재시도.
  const AUDIO_PROXY_BASE = KBS_PROXY_BASE;
  const AUDIO_TOKEN_SAFETY = 120; // 만료 2분 전부터 새로 발급
  let audioToken = null;          // { token, exp }
  let audioTokenPending = null;

  async function fetchAudioToken(force) {
    if (!auth.session) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!force && audioToken && audioToken.exp - AUDIO_TOKEN_SAFETY > nowSec) return audioToken.token;
    if (audioTokenPending) return audioTokenPending;
    lastTokenAttempt = Date.now();
    audioTokenPending = (async () => {
      try {
        const res = await fetch(`${AUDIO_PROXY_BASE}/audio-token`, {
          cache: 'no-store', credentials: 'omit',
          headers: { Authorization: 'Bearer ' + auth.session }
        });
        if (res.status === 401) {
          audioToken = null;
          refreshAuth({ silent: true });
          return null;
        }
        if (res.status === 403) {
          audioToken = null;
          // 승인 대기·차단으로 바뀐 경우 게이트 화면을 맞춘다(승인 상태인데 403 이면 반복 호출을 막는다).
          if (!auth.user || auth.user.status !== 'allowed') refreshAuth({ silent: true });
          return null;
        }
        if (!res.ok) return null;
        const j = await res.json();
        if (!j || j.ok === false || typeof j.token !== 'string') return null;
        const exp = Number.isFinite(j.expires) ? j.expires : nowSec + 3600;
        audioToken = { token: j.token, exp };
        return j.token;
      } catch (e) {
        return null;
      } finally {
        audioTokenPending = null;
      }
    })();
    return audioTokenPending;
  }

  // tracks.json 의 src("audio/gosaeng-gemini.mp3") 에서 파일명만 떼어 중계 주소를 만든다.
  function audioFileName(src) {
    const s = String(src || '');
    const i = s.lastIndexOf('/');
    return i >= 0 ? s.slice(i + 1) : s;
  }
  function proxiedAudioUrl(src, token) {
    return `${AUDIO_PROXY_BASE}/audio/${encodeURIComponent(audioFileName(src))}?t=${encodeURIComponent(token)}`;
  }

  async function kbsViaProxy(code) {
    try {
      const res = await fetch(`${KBS_PROXY_BASE}/kbs/${encodeURIComponent(code)}`, { cache: 'no-store' });
      if (!res.ok) return null;
      const j = await res.json();
      return (j && j.ok !== false && typeof j.url === 'string' && j.url) ? j.url : null;
    } catch (e) { return null; }
  }

  async function kbsDirect(code) {
    try {
      const res = await fetch(`https://cfpwwwapi.kbs.co.kr/api/v1/landing/live/channel_code/${code}`, { cache: 'no-store' });
      if (!res.ok) return null;
      const j = await res.json();
      const items = j.channel_item || [];
      const pick = items.find((i) => i.media_type === 'radio' && i.service_url) || items.find((i) => i.service_url);
      return (pick && pick.service_url) ? pick.service_url : null;
    } catch (e) { return null; }
  }

  async function resolveStreamUrl(r, attempt) {
    if (r.kind === 'fixed') {
      return (r.candidates && r.candidates[attempt]) || null;
    }
    if (r.kind === 'kbs' || r.kind === 'kbs-local') {
      // 1순위: 자체 프록시. 2순위: 방송사 공식 API 직접 조회(국내 회선).
      for (const code of (r.codes || [])) {
        const u = await kbsViaProxy(code);
        if (u) return u;
      }
      for (const code of (r.codes || [])) {
        const u = await kbsDirect(code);
        if (u) return u;
      }
      return null;
    }
    if (r.kind === 'sbs') {
      const [a, b] = r.sbs;
      try {
        const res = await fetch(`https://apis.sbs.co.kr/play-api/1.0/livestream/${a}/${b}?protocol=hls&ssl=Y`, { cache: 'no-store' });
        if (res.ok) {
          const txt = (await res.text()).trim();
          const m = txt.match(/https?:\/\/\S+/);
          if (m) return m[0];
        }
      } catch (e) {}
      return null;
    }
    return null;
  }

  function tuneIn(radioId) {
    const r = radioById(radioId || state.radioId); if (!r) return;
    const session = ++radioSession;
    destroyHls();
    try { audio.pause(); audio.removeAttribute('src'); audio.load(); } catch (e) {}
    audio.onerror = null;

    applyVolume();
    state.mode = 'radio';
    state.songId = null;
    state.radioId = r.id;
    store.set('lastRadio', r.id);
    state.radioLoading = true;
    state.radioError = false;
    state.playing = false;
    radioAttempt = 0;
    radioRetried = false;

    updateTunerDisplay(r);
    updateMediaSession();
    refreshNowPlayingUI();
    if (state.tab === 'radio') paintIdleFrames();

    resolveStreamUrl(r, 0).then((url) => {
      if (session !== radioSession) return;
      if (!url) { onRadioFail(session, r, 'no-url'); return; }
      attachStream(url, r, session);
    }).catch(() => { if (session === radioSession) onRadioFail(session, r, 'resolve'); });
  }

  function attachStream(url, r, session) {
    const Hls = window.Hls;
    const nativeHls = audio.canPlayType('application/vnd.apple.mpegurl') !== '';
    if (Hls && Hls.isSupported()) {
      try {
        destroyHls();
        hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: 30,
          manifestLoadingMaxRetry: 1,
          levelLoadingMaxRetry: 1,
          fragLoadingMaxRetry: 2
        });
        hls.loadSource(url);
        hls.attachMedia(audio);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (session !== radioSession) return;
          const p = audio.play();
          if (p && p.catch) p.catch((err) => { if (err && err.name !== 'AbortError') handlePlayError(err); });
        });
        hls.on(Hls.Events.ERROR, (ev, data) => {
          if (session !== radioSession) return;
          if (data && data.fatal) onRadioFail(session, r, (data && data.type) || 'hls');
        });
      } catch (e) {
        onRadioFail(session, r, 'hls-init');
      }
    } else if (nativeHls) {
      audio.onerror = () => { if (session === radioSession) onRadioFail(session, r, 'audio-error'); };
      audio.src = url;
      const p = audio.play();
      if (p && p.catch) p.catch((err) => { if (err && err.name !== 'AbortError') handlePlayError(err); });
    } else {
      onRadioFail(session, r, 'unsupported');
    }
  }

  function onRadioFail(session, r, reason) {
    if (session !== radioSession) return;
    destroyHls();
    if (r.kind === 'fixed' && r.candidates && radioAttempt + 1 < r.candidates.length) {
      radioAttempt += 1;
      attachStream(r.candidates[radioAttempt], r, session);
      return;
    }
    if (r.kind !== 'fixed' && !radioRetried) {
      radioRetried = true;
      state.radioLoading = true;
      refreshTuner();
      resolveStreamUrl(r, 0).then((url) => {
        if (session !== radioSession) return;
        if (url) attachStream(url, r, session);
        else finalRadioError(r);
      }).catch(() => { if (session === radioSession) finalRadioError(r); });
      return;
    }
    finalRadioError(r);
  }

  function finalRadioError(r) {
    destroyHls();
    try { audio.pause(); } catch (e) {}
    state.radioLoading = false;
    state.radioError = true;
    state.playing = false;
    refreshNowPlayingUI();
    paintIdleFrames();
    toast(`${r.name} 연결에 실패했어요. 다시 시도해 주세요.`);
  }

  function stopRadioPlayback() {
    radioSession++;
    destroyHls();
    try { audio.onerror = null; audio.pause(); audio.removeAttribute('src'); audio.load(); } catch (e) {}
    state.radioLoading = false;
    state.radioError = false;
    state.mode = null;
    state.playing = false;
    try {
      if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.playbackState = 'none';
      }
    } catch (e) {}
    refreshNowPlayingUI();
    paintIdleFrames();
  }

  function cancelRadioForSong() {
    radioSession++;
    destroyHls();
    state.radioLoading = false;
    state.radioError = false;
  }

  // ═════════ 노래 재생 ═════════
  function handlePlayError(err) {
    if (err && (err.name === 'AbortError' || err.code === 20)) return;
    if (err && err.name === 'NotAllowedError') { toast('재생 버튼을 한 번 더 눌러 주세요'); return; }
    if (state.mode === 'song') toast('노래를 재생하지 못했어요');
  }
  // 노래 소스 연결: 토큰을 받아 중계 주소로 설정한다. forceToken 이면 토큰을 새로 받는다.
  let songLoadSeq = 0;
  let songRetried = false;
  async function loadSongAudio(v, opts) {
    const { autoplay = false, forceToken = false, startAt = 0 } = opts || {};
    const seq = ++songLoadSeq;
    const token = await fetchAudioToken(forceToken);
    if (seq !== songLoadSeq) return; // 그 사이 다른 곡·버전으로 바뀜
    if (!token) {
      if (state.mode === 'song') {
        if (!canPlaySongs()) {
          toast('노래는 승인된 구글 계정으로 로그인한 뒤에 들을 수 있어요');
          if (state.tab !== 'library') switchTab('library');
        } else {
          toast('노래를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요');
        }
      }
      return;
    }
    audio.onerror = handleSongError;
    audio.src = proxiedAudioUrl(v.src, token);
    if (startAt > 0) {
      audio.addEventListener('loadedmetadata', () => {
        try { audio.currentTime = startAt; } catch (e) {}
      }, { once: true });
    }
    try { audio.load(); } catch (e) {}
    if (autoplay) {
      const p = audio.play();
      if (p && p.catch) p.catch(handlePlayError);
    }
  }

  function handleSongError() {
    if (state.mode !== 'song') return;
    const v = currentVersion();
    // 토큰 만료·거절 등으로 실패하면 새 토큰으로 딱 한 번 다시 시도한다.
    if (!songRetried && v) {
      songRetried = true;
      loadSongAudio(v, { autoplay: true, forceToken: true, startAt: audio.currentTime || 0 });
      return;
    }
    state.playing = false;
    refreshNowPlayingUI();
    toast('노래를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요');
  }

  function playSongId(id, queue) {
    if (!canPlaySongs()) {
      toast('노래는 승인된 구글 계정으로 로그인한 뒤에 들을 수 있어요');
      if (state.tab !== 'library') switchTab('library');
      refreshAuth({ silent: true });
      return;
    }
    const s = songById(id); if (!s) return;
    if (state.mode === 'radio') cancelRadioForSong();
    applyVolume();
    state.mode = 'song';
    state.queue = (queue && queue.length) ? queue.slice() : buildQueue(id);
    state.songId = id;
    const v = selectedVersion(s);
    state.versionId = v.id;
    songRetried = false;
    loadSongAudio(v, { autoplay: true });
    updateMediaSession();
    refreshNowPlayingUI();
    updateTimeUI();
  }

  function togglePlay() {
    if (state.mode === 'song') {
      if (!canPlaySongs()) { stopSongForAuth(); refreshAuth({ silent: true }); return; }
      if (audio.paused || audio.ended) { const p = audio.play(); if (p && p.catch) p.catch(handlePlayError); }
      else audio.pause();
    } else if (state.mode === 'radio') {
      if (state.playing || state.radioLoading) stopRadioPlayback();
      else tuneIn(state.radioId);
    }
  }

  function nextTrack() {
    if (state.mode !== 'song') return;
    const q = state.queue;
    if (!q.length) return;
    const i = q.indexOf(state.songId);
    if (i >= 0 && i + 1 < q.length) { playSongId(q[i + 1], q); return; }
    if (i < 0) { playSongId(q[0], q); return; } // 지금 곡이 새 목록에 없으면 새 목록 처음부터
    // 목록 끝
    if (state.repeat === 'all') {
      if (state.shuffle) {
        const nq = reshuffleForNextCycle();
        if (nq.length) playSongId(nq[0], nq);
      } else {
        playSongId(q[0], q);
      }
    }
  }
  function prevTrack() {
    if (state.mode !== 'song') return;
    if (audio.currentTime > 3) { try { audio.currentTime = 0; } catch (e) {} return; }
    const q = state.queue;
    if (!q.length) { try { audio.currentTime = 0; } catch (e) {} return; }
    const i = q.indexOf(state.songId);
    let prevId = null;
    if (i > 0) prevId = q[i - 1];
    else if (state.repeat === 'all') prevId = q[q.length - 1];
    if (prevId && prevId !== state.songId) playSongId(prevId, q);
    else { try { audio.currentTime = 0; } catch (e) {} }
  }

  function selectVersion(songId, vid) {
    const s = songById(songId); if (!s) return;
    const v = versionOf(s, vid);
    state.versionSel[songId] = v.id;
    store.set('versions', state.versionSel);
    if (state.mode === 'song' && state.songId === songId) {
      const wasPlaying = state.playing;
      state.versionId = v.id;
      songRetried = false;
      loadSongAudio(v, { autoplay: wasPlaying });
      updateMediaSession();
      if ($('#lyricsPanel').classList.contains('open')) renderLyrics();
      updateTimeUI();
    }
    refreshSongCards();
    refreshPlayer(true);
    toast(`${verDisplay(v)} 버전으로 바꿨어요`);
    paintCardWaves();
    if (state.playerOpen) { renderPlayerLyrics(true); updateLyrics(true); }
  }

  // ═════════ 재생 방식: 반복 · 무작위 ═════════
  const REPEAT_SEQ = ['off', 'all', 'one'];
  const REPEAT_LABEL = { off: '반복 없음', all: '전체 반복', one: '한 곡 반복' };
  function refreshPlayModeUI() {
    const rb = $('#btnRepeat');
    const sb = $('#btnShuffle');
    const radio = state.mode === 'radio'; // 라디오 재생 중에는 숨긴다
    if (rb) {
      rb.hidden = radio;
      const mode = state.repeat;
      const use = rb.querySelector('use');
      if (use) use.setAttribute('href', mode === 'one' ? '#i-repeat1' : '#i-repeat');
      rb.classList.toggle('on', mode !== 'off');
      rb.classList.toggle('one', mode === 'one');
      const next = REPEAT_LABEL[REPEAT_SEQ[(REPEAT_SEQ.indexOf(mode) + 1) % REPEAT_SEQ.length]];
      const label = `${REPEAT_LABEL[mode]} — 누르면 ${next}`;
      rb.setAttribute('aria-label', label);
      rb.title = label;
    }
    if (sb) {
      sb.hidden = radio;
      sb.classList.toggle('on', !!state.shuffle);
      const label = state.shuffle ? '무작위 재생 — 누르면 순서대로 재생' : '순서대로 재생 — 누르면 무작위 재생';
      sb.setAttribute('aria-label', label);
      sb.title = label;
    }
  }
  function cycleRepeat() {
    if (state.mode === 'radio') return;
    state.repeat = REPEAT_SEQ[(REPEAT_SEQ.indexOf(state.repeat) + 1) % REPEAT_SEQ.length];
    store.set('repeat', state.repeat);
    refreshPlayModeUI();
    toast(state.repeat === 'off' ? '반복을 껐어요' : `${REPEAT_LABEL[state.repeat]}으로 바꿨어요`);
  }
  function toggleShuffle() {
    if (state.mode === 'radio') return;
    state.shuffle = !state.shuffle;
    store.set('shuffle', state.shuffle);
    state.queue = state.songId ? buildQueue(state.songId) : filteredSongs().map((s) => s.id);
    refreshPlayModeUI();
    toast(state.shuffle ? '무작위 재생으로 바꿨어요' : '순서대로 재생으로 바꿨어요');
  }

  // ═════════ 지금 재생 중 UI ═════════
  function refreshNowPlayingUI() {
    refreshMini();
    refreshNowBar();
    refreshSongCards();
    refreshPlayer(false);
    refreshTuner();
    refreshPlayModeUI();
    updateMediaSessionState();
    paintCardWaves();
  }

  // 상단바 아래 '지금 듣는 중' 띠 — 실제로 재생 중일 때만 보인다.
  function refreshNowBar() {
    const bar = $('#nowBar');
    if (!bar) return;
    const playingNow = state.playing && (state.mode === 'song' || state.mode === 'radio');
    if (!playingNow) { bar.hidden = true; return; }
    if (state.mode === 'song') {
      const s = currentSong(), v = currentVersion();
      if (!s || !v) { bar.hidden = true; return; }
      $('#nowBarTitle').textContent = s.title;
      $('#nowBarSub').textContent = `${verDisplay(v)} 버전`;
      bar.setAttribute('aria-label', `지금 듣는 중: ${s.title} — 재생 화면 열기`);
    } else {
      const r = radioById(state.radioId);
      if (!r) { bar.hidden = true; return; }
      $('#nowBarTitle').textContent = r.name;
      $('#nowBarSub').textContent = `${r.freq} ${r.band} · 지금 방송 중`;
      bar.setAttribute('aria-label', `지금 듣는 중: ${r.name} — 라디오 화면 열기`);
    }
    bar.hidden = false;
  }

  function miniSubText() {
    if (state.mode === 'song') {
      const v = currentVersion();
      const dur = audioDur(), cur = audio.currentTime || 0;
      return v ? `${verDisplay(v)} 버전 · ${fmt(cur)} / ${fmt(dur)}` : `${fmt(cur)} / ${fmt(dur)}`;
    }
    const r = radioById(state.radioId); if (!r) return '';
    if (state.radioLoading) return `${r.freq} MHz · 연결 중…`;
    if (state.radioError) return `${r.freq} MHz · 연결 실패`;
    if (state.playing) return `${r.freq} MHz · 지금 방송 중`;
    return `${r.freq} MHz · 일시정지됨`;
  }

  function refreshMini() {
    const mini = $('#mini');
    const show = (state.mode === 'song' && state.songId) || state.mode === 'radio';
    mini.hidden = !show;
    if (!show) return;
    const cover = $('#miniCover');
    if (state.mode === 'song') {
      const s = currentSong(); if (!s) { mini.hidden = true; return; }
      mini.classList.remove('radio');
      mini.style.setProperty('--a', s.palette[0]);
      mini.style.setProperty('--b', s.palette[1]);
      cover.innerHTML = '<svg class="ic"><use href="#i-note"></use></svg>';
      $('#miniTitle').textContent = s.title;
      $('#miniSub').textContent = miniSubText();
      setUse('#miniMain use', state.playing ? '#i-pause' : '#i-play');
      $('#miniNext').hidden = false;
      $('#miniMain').setAttribute('aria-label', state.playing ? '일시정지' : '재생');
    } else {
      const r = radioById(state.radioId); if (!r) { mini.hidden = true; return; }
      mini.classList.add('radio');
      mini.style.setProperty('--a', '#ffd08a');
      mini.style.setProperty('--b', '#ff6b52');
      cover.innerHTML = '<svg class="ic"><use href="#i-radio"></use></svg>';
      $('#miniTitle').textContent = r.name;
      $('#miniSub').textContent = miniSubText();
      const stopIcon = state.playing || state.radioLoading;
      setUse('#miniMain use', stopIcon ? '#i-stop' : '#i-play');
      $('#miniNext').hidden = true;
      $('#miniMain').setAttribute('aria-label', stopIcon ? '라디오 끄기' : '라디오 켜기');
    }
  }

  function updateTimeUI() {
    if (state.mode !== 'song') return;
    const dur = audioDur();
    const cur = audio.currentTime || 0;
    $('#curTime').textContent = fmt(cur);
    $('#durTime').textContent = fmt(dur);
    const pct = dur > 0 ? Math.min(1, cur / dur) : 0;
    const seek = $('#seek');
    if (!seekDragging) {
      seek.value = String(Math.round(pct * 1000));
      seek.style.setProperty('--p', (pct * 100).toFixed(1) + '%');
    }
    $('#miniBar').style.width = (pct * 100).toFixed(1) + '%';
    const sub = $('#miniSub');
    if (sub && state.mode === 'song') {
      const v = currentVersion();
      sub.textContent = v ? `${verDisplay(v)} 버전 · ${fmt(cur)} / ${fmt(dur)}` : `${fmt(cur)} / ${fmt(dur)}`;
    }
  }

  // ═════════ 전체 재생 화면 ═════════
  let playerKey = '';
  function refreshPlayerStar() {
    const s = currentSong();
    const b = $('#playerStar');
    if (!s) return;
    const fav = state.favs.has(s.id);
    b.classList.toggle('on', fav);
    b.setAttribute('aria-pressed', String(fav));
  }

  function refreshPlayer(force) {
    if (state.mode !== 'song') return;
    const s = currentSong(); if (!s) return;
    const v = selectedVersion(s);
    const p = $('#player');
    p.style.setProperty('--a', s.palette[0]);
    p.style.setProperty('--b', s.palette[1]);
    $('#playerTitle').textContent = s.title;
    const members = vocalMembers(v);
    // 가사 화면을 열기 전에 뒷배경 화보를 미리 받아 둔다(깜빡임 방지).
    const lbg = lyricsBackground(v);
    if (lbg) { const pre = new Image(); pre.src = lbg.src; }
    applyLyricsBg(p, lbg);   // 메인 재생 화면 아트 배경 (화보 없으면 기존 배경 그대로)
    const pv = $('#playerVocal');
    if (pv) {
      pv.innerHTML = members.length ? `${vocalAvatarsHTML(v, 'lg')}${vocalBadgeHTML(v)}` : '';
      pv.hidden = !members.length;
    }
    $('#playerSub').textContent = [verShort(v), 'AI 곡', s.category, fmt(v.duration)].filter(Boolean).join(' · ');
    const key = s.id + ':' + v.id;
    if (force || key !== playerKey) {
      playerKey = key;
      $('#playerVers').innerHTML = shownVersions(s).map((x) => {
        const active = x.id === v.id;
        return `<button class="ver-pill ${active ? 'active' : ''}" type="button" data-act="pver" data-ver="${esc(x.id)}" aria-pressed="${active}">${esc(x.label)}${x.sub ? `<small>${esc(x.sub)}</small>` : ''}${x.badge ? `<span class="draft">${esc(x.badge)}</span>` : ''}</button>`;
      }).join('');
    }
    refreshPlayerStar();
    setUse('#btnPlay use', state.playing ? '#i-pause' : '#i-play');
    $('#btnPlay').setAttribute('aria-label', state.playing ? '일시정지' : '재생');
    // 실시간 자막(곡·버전이 바뀔 때만 다시 그림)
    renderPlayerLyrics(false);
    // 가사 창이 열려 있으면 곡·버전이 바뀔 때만 다시 그린다(스크롤 유지)
    if ($('#lyricsPanel').classList.contains('open') && lyricsKey !== key) renderLyrics();
  }

  function openPlayer() {
    if (state.mode !== 'song') return;
    state.playerOpen = true;
    const p = $('#player');
    p.classList.add('open');
    p.setAttribute('aria-hidden', 'false');
    refreshPlayer(true);
    requestAnimationFrame(() => { updateLyrics(true); kick(); });
  }
  function closePlayer() {
    closeLyrics();
    state.playerOpen = false;
    const p = $('#player');
    p.classList.remove('open');
    p.setAttribute('aria-hidden', 'true');
  }

  let lyricsKey = '';
  function renderLyrics() {
    const s = currentSong(); if (!s) return;
    const v = selectedVersion(s);
    lyricsKey = s.id + ':' + v.id;
    $('#lyricsTitle').textContent = s.title;
    $('#lyricsVer').textContent = `${vocalText(v) ? vocalText(v) + ' · ' : ''}${v.label} 버전${v.sub ? ' · ' + v.sub : ''}`;
    // 보컬 캐릭터 화보 뒷배경(하루·이든·강산). 미상이면 has-bg 를 빼 기존 어두운 배경으로 둔다.
    applyLyricsBg($('#lyricsPanel'), lyricsBackground(v));
    const lyricSecs = Array.isArray(v.lyrics) ? v.lyrics : [];
    if (!lyricSecs.length) {
      // 가사 원본이 없는 버전(제미나이 AI 생성 캐럴 등): 빈 화면 대신 안내 문구
      $('#lyricsBody').innerHTML = `<div class="ly-sec"><p class="ly-line">${esc(v.lyricsNote || '가사 미등록')}</p></div>`;
    } else {
      $('#lyricsBody').innerHTML = lyricSecs.map((sec) => {
        const chorus = sec.label.includes('후렴') ? 'chorus' : '';
        return `<div class="ly-sec ${chorus}"><span class="ly-label">${esc(sec.label)}</span>${sec.lines.map((l) => `<p class="ly-line">${esc(l)}</p>`).join('')}</div>`;
      }).join('');
    }
    $('#lyricsBody').scrollTop = 0;
  }
  function openLyrics() {
    renderLyrics();
    const pn = $('#lyricsPanel');
    pn.classList.add('open');
    pn.setAttribute('aria-hidden', 'false');
    $('#btnLyrics').setAttribute('aria-expanded', 'true');
  }
  function closeLyrics() {
    const pn = $('#lyricsPanel');
    pn.classList.remove('open');
    pn.setAttribute('aria-hidden', 'true');
    $('#btnLyrics').setAttribute('aria-expanded', 'false');
  }

  // ═════════ Media Session ═════════
  function updateMediaSession() {
    if (!('mediaSession' in navigator)) return;
    try {
      const ms = navigator.mediaSession;
      const icon = (size) => new URL('icons/icon-' + size + '.png', location.href).href;
      if (state.mode === 'song') {
        const s = currentSong(), v = currentVersion(); if (!s || !v) return;
        ms.metadata = new MediaMetadata({
          title: s.title,
          artist: `AI 노래 · ${verDisplay(v)}`,
          album: '온기 플레이어 — 노래 보관함',
          artwork: [
            { src: icon(192), sizes: '192x192', type: 'image/png' },
            { src: icon(512), sizes: '512x512', type: 'image/png' }
          ]
        });
      } else if (state.mode === 'radio') {
        const r = radioById(state.radioId); if (!r) return;
        ms.metadata = new MediaMetadata({
          title: `${r.name} ${r.freq} ${r.band}`,
          artist: '인터넷 라디오 · 지금 방송 중',
          album: '온기 플레이어 — 라디오',
          artwork: [{ src: icon(512), sizes: '512x512', type: 'image/png' }]
        });
      }
    } catch (e) {}
  }
  function updateMediaSessionState() {
    if (!('mediaSession' in navigator)) return;
    try { navigator.mediaSession.playbackState = state.playing ? 'playing' : 'paused'; } catch (e) {}
    updatePositionState();
  }
  function updatePositionState() {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    try {
      if (state.mode === 'song' && isFinite(audio.duration) && audio.duration > 0) {
        navigator.mediaSession.setPositionState({
          duration: audio.duration,
          playbackRate: audio.playbackRate || 1,
          position: Math.min(audio.currentTime || 0, audio.duration)
        });
      }
    } catch (e) {}
  }
  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const safe = (action, handler) => { try { ms.setActionHandler(action, handler); } catch (e) {} };
    safe('play', () => {
      if (state.mode === 'song') { const p = audio.play(); if (p && p.catch) p.catch(handlePlayError); }
      else if (state.mode === 'radio') tuneIn(state.radioId);
    });
    safe('pause', () => {
      if (state.mode === 'radio') { try { audio.pause(); } catch (e) {} }
      else if (state.mode === 'song') audio.pause();
    });
    safe('stop', () => {
      if (state.mode === 'radio') stopRadioPlayback();
      else if (state.mode === 'song') { audio.pause(); try { audio.currentTime = 0; } catch (e) {} }
    });
    safe('previoustrack', () => { if (state.mode === 'song') prevTrack(); });
    safe('nexttrack', () => { if (state.mode === 'song') nextTrack(); });
    safe('seekto', (d) => { if (state.mode === 'song' && d && typeof d.seekTime === 'number') { try { audio.currentTime = d.seekTime; } catch (e) {} } });
    safe('seekbackward', (d) => { if (state.mode === 'song') { try { audio.currentTime = Math.max(0, audio.currentTime - ((d && d.seekOffset) || 10)); } catch (e) {} } });
    safe('seekforward', (d) => { if (state.mode === 'song') { try { audio.currentTime = Math.min(audioDur(), audio.currentTime + ((d && d.seekOffset) || 10)); } catch (e) {} } });
  }

  // ═════════ 오디오 이벤트 ═════════
  let seekDragging = false;
  let lastPosTick = 0;

  function onPlayStateChange() {
    state.playing = !!state.mode && !audio.paused && !audio.ended;
    if (state.mode === 'radio' && state.playing) { state.radioLoading = false; state.radioError = false; }
    refreshNowPlayingUI();
    if (state.playing) { kick(); } else { paintIdleFrames(); }
  }

  function bindAudio() {
    audio.addEventListener('play', onPlayStateChange);
    audio.addEventListener('playing', () => {
      if (state.mode === 'radio') { state.radioLoading = false; state.radioError = false; }
      onPlayStateChange();
    });
    audio.addEventListener('pause', onPlayStateChange);
    audio.addEventListener('ended', () => {
      state.playing = false;
      if (state.mode !== 'song') return;
      // 한 곡 반복은 audio.loop 대신 ended에서 같은 곡을 처음부터 다시 튼다(Media Session·자막과 어긋나지 않게)
      if (state.repeat === 'one') {
        try { audio.currentTime = 0; } catch (e) {}
        const p = audio.play();
        if (p && p.catch) p.catch(handlePlayError);
        return;
      }
      nextTrack();
    });
    audio.addEventListener('timeupdate', () => {
      if (state.mode !== 'song') return;
      updateTimeUI();
      if (state.playerOpen) updateLyrics(false);
      paintCardWaves();
      const now = performance.now();
      if (now - lastPosTick > 1000) { lastPosTick = now; updatePositionState(); }
    });
    audio.addEventListener('durationchange', () => { if (state.mode === 'song') updateTimeUI(); });
    audio.addEventListener('loadedmetadata', () => { if (state.mode === 'song') updateTimeUI(); });
    // 노래 오류는 loadSongAudio 가 건 audio.onerror = handleSongError 하나로만 처리한다(중복 방지).
  }

  // ═════════ 탭 전환 ═════════
  function switchTab(tab) {
    state.tab = tab;
    $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $('#viewLibrary').classList.toggle('active', tab === 'library');
    $('#viewRadio').classList.toggle('active', tab === 'radio');
    $('#tabIndicator').style.setProperty('--x', tab === 'radio' ? '100%' : '0%');
    if (tab === 'radio') requestAnimationFrame(() => drawRadioWave(performance.now()));
    if (state.playing) kick();
  }

  // ═════════ 이벤트 연결 ═════════
  function bindUI() {
    // 칩
    $('#catChips').addEventListener('click', (e) => {
      const b = e.target.closest('.chip'); if (!b) return;
      state.filter = b.dataset.filter;
      renderSongs();
      if (state.tab !== 'library') switchTab('library');
    });

    // 검색 (제목·가수·장르·분위기 부분 일치, 대소문자·공백 무시)
    $('#searchInput').addEventListener('input', (e) => {
      state.query = e.target.value;
      $('#searchClear').hidden = !state.query;
      renderSongs();
    });
    $('#searchInput').addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && e.target.value) { e.preventDefault(); $('#searchClear').click(); }
    });
    $('#searchClear').addEventListener('click', () => {
      const inp = $('#searchInput');
      inp.value = ''; state.query = '';
      $('#searchClear').hidden = true;
      renderSongs();
      inp.focus();
    });

    // 가수 필터 칩
    $('#artistChips').addEventListener('click', (e) => {
      const b = e.target.closest('.chip'); if (!b) return;
      state.artist = b.dataset.artist || 'all';
      renderSongs();
      if (state.tab !== 'library') switchTab('library');
    });

    // 즐겨찾기 모아 듣기
    $('#favPlayBtn').addEventListener('click', () => {
      const q = filteredSongs().map((s) => s.id);
      if (!q.length) return;
      playSongId(q[0], q);
      openPlayer();
    });

    // 노래 카드 (위임)
    $('#songList').addEventListener('click', (e) => {
      const card = e.target.closest('.song-card'); if (!card) return;
      const id = card.dataset.song;
      const actEl = e.target.closest('[data-act]');
      if (!actEl) return;
      const act = actEl.dataset.act;
      if (act === 'fav') { toggleFav(id); return; }
      if (act === 'hide') { handleHideClick(id); return; }
      if (act === 'ver') { selectVersion(id, actEl.dataset.ver); return; }
      if (act === 'play') {
        if (state.mode === 'song' && state.songId === id) togglePlay();
        else playSongId(id, defaultQueue(id));
        return;
      }
      if (act === 'open') {
        if (!(state.mode === 'song' && state.songId === id)) playSongId(id, defaultQueue(id));
        openPlayer();
        return;
      }
    });
    $('#songList').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const openEl = e.target.closest('[data-act="open"]'); if (!openEl) return;
      e.preventDefault();
      const card = openEl.closest('.song-card'); const id = card.dataset.song;
      if (!(state.mode === 'song' && state.songId === id)) playSongId(id, defaultQueue(id));
      openPlayer();
    });

    // 상단 숨긴 곡
    $('#btnTrash').addEventListener('click', openTrash);
    $('#trashClose').addEventListener('click', closeTrash);
    $('#trashBackdrop').addEventListener('click', closeTrash);
    $('#trashList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const item = b.closest('.trash-item'); if (!item) return;
      if (b.dataset.act === 'restore') restoreSong(item.dataset.song);
      else if (b.dataset.act === 'restore-server') adminSetTrackHidden(item.dataset.song, false);
    });

    // 온기 초대하기 (상단 버튼 · 링크 복사 · QR 저장 · 한 번에 보내기)
    $('#btnInvite').addEventListener('click', openInvite);
    $('#inviteClose').addEventListener('click', closeInvite);
    $('#inviteModal').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeInvite(); });
    $('#inviteCopy').addEventListener('click', copyInviteLink);
    $('#inviteSaveQr').addEventListener('click', saveInviteQr);
    $('#inviteShare').addEventListener('click', shareInvite);
    document.addEventListener('keydown', (e) => {
      const modal = $('#inviteModal');
      if (!modal || modal.hidden) return;
      if (e.key === 'Escape') { e.preventDefault(); closeInvite(); return; }
      if (e.key !== 'Tab') return;
      const f = $$('button:not([hidden]), a[href], [tabindex]:not([tabindex="-1"])', modal).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });

    // 하단 탭
    $$('.tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

    // 상단 '지금 듣는 중' 띠 — 노래면 전체 재생 화면, 라디오면 라디오 탭으로
    $('#nowBar').addEventListener('click', () => {
      if (state.mode === 'song') openPlayer();
      else if (state.mode === 'radio') {
        if (state.tab !== 'radio') switchTab('radio');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });

    // 미니 플레이어
    $('#mini').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) {
        if (state.mode === 'song') openPlayer(); else if (state.mode === 'radio') switchTab('radio');
        return;
      }
      if (btn.id === 'miniMute') { toggleMute(); return; }
      if (btn.id === 'miniMain') {
        if (state.mode === 'song') togglePlay();
        else if (state.mode === 'radio') { if (state.playing || state.radioLoading) stopRadioPlayback(); else tuneIn(state.radioId); }
        return;
      }
      if (btn.id === 'miniNext') { if (state.mode === 'song') nextTrack(); return; }
    });

    // 전체 재생 화면
    $('#playerClose').addEventListener('click', closePlayer);
    $('#playerStar').addEventListener('click', () => { if (state.songId) toggleFav(state.songId); });
    $('#btnPlay').addEventListener('click', togglePlay);
    $('#btnPrev').addEventListener('click', prevTrack);
    $('#btnNext').addEventListener('click', nextTrack);
    $('#btnRepeat').addEventListener('click', cycleRepeat);
    $('#btnShuffle').addEventListener('click', toggleShuffle);
    $('#playerVers').addEventListener('click', (e) => {
      const b = e.target.closest('[data-act="pver"]'); if (!b || !state.songId) return;
      selectVersion(state.songId, b.dataset.ver);
    });
    $('#btnLyrics').addEventListener('click', () => {
      if ($('#lyricsPanel').classList.contains('open')) closeLyrics(); else openLyrics();
    });
    $('#lyricsClose').addEventListener('click', closeLyrics);

    // 실시간 자막: 전주·간주·가사 줄은 메인 재생 화면 하단에 2~3줄로 흐른다.
    // (글자 크기는 .player 의 --ly-size 변수 하나로 조정)

    // 볼륨 · 음소거 (전체 재생 화면 · 라디오 튜너 공용)
    $$('[data-vol-group]').forEach((g) => {
      const btn = $('.vol-btn', g);
      const range = $('.vol-range', g);
      if (btn) btn.addEventListener('click', toggleMute);
      if (range) range.addEventListener('input', () => setVolumePct(range.value));
    });

    // 진행 막대
    const seek = $('#seek');
    seek.addEventListener('input', () => {
      seekDragging = true;
      const dur = audioDur();
      const t = dur * (Number(seek.value) / 1000);
      $('#curTime').textContent = fmt(t);
      seek.style.setProperty('--p', (Number(seek.value) / 10).toFixed(1) + '%');
    });
    seek.addEventListener('change', () => {
      const dur = audioDur();
      let t = dur * (Number(seek.value) / 1000);
      // 맨 끝까지 끌면 정확히 duration 에 닿아 ended 이벤트가 안 오는 경우가 있어 살짝 앞에서 끝나게 한다
      if (dur > 0 && t > dur - 0.25) t = Math.max(0, dur - 0.25);
      try { audio.currentTime = t; } catch (e) {}
      seekDragging = false;
      updateTimeUI();
      if (state.playerOpen) updateLyrics(true);
    });

    // 라디오: 튜너 버튼
    $('#tnPlay').addEventListener('click', () => {
      if (state.mode === 'radio' && (state.playing || state.radioLoading)) stopRadioPlayback();
      else tuneIn(state.radioId);
    });
    $('#tnPrev').addEventListener('click', () => stepRadio(-1));
    $('#tnNext').addEventListener('click', () => stepRadio(1));
    $('#tnRetry').addEventListener('click', () => tuneIn(state.radioId));

    // 라디오: 즐겨찾기 필터
    $('#radioFavFilter').addEventListener('click', () => {
      state.radioFavOnly = !state.radioFavOnly;
      renderRadios();
    });

    // 라디오: 채널 목록 (위임)
    $('#radioList').addEventListener('click', (e) => {
      const star = e.target.closest('[data-act="rfav"]');
      if (star) {
        const row = star.closest('.channel');
        toggleRadioFav(row.dataset.radio);
        return;
      }
      const row = e.target.closest('.channel');
      if (row) tuneIn(row.dataset.radio);
    });
    $('#radioList').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('[data-act="rfav"]')) return;
      const row = e.target.closest('.channel'); if (!row) return;
      e.preventDefault();
      tuneIn(row.dataset.radio);
    });

    // ── 로그인 · 승인제 · 의견 · 관리 ──
    $('#authRetry').addEventListener('click', () => refreshAuth());
    $('#authLogout').addEventListener('click', logoutAuth);
    $('#btnLogout').addEventListener('click', logoutAuth);
    $('#authGoRadio').addEventListener('click', () => switchTab('radio'));

    // 최초 로그인 안내 팝업
    $('#authGuideBtn').addEventListener('click', () => openLoginGuide());
    $('#loginGuideOk').addEventListener('click', () => closeLoginGuide(true));
    $('#loginGuideClose').addEventListener('click', () => closeLoginGuide(true));
    $('#loginGuide').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeLoginGuide(true); });
    document.addEventListener('keydown', (e) => {
      const modal = $('#loginGuide');
      if (!modal || modal.hidden) return;
      if (e.key === 'Escape') { e.preventDefault(); closeLoginGuide(true); return; }
      if (e.key !== 'Tab') return;
      const f = $$('button', modal); if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    // 버전 표시 · 업데이트 안내 팝업
    $('#versionBtn').addEventListener('click', openVersionHistory);
    $('#versionOk').addEventListener('click', () => closeVersionModal(true));
    $('#versionClose').addEventListener('click', () => closeVersionModal(true));
    $('#versionModal').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeVersionModal(true); });
    document.addEventListener('keydown', (e) => {
      const modal = $('#versionModal');
      if (!modal || modal.hidden) return;
      if (e.key === 'Escape') { e.preventDefault(); closeVersionModal(true); return; }
      if (e.key !== 'Tab') return;
      const f = $$('button:not([hidden]), a[href], [tabindex]:not([tabindex="-1"])', modal).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    $('#fbText').addEventListener('input', updateFbCount);
    $('#fbForm').addEventListener('submit', submitFeedback);

    // 확인 대화상자 (관리자 삭제 앞에 한 번 묻는다)
    $('#confirmOk').addEventListener('click', () => resolveConfirm(true));
    $('#confirmCancel').addEventListener('click', () => resolveConfirm(false));
    $('#confirmModal').addEventListener('click', (e) => { if (e.target === e.currentTarget) resolveConfirm(false); });
    document.addEventListener('keydown', (e) => {
      const modal = $('#confirmModal');
      if (!modal || modal.hidden) return;
      if (e.key === 'Escape') { e.preventDefault(); resolveConfirm(false); return; }
      if (e.key !== 'Tab') return;
      const f = $$('button:not([hidden])', modal).filter((el) => el.offsetParent !== null); if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    $('#adminUsers').addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const row = b.closest('.admin-user'); if (!row) return;
      const sub = b.dataset.sub || row.dataset.sub;
      if (b.dataset.act === 'user-status') adminSetUserStatus(sub, b.dataset.status);
      else if (b.dataset.act === 'user-delete') {
        const nameEl = row.querySelector('.admin-user-top b');
        const mailEl = row.querySelector('.u-mail');
        adminDeleteUser(sub, mailEl ? mailEl.textContent : '', nameEl ? nameEl.textContent : '');
      }
    });
    $('#adminFb').addEventListener('click', (e) => {
      const b = e.target.closest('[data-act="fb-del"]'); if (!b) return;
      adminDeleteFeedback(b.dataset.id);
    });

    // 화면 크기 변경
    window.addEventListener('resize', () => {
      paintCardWaves();
      if (state.playerOpen) updateLyrics(true);
      if (state.tab === 'radio') drawRadioWave(performance.now());
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        if (state.playerOpen) updateLyrics(true);
        if (state.tab === 'radio') drawRadioWave(performance.now());
        if (state.playing) kick();
      }
    });
  }

  function stepRadio(dir) {
    const idx = state.radios.findIndex((r) => r.id === state.radioId);
    const ni = (idx + dir + state.radios.length) % state.radios.length;
    const next = state.radios[ni];
    const wasActive = state.mode === 'radio' && (state.playing || state.radioLoading);
    state.radioId = next.id;
    store.set('lastRadio', next.id);
    updateTunerDisplay(next);
    if (wasActive) {
      tuneIn(next.id);
    } else {
      // 라디오가 꺼져 있거나 실패 상태일 때만 정리한다. 노래가 재생 중이면 그대로 둔다.
      if (state.mode === 'radio') {
        state.mode = null;
        state.radioError = false;
        state.radioLoading = false;
      }
      refreshNowPlayingUI();
      paintIdleFrames();
    }
  }

  // ═════════ 시작 ═════════
  async function boot() {
    loadStore();
    let data, chars = null, hiddenIds = null;
    try {
      const [resSongs, resChars, resHidden] = await Promise.all([
        fetch('data/tracks.json', { cache: 'no-cache' }),
        fetch('data/characters.json', { cache: 'no-cache' }).catch(() => null),
        // 관리자가 모두의 목록에서 삭제한 곡 목록 — 못 받아도 앱은 그대로 동작한다(fail-open)
        fetch(`${AUDIO_PROXY_BASE}/tracks/hidden`, { cache: 'no-store', credentials: 'omit' }).catch(() => null)
      ]);
      data = await resSongs.json();
      if (resChars && resChars.ok) { try { chars = await resChars.json(); } catch (e) {} }
      if (resHidden && resHidden.ok) {
        try { const hj = await resHidden.json(); if (hj && Array.isArray(hj.ids)) hiddenIds = hj.ids; } catch (e) {}
      }
    } catch (e) {
      $('#libSummary').textContent = '노래 목록을 불러오지 못했어요. 인터넷 연결을 확인한 뒤 새로고침해 주세요.';
      return;
    }
    state.characters = (chars && chars.characters) || {};
    state.songs = data.songs || [];
    if (hiddenIds) state.serverHidden = new Set(hiddenIds.filter((x) => typeof x === 'string'));
    // 외부 중계에 기대는 채널처럼 hidden 처리한 라디오는 목록에서 뺀다(데이터에는 남겨 둔다).
    state.radios = (data.radios || []).filter((r) => !r.hidden);
    sanitizeStore();

    buildTunerScale();
    bindUI();
    bindAudio();
    setupMediaSession();
    applyVolume();
    refreshVolumeUI();
    refreshPlayModeUI();

    const lastRadio = store.get('lastRadio', state.radios[0] && state.radios[0].id);
    state.radioId = radioById(lastRadio) ? lastRadio : (state.radios[0] && state.radios[0].id);
    if (state.radioId) updateTunerDisplay(radioById(state.radioId));

    renderSongs();
    renderRadios();
    updateHiddenCount();
    refreshTuner();
    paintCardWaves();
    if (state.tab === 'radio') drawRadioWave(performance.now());

    // 로그인 세션 확인 → 승인 상태에 맞는 화면(게이트/보관함) 표시
    loadSessionFromStore();
    if (auth.session) await refreshAuth(); else { auth.checked = true; refreshAuthUI(); }
    initVersionUI(); // 버전 표시·업데이트 안내 팝업 — 로그인 게이트·로그인 후 화면 어느 쪽에서도 로그인 여부와 상관없이 띄운다
    maybeAutoLoginGuide();

    // 화면으로 돌아오면 승인 상태와 음원 토큰을 확인한다
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (auth.session) refreshAuth({ silent: true });
      if (canPlaySongs()) fetchAudioToken();
      fetchServerHidden();
    });
    // 대기 중에는 30초마다, 승인된 뒤에는 2분마다 승인 상태를 다시 확인한다.
    setInterval(() => {
      if (document.hidden || !auth.session) return;
      if (!auth.user || auth.user.status !== 'allowed') { if (auth.user || auth.lastCheck === 0) refreshAuth({ silent: true }); }
      else if (Date.now() - auth.lastCheck > 120000) refreshAuth({ silent: true });
    }, 30000);

    // 서비스 워커(오프라인 껍데기 캐시)
    if ('serviceWorker' in navigator) {
      try { navigator.serviceWorker.register('sw.js').catch(() => {}); } catch (e) {}
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
