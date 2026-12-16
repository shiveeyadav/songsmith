// Songsmith Studio: a multitrack editor in the browser, like Suno Studio.
// Audio tracks (your songs, their stems, uploads, mic recordings, AI clips) and instrument tracks
// (piano roll + built-in synths and drums). Per-track volume, pan, mute, solo, EQ, compressor,
// reverb and delay. BPM grid with snap, metronome, loop, undo/redo, autosave, and export to a song.
(() => {
const ST = { proj: null, data: null, sel: null, selTrack: null, pps: 40, snap: true, playing: false, pos: 0, recording: false, keys: false, met: false, undo: [], redo: [], saveT: null, dirty: false };
const BUF = new Map(), PEAKS = new Map(), LOAD = new Map();
const COLORS = ['#ff8a3d', '#6ef2c4', '#ff5d8f', '#8fb3ff', '#ffd25a', '#c18bff', '#5ce1ff', '#ff9ec7'];
const INSTR = { piano: 'Piano', synth: 'Synth lead', bass: 'Bass', pad: 'Pad', pluck: 'Pluck', drums: 'Drums' };
const DRUMS = { 36: 'Kick', 38: 'Snare', 39: 'Clap', 42: 'Hi-hat', 46: 'Open hat', 45: 'Low tom', 48: 'Hi tom', 49: 'Crash' };
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'], nn = p => NOTE[p % 12] + (Math.floor(p / 12) - 1);
const uid = () => Math.random().toString(36).slice(2, 10);
const spb = () => 60 / ST.data.bpm, bar = () => spb() * ST.data.sig;
const snapT = t => ST.snap ? Math.round(t / (spb() / 2)) * (spb() / 2) : Math.round(t * 100) / 100;
let ctx = null, live = null, sched = null;
const AC = () => { if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume(); return ctx; };

// ---------- loading audio ----------
async function loadBuf(src) {
  if (BUF.has(src)) return BUF.get(src);
  if (!LOAD.has(src)) LOAD.set(src, (async () => {
    const r = await fetch(src); if (!r.ok) throw new Error('Could not load audio');
    const b = await AC().decodeAudioData(await r.arrayBuffer()); BUF.set(src, b);
    const ch = b.getChannelData(0), per = Math.max(1, Math.floor(b.sampleRate / 100)), n = Math.ceil(ch.length / per), pk = new Float32Array(n);
    for (let i = 0; i < n; i++) { let m = 0; for (let j = i * per, e = Math.min(ch.length, j + per); j < e; j += 4) { const v = Math.abs(ch[j]); if (v > m) m = v; } pk[i] = m; }
    PEAKS.set(src, pk); return b;
  })());
  return LOAD.get(src);
}

// ---------- synths ----------
const mtof = p => 440 * Math.pow(2, (p - 69) / 12);
let NOISE = null; const noise = c => { if (NOISE && NOISE.sampleRate === c.sampleRate) return NOISE; const b = c.createBuffer(1, c.sampleRate, c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; return (NOISE = b); };
function voice(c, out, inst, p, t, d, v = .8) {
  if (inst === 'drums') return drum(c, out, p, t, v);
  const g = c.createGain(), f = c.createBiquadFilter(); f.type = 'lowpass'; f.connect(g); g.connect(out);
  const P = { piano: { w: ['triangle', 'sine'], a: .005, dc: .9, s: .25, r: .35, cut: 3200, det: 4 }, synth: { w: ['sawtooth', 'square'], a: .01, dc: .2, s: .6, r: .2, cut: 2600, det: 8 },
    bass: { w: ['sawtooth', 'sine'], a: .005, dc: .25, s: .5, r: .12, cut: 700, det: 0, oct: -1 }, pad: { w: ['sawtooth', 'triangle'], a: .35, dc: .6, s: .7, r: .9, cut: 1600, det: 12 },
    pluck: { w: ['square', 'triangle'], a: .002, dc: .18, s: 0, r: .15, cut: 2200, det: 3 } }[inst] || {};
  const fr = mtof(p + 12 * (P.oct || 0)), end = t + Math.max(.05, d), pk = v * .22;
  f.frequency.setValueAtTime(P.cut * 1.8, t); f.frequency.exponentialRampToValueAtTime(Math.max(200, P.cut * (inst === 'pluck' ? .3 : .8)), t + P.dc + .01);
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(pk, t + P.a); g.gain.setTargetAtTime(pk * P.s, t + P.a, P.dc / 3);
  g.gain.setValueAtTime(pk * Math.max(P.s, .0001), end); g.gain.setTargetAtTime(0, end, P.r / 3);
  P.w.forEach((w, i) => { const o = c.createOscillator(); o.type = w; o.frequency.value = fr; o.detune.value = i ? P.det : -P.det; const og = c.createGain(); og.gain.value = i ? .5 : 1; o.connect(og); og.connect(f); o.start(t); o.stop(end + P.r * 2); });
}
function drum(c, out, p, t, v) {
  const g = c.createGain(); g.connect(out); g.gain.value = v;
  if (p === 36 || p === 45 || p === 48) { // kick and toms: a sine that drops in pitch
    const o = c.createOscillator(), e = c.createGain(), f0 = p === 36 ? 150 : p === 45 ? 180 : 260; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(p === 36 ? 42 : f0 / 2.2, t + .18);
    e.gain.setValueAtTime(1, t); e.gain.exponentialRampToValueAtTime(.001, t + (p === 36 ? .45 : .35)); o.connect(e); e.connect(g); o.start(t); o.stop(t + .5); return;
  }
  const n = c.createBufferSource(); n.buffer = noise(c); const f = c.createBiquadFilter(), e = c.createGain();
  const hat = p === 42 || p === 46, len = p === 42 ? .06 : p === 46 ? .3 : p === 49 ? 1.2 : p === 39 ? .18 : .2;
  f.type = hat || p === 49 ? 'highpass' : 'bandpass'; f.frequency.value = hat ? 7500 : p === 49 ? 5000 : p === 39 ? 1500 : 1800; f.Q.value = p === 39 ? 1.5 : .8;
  e.gain.setValueAtTime(hat ? .5 : .9, t); e.gain.exponentialRampToValueAtTime(.001, t + len); n.connect(f); f.connect(e); e.connect(g); n.start(t); n.stop(t + len + .05);
  if (p === 38) { const o = c.createOscillator(), oe = c.createGain(); o.frequency.value = 190; oe.gain.setValueAtTime(.6, t); oe.gain.exponentialRampToValueAtTime(.001, t + .12); o.connect(oe); oe.connect(g); o.start(t); o.stop(t + .15); }
  if (p === 39) [0.012, 0.024].forEach(dt => { const m = c.createBufferSource(); m.buffer = noise(c); const me2 = c.createGain(); me2.gain.setValueAtTime(.7, t + dt); me2.gain.exponentialRampToValueAtTime(.001, t + dt + .02); m.connect(me2); me2.connect(g); m.start(t + dt); m.stop(t + dt + .03); });
}
function click(c, out, t, accent) { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = accent ? 1600 : 1000; g.gain.setValueAtTime(.35, t); g.gain.exponentialRampToValueAtTime(.001, t + .05); o.connect(g); g.connect(out); o.start(t); o.stop(t + .06); }

// ---------- mixer graph: track → EQ → compressor → pan → volume → master, with reverb and delay sends ----------
function impulse(c, sec = 2.4) { const n = Math.floor(c.sampleRate * sec), b = c.createBuffer(2, n, c.sampleRate); for (let k = 0; k < 2; k++) { const d = b.getChannelData(k); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3); } return b; }
function buildGraph(c, dest, withMeters) {
  const master = c.createGain(), lim = c.createDynamicsCompressor(); lim.threshold.value = -3; lim.ratio.value = 12; lim.attack.value = .002; lim.release.value = .15;
  master.connect(lim); lim.connect(dest);
  const rev = c.createConvolver(); rev.buffer = impulse(c); rev.connect(master);
  const dly = c.createDelay(2), fb = c.createGain(), dtone = c.createBiquadFilter(); dly.delayTime.value = spb() * .75; fb.gain.value = .35; dtone.type = 'lowpass'; dtone.frequency.value = 3500;
  dly.connect(dtone); dtone.connect(fb); fb.connect(dly); dtone.connect(master);
  const anyS = ST.data.tracks.some(t => t.solo), T = {};
  for (const t of ST.data.tracks) {
    const fx = t.fx || {}, inp = c.createGain(), lo = c.createBiquadFilter(), mid = c.createBiquadFilter(), hi = c.createBiquadFilter();
    lo.type = 'lowshelf'; lo.frequency.value = 220; lo.gain.value = (fx.eq || [0, 0, 0])[0]; mid.type = 'peaking'; mid.frequency.value = 1200; mid.Q.value = .8; mid.gain.value = (fx.eq || [0, 0, 0])[1]; hi.type = 'highshelf'; hi.frequency.value = 5000; hi.gain.value = (fx.eq || [0, 0, 0])[2];
    inp.connect(lo); lo.connect(mid); mid.connect(hi); let last = hi;
    if (fx.comp) { const cp = c.createDynamicsCompressor(); cp.threshold.value = -22; cp.ratio.value = 4; cp.attack.value = .005; cp.release.value = .2; const mk = c.createGain(); mk.gain.value = 1.6; last.connect(cp); cp.connect(mk); last = mk; }
    const pan = c.createStereoPanner(); pan.pan.value = t.pan || 0; const vol = c.createGain(); vol.gain.value = (t.mute || (anyS && !t.solo)) ? 0 : (t.vol ?? .8);
    last.connect(pan); pan.connect(vol); vol.connect(master);
    const rs = c.createGain(); rs.gain.value = fx.rev || 0; vol.connect(rs); rs.connect(rev);
    const ds = c.createGain(); ds.gain.value = fx.dly || 0; vol.connect(ds); ds.connect(dly);
    let an = null; if (withMeters) { an = c.createAnalyser(); an.fftSize = 256; vol.connect(an); }
    T[t.id] = { inp, vol, pan, an };
  }
  let man = null; if (withMeters) { man = c.createAnalyser(); man.fftSize = 256; lim.connect(man); }
  return { master, T, man };
}

// ---------- scheduling (used for live play and for the offline mixdown) ----------
function clipEnd(cl) { return cl.start + cl.len; }
function startClip(c, g, t, cl, at, from, until, srcs) { // play the part of a clip between timeline times from..until, starting at context time `at`
  if (t.type === 'audio') {
    const b = BUF.get(cl.src); if (!b) return;
    const off = cl.off + (from - cl.start), dur = Math.min(until, clipEnd(cl)) - from; if (dur <= 0.005 || off >= b.duration) return;
    const s = c.createBufferSource(); s.buffer = b; const cg = c.createGain(); s.connect(cg); cg.connect(g.T[t.id].inp);
    const gain = cl.gain ?? 1; cg.gain.setValueAtTime(gain, at);
    if (cl.fi && from < cl.start + cl.fi) { cg.gain.setValueAtTime(gain * (from - cl.start) / cl.fi, at); cg.gain.linearRampToValueAtTime(gain, at + (cl.start + cl.fi - from)); }
    if (cl.fo) { const fs = clipEnd(cl) - cl.fo; if (fs > from) cg.gain.setValueAtTime(gain, at + (fs - from)); cg.gain.linearRampToValueAtTime(0, at + dur); }
    s.start(at, off, dur); srcs && srcs.push(s);
  } else {
    const k = spb(); for (const n of cl.notes || []) { const nt = cl.start + n.t * k; if (nt >= from - 1e-4 && nt < Math.min(until, clipEnd(cl))) voice(c, g.T[t.id].inp, t.inst, n.p, at + (nt - from), n.d * k, n.v ?? .8); }
  }
}
function playSpan(c, g, from, until, at, srcs, met) { // everything between from..until on the timeline, starting at context time `at`
  for (const t of ST.data.tracks) for (const cl of t.clips) if (cl.start < until && clipEnd(cl) > from) startClip(c, g, t, cl, at + Math.max(0, cl.start - from), Math.max(from, cl.start), until, srcs);
  if (met) { const k = spb(); for (let i = Math.ceil(from / k - 1e-6); i * k < until; i++) click(c, g.master, at + (i * k - from), i % ST.data.sig === 0); }
}
function projLen() { let e = 0; for (const t of ST.data.tracks) for (const cl of t.clips) e = Math.max(e, clipEnd(cl)); return e; }

function play() {
  if (ST.playing) return stop(); const c = AC(); ST.playing = true; $('#stPlay').textContent = '❚❚'; $('#stPlay').classList.add('on');
  const lp = ST.data.loop && ST.data.loop.on && ST.data.loop.b > ST.data.loop.a + .1 ? ST.data.loop : null;
  if (lp && (ST.pos < lp.a || ST.pos >= lp.b)) ST.pos = lp.a;
  live = { g: buildGraph(c, c.destination, true), srcs: [] };
  const go = (from, at) => { const until = lp ? lp.b : Math.max(projLen(), from) + 1; playSpan(c, live.g, from, until, at, live.srcs, ST.met); return { from, at, until }; };
  let seg = go(ST.pos, c.currentTime + .05);
  sched = setInterval(() => {
    const now = c.currentTime; ST.pos = seg.from + Math.max(0, now - seg.at);
    if (lp && now >= seg.at + (seg.until - seg.from) - .12 && !seg.next) { seg.next = true; const at = seg.at + (seg.until - seg.from); const ns = () => { seg = go(lp.a, at); }; ns(); }
    if (!lp && ST.pos > projLen() + .5 && !ST.recording) { stop(); ST.pos = 0; }
    drawHead(); meters();
  }, 30);
}
function stop() {
  if (!ST.playing) return; ST.playing = false; clearInterval(sched); $('#stPlay').textContent = '▶'; $('#stPlay').classList.remove('on');
  if (live) { live.srcs.forEach(s => { try { s.stop(); } catch (_) {} }); try { live.g.master.disconnect(); } catch (_) {} live = null; }
  if (ST.recording) stopRec(); drawHead(); meters(true);
}
function seek(t) { const was = ST.playing; if (was) stop(); ST.pos = Math.max(0, t); drawHead(); if (was) play(); }

// ---------- recording (mic into the armed audio track) ----------
let rec = null;
async function startRec() {
  const t = ST.data.tracks.find(x => x.arm && x.type === 'audio') || (ST.selTrack && ST.data.tracks.find(x => x.id === ST.selTrack && x.type === 'audio'));
  if (!t) return toast('Arm an audio track first (the ● button on the track).');
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } }); } catch (_) { return toast('Microphone permission is needed to record.'); }
  const mr = new MediaRecorder(stream), chunks = []; mr.ondataavailable = e => e.data.size && chunks.push(e.data);
  rec = { mr, stream, t, start: ST.pos, chunks }; ST.recording = true; $('#stRec').classList.add('on'); mr.start(); if (!ST.playing) play();
}
function stopRec() {
  if (!rec) return; const r = rec; rec = null; ST.recording = false; $('#stRec').classList.remove('on');
  r.mr.onstop = async () => {
    r.stream.getTracks().forEach(x => x.stop());
    try {
      toast('Saving your recording…'); const b = await AC().decodeAudioData(await new Blob(r.chunks).arrayBuffer());
      const up = await upload(wav2(b)); BUF.set(up.url, b); await loadBuf(up.url);
      change(() => r.t.clips.push({ id: uid(), name: 'Recording', src: up.url, start: r.start, off: 0, len: b.duration, gain: 1 })); toast('Recording added.');
    } catch (e) { toast(e.message || 'Could not save the recording.'); }
  }; r.mr.stop();
}

// ---------- WAV (stereo) + upload ----------
function wav2(buf) {
  const chs = Math.min(2, buf.numberOfChannels), L = buf.getChannelData(0), R = chs > 1 ? buf.getChannelData(1) : L, n = L.length, rate = buf.sampleRate, out = new DataView(new ArrayBuffer(44 + n * 4));
  const w = (o, s) => [...s].forEach((ch, i) => out.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF'); out.setUint32(4, 36 + n * 4, true); w(8, 'WAVE'); w(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 2, true);
  out.setUint32(24, rate, true); out.setUint32(28, rate * 4, true); out.setUint16(32, 4, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, n * 4, true);
  for (let i = 0, o = 44; i < n; i++, o += 4) { out.setInt16(o, Math.max(-1, Math.min(1, L[i])) * 0x7fff, true); out.setInt16(o + 2, Math.max(-1, Math.min(1, R[i])) * 0x7fff, true); }
  return new Blob([out], { type: 'audio/wav' });
}
async function upload(blob) {
  const r = await fetch('/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': /wav/.test(blob.type) ? 'audio/wav' : 'audio/mpeg' }, body: blob });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Upload failed'); return j;
}
async function mixdown(from = 0, to = projLen()) {
  if (to - from < .5) throw new Error('Add some clips first.');
  await Promise.all(ST.data.tracks.flatMap(t => t.clips.filter(c => c.src).map(c => loadBuf(c.src))));
  const rate = 44100, tail = 1.5, oc = new OfflineAudioContext(2, Math.ceil((to - from + tail) * rate), rate);
  const g = buildGraph(oc, oc.destination, false); playSpan(oc, g, from, to, 0, null, false); return oc.startRendering();
}

// ---------- undo / save ----------
function change(fn, keepSel) { ST.undo.push(JSON.stringify(ST.data)); if (ST.undo.length > 60) ST.undo.shift(); ST.redo = []; fn(); dirty(); render(keepSel); }
function undo(r) { const a = r ? ST.redo : ST.undo, b = r ? ST.undo : ST.redo; if (!a.length) return; b.push(JSON.stringify(ST.data)); ST.data = JSON.parse(a.pop()); dirty(); render(); }
function dirty() { ST.dirty = true; $('#stSave').textContent = 'Saving…'; clearTimeout(ST.saveT); ST.saveT = setTimeout(save, 1200); }
async function save() {
  try { await api('projects/' + ST.proj.id, { method: 'PATCH', body: { data: ST.data, name: ST.proj.name } }); ST.dirty = false; $('#stSave').textContent = 'Saved'; }
  catch (e) { $('#stSave').textContent = 'Not saved'; toast(e.message); }
}
window.addEventListener('beforeunload', e => { if (ST.dirty && location.pathname.startsWith('/studio/')) { e.preventDefault(); e.returnValue = ''; } });

// ---------- page ----------
async function studio() {
  const v = $('#view'); document.body.classList.add('studio-on');
  if (!me) { v.innerHTML = `<h1>Studio</h1><p class="lead">Arrange your songs, stems, recordings and AI clips on a timeline, play parts on the piano roll, mix, and export a new song.</p><button class="btn go" id="sIn">Log in to open the Studio</button>`; $('#sIn').onclick = () => login(location.pathname); return; }
  const m = location.pathname.match(/^\/studio\/([\w-]+)/);
  if (!m) return projects(v);
  try { const j = await api('projects/' + m[1]); ST.proj = j.project; ST.data = j.project.data; ST.data.tracks = ST.data.tracks || []; ST.undo = []; ST.redo = []; ST.sel = null; ST.pos = 0; }
  catch (e) { v.innerHTML = `<p class="lead">${esc(e.message)}</p><a class="btn" href="/studio" data-nav>All projects</a>`; return; }
  v.innerHTML = `<div class="st">
    <div class="st-top"><a href="/studio" data-nav class="ghost st-back" aria-label="All projects">←</a><input id="stName" class="st-name" value="${esc(ST.proj.name)}" aria-label="Project name" maxlength="60">
      <span class="st-save" id="stSave">Saved</span><span class="st-sp"></span>
      <button class="btn small" id="stUndo" title="Undo (Ctrl+Z)">↶</button><button class="btn small" id="stRedo" title="Redo (Ctrl+Shift+Z)">↷</button>
      <button class="btn small go" id="stExport">Export song</button></div>
    <div class="st-tr">
      <button class="st-b" id="stHome" title="Back to start (Home)">⏮</button><button class="st-b big" id="stPlay" title="Play / pause (Space)">▶</button><button class="st-b rec" id="stRec" title="Record into the armed track (R)">●</button>
      <span class="st-time" id="stTime">1.1.1</span>
      <label class="st-f">BPM <input type="number" id="stBpm" min="40" max="240" value="${ST.data.bpm}"></label>
      <label class="st-f">Time <select id="stSig">${[3, 4, 6].map(n => `<option value="${n}"${ST.data.sig === n ? ' selected' : ''}>${n}/4</option>`).join('')}</select></label>
      <button class="st-t${ST.data.loop && ST.data.loop.on ? ' on' : ''}" id="stLoop" title="Loop the marked region (L). Drag on the ruler to mark it.">⟲ Loop</button>
      <button class="st-t" id="stMet" title="Metronome (M)">♩ Click</button><button class="st-t on" id="stSnap" title="Snap clips and notes to the beat grid">⊞ Snap</button>
      <button class="st-t" id="stKeys" title="Play the selected instrument with your computer keyboard (A–K)">⌨ Keys</button>
      <label class="st-f st-zoom">Zoom <input type="range" id="stZoom" min="10" max="160" value="${ST.pps}"></label>
      <span class="st-meter" aria-hidden="true"><i id="stMM"></i></span></div>
    <div class="st-main"><div class="st-heads" id="stHeads"></div><div class="st-lane" id="stLane"><div class="st-ruler" id="stRuler"></div><div class="st-tracks" id="stTracks"></div><div class="st-head" id="stHead"></div></div></div>
    <div class="st-add"><button class="btn small" id="stAddA">+ Audio track</button><button class="btn small" id="stAddI">+ Instrument</button><button class="btn small" id="stAddD">+ Drums</button>
      <span class="st-sp"></span><button class="btn small" id="stClip">+ Add audio…</button><button class="btn small" id="stGen">✨ AI clip…</button></div>
    <div class="st-panel" id="stPanel"></div></div>
    <div class="sheet" id="stSheet" hidden><div class="sheet-in card" id="stSheetIn"></div></div>`;
  wire(); render(); ST.data.tracks.forEach(t => t.clips.forEach(c => c.src && loadBuf(c.src).then(b => { if (c.off + c.len > b.duration + .05) c.len = Math.max(.1, b.duration - c.off); render(true); }).catch(() => {})));
}
async function projects(v) {
  v.innerHTML = `<h1>Studio</h1><p class="lead">A multitrack editor in your browser. Bring in your songs and their stems, record your voice, play parts on the piano roll, ask AI for a beat or a bass line, mix it, then export it as a new song.</p>
    <div class="st-new"><input type="text" id="npName" placeholder="Project name" maxlength="60"><button class="btn go" id="npGo">New project</button></div><div id="pl" class="st-plist"><p class="lead">Loading…</p></div>`;
  $('#npGo').onclick = async () => { const j = await api('projects', { body: { name: $('#npName').value } }); go('/studio/' + j.project.id); };
  $('#npName').onkeydown = e => e.key === 'Enter' && $('#npGo').click();
  const j = await api('projects'); const pl = $('#pl');
  pl.innerHTML = j.projects.length ? j.projects.map(p => `<div class="st-pi"><a href="/studio/${p.id}" data-nav><b>${esc(p.name)}</b><small>${p.tracks} tracks · ${p.bpm} BPM · edited ${ago(p.updated)}</small></a><button class="ghost" data-del="${p.id}" aria-label="Delete project ${esc(p.name)}">🗑</button></div>`).join('') : '<p class="lead">No projects yet. Start one above.</p>';
  pl.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { if (!confirm('Delete this project? Its clips stay in your uploads.')) return; await api('projects/' + b.dataset.del, { method: 'DELETE' }); projects(v); });
}

function wire() {
  $('#stPlay').onclick = play; $('#stHome').onclick = () => seek(0); $('#stRec').onclick = () => ST.recording ? stop() : startRec();
  $('#stUndo').onclick = () => undo(); $('#stRedo').onclick = () => undo(true);
  $('#stName').onchange = e => { ST.proj.name = e.target.value.trim() || 'Untitled project'; dirty(); };
  $('#stBpm').onchange = e => change(() => { const nb = Math.max(40, Math.min(240, +e.target.value || 120)); ST.data.bpm = nb; });
  $('#stSig').onchange = e => change(() => { ST.data.sig = +e.target.value; });
  $('#stLoop').onclick = () => change(() => { const l = ST.data.loop || (ST.data.loop = { a: 0, b: bar() * 4 }); l.on = !l.on; }, true);
  $('#stMet').onclick = e => { ST.met = !ST.met; e.currentTarget.classList.toggle('on', ST.met); };
  $('#stSnap').onclick = e => { ST.snap = !ST.snap; e.currentTarget.classList.toggle('on', ST.snap); };
  $('#stKeys').onclick = e => { ST.keys = !ST.keys; e.currentTarget.classList.toggle('on', ST.keys); if (ST.keys) toast('Keys on: A W S E D F T G Y H U J K play notes, Z/X change octave.'); };
  $('#stZoom').oninput = e => { ST.pps = +e.target.value; render(true); };
  $('#stAddA').onclick = () => addTrack('audio'); $('#stAddI').onclick = () => addTrack('midi', 'piano'); $('#stAddD').onclick = () => addTrack('midi', 'drums');
  $('#stClip').onclick = addAudioSheet; $('#stGen').onclick = genSheet;
  $('#stExport').onclick = exportSheet;
  $('#stSheet').onclick = e => { if (e.target.id === 'stSheet') $('#stSheet').hidden = true; };
  // ruler: click to move the playhead, drag to mark the loop region
  const ru = $('#stRuler'); ru.onpointerdown = e => {
    const x0 = e.clientX, r = ru.getBoundingClientRect(), t0 = (x0 - r.left) / ST.pps; let moved = false;
    const mv = ev => { const t1 = (ev.clientX - r.left) / ST.pps; if (Math.abs(ev.clientX - x0) > 4) { moved = true; ST.data.loop = { on: true, a: snapT(Math.min(t0, t1)), b: snapT(Math.max(t0, t1)) }; drawRuler(); $('#stLoop').classList.add('on'); } };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); if (moved) dirty(); else seek(snapT(t0)); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  };
  $('#stLane').onscroll = () => { $('#stHeads').scrollTop = $('#stLane').scrollTop; };
}
function addTrack(type, inst) {
  change(() => { const n = ST.data.tracks.length; if (n >= 16) return toast('16 tracks is the limit.');
    const t = { id: uid(), name: type === 'audio' ? 'Audio ' + (ST.data.tracks.filter(x => x.type === 'audio').length + 1) : INSTR[inst], type, inst, color: COLORS[n % COLORS.length], vol: .8, pan: 0, fx: { eq: [0, 0, 0], comp: false, rev: inst === 'pad' ? .3 : .08, dly: 0 }, clips: [] };
    if (type === 'midi') t.clips.push({ id: uid(), name: INSTR[inst], start: snapT(ST.pos), len: bar() * 2, notes: inst === 'drums' ? demoBeat() : [] });
    ST.data.tracks.push(t); ST.selTrack = t.id; if (t.clips[0]) ST.sel = t.clips[0].id; });
}
function demoBeat() { const n = []; for (let b = 0; b < 8; b++) { if (b % 2 === 0) n.push({ p: 36, t: b, d: .5, v: .95 }); else n.push({ p: 38, t: b, d: .5, v: .85 }); n.push({ p: 42, t: b, d: .25, v: .5 }, { p: 42, t: b + .5, d: .25, v: .4 }); } return n; }
function findClip(id) { for (const t of ST.data.tracks) { const c = t.clips.find(x => x.id === id); if (c) return [t, c]; } return [null, null]; }

// ---------- drawing ----------
function render(keepPanel) {
  if (!$('#stTracks')) return;
  $('#stBpm').value = ST.data.bpm; $('#stLoop').classList.toggle('on', !!(ST.data.loop && ST.data.loop.on));
  const W = Math.max(projLen() + bar() * 8, 60) * ST.pps; $('#stTracks').style.width = $('#stRuler').style.width = W + 'px';
  const anyS = ST.data.tracks.some(t => t.solo);
  $('#stHeads').innerHTML = `<div class="st-hsp"></div>` + ST.data.tracks.map(t => `<div class="st-th${ST.selTrack === t.id ? ' sel' : ''}" data-t="${t.id}" style="--c:${t.color}">
      <div class="st-thr"><input class="st-tn" value="${esc(t.name)}" aria-label="Track name" maxlength="30"><button class="st-x" data-act="del" aria-label="Delete track" title="Delete track">✕</button></div>
      <div class="st-thr">${t.type === 'audio' ? `<button class="st-m arm${t.arm ? ' on' : ''}" data-act="arm" title="Arm for recording">●</button>` : `<select class="st-inst" data-act="inst" aria-label="Instrument">${Object.entries(INSTR).map(([k, n]) => `<option value="${k}"${t.inst === k ? ' selected' : ''}>${n}</option>`).join('')}</select>`}
        <button class="st-m${t.mute ? ' on' : ''}" data-act="mute" title="Mute">M</button><button class="st-m solo${t.solo ? ' on' : ''}" data-act="solo" title="Solo">S</button><button class="st-m" data-act="fx" title="Effects">FX</button></div>
      <div class="st-thr"><input type="range" min="0" max="1.2" step=".01" value="${t.vol ?? .8}" data-act="vol" aria-label="Volume" title="Volume"><input type="range" class="pan" min="-1" max="1" step=".05" value="${t.pan || 0}" data-act="pan" aria-label="Pan" title="Pan (double-click to centre)"></div>
      <span class="st-tm${t.mute || (anyS && !t.solo) ? ' off' : ''}"><i data-meter="${t.id}"></i></span></div>`).join('');
  $('#stTracks').innerHTML = ST.data.tracks.map(t => `<div class="st-row${ST.selTrack === t.id ? ' sel' : ''}" data-t="${t.id}" style="--c:${t.color}">${t.clips.map(c => `<div class="st-clip${ST.sel === c.id ? ' sel' : ''}${t.type === 'midi' ? ' midi' : ''}" data-c="${c.id}" style="left:${c.start * ST.pps}px;width:${Math.max(6, c.len * ST.pps)}px"><canvas></canvas><span>${esc(c.name || '')}${c.src && !BUF.has(c.src) ? ' · loading…' : ''}</span><i class="st-h l"></i><i class="st-h r"></i></div>`).join('')}</div>`).join('')
    + (ST.data.tracks.length ? '' : `<div class="st-empty">Add a track below, or press <b>+ Add audio…</b> to bring in one of your songs or its stems.</div>`);
  ST.data.tracks.forEach(t => t.clips.forEach(c => drawClip(t, c)));
  drawRuler(); drawHead(); wireTracks();
  if (!keepPanel || !$('#stPanel').innerHTML) panel();
}
function drawClip(t, c) {
  const el = document.querySelector(`.st-clip[data-c="${c.id}"] canvas`); if (!el) return;
  const w = Math.max(6, Math.round(c.len * ST.pps)), h = 56, g = el.getContext('2d'); el.width = w * devicePixelRatio; el.height = h * devicePixelRatio; el.style.width = w + 'px'; el.style.height = h + 'px';
  g.scale(devicePixelRatio, devicePixelRatio); g.fillStyle = t.color;
  if (t.type === 'audio') {
    const pk = PEAKS.get(c.src); if (!pk) return; const gain = c.gain ?? 1;
    for (let x = 0; x < w; x++) { const s = c.off + x / ST.pps, e = s + 1 / ST.pps; let m = 0; for (let i = Math.floor(s * 100); i < Math.ceil(e * 100) && i < pk.length; i++) m = Math.max(m, pk[i]);
      let f = 1; const tt = x / ST.pps; if (c.fi && tt < c.fi) f = tt / c.fi; if (c.fo && tt > c.len - c.fo) f = (c.len - tt) / c.fo; const bh = Math.max(1, Math.min(1, m * gain * f) * (h - 18)); g.globalAlpha = .85; g.fillRect(x, 10 + (h - 10 - bh) / 2, 1, bh); }
  } else {
    const ns = c.notes || []; if (!ns.length) return; const lo = Math.min(...ns.map(n => n.p)), hi = Math.max(...ns.map(n => n.p)), rng = Math.max(12, hi - lo + 1), k = spb() * ST.pps;
    ns.forEach(n => { g.globalAlpha = .5 + .5 * (n.v ?? .8); g.fillRect(n.t * k, 14 + (hi - n.p) / rng * (h - 20), Math.max(2, n.d * k - 1), Math.max(2, (h - 20) / rng)); });
  }
}
function drawRuler() {
  const ru = $('#stRuler'); if (!ru) return; const k = bar(), W = parseFloat(ru.style.width) || 2000; let h = '';
  const every = ST.pps * k < 40 ? 4 : ST.pps * k < 80 ? 2 : 1;
  for (let i = 0; i * k * ST.pps < W; i++) if (i % every === 0) h += `<span style="left:${i * k * ST.pps}px">${i + 1}</span>`;
  const l = ST.data.loop; if (l && l.b > l.a) h += `<div class="st-loop${l.on ? ' on' : ''}" style="left:${l.a * ST.pps}px;width:${(l.b - l.a) * ST.pps}px"></div>`;
  ru.innerHTML = h; $('#stTracks').style.backgroundSize = `${k * ST.pps}px 100%, ${spb() * ST.pps}px 100%`;
}
function drawHead() {
  const h = $('#stHead'); if (!h) return; h.style.transform = `translateX(${ST.pos * ST.pps}px)`;
  const b = ST.pos / spb(), bars = Math.floor(b / ST.data.sig) + 1, beat = Math.floor(b % ST.data.sig) + 1, six = Math.floor((b % 1) * 4) + 1;
  $('#stTime').innerHTML = `${bars}.${beat}.${six} <small>${fmtT(ST.pos)}</small>`;
  if (ST.playing) { const ln = $('#stLane'), x = ST.pos * ST.pps; if (x > ln.scrollLeft + ln.clientWidth - 60 || x < ln.scrollLeft) ln.scrollLeft = Math.max(0, x - 80); }
}
const mbuf = new Uint8Array(256);
function level(an) { if (!an) return 0; an.getByteTimeDomainData(mbuf); let m = 0; for (const v of mbuf) m = Math.max(m, Math.abs(v - 128)); return m / 128; }
function meters(off) {
  if (off || !live) { document.querySelectorAll('[data-meter],#stMM').forEach(i => i.style.width = '0'); return; }
  for (const [id, x] of Object.entries(live.g.T)) { const i = document.querySelector(`[data-meter="${id}"]`); if (i) i.style.width = Math.min(100, level(x.an) * 130) + '%'; }
  const v = level(live.g.man); const mm = $('#stMM'); mm.style.width = Math.min(100, v * 110) + '%'; mm.classList.toggle('hot', v > .97);
}

// ---------- interaction on tracks and clips ----------
function wireTracks() {
  document.querySelectorAll('.st-th').forEach(el => {
    const t = ST.data.tracks.find(x => x.id === el.dataset.t);
    el.onclick = e => { if (e.target.closest('input,select,button')) return; ST.selTrack = t.id; render(true); panel(); };
    el.querySelector('.st-tn').onchange = e => change(() => { t.name = e.target.value.trim() || t.name; }, true);
    el.querySelectorAll('[data-act]').forEach(b => {
      const a = b.dataset.act;
      if (a === 'vol' || a === 'pan') { b.oninput = () => { t[a] = +b.value; if (live && live.g.T[t.id]) a === 'vol' ? (live.g.T[t.id].vol.gain.value = t.mute ? 0 : t.vol) : (live.g.T[t.id].pan.pan.value = t.pan); }; b.onchange = () => dirty(); if (a === 'pan') b.ondblclick = () => { b.value = 0; t.pan = 0; dirty(); }; return; }
      if (a === 'inst') { b.onchange = () => change(() => { t.inst = b.value; if (/^(Piano|Synth lead|Bass|Pad|Pluck|Drums)$/.test(t.name)) t.name = INSTR[t.inst]; }); return; }
      b.onclick = () => {
        if (a === 'del') { if (!confirm(`Delete the track "${t.name}"?`)) return; change(() => { ST.data.tracks = ST.data.tracks.filter(x => x.id !== t.id); }); }
        else if (a === 'fx') { ST.selTrack = t.id; ST.sel = null; render(true); panel('fx'); }
        else change(() => { if (a === 'arm') ST.data.tracks.forEach(x => x.arm = x.id === t.id ? !t.arm : false); else t[a] = !t[a]; }, true);
        if ((a === 'mute' || a === 'solo') && ST.playing) { stop(); play(); }
      };
    });
  });
  document.querySelectorAll('.st-row').forEach(row => row.onpointerdown = e => {
    if (e.target.closest('.st-clip')) return; const t = ST.data.tracks.find(x => x.id === row.dataset.t); ST.selTrack = t.id; ST.sel = null;
    const tt = snapT((e.clientX - row.getBoundingClientRect().left) / ST.pps);
    if (e.detail === 2 && t.type === 'midi') { change(() => { const c = { id: uid(), name: INSTR[t.inst], start: tt, len: bar() * 2, notes: [] }; t.clips.push(c); ST.sel = c.id; }); return; }
    seek(tt); render(true); panel();
  });
  document.querySelectorAll('.st-clip').forEach(el => el.onpointerdown = e => {
    e.stopPropagation(); const [t, c] = findClip(el.dataset.c); ST.sel = c.id; ST.selTrack = t.id;
    document.querySelectorAll('.st-clip.sel,.st-th.sel,.st-row.sel').forEach(x => x.classList.remove('sel')); el.classList.add('sel');
    document.querySelector(`.st-th[data-t="${t.id}"]`).classList.add('sel');
    const mode = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : 'move', x0 = e.clientX, y0 = e.clientY, snap0 = JSON.stringify(ST.data), o = { start: c.start, len: c.len, off: c.off || 0 };
    let moved = false, target = t;
    const mv = ev => {
      const dt = (ev.clientX - x0) / ST.pps; if (!moved && Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 6) return; moved = true;
      if (mode === 'move') { c.start = Math.max(0, snapT(o.start + dt)); el.style.left = c.start * ST.pps + 'px';
        const rowEl = document.elementFromPoint(ev.clientX, ev.clientY); const r2 = rowEl && rowEl.closest('.st-row'); const t2 = r2 && ST.data.tracks.find(x => x.id === r2.dataset.t);
        if (t2 && t2.type === t.type && t2 !== target) { target = t2; r2.appendChild(el); } }
      else if (mode === 'r') { const max = t.type === 'audio' && BUF.get(c.src) ? BUF.get(c.src).duration - o.off : 1e4; c.len = Math.max(.1, Math.min(max, snapT(o.start + o.len + dt) - o.start)); el.style.width = c.len * ST.pps + 'px'; }
      else { let ns = Math.max(0, snapT(o.start + dt)); if (t.type === 'audio') ns = Math.max(o.start - o.off, ns); ns = Math.min(ns, o.start + o.len - .1); const d = ns - o.start; c.start = ns; c.len = o.len - d;
        if (t.type === 'audio') c.off = o.off + d; else { const k = spb(); c.notes = (c.notes || []).map(n => ({ ...n, t: n.t - d / k })).filter(n => n.t >= 0); }
        el.style.left = c.start * ST.pps + 'px'; el.style.width = c.len * ST.pps + 'px'; }
    };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up);
      if (moved) { if (target !== t) { t.clips = t.clips.filter(x => x !== c); target.clips.push(c); ST.selTrack = target.id; }
        ST.undo.push(snap0); ST.redo = []; dirty(); render(); } else panel(); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  });
}

// ---------- bottom panel: piano roll, clip settings or track effects ----------
function panel(which) {
  const P = $('#stPanel'); if (!P) return; const [t, c] = ST.sel ? findClip(ST.sel) : [null, null], tr = ST.data.tracks.find(x => x.id === ST.selTrack);
  if (which === 'fx' || (!c && tr)) return fxPanel(P, tr);
  if (!c) { P.innerHTML = `<p class="st-hint">Tip: click a clip to edit it. Drag clips to move them, drag their edges to trim. Double-click an empty spot on an instrument track to add a clip. <b>Space</b> play · <b>S</b> split at playhead · <b>D</b> duplicate · <b>Delete</b> remove · <b>Ctrl+Z</b> undo.</p>`; return; }
  if (t.type === 'midi') return roll(P, t, c);
  P.innerHTML = `<div class="st-ph"><b>${esc(c.name || 'Clip')}</b><small>${fmtT(c.len)} long · starts at ${fmtT(c.start)}</small><span class="st-sp"></span>
    <button class="btn small" id="cSplit">Split at playhead</button><button class="btn small" id="cDup">Duplicate</button><button class="btn small" id="cRev">Reverse</button><button class="btn small" id="cDel">Delete</button><button class="btn small" id="cFx">Track FX</button></div>
    <div class="st-knobs"><label>Clip gain <input type="range" min="0" max="2" step=".01" value="${c.gain ?? 1}" id="cG"><output>${Math.round((c.gain ?? 1) * 100)}%</output></label>
    <label>Fade in <input type="range" min="0" max="${Math.min(10, c.len / 2).toFixed(2)}" step=".05" value="${c.fi || 0}" id="cFi"><output>${(c.fi || 0).toFixed(1)}s</output></label>
    <label>Fade out <input type="range" min="0" max="${Math.min(10, c.len / 2).toFixed(2)}" step=".05" value="${c.fo || 0}" id="cFo"><output>${(c.fo || 0).toFixed(1)}s</output></label>
    <label>Name <input type="text" id="cN" value="${esc(c.name || '')}" maxlength="40"></label></div>`;
  const live2 = (id, k, f) => { const i = $('#' + id); i.oninput = () => { c[k] = +i.value; i.nextElementSibling.textContent = f(+i.value); drawClip(t, c); }; i.onchange = () => { ST.undo.push(JSON.stringify(ST.data)); dirty(); }; };
  live2('cG', 'gain', v => Math.round(v * 100) + '%'); live2('cFi', 'fi', v => v.toFixed(1) + 's'); live2('cFo', 'fo', v => v.toFixed(1) + 's');
  $('#cN').onchange = e => change(() => { c.name = e.target.value; }, true);
  $('#cSplit').onclick = () => split(); $('#cDup').onclick = () => dup(); $('#cDel').onclick = () => del(); $('#cFx').onclick = () => panel('fx');
  $('#cRev').onclick = async () => { try { const b = BUF.get(c.src); if (!b) return; const r = AC().createBuffer(b.numberOfChannels, b.length, b.sampleRate); for (let k = 0; k < b.numberOfChannels; k++) r.getChannelData(k).set(b.getChannelData(k).slice().reverse());
    toast('Reversing…'); const up = await upload(wav2(r)); BUF.set(up.url, r); await loadBuf(up.url); change(() => { c.src = up.url; c.off = b.duration - c.off - c.len; c.name = (c.name || 'Clip') + ' (rev)'; }); } catch (e) { toast(e.message); } };
}
function fxPanel(P, t) {
  if (!t) { P.innerHTML = ''; return; } const fx = t.fx = t.fx || { eq: [0, 0, 0] }; fx.eq = fx.eq || [0, 0, 0];
  P.innerHTML = `<div class="st-ph"><b style="color:${t.color}">${esc(t.name)}</b><small>Track effects</small><span class="st-sp"></span><button class="btn small" id="fxReset">Reset</button></div>
    <div class="st-knobs">${['Low', 'Mid', 'High'].map((n, i) => `<label>EQ ${n} <input type="range" min="-12" max="12" step=".5" value="${fx.eq[i]}" data-eq="${i}"><output>${fx.eq[i] > 0 ? '+' : ''}${fx.eq[i]} dB</output></label>`).join('')}
    <label>Reverb <input type="range" min="0" max="1" step=".01" value="${fx.rev || 0}" data-k="rev"><output>${Math.round((fx.rev || 0) * 100)}%</output></label>
    <label>Delay <input type="range" min="0" max="1" step=".01" value="${fx.dly || 0}" data-k="dly"><output>${Math.round((fx.dly || 0) * 100)}%</output></label>
    <label class="chk"><input type="checkbox" id="fxC"${fx.comp ? ' checked' : ''}> Compressor <small>evens out loud and quiet parts</small></label></div>`;
  P.querySelectorAll('input[type=range]').forEach(i => { i.oninput = () => { const v = +i.value; if (i.dataset.eq) { fx.eq[+i.dataset.eq] = v; i.nextElementSibling.textContent = (v > 0 ? '+' : '') + v + ' dB'; } else { fx[i.dataset.k] = v; i.nextElementSibling.textContent = Math.round(v * 100) + '%'; } };
    i.onchange = () => { ST.undo.push(JSON.stringify(ST.data)); dirty(); if (ST.playing) { stop(); play(); } }; });
  $('#fxC').onchange = e => change(() => { fx.comp = e.target.checked; }, true);
  $('#fxReset').onclick = () => change(() => { t.fx = { eq: [0, 0, 0], comp: false, rev: 0, dly: 0 }; }) || panel('fx');
}
function roll(P, t, c) {
  const drums = t.inst === 'drums', k = spb(), beats = Math.max(1, Math.round(c.len / k * 4) / 4);
  const rows = drums ? Object.keys(DRUMS).map(Number).sort((a, b) => b - a) : (() => { const ps = (c.notes || []).map(n => n.p); const top = Math.max(84, ...ps), lo = Math.min(48, ...ps); const r = []; for (let p = top; p >= lo; p--) r.push(p); return r; })();
  const RH = drums ? 24 : 16, BW = Math.max(28, Math.min(80, 900 / beats));
  P.innerHTML = `<div class="st-ph"><b style="color:${t.color}">${esc(c.name || 'Clip')}</b><small>${INSTR[t.inst]} · ${beats} beats · click to add a note, drag to move, drag its right edge to lengthen, right-click to delete</small><span class="st-sp"></span>
    <label class="st-f">Note <select id="rLen"><option value=".25">1/16</option><option value=".5" selected>1/8</option><option value="1">1/4</option><option value="2">1/2</option><option value="4">1 bar</option></select></label>
    <button class="btn small" id="rQ">Quantize</button><button class="btn small" id="rClr">Clear</button><button class="btn small" id="rDup">Duplicate</button><button class="btn small" id="rDel">Delete clip</button></div>
    <div class="st-roll"><div class="st-keys">${rows.map(p => `<div style="height:${RH}px" class="${!drums && NOTE[p % 12].includes('#') ? 'blk' : ''}" data-p="${p}">${drums ? DRUMS[p] : p % 12 === 0 ? nn(p) : ''}</div>`).join('')}</div>
    <div class="st-grid" id="rGrid" style="width:${beats * BW}px;height:${rows.length * RH}px;background-size:${BW * ST.data.sig}px 100%,${BW}px 100%,${BW / 4}px 100%,100% ${RH}px"></div></div>`;
  const G = $('#rGrid'), yOf = p => rows.indexOf(p) * RH;
  const paint = () => { G.innerHTML = (c.notes || []).map((n, i) => rows.includes(n.p) ? `<i data-i="${i}" style="left:${n.t * BW}px;top:${yOf(n.p)}px;width:${Math.max(6, n.d * BW - 1)}px;height:${RH - 1}px;background:${t.color};opacity:${.45 + .55 * (n.v ?? .8)}"><b></b></i>` : '').join(''); drawClip(t, c); };
  paint(); const keyRows = P.querySelector('.st-keys'); keyRows.onpointerdown = e => { const d = e.target.closest('[data-p]'); if (d) { const cc = AC(); voice(cc, cc.destination, t.inst, +d.dataset.p, cc.currentTime, .3); } };
  const gq = v => Math.round(v * 4) / 4;
  G.oncontextmenu = e => { e.preventDefault(); const n = e.target.closest('i'); if (n) { ST.undo.push(JSON.stringify(ST.data)); c.notes.splice(+n.dataset.i, 1); dirty(); paint(); } };
  G.onpointerdown = e => {
    if (e.button === 2) return; const r = G.getBoundingClientRect(), bx = (e.clientX - r.left) / BW, row = Math.floor((e.clientY - r.top) / RH), ni = e.target.closest('i');
    ST.undo.push(JSON.stringify(ST.data)); c.notes = c.notes || [];
    let n, mode = 'move', o;
    if (ni) { n = c.notes[+ni.dataset.i]; mode = e.target.tagName === 'B' ? 'len' : 'move'; }
    else { const p = rows[row]; if (p == null) return; n = { p, t: Math.max(0, Math.min(beats - .25, ST.snap ? Math.floor(bx * 4) / 4 : bx)), d: +$('#rLen').value, v: .8 }; c.notes.push(n); const cc = AC(); voice(cc, cc.destination, t.inst, p, cc.currentTime, Math.min(.4, n.d * k)); }
    o = { t: n.t, d: n.d, p: n.p, x: e.clientX, y: e.clientY }; paint();
    const mv = ev => { const dx = (ev.clientX - o.x) / BW, dy = Math.round((ev.clientY - o.y) / RH);
      if (mode === 'len') n.d = Math.max(.25, ST.snap ? gq(o.d + dx) : o.d + dx);
      else { n.t = Math.max(0, Math.min(beats - .1, ST.snap ? gq(o.t + dx) : o.t + dx)); const ri = Math.max(0, Math.min(rows.length - 1, rows.indexOf(o.p) + dy)); if (rows[ri] !== n.p) { n.p = rows[ri]; const cc = AC(); voice(cc, cc.destination, t.inst, n.p, cc.currentTime, .15); } }
      paint(); };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); dirty(); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  };
  $('#rQ').onclick = () => { ST.undo.push(JSON.stringify(ST.data)); c.notes.forEach(n => { n.t = gq(n.t); n.d = Math.max(.25, gq(n.d)); }); dirty(); paint(); };
  $('#rClr').onclick = () => { ST.undo.push(JSON.stringify(ST.data)); c.notes = []; dirty(); paint(); };
  $('#rDup').onclick = () => dup(); $('#rDel').onclick = () => del();
}
function split() { const [t, c] = findClip(ST.sel); if (!c) return; const at = ST.pos; if (at <= c.start + .05 || at >= clipEnd(c) - .05) return toast('Move the playhead inside the clip to split it.');
  change(() => { const d = at - c.start, n = JSON.parse(JSON.stringify(c)); n.id = uid(); n.start = at; n.len = c.len - d; c.len = d; c.fo = 0; n.fi = 0;
    if (t.type === 'audio') n.off = (c.off || 0) + d; else { const k = spb(); n.notes = (c.notes || []).filter(x => x.t * k >= d).map(x => ({ ...x, t: x.t - d / k })); c.notes = (c.notes || []).filter(x => x.t * k < d); }
    t.clips.push(n); ST.sel = n.id; }); }
function dup() { const [t, c] = findClip(ST.sel); if (!c) return; change(() => { const n = JSON.parse(JSON.stringify(c)); n.id = uid(); n.start = clipEnd(c); t.clips.push(n); ST.sel = n.id; }); }
function del() { const [t, c] = findClip(ST.sel); if (!c) return; change(() => { t.clips = t.clips.filter(x => x !== c); ST.sel = null; }); }

// ---------- sheets: add audio, AI clip, export ----------
function sheet(html) { $('#stSheetIn').innerHTML = html + `<button class="ghost st-close" aria-label="Close">✕</button>`; $('#stSheet').hidden = false; $('#stSheetIn .st-close').onclick = () => $('#stSheet').hidden = true; }
function audioTrack(name) { let t = ST.data.tracks.find(x => x.id === ST.selTrack && x.type === 'audio' && !x.clips.some(c => c.start < ST.pos + 1 && clipEnd(c) > ST.pos));
  if (!t) { const n = ST.data.tracks.length; t = { id: uid(), name: (name || 'Audio').slice(0, 30), type: 'audio', color: COLORS[n % COLORS.length], vol: .8, pan: 0, fx: { eq: [0, 0, 0], comp: false, rev: 0, dly: 0 }, clips: [] }; ST.data.tracks.push(t); } return t; }
async function addSrc(src, name) {
  if (ST.data.tracks.length >= 16 && !ST.data.tracks.some(x => x.type === 'audio')) return toast('16 tracks is the limit.');
  toast('Loading ' + name + '…'); try { const b = await loadBuf(src); change(() => { const t = audioTrack(name), c = { id: uid(), name, src, start: snapT(ST.pos), off: 0, len: b.duration, gain: 1 }; t.clips.push(c); ST.sel = c.id; ST.selTrack = t.id; }); $('#stSheet').hidden = true; }
  catch (e) { toast(e.message); }
}
async function addAudioSheet() {
  sheet(`<h2>Add audio</h2><div class="seg"><button class="on" data-s="songs">My songs</button><button data-s="liked">Liked</button><button data-s="file">Upload a file</button></div><div id="aBody"><p class="lead">Loading…</p></div>`);
  const show = async s => { document.querySelectorAll('#stSheetIn .seg button').forEach(b => b.classList.toggle('on', b.dataset.s === s)); const B = $('#aBody');
    if (s === 'file') { B.innerHTML = `<p class="lead">MP3 or WAV, up to 40 MB.</p><input type="file" id="aF" accept="audio/mpeg,audio/wav,.mp3,.wav">`; $('#aF').onchange = async e => { const f = e.target.files[0]; if (!f) return; try { toast('Uploading…'); const up = await upload(f); addSrc(up.url, f.name.replace(/\.\w+$/, '').slice(0, 30)); } catch (er) { toast(er.message); } }; return; }
    const j = await api(s === 'liked' ? 'liked' : 'songs'); const list = j.songs.filter(x => x.status === 'ready');
    B.innerHTML = list.length ? `<div class="st-src">${list.map(x => `<div class="st-si"><b>${esc(x.title)}</b><small>${esc((x.style || '').slice(0, 60))} · ${fmtT(x.duration)}</small><div><button class="btn small" data-src="/audio/${x.id}.mp3" data-n="${esc(x.title.slice(0, 30))}">Full song</button>${x.stems && x.stems.status === 'ready' ? Object.entries(x.stems.files).map(([k, u]) => `<button class="btn small" data-src="${u}" data-n="${esc(k[0].toUpperCase() + k.slice(1))} · ${esc(x.title.slice(0, 18))}">${k}</button>`).join('') : `<button class="btn small" data-stems="${x.id}" title="Split this song into vocals, drums, bass and other">Split stems</button>`}</div></div>`).join('')}</div>` : '<p class="lead">Nothing here yet.</p>';
    B.querySelectorAll('[data-src]').forEach(b => b.onclick = () => addSrc(b.dataset.src, b.dataset.n));
    B.querySelectorAll('[data-stems]').forEach(b => b.onclick = async () => { try { b.disabled = true; b.textContent = 'Splitting…'; await api(`songs/${b.dataset.stems}/stems`, { body: {} }); toast('Splitting stems takes about a minute. Open this again to add them.'); } catch (e) { toast(e.message); b.disabled = false; b.textContent = 'Split stems'; } });
  };
  document.querySelectorAll('#stSheetIn .seg button').forEach(b => b.onclick = () => show(b.dataset.s)); show('songs');
}
function genSheet() {
  if (me && me.studio === false) return toast('AI clips need the fal key on the server.');
  const L = ST.data.loop && ST.data.loop.on ? ST.data.loop.b - ST.data.loop.a : bar() * 8;
  sheet(`<h2>✨ AI clip</h2><p class="lead">Describe a part and AI makes it in your project's tempo. It lands on a new track at the playhead.</p>
    <label for="gP">What should it play?</label><textarea id="gP" rows="2" maxlength="300" placeholder="e.g. punchy lo-fi drum loop with vinyl crackle"></textarea>
    <div class="chips">${['lo-fi hip hop drum loop', 'deep house bassline', 'warm rhodes chords', 'acoustic guitar strumming', 'cinematic strings swell', 'trap 808 and hi-hats', 'female vocal ooh harmonies'].map(x => `<button type="button">${x}</button>`).join('')}</div>
    <div class="st-row2"><label>Length <select id="gL">${[10, 15, 20, 30, 45, 60].map(s => `<option${Math.abs(s - L) < 3 || (s === 20 && (L < 8 || L > 62)) ? ' selected' : ''}>${s}</option>`).join('')}</select> s</label><label>Key <input type="text" id="gK" placeholder="e.g. A minor" maxlength="12"></label></div>
    <label for="gLy">Lyrics <small>(optional, for vocal parts)</small></label><textarea id="gLy" rows="2" maxlength="2000"></textarea>
    <p><button class="btn go" id="gGo">Make clip</button> <small class="dim">Uses ${ST.data.bpm} BPM. About 20–60 seconds.</small></p><div id="gSt"></div>`);
  document.querySelectorAll('#stSheetIn .chips button').forEach(b => b.onclick = () => { $('#gP').value = b.textContent; });
  $('#gGo').onclick = async () => {
    const prompt = $('#gP').value.trim(); if (!prompt) return toast('Describe the clip.'); $('#gGo').disabled = true; $('#gSt').innerHTML = '<div class="spin"></div> Making your clip…';
    try { let { gen } = await api('studio/gen', { body: { prompt, duration: +$('#gL').value, bpm: ST.data.bpm, key: $('#gK').value, lyrics: $('#gLy').value } });
      const at = ST.pos; while (gen.status === 'working') { await new Promise(r => setTimeout(r, 3000)); gen = (await api('studio/gen/' + gen.id)).gen; }
      if (gen.status !== 'ready') throw new Error(gen.error || 'The AI could not make that clip.');
      const b = await loadBuf(gen.url); change(() => { const n = ST.data.tracks.length; const t = { id: uid(), name: prompt.slice(0, 30), type: 'audio', color: COLORS[n % COLORS.length], vol: .8, pan: 0, fx: { eq: [0, 0, 0], comp: false, rev: 0, dly: 0 }, clips: [] };
        const c = { id: uid(), name: prompt.slice(0, 40), src: gen.url, start: snapT(at), off: 0, len: b.duration, gain: 1 }; t.clips.push(c); ST.data.tracks.push(t); ST.sel = c.id; ST.selTrack = t.id; });
      $('#stSheet').hidden = true; toast('Clip added.');
    } catch (e) { $('#gSt').textContent = e.message; $('#gGo').disabled = false; }
  };
}
function exportSheet() {
  const len = projLen(); if (len < .5) return toast('Add some clips first.'); const l = ST.data.loop;
  sheet(`<h2>Export</h2><p class="lead">Mix every track down to one stereo file. Save it as a song in your library, or download the WAV.</p>
    <label for="eT">Title</label><input type="text" id="eT" value="${esc(ST.proj.name)}" maxlength="80">
    <label for="eS">Style <small>(shown on the song page)</small></label><input type="text" id="eS" maxlength="200" placeholder="e.g. lo-fi beat, warm keys">
    <label class="chk"><input type="checkbox" id="eR"${l && l.on ? ' checked' : ''}${l && l.b > l.a ? '' : ' disabled'}> Only the loop region</label>
    <label class="chk"><input type="checkbox" id="eP" checked> Public</label>
    <p><button class="btn go" id="eGo">Save as a song</button> <button class="btn" id="eDl">Download WAV</button></p><div id="eSt"></div>`);
  const run = async dl => { $('#eGo').disabled = $('#eDl').disabled = true; $('#eSt').innerHTML = '<div class="spin"></div> Mixing…';
    try { const r = $('#eR').checked && l ? [l.a, l.b] : [0, len], buf = await mixdown(r[0], r[1]), blob = wav2(buf);
      if (dl) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = ($('#eT').value || 'mix').replace(/[^\w -]/g, '') + '.wav'; a.click(); $('#eSt').textContent = 'Downloaded.'; $('#eGo').disabled = $('#eDl').disabled = false; return; }
      $('#eSt').innerHTML = '<div class="spin"></div> Uploading…'; const up = await upload(blob);
      const j = await api('songs/from-mix', { body: { upload: up.upload, title: $('#eT').value, style: $('#eS').value, public: $('#eP').checked, project: ST.proj.id, duration: buf.duration } });
      $('#stSheet').hidden = true; toast('Saved to your library!'); go('/song/' + j.songs[0].id);
    } catch (e) { $('#eSt').textContent = e.message; $('#eGo').disabled = $('#eDl').disabled = false; } };
  $('#eGo').onclick = () => run(false); $('#eDl').onclick = () => run(true);
}

// ---------- keyboard ----------
const KEYMAP = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14 }; let oct = 4;
document.addEventListener('keydown', e => {
  if (!$('#stTracks') || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || !$('#stSheet').hidden) return;
  const k = e.key.toLowerCase();
  if (ST.keys && !e.metaKey && !e.ctrlKey && (k in KEYMAP || k === 'z' || k === 'x')) {
    e.preventDefault(); if (k === 'z') { oct = Math.max(1, oct - 1); return toast('Octave ' + oct); } if (k === 'x') { oct = Math.min(7, oct + 1); return toast('Octave ' + oct); }
    if (e.repeat) return; const t = ST.data.tracks.find(x => x.id === ST.selTrack && x.type === 'midi') || ST.data.tracks.find(x => x.type === 'midi'); const c = AC();
    const p = t && t.inst === 'drums' ? [36, 38, 42, 46, 39, 45, 48, 49][KEYMAP[k] % 8] : 12 * (oct + 1) + KEYMAP[k]; voice(c, c.destination, t ? t.inst : 'piano', p, c.currentTime, .35);
    if (t && ST.playing) { const cl = t.clips.find(x => ST.pos >= x.start && ST.pos < clipEnd(x)); if (cl) { cl.notes = cl.notes || []; cl.notes.push({ p, t: Math.round((ST.pos - cl.start) / spb() * 4) / 4, d: .5, v: .8 }); dirty(); } }
    return;
  }
  if (e.code === 'Space') { e.preventDefault(); play(); }
  else if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); undo(e.shiftKey); }
  else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); undo(true); }
  else if (k === 'delete' || k === 'backspace') { if (ST.sel) { e.preventDefault(); del(); } }
  else if (k === 's' && !e.metaKey && !e.ctrlKey) split(); else if (k === 'd' && !e.metaKey && !e.ctrlKey) dup();
  else if (k === 'r') ST.recording ? stop() : startRec(); else if (k === 'l') $('#stLoop').click(); else if (k === 'm') $('#stMet').click(); else if (k === 'home') seek(0);
});
async function openInStudio(s) { // Suno-style "Open in Studio": the song (or its stems, one per track) on a new project
  try { const j = await api('projects', { body: { name: s.title } }), st = s.stems && s.stems.status === 'ready' ? Object.entries(s.stems.files) : null, len = s.duration || 180;
    const src = st || [['Full song', '/audio/' + s.id + '.mp3']];
    const tracks = src.map(([k, u], i) => ({ id: uid(), name: (k[0].toUpperCase() + k.slice(1)).slice(0, 30), type: 'audio', color: COLORS[i % COLORS.length], vol: .8, pan: 0, fx: { eq: [0, 0, 0], comp: false, rev: 0, dly: 0 }, clips: [{ id: uid(), name: k, src: u, start: 0, off: 0, len, gain: 1 }] }));
    await api('projects/' + j.project.id, { method: 'PATCH', body: { data: { bpm: s.bpm || 120, sig: 4, tracks } } }); go('/studio/' + j.project.id);
  } catch (e) { toast(e.message); } }
window.openInStudio = openInStudio; window.studio = studio; window.studioLeave = () => { if (ST.playing) stop(); document.body.classList.remove('studio-on'); if (ST.dirty) save(); };
})();
