const $ = (s) => document.querySelector(s);
const scoreEl = $('#score');

let tk;                 // Verovio toolkit
let page = 1, pages = 1;
let per = 1;            // pages shown side by side (2 in landscape)
let zoom = +localStorage.zoom || 40;
let notes = [];         // [{id, t, d, p}]  t/d in ms at written tempo, p = MIDI pitch
let total = 0;          // piece length in ms
let sampler = null;
let playing = false, rate = 1;
let pos = 0;            // position (ms) while paused
let startAt = 0, startPos = 0;   // audio-clock anchor while playing
let ni = 0, hi = 0;     // next note to schedule / to highlight
let active = [];        // currently highlighted notes
let timer = null;

/* ---------- loading ---------- */

// The WASM runtime may finish before or after this script runs, so the
// onRuntimeInitialized callback alone can be missed: retry until the toolkit constructs.
(function boot() {
  try { tk = new verovio.toolkit(); } catch { return setTimeout(boot, 50); }
  start();
})();

let scores = [], current = '';
let idx = new Map();    // note id -> index in notes
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

async function start() {
  scores = await listScores();
  renderHome();
  const s = scores.find((x) => x.file === decodeURIComponent(location.hash.slice(1)));
  if (s) loadUrl(s.file).catch((e) => ($('#msg').textContent = e.message));
}

// scores/index.json gives curated titles and order. On GitHub Pages the repo's scores/
// folder is also listed through the GitHub API, so a file dropped in there shows up
// without editing index.json; its title comes from the name: "作曲 - 曲名.mxl".
async function listScores() {
  let list = [];
  try { list = await (await fetch('scores/index.json', { cache: 'no-cache' })).json(); } catch {}
  const owner = location.hostname.match(/^(.+)\.github\.io$/)?.[1], repo = location.pathname.split('/')[1];
  if (owner && repo) {
    try {
      const r = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/scores`);
      if (r.ok) localStorage.listing = JSON.stringify((await r.json()).map((f) => f.name).filter((n) => /\.(mxl|musicxml|xml|mei)$/i.test(n)));
    } catch {}                                       // offline or rate-limited: fall back to the last listing
  }
  const extra = JSON.parse(localStorage.listing || '[]').filter((n) => !list.some((s) => s.file === n)).sort();
  return list.concat(extra.map(fromName));
}

function fromName(file) {
  const base = file.replace(/\.\w+$/, '').replace(/_/g, ' ').trim();
  const [first, ...rest] = base.split(' - ');
  return rest.length ? { title: rest.join(' - '), composer: first, file } : { title: base, file };
}

function renderHome() {
  const q = $('#q').value.trim().toLowerCase();
  $('#count').textContent = `${scores.length} 首`;
  $('#q').hidden = scores.length < 7;
  $('#grid').innerHTML = scores.map((s, i) =>
    (q && !`${s.title} ${s.composer || ''}`.toLowerCase().includes(q)) ? '' :
    `<button class="card" data-i="${i}"><span class="staff"></span><b>${esc(s.title)}</b>` +
    `<small>${esc(s.composer || '')}</small>${s.file === localStorage.last ? '<em>继续</em>' : ''}</button>`).join('');
}

function goHome() {
  stop();
  renderHome();
  document.body.classList.add('home');
  history.replaceState(null, '', location.pathname);
}

async function loadUrl(file) {
  const res = await fetch('scores/' + encodeURIComponent(file));
  if (!res.ok) throw new Error(file + ' ' + res.status);
  await loadBuffer(await res.arrayBuffer(), file, scores.find((x) => x.file === file)?.title);
  history.replaceState(null, '', '#' + encodeURIComponent(file));
  localStorage.last = file;
}

async function loadBuffer(buf, name, title) {
  stop();
  scoreEl.innerHTML = '';
  document.body.classList.remove('home', 'bare', 'more');
  $('#title').textContent = title || name.replace(/\.\w+$/, '');
  $('#msg').textContent = '排版中…';
  await new Promise((r) => setTimeout(r));          // let the message paint
  setLayoutOptions();
  const ok = /\.mxl$/i.test(name)
    ? tk.loadZipDataBuffer(buf)
    : tk.loadData(new TextDecoder().decode(buf));
  if (!ok) { $('#msg').textContent = '无法解析 ' + name; return; }
  current = name;
  buildNotes();
  pages = tk.getPageCount();
  pos = 0; active = []; loopA = loopB = null; showLoop();
  const at = notes[+localStorage['at:' + name] || 0];   // reopen where you left off
  showPage(at ? tk.getPageWithElement(at.id) : 1);
  $('#msg').textContent = '';
  updateClock(0);
  if (!localStorage.hinted) {                        // one-time gesture hint
    document.body.classList.add('hint');
    setTimeout(() => document.body.classList.remove('hint'), 6000);
    localStorage.hinted = 1;
  }
}

function buildNotes() {
  tk.renderToMIDI();                                 // required before querying MIDI values
  // staff of every note, read from the MEI: staff 1 is the right hand
  const staff = new Map();
  for (const el of new DOMParser().parseFromString(tk.getMEI(), 'application/xml').querySelectorAll('note')) {
    staff.set(el.getAttribute('xml:id'),
      +(el.getAttribute('staff') || el.closest('chord')?.getAttribute('staff') || el.closest('staff')?.getAttribute('n')) || 1);
  }
  const tm = tk.renderToTimemap({ includeMeasures: true });
  notes = [];
  for (const ev of tm) {
    for (const id of ev.on || []) {
      const v = tk.getMIDIValuesForElement(id);
      if (v && v.pitch) notes.push({ id, t: v.time, d: v.duration, p: v.pitch, s: staff.get(id) || 1 });
    }
  }
  notes.sort((a, b) => a.t - b.t);
  idx = new Map(notes.map((n, i) => [n.id, i]));
  total = notes.reduce((m, n) => Math.max(m, n.t + n.d), 0);
  buildBeats(tm);
}

// One click per quarter note, counted from each barline so pickups stay aligned.
function buildBeats(tm) {
  beats = [];
  if (!tm.length) return;
  const tOf = (q) => {                               // quarter position -> ms, following tempo changes
    let i = 0;
    while (i < tm.length - 2 && tm[i + 1].qstamp <= q) i++;
    const a = tm[i], b = tm[i + 1] || a;
    return b.qstamp > a.qstamp ? a.tstamp + (q - a.qstamp) / (b.qstamp - a.qstamp) * (b.tstamp - a.tstamp) : a.tstamp;
  };
  let bars = tm.filter((e) => e.measureOn).map((e) => e.qstamp);
  if (!bars.length) bars = [0];
  const end = tm[tm.length - 1].qstamp;
  bars.forEach((q0, k) => {
    const q1 = k + 1 < bars.length ? bars[k + 1] : end;
    for (let q = q0; q < q1 - 0.01 || q === q0; q++) beats.push({ t: tOf(q), down: q === q0 });
  });
}

/* ---------- layout & pages ---------- */

function setLayoutOptions() {
  const w = scoreEl.clientWidth, h = scoreEl.clientHeight;
  per = w > h && w >= 900 ? 2 : 1;
  tk.setOptions({
    scale: zoom,
    pageWidth: Math.max(600, scoreEl.clientWidth / per * 100 / zoom),
    pageHeight: Math.max(600, scoreEl.clientHeight * 100 / zoom),
    pageMarginLeft: 120, pageMarginRight: 120, pageMarginBottom: 80,
    // keep the first system clear of the floating top bar
    pageMarginTop: Math.max(80, ($('#top').offsetHeight - scoreEl.getBoundingClientRect().top + 10) * 100 / zoom),
    adjustPageHeight: false, breaks: 'auto', footer: 'none',
  });
}

function relayout() {
  if (!tk || !notes.length) return;
  const anchor = (active[0] || scoreEl.querySelector('g.note') || notes[0]).id;   // keep the same music in view
  setLayoutOptions();
  tk.redoLayout();
  pages = tk.getPageCount();
  showPage(tk.getPageWithElement(anchor) || 1);
}

function showPage(n) {
  n = Math.min(Math.max(1, n), pages);
  page = n - ((n - 1) % per);                        // left page of the spread
  const last = Math.min(page + per - 1, pages);
  let html = '';
  for (let i = page; i <= last; i++) html += `<div class="pg">${tk.renderToSVG(i)}</div>`;
  scoreEl.innerHTML = html;
  $('#pg').textContent = $('#mini').textContent = (last > page ? `${page}–${last}` : page) + ` / ${pages}`;
  const first = scoreEl.querySelector('g.note');
  if (current && first && idx.has(first.id)) localStorage['at:' + current] = idx.get(first.id);
  for (const n of active) document.getElementById(n.id)?.classList.add('playing');
}

// Turning a page means you are reading, so the bars get out of the way.
function turn(dir) { document.body.classList.add('bare'); document.body.classList.remove('more'); document.body.classList.remove('hint'); showPage(page + dir * per); }

function setZoom(z) { zoom = Math.round(Math.min(100, Math.max(20, z))); localStorage.zoom = zoom; relayout(); }

/* ---------- audio ---------- */

function makeSampler() {
  const urls = { A0: 'A0.mp3', C8: 'C8.mp3' };
  for (let o = 1; o <= 7; o++) { urls[`C${o}`] = `C${o}.mp3`; urls[`F#${o}`] = `Fs${o}.mp3`; }
  return new Tone.Sampler({ urls, release: 1, baseUrl: 'https://tonejs.github.io/audio/salamander/' }).toDestination();
}

const curPos = () => (playing ? startPos + (Tone.now() - startAt) * 1000 * rate : pos);
const firstAt = (ms) => { let i = notes.findIndex((n) => n.t >= ms); return i < 0 ? notes.length : i; };

// Two ways to run the score: 试听 plays the piano sound; 跟弹 is silent and only
// moves the highlight and turns pages at the chosen speed, for playing along.
let follow = localStorage.follow === '1', starting = false;
let hand = 0;                    // 0 both, 1 right hand only, 2 left hand only
let metro = false, click = null, beats = [], bi = 0;
let loopA = null, loopB = null;  // ms; playback jumps back to A on reaching B

const seg = (id, key, val) => { for (const b of $(id).children) b.classList.toggle('act', b.dataset[key] === String(val)); };
function tags() {
  $('#tag').textContent = [follow && '跟弹', ['', '右手', '左手'][hand], metro && '节拍器', loopB != null && '循环'].filter(Boolean).join(' · ');
}
function setHand(h) { hand = h; seg('#hand', 'h', h); sampler?.releaseAll(); tags(); }
function setMetro(m) {
  metro = m; seg('#metro', 'm', m ? 1 : 0); tags();
  if (m && !click) click = new Tone.Synth({ oscillator: { type: 'square' }, envelope: { attack: 0.001, decay: 0.04, sustain: 0, release: 0.01 }, volume: -10 }).toDestination();
}
function showLoop() {
  $('#loopV').textContent = loopA == null && loopB == null ? '先点谱上的一个音符，再设起点或终点'
    : `起点 ${loopA == null ? '开头' : fmt(loopA)} · 终点 ${loopB == null ? '未设' : fmt(loopB)}`;
  tags();
}
const beatAt = (ms) => { const i = beats.findIndex((b) => b.t >= ms); return i < 0 ? beats.length : i; };
function setMode(f) {
  follow = f; localStorage.follow = f ? '1' : '0';
  seg('#mode', 'f', f ? 1 : 0);
  if (f) sampler?.releaseAll();
  tags();
}

async function play() {
  if (!notes.length || playing) return;
  await Tone.start();                                // must run inside a user gesture
  if (starting) return;
  starting = true;
  try {
    if (follow) {                                    // silent: count in so hands can get to the keys
      document.body.classList.add('bare');
      const gap = Math.min(1500, Math.max(350, ((beats[1]?.t - beats[0]?.t) || 800) / rate));   // count in at the tempo
      for (const n of [3, 2, 1]) {
        $('#msg').innerHTML = `<b class="count">${n}</b>`;
        if (metro && click) click.triggerAttackRelease('G6', 0.03);
        await new Promise((r) => setTimeout(r, gap));
      }
    } else {
      if (!sampler) { $('#msg').textContent = '加载钢琴音色…'; sampler = makeSampler(); }
      await Tone.loaded();
    }
  } finally { starting = false; $('#msg').textContent = ''; }
  if (pos >= total) pos = 0;
  ni = hi = firstAt(pos); bi = beatAt(pos);
  startPos = pos; startAt = Tone.now() + 0.05;
  playing = true;
  keepAwake();
  document.body.classList.add('on');
  timer = setInterval(schedule, 25);
  requestAnimationFrame(frame);
}

function stop() {
  if (!playing) return;
  pos = curPos();
  playing = false;
  clearInterval(timer);
  sampler?.releaseAll();
  document.body.classList.remove('on');
}

// Hand notes to the audio clock a little ahead of time; setInterval alone is too jittery.
function schedule() {
  const horizon = curPos() + 200 * rate;
  while (ni < notes.length && notes[ni].t < horizon) {
    const n = notes[ni++];
    const when = Math.max(Tone.now(), startAt + (n.t - startPos) / 1000 / rate);
    const muted = follow || (hand && (n.s === 1) !== (hand === 1));
    if (!muted && sampler?.loaded) sampler.triggerAttackRelease(Tone.Frequency(n.p, 'midi').toNote(), Math.max(0.08, n.d / 1000 / rate), when);
  }
  while (bi < beats.length && beats[bi].t < horizon) {
    const b = beats[bi++];
    const when = startAt + (b.t - startPos) / 1000 / rate;
    if (metro && click && when >= Tone.now()) click.triggerAttackRelease(b.down ? 'C7' : 'G6', 0.03, when);
  }
}

function frame() {
  if (!playing) return;
  const p = curPos();
  if (loopB != null && p >= loopB) { seek(loopA ?? 0); requestAnimationFrame(frame); return; }
  if (p >= total + 300) { stop(); pos = 0; clearActive(); updateClock(0); return; }
  highlight(p);
  updateClock(p);
  requestAnimationFrame(frame);
}

function highlight(p) {
  active = active.filter((n) => {
    if (n.t + n.d > p) return true;
    document.getElementById(n.id)?.classList.remove('playing');
    return false;
  });
  while (hi < notes.length && notes[hi].t <= p) {
    const n = notes[hi++];
    active.push(n);
    if (!document.getElementById(n.id)) {            // note is on another page: follow it
      const pg = tk.getPageWithElement(n.id);
      if (pg) showPage(pg);
    }
    document.getElementById(n.id)?.classList.add('playing');
  }
}

function clearActive() {
  for (const n of active) document.getElementById(n.id)?.classList.remove('playing');
  active = [];
}

function seek(ms) {
  ms = Math.min(Math.max(0, ms), total);
  clearActive();
  sampler?.releaseAll();
  pos = startPos = ms;
  startAt = playing ? Tone.now() + 0.05 : 0;
  ni = hi = firstAt(ms); bi = beatAt(ms);
  updateClock(ms);
  if (!playing && notes[hi]) {
    const pg = tk.getPageWithElement(notes[hi].id);
    if (pg && !document.getElementById(notes[hi].id)) showPage(pg);
  }
}

function setRate(r) {
  if (playing) { startPos = curPos(); startAt = Tone.now(); }
  rate = Math.round(Math.min(1.5, Math.max(0.4, r)) * 10) / 10;
  $('#tempoV').textContent = Math.round(rate * 100) + '%';
  updateClock(curPos());
}

const fmt = (ms) => { const s = Math.round(ms / 1000 / rate); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function updateClock(p) {
  $('#time').textContent = `${fmt(Math.min(p, total))} / ${fmt(total)}`;
  if (document.activeElement !== $('#seek')) $('#seek').value = total ? (p / total) * 1000 : 0;
}

/* ---------- input ---------- */

$('#play').onclick = () => (playing ? stop() : play());
$('#zoomIn').onclick = () => setZoom(zoom + 5);
$('#zoomOut').onclick = () => setZoom(zoom - 5);
$('#slow').onclick = () => setRate(rate - 0.1);
$('#fast').onclick = () => setRate(rate + 0.1);
$('#tempoV').onclick = () => setRate(1);
$('#back').onclick = goHome;
$('#mode').onclick = (e) => { if (e.target.dataset.f) setMode(e.target.dataset.f === '1'); };
setMode(follow);
$('#hand').onclick = (e) => { if (e.target.dataset.h) setHand(+e.target.dataset.h); };
$('#metro').onclick = (e) => { if (e.target.dataset.m) setMetro(e.target.dataset.m === '1'); };
$('#loop').onclick = (e) => {
  const k = e.target.dataset.l;
  if (!k || !notes.length) return;
  const n = notes[Math.min(firstAt(curPos()), notes.length - 1)];
  if (k === 'a') { loopA = playing ? curPos() : n.t; if (loopB != null && loopB <= loopA) loopB = null; }
  else if (k === 'b') { const b = playing ? curPos() : n.t + n.d; if (b > (loopA ?? 0) + 200) loopB = b; }
  else loopA = loopB = null;
  showLoop();
};
setHand(0); setMetro(false); showLoop();
$('#moreBtn').onclick = () => document.body.classList.toggle('more');
$('#q').oninput = renderHome;
const PAPERS = ['cream', 'green', 'white'];              // 米黄 / 豆沙绿 / 白
$('#paper').onclick = () => {
  const el = document.documentElement;
  el.dataset.paper = localStorage.paper = PAPERS[(PAPERS.indexOf(el.dataset.paper) + 1) % PAPERS.length];
};
$('#seek').oninput = (e) => seek((e.target.value / 1000) * total);
$('#seek').onchange = (e) => e.target.blur();
$('#grid').onclick = (e) => {
  const c = e.target.closest('.card');
  if (c) loadUrl(scores[c.dataset.i].file).catch((err) => ($('#msg').textContent = err.message));
};
// Tap zones: outer quarters turn pages, the middle toggles the bars.
// While the bars are showing, tapping a note starts playback from there instead.
scoreEl.addEventListener('click', (e) => {
  if (document.body.classList.contains('more')) return document.body.classList.remove('more');
  const bare = document.body.classList.contains('bare');
  const g = e.target.closest('g.note');
  if (g && !bare) return seek(tk.getTimeForElement(g.id));
  const r = scoreEl.getBoundingClientRect(), x = (e.clientX - r.left) / r.width;
  if (x < 0.25) turn(-1);
  else if (x > 0.75) turn(1);
  else document.body.classList.toggle('bare');
});

// swipe left / right to turn pages
let tx = null, ty = 0;
scoreEl.addEventListener('touchstart', (e) => { tx = e.touches.length === 1 ? e.touches[0].clientX : null; ty = e.touches[0].clientY; }, { passive: true });
scoreEl.addEventListener('touchend', (e) => {
  if (tx === null) return;
  const dx = e.changedTouches[0].clientX - tx, dy = e.changedTouches[0].clientY - ty;
  tx = null;
  if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) turn(dx < 0 ? 1 : -1);
}, { passive: true });

// pinch to resize the notation (Safari gesture events)
let z0 = zoom;
document.addEventListener('gesturestart', (e) => { e.preventDefault(); z0 = zoom; tx = null; });
document.addEventListener('gesturechange', (e) => e.preventDefault());
document.addEventListener('gestureend', (e) => { e.preventDefault(); setZoom(z0 * e.scale); });

// Trackpad pinch arrives as ctrl+wheel. Left alone it magnifies the whole page and
// pushes the controls off screen, so it resizes the notation instead.
let wz = null, wAcc = 0;
addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  if (document.body.classList.contains('home')) return;
  wAcc += e.deltaY;
  clearTimeout(wz);
  wz = setTimeout(() => { setZoom(zoom * Math.exp(-wAcc / 300)); wAcc = 0; }, 120);
}, { passive: false });

// Arrow / Page keys also cover Bluetooth page-turn pedals, which send exactly these.
document.addEventListener('keydown', (e) => {
  if (/^(INPUT|SELECT)$/.test(e.target.tagName) || document.body.classList.contains('home')) return;
  if (['ArrowRight', 'ArrowDown', 'PageDown'].includes(e.key)) turn(1);
  else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) turn(-1);
  else if (e.key === ' ') { e.preventDefault(); playing ? stop() : play(); }
  else if (e.key === 'Home') seek(0);
});

// Keep the screen on while the score is open (needs https or localhost).
let lock = null;
async function keepAwake() {
  try { if (!lock && navigator.wakeLock) { lock = await navigator.wakeLock.request('screen'); lock.onrelease = () => (lock = null); } } catch {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) keepAwake(); });
document.addEventListener('pointerdown', keepAwake, { once: true });

let rz;
addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(relayout, 150); });
addEventListener('orientationchange', () => { clearTimeout(rz); rz = setTimeout(relayout, 300); });
