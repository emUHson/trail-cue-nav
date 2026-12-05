// app.js: UI, GPS tracking along the route, voice prompts.
{
const { MI, FT } = Route;
const $ = id => document.getElementById(id);
const store = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} } };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ROT = { L: -90, R: 90, SL: -135, SR: 135, BL: -45, BR: 45, pass: 0 };
const arrowSvg = type => {
  if (type === 'start' || type === 'finish') return '<circle cx="32" cy="32" r="20" fill="none" stroke="currentColor" stroke-width="7"/><circle cx="32" cy="32" r="7" fill="currentColor"/>';
  if (type === 'info') return '<circle cx="32" cy="32" r="22" fill="none" stroke="currentColor" stroke-width="6"/><rect x="28.5" y="28" width="7" height="18" rx="2" fill="currentColor"/><circle cx="32" cy="20" r="4" fill="currentColor"/>';
  return `<path d="M32 6 L50 26 H38 V58 H26 V26 H14 Z" fill="currentColor" ${type === 'pass' ? 'opacity=".6"' : ''} transform="rotate(${ROT[type] || 0} 32 32)"/>`;
};

// ---------- state ----------
let R = null, routeId = null, prog = 0, gpsOn = false, simOn = false, voice = store.get('tcn-voice', true);
let watch = null, simT = null, t0 = null, offCount = 0, off = false, offDist = 0, locked = false, lastN = -1, said = {}, wake = null, follow = true, acc = 0;
let map = null, line = null, cueLayer = null, me = null, meAcc = null;

// ---------- map ----------
if (window.L) {
  map = L.map('map', { zoomControl: false }).setView([45.55, -122.7], 12);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  cueLayer = L.layerGroup().addTo(map);
  meAcc = L.circle([0, 0], { radius: 1, color: '#2b7bff', weight: 1, fillOpacity: .12 }).addTo(map);
  me = L.circleMarker([0, 0], { radius: 8, color: '#fff', weight: 3, fillColor: '#2b7bff', fillOpacity: 1 }).addTo(map);
  map.on('dragstart', () => { follow = false; $('recenter').style.display = 'block'; });
} else $('map').innerHTML = '<div class="nomap">Map unavailable offline. Cues and GPS still work.</div>';
$('recenter').onclick = () => { follow = true; $('recenter').style.display = 'none'; update(true); };

// ---------- sheets ----------
const openSheet = id => { $(id).classList.add('open'); $('scrim').classList.add('open'); if (id === 'cueSheet') scrollCue(); };
const closeSheets = () => { document.querySelectorAll('.sheet').forEach(s => s.classList.remove('open')); $('scrim').classList.remove('open'); };
$('bCues').onclick = () => R && openSheet('cueSheet');
$('bRoute').onclick = () => openSheet('routeSheet');
$('xCues').onclick = $('xRoutes').onclick = $('scrim').onclick = closeSheets;

// ---------- route loading ----------
let catalog = [];
async function loadCatalog() {
  try { const r = await fetch('routes/index.json', { cache: 'no-cache' }); catalog = (await r.json()).routes || []; } catch (e) { catalog = []; }
  renderRouteList();
}
function renderRouteList() {
  const files = store.get('tcn-files', []);
  const items = catalog.map(r => ({ id: 'route:' + r.id, name: r.name, sub: r.area || '' }))
    .concat(files.map(f => ({ id: 'file:' + f.name, name: f.title || f.name, sub: 'Opened on this phone · ' + f.name })));
  $('routeList').innerHTML = items.map(i => `<button data-id="${esc(i.id)}"${i.id === routeId ? ' class="on"' : ''}><b>${esc(i.name)}</b><span>${esc(i.sub)}</span></button>`).join('') || '<p class="credit">No saved routes yet.</p>';
}
$('routeList').onclick = e => { const b = e.target.closest('button'); if (b) openRoute(b.dataset.id); };
$('file').onchange = async e => {
  const f = e.target.files[0]; if (!f) return; $('err').textContent = '';
  try {
    const text = await f.text(); const parsed = Route.parse(text, f.name.replace(/\.(gpx|tcx)$/i, ''));
    const files = store.get('tcn-files', []).filter(x => x.name !== f.name);
    if (text.length < 1.5e6) { files.unshift({ name: f.name, title: parsed.name, text }); store.set('tcn-files', files.slice(0, 6)); }
    useRoute('file:' + f.name, Route.build(parsed), null);
  } catch (err) { $('err').textContent = err.message; }
  e.target.value = '';
};
async function openRoute(id) {
  $('err').textContent = '';
  try {
    if (id.startsWith('route:')) {
      const meta = catalog.find(r => 'route:' + r.id === id); if (!meta) throw new Error('Route not found.');
      const gpx = await (await fetch('routes/' + meta.file)).text();
      let sheet = null; if (meta.cues) { try { sheet = await (await fetch('routes/' + meta.cues)).json(); } catch (e) {} }
      useRoute(id, Route.build(Route.parse(gpx, meta.name), sheet), meta);
    } else {
      const f = store.get('tcn-files', []).find(x => 'file:' + x.name === id); if (!f) throw new Error('That file is no longer saved. Open it again.');
      useRoute(id, Route.build(Route.parse(f.text, f.name)), null);
    }
  } catch (err) { $('err').textContent = err.message; openSheet('routeSheet'); }
}

function useRoute(id, built, meta) {
  stopAll(true);
  R = built; routeId = id; store.set('tcn-last', id);
  const sv = store.get('tcn-prog', {}); prog = sv[id] > 0 && sv[id] < R.g.total - 20 ? sv[id] : 0;
  said = {}; lastN = -1; locked = false; t0 = null; $('sTime').textContent = '0:00';
  $('rName').textContent = R.name;
  $('rMeta').textContent = `${(R.g.total / MI).toFixed(1)} mi${R.g.hasEle ? ` · ${(Math.round(R.g.up / 10) * 10).toLocaleString()} ft up` : ''}`;
  if (meta && meta.climb_ft) $('rMeta').textContent = `${(R.g.total / MI).toFixed(1)} mi · ~${meta.climb_ft.toLocaleString()} ft up`;
  const src = { handcrafted: 'hand-written cues', waypoints: 'cues from waypoints', auto: 'auto-detected turns' }[R.source];
  $('cueSrc').textContent = `${R.cues.length} cues · ${src}`;
  $('credit').innerHTML = meta && meta.credit ? `Route: ${meta.credit_url ? `<a href="${esc(meta.credit_url)}">${esc(meta.credit)}</a>` : esc(meta.credit)}. Trails change; follow posted signs.` :
    R.source === 'auto' ? 'Turns were detected from the track shape alone, so switchbacks may show up and trail names are missing. Add waypoints to the GPX for better cues.' : '';
  $('cues').innerHTML = R.cues.map((c, k) => `<li data-k="${k}" class="${c.type === 'pass' || c.type === 'info' ? c.type : ''}"><span class="mi num">${c.mi.toFixed(2)}</span><span class="ic"><svg viewBox="0 0 64 64">${arrowSvg(c.type)}</svg></span><div><div class="t">${esc(c.title)}</div>${c.note ? `<div class="n">${esc(c.note)}</div>` : ''}</div></li>`).join('');
  if (map) {
    if (line) line.remove();
    line = L.polyline(R.g.P.map(p => [p[0], p[1]]), { color: '#ff6b12', weight: 5, opacity: .9 }).addTo(map);
    cueLayer.clearLayers();
    R.cues.forEach(c => { if (c.type !== 'pass') L.circleMarker(R.g.llAt(c.s), { radius: 5, color: '#0f1a14', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(`${c.mi.toFixed(2)} · ${c.title}`).addTo(cueLayer); });
    map.fitBounds(line.getBounds(), { padding: [20, 20] });
  }
  renderRouteList(); closeSheets(); update();
}

$('cues').onclick = e => {
  const li = e.target.closest('li'); if (!li || !R) return; const c = R.cues[+li.dataset.k];
  if (!gpsOn && !simOn) { prog = Math.max(0, c.s - 30); said = {}; update(true); closeSheets(); }
  else if (map) { map.panTo(R.g.llAt(c.s)); follow = false; $('recenter').style.display = 'block'; closeSheets(); }
};
function scrollCue() { const li = $('cues').children[lastN]; if (li) $('cueBody').scrollTop = li.offsetTop - 60; }

// ---------- profile ----------
const prof = $('prof');
function drawProf() {
  const W = prof.clientWidth, H = prof.clientHeight; if (!W || !R) return;
  const { S, E, total } = R.g; let lo = Infinity, hi = -Infinity; E.forEach(e => { lo = Math.min(lo, e); hi = Math.max(hi, e); }); if (hi - lo < 20) hi = lo + 20;
  const sx = s => s / total * W, sy = e => H - 4 - (e - lo) / (hi - lo) * (H - 18);
  const stepI = Math.max(1, Math.floor(S.length / 400));
  let d = `M0 ${H}`; for (let i = 0; i < S.length; i += stepI) d += ` L${sx(S[i]).toFixed(1)} ${sy(E[i]).toFixed(1)}`; d += ` L${W} ${H} Z`;
  const x = sx(prog);
  prof.innerHTML = `<path d="${d}" fill="var(--line)" opacity=".9"/><clipPath id="pc"><rect width="${x.toFixed(1)}" height="${H}"/></clipPath><path d="${d}" fill="var(--go)" opacity=".45" clip-path="url(#pc)"/>` +
    `<line x1="${x}" x2="${x}" y1="8" y2="${H}" stroke="#ff6b12" stroke-width="2.5"/>` +
    `<text x="${W - 6}" y="20" text-anchor="end" font-size="11" font-weight="600" fill="var(--mute)">${Math.round(hi).toLocaleString()} ft</text>`;
}
const profRO = new ResizeObserver(drawProf); profRO.observe(prof);

// ---------- nav ----------
const fmtD = m => { const f = m * FT; return f < 528 ? { v: String(Math.max(0, Math.round(f / 10) * 10)), u: 'ft' } : { v: (m / MI).toFixed(2), u: 'mi' }; };
const speakD = m => { const f = m * FT; return f < 528 ? `${Math.max(50, Math.round(f / 50) * 50)} feet` : `${(m / MI).toFixed(1)} miles`; };
function speak(t) { if (!voice || !('speechSynthesis' in window)) return; try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t.replace(/·/g, ',')); u.rate = 1.05; speechSynthesis.speak(u); } catch (e) {} }
const buzz = p => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} };

function update(pan) {
  if (!R) return;
  const C = R.cues, g = R.g;
  let n = C.findIndex(c => c.s > prog - 8 && c.type !== 'start'); if (n < 0) n = C.length - 1;
  if (prog < 15 && !gpsOn && !simOn) n = 0;
  const c = C[n], rem = Math.max(0, c.s - prog);
  $('arw').innerHTML = arrowSvg(c.type);
  const f = fmtD(rem); $('dist').innerHTML = `${f.v}<small>${f.u}</small>`;
  $('ctitle').textContent = c.title; $('cnote').textContent = c.note;
  const nx = C[n + 1]; $('then').innerHTML = nx ? `Then <b>${esc(nx.title)}</b> · ${(Math.max(0, nx.s - c.s) * FT < 528 ? Math.round((nx.s - c.s) * FT / 10) * 10 + ' ft' : ((nx.s - c.s) / MI).toFixed(2) + ' mi')} later` : '';
  $('next').classList.toggle('off', off);
  const st = $('status'); st.classList.toggle('bad', off);
  st.textContent = off ? `Off route · ${Math.round(offDist * FT).toLocaleString()} ft away` : simOn ? 'Demo running' : gpsOn ? (locked ? `GPS ±${Math.round(acc * FT)} ft` : 'Finding you…') : 'GPS off';
  $('bar').style.width = (prog / g.total * 100).toFixed(1) + '%';
  $('sDone').textContent = (prog / MI).toFixed(2); $('sLeft').textContent = ((g.total - prog) / MI).toFixed(2);
  $('sEle').textContent = g.hasEle ? Math.round(g.eleAt(prog)).toLocaleString() : '—';
  [...$('cues').children].forEach((li, k) => { li.classList.toggle('done', k < n); li.classList.toggle('cur', k === n); });
  if (n !== lastN) { lastN = n; if ($('cueSheet').classList.contains('open')) scrollCue(); }
  if (gpsOn || simOn) {
    const k = said[n] || 0, ft = rem * FT;
    if (c.type === 'finish') { if (ft < 120 && k < 2) { said[n] = 2; speak('Finish. Route complete.'); buzz([200, 100, 200, 100, 400]); } }
    else if (c.type === 'pass' || c.type === 'info') { if (ft < 200 && k < 2) { said[n] = 2; speak(c.title); } }
    else if (ft < 130 && k < 2) { said[n] = 2; speak(c.title); buzz([300, 120, 300]); }
    else if (ft < 650 && k < 1) { said[n] = 1; speak(`In ${speakD(rem)}, ${c.title}`); buzz(150); }
  }
  drawProf();
  if (map) {
    if (simOn || !gpsOn) { me.setLatLng(g.llAt(prog)); meAcc.setLatLng(g.llAt(prog)).setRadius(1); }
    if (follow && (gpsOn || simOn || pan)) map.panTo(me.getLatLng(), { animate: true });
  }
  const sv = store.get('tcn-prog', {}); sv[routeId] = prog; store.set('tcn-prog', sv);
}

function onFix(lat, lon, a) {
  if (!R) return; const g = R.g;
  acc = a || 0; const [x, y] = g.toXY(lat, lon); const tol = Math.max(40, Math.min(acc, 80));
  let w = locked ? g.project(x, y, prog - 150, prog + 700) : g.project(x, y, prog - 150, prog + 400);
  if (!locked && w.dist > tol) w = g.project(x, y);
  if (w.dist <= tol) { prog = w.s; off = false; offCount = 0; locked = true; }
  else { const gl = g.project(x, y); offCount++; off = true; offDist = w.dist; if (gl.dist < tol && offCount >= 3) { prog = gl.s; off = false; offCount = 0; locked = true; } }
  if (map && gpsOn) { me.setLatLng([lat, lon]); meAcc.setLatLng([lat, lon]).setRadius(acc || 1); }
  update();
}

async function keepAwake() { try { if ('wakeLock' in navigator) wake = await navigator.wakeLock.request('screen'); } catch (e) {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && (gpsOn || simOn)) keepAwake(); });
setInterval(() => { if (!t0) return; const s = Math.floor((Date.now() - t0) / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; $('sTime').textContent = h ? `${h}:${String(m).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`; }, 1000);

function stopAll(quiet) {
  if (watch !== null) navigator.geolocation.clearWatch(watch); watch = null; gpsOn = false;
  clearInterval(simT); simOn = false;
  try { wake && wake.release(); } catch (e) {} wake = null;
  $('bGo').textContent = 'Start GPS'; $('bGo').classList.remove('stop'); $('bSim').classList.remove('on'); $('bSim').textContent = 'Demo'; off = false;
  if (!quiet) update();
}
$('bGo').onclick = () => {
  if (!R) { openSheet('routeSheet'); return; }
  if (gpsOn) { stopAll(); return; }
  stopAll(true);
  if (!('geolocation' in navigator)) { $('status').textContent = 'No GPS in this browser'; return; }
  gpsOn = true; locked = false; t0 = t0 || Date.now(); follow = true; keepAwake();
  speak('Navigation started'); $('bGo').textContent = 'Stop'; $('bGo').classList.add('stop'); update();
  watch = navigator.geolocation.watchPosition(p => onFix(p.coords.latitude, p.coords.longitude, p.coords.accuracy),
    e => { const s = $('status'); s.classList.add('bad'); s.textContent = e.code === 1 ? 'Location blocked: allow it for this site' : 'GPS: ' + e.message; },
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
};
$('bSim').onclick = () => {
  if (!R) return;
  if (simOn) { stopAll(); return; }
  stopAll(true); simOn = true; said = {}; t0 = Date.now(); follow = true; locked = true; $('bSim').textContent = 'Stop'; $('bSim').classList.add('on'); keepAwake();
  const step = Math.max(12, R.g.total / 900);
  simT = setInterval(() => { const s = Math.min(R.g.total, prog + step); const p = R.g.llAt(s); const j = () => (Math.random() - .5) * 0.00008; onFix(p[0] + j(), p[1] + j(), 8); if (s >= R.g.total) stopAll(); }, 400);
};
const setVoice = () => { $('bVoice').classList.toggle('on', voice); document.getElementById('vWave').style.display = voice ? '' : 'none'; };
$('bVoice').onclick = () => { voice = !voice; store.set('tcn-voice', voice); setVoice(); if (voice) speak('Voice on'); };
setVoice();
$('bNext').onclick = () => { if (!R) return; const n = R.cues.findIndex(c => c.s > prog + 1); if (n >= 0) { prog = Math.min(R.g.total, R.cues[n].s + 9); update(true); } };
$('bPrev').onclick = () => { if (!R) return; const p = R.cues.filter(c => c.s < prog - 10); prog = p.length > 1 ? p[p.length - 2].s + 9 : 0; update(true); };

// ---------- boot ----------
(async () => {
  await loadCatalog();
  const q = new URLSearchParams(location.search), want = q.get('route') || location.hash.slice(1);
  const id = want ? 'route:' + want : store.get('tcn-last', catalog[0] ? 'route:' + catalog[0].id : null);
  if (id) openRoute(id); else openSheet('routeSheet');
})();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
