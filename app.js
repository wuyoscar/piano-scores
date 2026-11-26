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
  try {
    scores = await (await fetch('scores/index.json')).json();
    $('#list').innerHTML = scores.map((s, i) =>
      `<li><button data-i="${i}"><b>${esc(s.title)}</b><small>${esc(s.composer || '')}</small></button></li>`).join('');
    const want = decodeURIComponent(location.hash.slice(1)) || localStorage.last;
    const s = scores.find((x) => x.file === want) || scores[0];
    if (s) await loadUrl(s.file);
    else $('#msg').textContent = 'scores/index.json 是空的';
  } catch (e) {
    $('#msg').textContent = '读不到 scores/index.json：' + e.message;
  }
  if (!localStorage.hinted) {                        // one-time gesture hint
    document.body.classList.add('hint');
    setTimeout(() => document.body.classList.remove('hint'), 6000);
    localStorage.hinted = 1;
  }
}

async function loadUrl(file) {
  const res = await fetch('scores/' + file);
  if (!res.ok) throw new Error(file + ' ' + res.status);
  await loadBuffer(await res.arrayBuffer(), file, scores.find((x) => x.file === file)?.title);
  history.replaceState(null, '', '#' + encodeURIComponent(file));
  localStorage.last = file;
}

async function loadBuffer(buf, name, title) {
  stop();
  closeLib();
  $('#msg').textContent = '排版中…';
  await new Promise((r) => setTimeout(r));          // let the message paint
  setLayoutOptions();
  const ok = /\.mxl$/i.test(name)
    ? tk.loadZipDataBuffer(buf)
    : tk.loadData(new TextDecoder().decode(buf));
  if (!ok) { $('#msg').textContent = '无法解析 ' + name; return; }
  current = name;
  $('#title').textContent = title || name.replace(/\.\w+$/, '');
  for (const b of $('#list').querySelectorAll('button')) b.classList.toggle('on', scores[b.dataset.i].file === name);
  buildNotes();
  pages = tk.getPageCount();
  pos = 0; active = [];
  const at = notes[+localStorage['at:' + name] || 0];   // reopen where you left off
  showPage(at ? tk.getPageWithElement(at.id) : 1);
  $('#msg').textContent = '';
  updateClock(0);
}

function buildNotes() {
  tk.renderToMIDI();                                 // required before querying MIDI values
  notes = [];
  for (const ev of tk.renderToTimemap()) {
    for (const id of ev.on || []) {
      const v = tk.getMIDIValuesForElement(id);
      if (v && v.pitch) notes.push({ id, t: v.time, d: v.duration, p: v.pitch });
    }
  }
  notes.sort((a, b) => a.t - b.t);
  idx = new Map(notes.map((n, i) => [n.id, i]));
  total = notes.reduce((m, n) => Math.max(m, n.t + n.d), 0);
}

/* ---------- layout & pages ---------- */

function setLayoutOptions() {
  const w = scoreEl.clientWidth, h = scoreEl.clientHeight;
  per = w > h && w >= 900 ? 2 : 1;
  tk.setOptions({
    scale: zoom,
    pageWidth: Math.max(600, scoreEl.clientWidth / per * 100 / zoom),
    pageHeight: Math.max(600, scoreEl.clientHeight * 100 / zoom),
    pageMarginLeft: 120, pageMarginRight: 120, pageMarginTop: 80, pageMarginBottom: 80,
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
function turn(dir) { document.body.classList.add('bare'); document.body.classList.remove('hint'); showPage(page + dir * per); }

function setZoom(z) { zoom = Math.round(Math.min(100, Math.max(20, z))); localStorage.zoom = zoom; relayout(); }

/* ---------- audio ---------- */

function makeSampler() {
  const urls = { A0: 'A0.mp3', C8: 'C8.mp3' };
  for (let o = 1; o <= 7; o++) { urls[`C${o}`] = `C${o}.mp3`; urls[`F#${o}`] = `Fs${o}.mp3`; }
  return new Tone.Sampler({ urls, release: 1, baseUrl: 'https://tonejs.github.io/audio/salamander/' }).toDestination();
}

const curPos = () => (playing ? startPos + (Tone.now() - startAt) * 1000 * rate : pos);
const firstAt = (ms) => { let i = notes.findIndex((n) => n.t >= ms); return i < 0 ? notes.length : i; };

async function play() {
  if (!notes.length || playing) return;
  await Tone.start();                                // must run inside a user gesture
  if (!sampler) { $('#msg').textContent = '加载钢琴音色…'; sampler = makeSampler(); }
  await Tone.loaded();
  $('#msg').textContent = '';
  if (pos >= total) pos = 0;
  ni = hi = firstAt(pos);
  startPos = pos; startAt = Tone.now() + 0.05;
  playing = true;
  keepAwake();
  $('#play').textContent = '❚❚';
  timer = setInterval(schedule, 25);
  requestAnimationFrame(frame);
}

function stop() {
  if (!playing) return;
  pos = curPos();
  playing = false;
  clearInterval(timer);
  sampler?.releaseAll();
  $('#play').textContent = '▶';
}

// Hand notes to the audio clock a little ahead of time; setInterval alone is too jittery.
function schedule() {
  const horizon = curPos() + 200 * rate;
  while (ni < notes.length && notes[ni].t < horizon) {
    const n = notes[ni++];
    const when = Math.max(Tone.now(), startAt + (n.t - startPos) / 1000 / rate);
    sampler.triggerAttackRelease(Tone.Frequency(n.p, 'midi').toNote(), Math.max(0.08, n.d / 1000 / rate), when);
  }
}

function frame() {
  if (!playing) return;
  const p = curPos();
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
  ni = hi = firstAt(ms);
  updateClock(ms);
  if (!playing && notes[hi]) {
    const pg = tk.getPageWithElement(notes[hi].id);
    if (pg && !document.getElementById(notes[hi].id)) showPage(pg);
  }
}

function setRate(r) {
  if (playing) { startPos = curPos(); startAt = Tone.now(); }
  rate = r;
  $('#tempoV').textContent = Math.round(r * 100) + '%';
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
$('#tempo').oninput = (e) => setRate(e.target.value / 100);
$('#seek').oninput = (e) => seek((e.target.value / 1000) * total);
$('#seek').onchange = (e) => e.target.blur();
$('#list').onclick = (e) => {
  const b = e.target.closest('button');
  if (b) loadUrl(scores[b.dataset.i].file).catch((err) => ($('#msg').textContent = err.message));
};
$('#libBtn').onclick = () => document.body.classList.add('lib');
$('#shade').onclick = closeLib;
function closeLib() { document.body.classList.remove('lib'); }
$('#open').onclick = () => $('#file').click();
$('#file').onchange = async (e) => {
  const f = e.target.files[0];
  if (f) await loadBuffer(await f.arrayBuffer(), f.name);
  e.target.value = '';
};

// Tap zones: outer quarters turn pages, the middle toggles the bars.
// While the bars are showing, tapping a note starts playback from there instead.
scoreEl.addEventListener('click', (e) => {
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

// Arrow / Page keys also cover Bluetooth page-turn pedals, which send exactly these.
document.addEventListener('keydown', (e) => {
  if (/^(INPUT|SELECT)$/.test(e.target.tagName)) return;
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
