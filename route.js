// route.js: turn a GPX/TCX file (plus optional hand-written cues) into a navigable route.
// Exposes window.Route = { parse(text, fallbackName), build(parsed, cueSheet?) }
(() => {
  const MI = 1609.344, FT = 3.28084;
  const NS = '*';
  const all = (el, tag) => Array.from(el.getElementsByTagNameNS(NS, tag));
  const kid = (el, tag) => el.getElementsByTagNameNS(NS, tag)[0];
  const txt = (el, tag) => { const k = el && kid(el, tag); return k ? k.textContent.trim() : ''; };

  // ---------- parsing ----------
  function parse(text, fallbackName = 'Route') {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('Could not read that file (not valid GPX/TCX XML).');
    const root = doc.documentElement.localName;
    let name = '', pts = [], marks = [];
    if (root === 'gpx') {
      const meta = kid(doc, 'metadata');
      const trk = kid(doc, 'trk') || kid(doc, 'rte');
      name = (meta && txt(meta, 'name')) || (trk && txt(trk, 'name')) || '';
      let nodes = all(doc, 'trkpt');
      if (!nodes.length) nodes = all(doc, 'rtept');
      pts = nodes.map(n => [+n.getAttribute('lat'), +n.getAttribute('lon'), parseFloat(txt(n, 'ele'))]);
      marks = all(doc, 'wpt').map(w => ({
        lat: +w.getAttribute('lat'), lon: +w.getAttribute('lon'),
        name: txt(w, 'name'), note: txt(w, 'desc'), kind: txt(w, 'type') || txt(w, 'sym'), ordered: false
      }));
    } else if (root === 'TrainingCenterDatabase') {
      const c = kid(doc, 'Course') || kid(doc, 'Activity');
      name = c ? txt(c, 'Name') : '';
      pts = all(doc, 'Trackpoint').filter(t => kid(t, 'Position')).map(t => {
        const p = kid(t, 'Position');
        return [+txt(p, 'LatitudeDegrees'), +txt(p, 'LongitudeDegrees'), parseFloat(txt(t, 'AltitudeMeters'))];
      });
      marks = all(doc, 'CoursePoint').filter(t => kid(t, 'Position')).map(t => {
        const p = kid(t, 'Position');
        return { lat: +txt(p, 'LatitudeDegrees'), lon: +txt(p, 'LongitudeDegrees'),
          name: txt(t, 'Name'), note: txt(t, 'Notes'), kind: txt(t, 'PointType'), ordered: true };
      });
    } else throw new Error('Unsupported file. Use a .gpx or .tcx route.');
    pts = pts.filter(p => isFinite(p[0]) && isFinite(p[1]));
    if (pts.length < 2) throw new Error('No track or route points found in that file.');
    return { name: name || fallbackName, pts, marks };
  }

  // ---------- geometry ----------
  function geom(raw) {
    const lat0 = raw[0][0] * Math.PI / 180, KX = 111320 * Math.cos(lat0), KY = 110540;
    const P = [], X = [], Y = [], S = [];
    for (const p of raw) {
      const x = (p[1] - raw[0][1]) * KX, y = (p[0] - raw[0][0]) * KY;
      if (P.length && Math.hypot(x - X[X.length - 1], y - Y[Y.length - 1]) < 0.5) continue;
      S.push(P.length ? S[S.length - 1] + Math.hypot(x - X[X.length - 1], y - Y[Y.length - 1]) : 0);
      P.push(p); X.push(x); Y.push(y);
    }
    // elevation in feet, lightly smoothed; fill gaps
    const hasEle = P.some(p => isFinite(p[2]));
    const E = P.map(p => isFinite(p[2]) ? p[2] * FT : NaN);
    for (let i = 0; i < E.length; i++) if (!isFinite(E[i])) E[i] = i ? E[i - 1] : (E.find(isFinite) || 0);
    const Es = E.map((_, i) => { let s = 0, n = 0; for (let j = Math.max(0, i - 4); j <= Math.min(E.length - 1, i + 4); j++) { s += E[j]; n++; } return s / n; });
    let up = 0, ref = Es[0];
    for (const e of Es) { if (e - ref > 10) { up += e - ref; ref = e; } else if (e < ref) ref = e; }
    const g = { P, X, Y, S, E: Es, hasEle, up, KX, KY, lat0: raw[0][0], lon0: raw[0][1], total: S[S.length - 1] };
    g.toXY = (lat, lon) => [(lon - g.lon0) * KX, (lat - g.lat0) * KY];
    g.idxAt = s => { let lo = 0, hi = S.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m] <= s) lo = m; else hi = m; } return lo; };
    g.xyAt = s => { s = Math.max(0, Math.min(g.total, s)); const i = Math.min(g.idxAt(s), S.length - 2); const u = (s - S[i]) / ((S[i + 1] - S[i]) || 1); return [X[i] + u * (X[i + 1] - X[i]), Y[i] + u * (Y[i + 1] - Y[i])]; };
    g.llAt = s => { s = Math.max(0, Math.min(g.total, s)); const i = Math.min(g.idxAt(s), S.length - 2); const u = (s - S[i]) / ((S[i + 1] - S[i]) || 1); return [P[i][0] + u * (P[i + 1][0] - P[i][0]), P[i][1] + u * (P[i + 1][1] - P[i][1])]; };
    g.eleAt = s => Es[g.idxAt(Math.max(0, Math.min(g.total, s)))];
    // signed turn (deg, + = right) at distance s, using +/- w metres
    g.turnAt = (s, w = 25) => {
      const a = g.xyAt(s - w), b = g.xyAt(s), c = g.xyAt(s + w);
      const h1 = Math.atan2(b[0] - a[0], b[1] - a[1]), h2 = Math.atan2(c[0] - b[0], c[1] - b[1]);
      return ((h2 - h1) * 180 / Math.PI + 540) % 360 - 180;
    };
    g.project = (x, y, from = 0, to = Infinity) => {
      let best = { dist: Infinity, s: 0 };
      for (let i = 0; i < P.length - 1; i++) {
        if (S[i + 1] < from || S[i] > to) continue;
        const ax = X[i], ay = Y[i], dx = X[i + 1] - ax, dy = Y[i + 1] - ay, L2 = dx * dx + dy * dy || 1;
        const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
        const d = Math.hypot(x - ax - u * dx, y - ay - u * dy);
        if (d < best.dist) best = { dist: d, s: S[i] + u * (S[i + 1] - S[i]) };
      }
      return best;
    };
    return g;
  }

  // ---------- cue helpers ----------
  const typeFromAngle = a => { const m = Math.abs(a), r = a > 0 ? 'R' : 'L'; return m < 30 ? 'pass' : m < 60 ? 'B' + r : m < 125 ? r : 'S' + r; };
  const WORD = { L: 'Turn left', R: 'Turn right', SL: 'Sharp left', SR: 'Sharp right', BL: 'Bear left', BR: 'Bear right', pass: 'Continue', info: '' };
  // read a direction out of a free-text label like "L Ridge", "Sharp Right", "Slight Left", "R>>>"
  function dirFromLabel(s) {
    const t = s.trim().toLowerCase();
    const rules = [[/^(sharp\s*left|sl)\b/, 'SL'], [/^(sharp\s*right|sr)\b/, 'SR'], [/^(slight|bear|keep|stay)\s*left|^bl\b/, 'BL'], [/^(slight|bear|keep|stay)\s*right|^br\b/, 'BR'],
      [/^(left|l)(\b|>|\s|$)/, 'L'], [/^(right|r)(\b|>|\s|$)/, 'R'], [/^(straight|continue|cross|s)\b/, 'pass']];
    for (const [re, ty] of rules) { const m = t.match(re); if (m) return { type: ty, rest: s.trim().slice(m[0].length).replace(/^[\s>·:\-]+|[>\s]+$/g, '') }; }
    return null;
  }
  const TCX = { left: 'L', right: 'R', 'sharp left': 'SL', 'sharp right': 'SR', 'slight left': 'BL', 'slight right': 'BR', straight: 'pass' };

  function cueFromMark(g, m, s) {
    const ang = g.turnAt(s);
    let type, title = m.name || '';
    const k = (m.kind || '').toLowerCase();
    const d = dirFromLabel(title);
    if (TCX[k]) type = TCX[k];
    else if (d) { type = d.type; title = d.rest; }
    else if (/^(generic|summit|water|food|danger|first aid|valley|1st category|2nd category|3rd category|4th category|hors category|sprint)$/.test(k) || !k) type = Math.abs(ang) < 30 ? 'info' : typeFromAngle(ang);
    else type = typeFromAngle(ang);
    // refine plain L/R to sharp/bear using geometry when the label only gave a side
    if ((type === 'L' || type === 'R') && Math.sign(ang) === (type === 'R' ? 1 : -1)) {
      const g2 = typeFromAngle(ang); if (g2 !== 'pass') type = g2;
    }
    const verb = WORD[type] || '';
    const full = type === 'info' || type === 'pass' ? (title || verb) : (title ? `${verb} · ${title}` : verb);
    return { s, type, title: full, note: m.note || '', ang };
  }

  // snap waypoints that may be passed more than once to the most turn-like pass
  function snapMarks(g, marks) {
    const out = []; let last = 0;
    for (const m of marks) {
      const [x, y] = g.toXY(m.lat, m.lon);
      if (m.ordered) { const p = g.project(x, y, last - 5, Infinity); if (p.dist < 60) { out.push(cueFromMark(g, m, p.s)); last = p.s; } continue; }
      // find every pass within 40 m
      const passes = []; let cur = null;
      for (let i = 0; i < g.P.length; i++) {
        const d = Math.hypot(g.X[i] - x, g.Y[i] - y);
        if (d < 40) { if (!cur || g.S[i] - cur.lastS > 80) { cur = { best: d, s: g.S[i], lastS: g.S[i] }; passes.push(cur); } else { cur.lastS = g.S[i]; if (d < cur.best) { cur.best = d; cur.s = g.S[i]; } } }
      }
      if (!passes.length) continue;
      // refine each pass by projection
      passes.forEach(p => { const q = g.project(x, y, p.s - 60, p.s + 60); p.s = q.s; p.ang = g.turnAt(q.s); });
      const d = dirFromLabel(m.name || '');
      const want = d && d.type !== 'pass' ? (d.type.endsWith('R') ? 1 : -1) : 0;
      let pick;
      if (passes.length === 1) pick = passes[0];
      else if (want) pick = passes.filter(p => Math.sign(p.ang) === want).sort((a, b) => Math.abs(b.ang) - Math.abs(a.ang))[0] || passes[0];
      else pick = passes.slice().sort((a, b) => Math.abs(b.ang) - Math.abs(a.ang))[0];
      out.push(cueFromMark(g, m, pick.s));
    }
    return out;
  }

  // geometry-only turn detection for bare tracks
  function autoTurns(g) {
    const step = 5, found = [];
    for (let s = 40; s < g.total - 40; s += step) {
      const a = g.turnAt(s, 20);
      if (Math.abs(a) >= 50) found.push({ s, a });
    }
    // keep local maxima, at least 60 m apart
    const cues = [];
    for (const f of found.sort((p, q) => Math.abs(q.a) - Math.abs(p.a))) {
      if (cues.some(c => Math.abs(c.s - f.s) < 60)) continue;
      const type = typeFromAngle(f.a);
      cues.push({ s: f.s, type, title: WORD[type], note: '', ang: f.a, auto: true });
    }
    return cues;
  }

  // ---------- build ----------
  function build(parsed, sheet) {
    const g = geom(parsed.pts);
    let cues, source;
    if (sheet && Array.isArray(sheet.cues) && sheet.cues.length) {
      source = 'handcrafted';
      cues = sheet.cues.map(c => {
        let s;
        if (isFinite(c.lat) && isFinite(c.lon)) { const [x, y] = g.toXY(c.lat, c.lon); const h = isFinite(c.mi) ? c.mi * MI : null; s = (h == null ? g.project(x, y) : g.project(x, y, h - 300, h + 300)).s; }
        else s = Math.min(g.total, (c.mi || 0) * MI);
        return { s, type: c.type || 'info', title: c.title || '', note: c.note || '' };
      });
    } else if (parsed.marks.length) { source = 'waypoints'; cues = snapMarks(g, parsed.marks); }
    else { source = 'auto'; cues = autoTurns(g); }
    cues = cues.filter(c => c.type !== 'start' && c.type !== 'finish' && c.s > 15 && c.s < g.total - 15);
    cues.sort((a, b) => a.s - b.s);
    // drop near-duplicates (same spot, same kind)
    cues = cues.filter((c, i) => !(i && Math.abs(c.s - cues[i - 1].s) < 8 && c.type === cues[i - 1].type));
    const sStart = sheet && sheet.cues && sheet.cues.find(c => c.type === 'start');
    const sEnd = sheet && sheet.cues && sheet.cues.find(c => c.type === 'finish');
    const loop = Math.hypot(g.X[0] - g.X[g.X.length - 1], g.Y[0] - g.Y[g.Y.length - 1]) < 80;
    cues.unshift({ s: 0, type: 'start', title: sStart ? sStart.title : 'Start', note: sStart ? sStart.note || '' : '' });
    cues.push({ s: g.total, type: 'finish', title: sEnd ? sEnd.title : loop ? 'Finish (back at start)' : 'Finish', note: sEnd ? sEnd.note || '' : '' });
    cues.forEach(c => { c.mi = c.s / MI; });
    return { name: (sheet && sheet.name) || parsed.name, g, cues, source };
  }

  window.Route = { parse, build, MI, FT };
})();
