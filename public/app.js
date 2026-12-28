// Songsmith front end: explore (search, newest/most loved), create (simple/custom, advanced options,
// two takes), library (mine/liked), song pages (lyrics that follow the music, remix, reuse prompt),
// profiles, and a player with queue, likes, volume, keyboard control and a live visualiser.
const $ = s => document.querySelector(s), $$c = s => [...document.querySelectorAll(s)];
let token = localStorage.getItem('ss_token') || '', me = null, current = null, queue = [], pollT = null;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtT = s => !isFinite(s) ? '0:00' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const ago = t => { const m = Math.round((Date.now() - t) / 6e4); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago'; };
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('on'), 3200); }
async function api(path, opts = {}) {
  const r = await fetch('/api/' + path, { method: opts.method || (opts.body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await r.json().catch(() => ({})); if (r.status === 401 && token) { token = ''; localStorage.removeItem('ss_token'); me = null; }
  if (!r.ok) throw new Error(j.error || 'Something went wrong'); return j;
}

// cover: the AI album art when there is one, otherwise a generated gradient sleeve
function cover(s, big) {
  const h = s.hue ?? 280, h2 = (h + 40) % 360, h3 = (h + 300) % 360;
  const art = s.cover ? `<img class="art" src="${s.cover}" alt="" loading="lazy">` : `<div class="art" style="background:
    radial-gradient(circle at 30% 25%, hsl(${h2} 95% 68% / .95), transparent 45%), radial-gradient(circle at 75% 70%, hsl(${h3} 90% 55% / .9), transparent 50%),
    conic-gradient(from ${h}deg at 60% 40%, hsl(${h} 70% 35%), hsl(${h2} 80% 45%), hsl(${h3} 70% 30%), hsl(${h} 70% 35%))"></div>`;
  return `${art}<div class="eq"><i></i><i></i><i></i></div>${big || s.cover ? '' : `<div class="title">${esc(s.title)}</div>`}${s.take ? `<span class="take">v${s.take}</span>` : ''}`;
}
function statusLayer(s) {
  if (s.status === 'ready') return '';
  if (s.status === 'failed') return `<div class="status bad">Couldn't make this one<br><small>${esc(s.error || '')}</small></div>`;
  return `<div class="status"><div><div class="spin"></div>${s.status === 'queued' ? 'Waiting…' : s.title === 'Writing your song…' ? 'Writing lyrics…' : 'Making the music…'}<br><small>usually 1–3 min</small><div class="prog"><i></i></div></div></div>`;
}
function card(s) {
  return `<div class="song${current && current.id === s.id && !$('#audio').paused ? ' playing' : ''}" data-id="${s.id}">
    <div class="cover">${cover(s)}${statusLayer(s)}${s.status === 'ready' ? `<button class="playbtn" data-play="${s.id}" aria-label="Play ${esc(s.title)}">▶</button>` : ''}</div>
    <h3>${esc(s.title)}</h3><div class="meta"><a href="/u/${esc(s.owner)}" data-nav>@${esc(s.owner)}</a>${s.status === 'ready' ? `<span>▶ ${s.plays}</span><span>♥ ${s.likes}</span>${s.comments ? `<span>💬 ${s.comments}</span>` : ''}` : ''}</div></div>`;
}
function bindCards(list) {
  const byId = Object.fromEntries(list.map(s => [s.id, s])), ready = list.filter(s => s.status === 'ready');
  document.querySelectorAll('.song').forEach(el => el.onclick = e => {
    if (e.target.closest('a')) return;
    const pb = e.target.closest('[data-play]'); if (pb) { e.stopPropagation(); play(byId[pb.dataset.play], ready); return; }
    go('/song/' + el.dataset.id);
  });
}
const grid = (songs, empty) => songs.length ? songs.map(card).join('') : `<p class="empty">${empty}</p>`;

const plCard = pl => `<a class="plcard" href="/p/${pl.id}" data-nav><div class="plart" style="--h:${pl.hue ?? 200}">${pl.cover ? `<img src="${pl.cover}" alt="" loading="lazy">` : '♫'}</div><b>${esc(pl.name)}</b><small>${pl.count} song${pl.count === 1 ? '' : 's'}${pl.public ? '' : ' · private'}</small></a>`;
function sheet(html) { let m = $('#sheet'); if (!m) { m = document.createElement('div'); m.id = 'sheet'; m.className = 'sheet'; document.body.appendChild(m); m.onclick = e => { if (e.target === m) m.hidden = true; }; } m.innerHTML = `<div class="sheetcard">${html}</div>`; m.hidden = false; return m; }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#sheet')) $('#sheet').hidden = true; });
async function addToPlaylist(s) {
  if (!me) return login(location.pathname);
  const { playlists } = await api('playlists');
  const m = sheet(`<h3>Add “${esc(s.title)}” to…</h3><div class="pllist">${playlists.map(pl => `<button data-pl="${pl.id}">${esc(pl.name)} <small>${pl.count}</small></button>`).join('') || '<p class="empty">No playlists yet.</p>'}</div>
    <form class="row" id="npf"><input id="npn" type="text" maxlength="60" placeholder="New playlist name" style="flex:1"><button class="btn go small">Create + add</button></form>`);
  m.querySelectorAll('[data-pl]').forEach(b => b.onclick = async () => { await api(`playlists/${b.dataset.pl}/add`, { body: { song: s.id } }); m.hidden = true; toast('Added to ' + b.firstChild.textContent.trim()); });
  $('#npf').onsubmit = async e => { e.preventDefault(); const n = $('#npn').value.trim(); if (!n) return; try { await api('playlists', { body: { name: n, song: s.id } }); m.hidden = true; toast('Playlist made'); } catch (er) { toast(er.message); } };
}
async function playlistPage(pid) {
  $('#view').innerHTML = '<p class="empty">Loading…</p>';
  let d; try { d = await api('playlists/' + pid); } catch (e) { $('#view').innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
  const pl = d.playlist, songs = d.songs, mins = Math.round(songs.reduce((n, s) => n + (s.duration || 0), 0) / 60);
  $('#view').innerHTML = `<div class="prof"><div class="plart big" style="--h:${pl.hue ?? 200}">${pl.cover ? `<img src="${pl.cover}" alt="">` : '♫'}</div><div><small class="kicker">Playlist${pl.public ? '' : ' · private'}</small><h1>${esc(pl.name)}</h1>
    <p class="lead">by <a href="/u/${esc(pl.owner)}" data-nav>@${esc(pl.owner)}</a> · ${songs.length} songs${mins ? ` · ${mins} min` : ''}</p>
    <div class="row">${songs.length ? '<button class="btn go" id="pa">▶ Play all</button><button class="btn" id="sh2">🔀 Shuffle</button>' : ''}${pl.mine ? `<button class="btn small" id="plpub">${pl.public ? '🌍 Public' : '🔒 Private'}</button><button class="btn small" id="plren">Rename</button><button class="btn small" id="pldel">Delete</button>` : ''}</div></div></div>
    <ol class="tracks">${songs.map((s, i) => `<li data-id="${s.id}"><span class="n">${i + 1}</span><div class="tcov">${cover(s, true)}</div><div class="tt"><b>${esc(s.title)}</b><small>@${esc(s.owner)}${s.style ? ' · ' + esc(s.style.slice(0, 60)) : ''}</small></div><span class="d">${fmtT(s.duration)}</span>${pl.mine ? `<button class="ghost rm" data-rm="${s.id}" aria-label="Remove from playlist">✕</button>` : ''}</li>`).join('') || '<p class="empty">Add songs with the ＋ Playlist button on any song.</p>'}</ol>`;
  document.querySelectorAll('.tracks li').forEach(li => li.onclick = e => { const r = e.target.closest('[data-rm]'); if (r) { e.stopPropagation(); api(`playlists/${pl.id}/remove`, { body: { song: r.dataset.rm } }).then(() => playlistPage(pid)); return; } play(songs.find(s => s.id === li.dataset.id), songs); });
  if ($('#pa')) { $('#pa').onclick = () => play(songs[0], songs); $('#sh2').onclick = () => { const q = [...songs].sort(() => Math.random() - .5); current = null; play(q[0], q); }; }
  if (pl.mine) {
    $('#plpub').onclick = async () => { await api('playlists/' + pl.id, { method: 'PATCH', body: { public: !pl.public } }); playlistPage(pid); };
    $('#plren').onclick = async () => { const n = prompt('Playlist name', pl.name); if (!n) return; await api('playlists/' + pl.id, { method: 'PATCH', body: { name: n } }); playlistPage(pid); };
    $('#pldel').onclick = async () => { if (!confirm('Delete this playlist? The songs stay.')) return; await api('playlists/' + pl.id, { method: 'DELETE' }); go('/library'); };
  }
}
async function comments(s) {
  const box = $('#cmts'); if (!box) return;
  const { comments: list } = await api(`songs/${s.id}/comments`);
  box.innerHTML = `<h2>Comments <small>${list.length || ''}</small></h2>${me ? `<form class="row" id="cf"><input id="ct" type="text" maxlength="500" placeholder="Say something nice about this song…" style="flex:1" autocomplete="off"><button class="btn go small">Post</button></form>` : `<p class="tips"><a href="/login" data-nav>Log in</a> to comment.</p>`}
    <ul class="clist">${list.slice().reverse().map(c => `<li><a href="/u/${esc(c.by)}" data-nav>@${esc(c.by)}</a> <small>${ago(c.at)}</small>${c.mine ? `<button class="ghost cdel" data-c="${c.id}" aria-label="Delete comment">✕</button>` : ''}<p>${esc(c.text)}</p></li>`).join('') || '<li class="empty">No comments yet.</li>'}</ul>`;
  if ($('#cf')) $('#cf').onsubmit = async e => { e.preventDefault(); const text = $('#ct').value.trim(); if (!text) return; try { await api(`songs/${s.id}/comments`, { body: { text } }); comments(s); } catch (er) { toast(er.message); } };
  box.querySelectorAll('[data-c]').forEach(b => b.onclick = async () => { await api('comments/' + b.dataset.c, { method: 'DELETE' }); comments(s); });
}

function drawStems(s) {
  const box = $('#stemsBox'); if (!box || !s.stems) return; const st = s.stems;
  if (st.status === 'making') { box.innerHTML = `<div class="stems"><b>🎛️ Splitting stems…</b><div class="prog"><i></i></div></div>`; clearTimeout(pollT); pollT = setTimeout(async () => { if (location.pathname !== '/song/' + s.id) return; try { const j = await api('songs/' + s.id); s.stems = j.song.stems; drawStems(s); } catch (_) {} }, 5000); return; }
  if (st.status === 'failed') { box.innerHTML = `<div class="stems"><b>Couldn't split stems.</b> <small>${esc(st.error || '')}</small></div>`; return; }
  const names = { vocals: '🎤 Vocals', drums: '🥁 Drums', bass: '🎸 Bass', other: '🎹 Other' };
  box.innerHTML = `<div class="stems"><b>🎛️ Stems</b><div class="stemlist">${Object.entries(st.files || {}).map(([k, u]) => `<div class="stem"><span>${names[k] || k}</span><audio controls preload="none" src="${u}"></audio><a class="btn small" href="${u}?download" download>⬇</a></div>`).join('')}</div></div>`;
}
// browser recording -> WAV (so the music model can read it)
function toWav(buf) {
  const ch = buf.getChannelData(0), rate = buf.sampleRate, n = ch.length, out = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o, t) => [...t].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, ch[i])) * 0x7fff, true);
  return new Blob([out], { type: 'audio/wav' });
}

// Lyric video (like Suno's visuals): draws the cover, a pulsing visualiser and the lyrics on a canvas and records it with the song.
async function lyricVideo(s) {
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) return toast('Your browser cannot record video. Try Chrome or Edge.');
  const m = sheet(`<h3>🎬 Lyric video</h3><p class="tips">It plays in real time while it records. Keep this tab open.</p>
    <div class="seg" id="vfmt"><button class="on" data-f="square">Square 1:1</button><button data-f="story">Story 9:16</button></div>
    <div class="seg" id="vlen" style="margin-top:8px"><button data-l="15">15 s clip</button><button class="on" data-l="30">30 s clip</button><button data-l="0">Whole song</button></div><p class="tips" id="vlnote">The clip starts at the chorus: the part people remember. Best for Reels, Shorts and TikTok.</p>
    <canvas id="vcan" style="width:100%;border-radius:12px;margin-top:10px;background:#000"></canvas><div class="row"><button class="btn go" id="vGo">● Record</button><span id="vst" class="left"></span></div>`);
  let fmt = 'square', clip = 30; m.querySelectorAll('[data-l]').forEach(b => b.onclick = () => { clip = +b.dataset.l; m.querySelectorAll('[data-l]').forEach(x => x.classList.toggle('on', x === b)); $('#vlnote').textContent = clip ? 'The clip starts at the chorus: the part people remember. Best for Reels, Shorts and TikTok.' : 'Plays the whole song once while it records.'; });
  m.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { fmt = b.dataset.f; m.querySelectorAll('[data-f]').forEach(x => x.classList.toggle('on', x === b)); size(); });
  const cv = $('#vcan'), g = cv.getContext('2d'); const size = () => { cv.width = 720; cv.height = fmt === 'story' ? 1280 : 720; draw(0, 0); };
  const img = new Image(); img.crossOrigin = 'anonymous'; if (s.cover) img.src = s.cover;
  const lines = s.instrumental ? [] : String(s.lyrics || '').split('\n').map(x => x.trim()).filter(x => x && !/^\[.*\]$/.test(x));
  const a = new Audio('/audio/' + s.id + '.mp3'); a.crossOrigin = 'anonymous';
  const allL = String(s.lyrics || '').split('\n').map(x => x.trim()).filter(Boolean), ci = allL.findIndex(x => /^\[\s*chorus/i.test(x)), chorusAt = d => ci > 0 && allL.length ? Math.max(0, Math.min(d - 16, d * (0.06 + 0.88 * (ci / allL.length)) - 1)) : Math.min(d * 0.25, Math.max(0, d - 31));
  let ac, an, fq;
  function draw(t, dur) {
    const W = cv.width, H = cv.height; g.fillStyle = '#120a19'; g.fillRect(0, 0, W, H);
    const lvl = an ? (an.getByteFrequencyData(fq), fq.slice(0, 24).reduce((n, v) => n + v, 0) / 24 / 255) : 0.2;
    if (img.complete && img.naturalWidth) { g.save(); g.filter = 'blur(40px) brightness(.45)'; g.drawImage(img, -80, -80, W + 160, H + 160); g.restore(); }
    const cs = Math.min(W, H) * (fmt === 'story' ? .72 : .46) * (1 + lvl * .04), cx = W / 2, cy = fmt === 'story' ? H * .33 : H * .38;
    g.save(); g.shadowColor = '#ff8a3d'; g.shadowBlur = 30 + lvl * 60; g.beginPath(); g.roundRect(cx - cs / 2, cy - cs / 2, cs, cs, 24); g.clip();
    if (img.complete && img.naturalWidth) g.drawImage(img, cx - cs / 2, cy - cs / 2, cs, cs); else { const gr = g.createLinearGradient(0, 0, W, H); gr.addColorStop(0, `hsl(${s.hue || 280} 70% 45%)`); gr.addColorStop(1, `hsl(${(s.hue || 280) + 60} 70% 30%)`); g.fillStyle = gr; g.fillRect(0, 0, W, H); }
    g.restore();
    if (an) { const n = 48, bw = W / n; for (let i = 0; i < n; i++) { const v = fq[Math.floor(i / n * fq.length * .7)] / 255, bh = 4 + v * 70; g.fillStyle = i / n < t / (dur || 1) ? '#ff8a3d' : '#6ef2c488'; g.fillRect(i * bw + 2, H - 40 - bh, bw - 4, bh); } }
    g.textAlign = 'center'; g.fillStyle = '#fff'; g.font = '800 34px system-ui, sans-serif'; const ty = fmt === 'story' ? H * .66 : H * .76;
    g.fillText(s.title, cx, ty - 70); g.font = '500 20px system-ui, sans-serif'; g.fillStyle = '#ffffffaa'; g.fillText('@' + s.owner + ' · Songsmith', cx, ty - 40);
    if (lines.length && dur) { const k = Math.min(lines.length - 1, Math.floor(lines.length * Math.max(0, t - dur * .06) / (dur * .88)));
      [[k, '700 32px', '#fff'], [k + 1, '500 24px', '#ffffff88']].forEach(([i, f, c], j) => { if (lines[i]) { g.font = f + ' system-ui, sans-serif'; g.fillStyle = c; g.fillText(lines[i].slice(0, 46), cx, ty + 10 + j * 44); } }); }
  }
  size(); img.onload = () => draw(0, 0);
  $('#vGo').onclick = async () => {
    $('#vGo').disabled = true; $('#vst').textContent = 'Recording…';
    try {
      ac = new AudioContext(); const src = ac.createMediaElementSource(a), dst = ac.createMediaStreamDestination(); an = ac.createAnalyser(); an.fftSize = 128; fq = new Uint8Array(an.frequencyBinCount);
      src.connect(an); an.connect(dst); an.connect(ac.destination);
      const stream = new MediaStream([...cv.captureStream(30).getVideoTracks(), ...dst.stream.getAudioTracks()]);
      const type = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9,opus', 'video/webm'].find(x => MediaRecorder.isTypeSupported(x)) || '';
      const rec = new MediaRecorder(stream, type ? { mimeType: type, videoBitsPerSecond: 4e6 } : {}), parts = [];
      rec.ondataavailable = e => e.data.size && parts.push(e.data);
      rec.onstop = () => { const blob = new Blob(parts, { type: rec.mimeType || 'video/webm' }), u = URL.createObjectURL(blob), ext = /mp4/.test(blob.type) ? 'mp4' : 'webm';
        $('#vst').innerHTML = `<a class="btn small go" href="${u}" download="${(s.title || 'song').replace(/[^\w\- ]/g, '')}.${ext}">⬇ Download video</a>`; $('#vGo').disabled = false; $('#vGo').textContent = '● Record again'; ac.close(); an = null; };
      let raf; const loop = () => { draw(a.currentTime, a.duration); $('#vst').firstChild && !$('#vst').querySelector('a') && ($('#vst').textContent = clip ? `Recording… ${Math.max(0, Math.round(clip - (stopAt - a.currentTime)))} / ${clip} s` : `Recording… ${fmtT(a.currentTime)} / ${fmtT(a.duration)}`); raf = requestAnimationFrame(loop); };
      let stopAt = Infinity; a.onended = () => { cancelAnimationFrame(raf); if (rec.state !== 'inactive') rec.stop(); };
      a.ontimeupdate = () => { if (a.currentTime >= stopAt) { a.pause(); cancelAnimationFrame(raf); if (rec.state !== 'inactive') rec.stop(); } };
      if (clip) { await new Promise(r => { if (a.readyState >= 1) r(); else a.onloadedmetadata = r; }); const st = chorusAt(a.duration || s.duration || 120); a.currentTime = st; stopAt = Math.min((a.duration || 1e9), st + clip); }
      if (!$('#audio').paused) $('#audio').pause();
      rec.start(500); await a.play(); loop();
      m.onclick = e => { if (e.target === m) { a.pause(); try { rec.stop(); } catch (_) {} m.hidden = true; } };
    } catch (e) { toast('Could not record: ' + e.message); $('#vGo').disabled = false; }
  };
}

document.addEventListener('click', e => { const t = e.target.closest('[data-dd]'); document.querySelectorAll('.dd.open').forEach(d => { if (!t || d !== t.parentElement) d.classList.remove('open'); }); if (t) t.parentElement.classList.toggle('open'); else if (e.target.closest('.ddm')) e.target.closest('.dd').classList.remove('open'); });

// Crop & fade editor (like Suno's clip tools): runs in the browser and saves a new song, no AI credits
async function cropEditor(s) {
  if (!me) return login(location.pathname);
  const m = sheet(`<h3>🎚️ Crop & fade</h3><p class="tips">Drag the handles to keep a part. Saved as a new song, free.</p><div class="wavebox"><canvas id="wv"></canvas><div class="selr" id="selr"><i class="h l"></i><i class="h r"></i></div></div>
    <div class="row between"><small id="crinfo">Loading audio…</small><button class="btn small" id="crplay">▶ Preview</button></div>
    <div class="row"><label style="flex:1">Fade in <b id="fiv">1.0</b>s<input id="fi" type="range" min="0" max="8" step="0.5" value="1" style="width:100%"></label><label style="flex:1">Fade out <b id="fov">3.0</b>s<input id="fo" type="range" min="0" max="12" step="0.5" value="3" style="width:100%"></label></div>
    <input id="crt" type="text" maxlength="80" value="${esc(s.title)} (edit)" style="width:100%"><div class="row"><button class="btn go" id="crsave" disabled>Save as new song</button></div>`);
  const ctx = new AudioContext(); let buf;
  try { buf = await ctx.decodeAudioData(await (await fetch('/audio/' + s.id + '.mp3')).arrayBuffer()); } catch (e) { $('#crinfo').textContent = 'Could not load the audio.'; return; }
  const cv = $('#wv'), g = cv.getContext('2d'), D = buf.duration; let a = 0, z = Math.min(D, 60), src = null;
  const draw = () => { cv.width = cv.clientWidth * devicePixelRatio; cv.height = 90 * devicePixelRatio; const d = buf.getChannelData(0), W = cv.width, H = cv.height, step = Math.floor(d.length / W);
    g.clearRect(0, 0, W, H); for (let x = 0; x < W; x++) { let mx = 0; for (let i = 0; i < step; i += 8) mx = Math.max(mx, Math.abs(d[x * step + i] || 0)); const t = x / W * D; g.fillStyle = t >= a && t <= z ? '#ff8a3d' : '#ffffff40'; g.fillRect(x, H / 2 - mx * H / 2, 1, mx * H); }
    $('#selr').style.left = (a / D * 100) + '%'; $('#selr').style.width = ((z - a) / D * 100) + '%'; $('#crinfo').textContent = `${fmtT(a)} → ${fmtT(z)} · ${fmtT(z - a)} long`; };
  draw(); $('#crsave').disabled = false;
  const box = cv.parentElement; let drag = null;
  box.onpointerdown = e => { const r = box.getBoundingClientRect(), t = (e.clientX - r.left) / r.width * D; drag = Math.abs(t - a) < Math.abs(t - z) ? 'a' : 'z'; box.setPointerCapture(e.pointerId); box.onpointermove(e); };
  box.onpointermove = e => { if (!drag) return; const r = box.getBoundingClientRect(), t = Math.max(0, Math.min(D, (e.clientX - r.left) / r.width * D)); if (drag === 'a') a = Math.min(t, z - 3); else z = Math.max(t, a + 3); draw(); };
  box.onpointerup = () => { drag = null; };
  $('#fi').oninput = e => $('#fiv').textContent = (+e.target.value).toFixed(1); $('#fo').oninput = e => $('#fov').textContent = (+e.target.value).toFixed(1);
  const render = async () => { const rate = 32000, len = Math.ceil((z - a) * rate), off = new OfflineAudioContext(1, len, rate), n = off.createBufferSource(), gain = off.createGain(); n.buffer = buf;
    const fi = +$('#fi').value, fo = Math.min(+$('#fo').value, (z - a) / 2); gain.gain.setValueAtTime(fi ? 0 : 1, 0); if (fi) gain.gain.linearRampToValueAtTime(1, fi); gain.gain.setValueAtTime(1, Math.max(fi, (z - a) - fo)); if (fo) gain.gain.linearRampToValueAtTime(0, z - a);
    n.connect(gain); gain.connect(off.destination); n.start(0, a, z - a); return off.startRendering(); };
  $('#crplay').onclick = async () => { if (src) { src.stop(); src = null; $('#crplay').textContent = '▶ Preview'; return; } const r = await render(); src = ctx.createBufferSource(); src.buffer = r; src.connect(ctx.destination); src.start(); $('#crplay').textContent = '⏹ Stop'; src.onended = () => { src = null; $('#crplay').textContent = '▶ Preview'; }; };
  $('#crsave').onclick = async () => { $('#crsave').disabled = true; $('#crsave').textContent = 'Saving…';
    try { const wav = toWav(await render()); const r = await fetch('/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'audio/wav' }, body: wav }); const up = await r.json(); if (!r.ok) throw new Error(up.error || 'Upload failed');
      const j = await api('songs/from-file', { body: { upload: up.upload, editOf: s.id, title: $('#crt').value, duration: z - a } }); if (src) src.stop(); ctx.close(); m.hidden = true; toast('Saved!'); go('/song/' + j.songs[0].id); }
    catch (e) { toast(e.message); $('#crsave').disabled = false; $('#crsave').textContent = 'Save as new song'; } };
}

// ---------- pages ----------
async function explore(sort = 'new', q = '') {
  $('#view').innerHTML = `<section class="hero"><h1>Every song starts<br>as a sentence.</h1><p class="lead">Describe a feeling, a story or a joke. Songsmith writes the lyrics, picks the sound and sings it back to you in two versions.</p>
    <form class="bigask" id="ask"><input id="askIn" type="text" maxlength="500" placeholder="A song about…" aria-label="Song description"><button class="btn go">Create</button></form></section>
    <div id="chal"></div>
    <div class="row between"><h2>Discover</h2><div class="seg"><button data-s="new" class="${sort === 'new' ? 'on' : ''}">Newest</button><button data-s="top" class="${sort === 'top' ? 'on' : ''}">Most loved</button>${me ? `<button data-s="foryou" class="${sort === 'foryou' ? 'on' : ''}">✨ For you</button>` : ''}<button data-s="charts" class="${sort === 'charts' ? 'on' : ''}">🔥 Charts</button><button data-s="following" class="${sort === 'following' ? 'on' : ''}">Following</button></div></div>
    <input id="q" class="search" type="search" placeholder="Search songs, styles, people" value="${esc(q)}" aria-label="Search songs"><div class="grid" id="g"><p class="empty">Loading…</p></div>`;
  $('#ask').onsubmit = e => { e.preventDefault(); sessionStorage.setItem('ss_prefill', JSON.stringify({ idea: $('#askIn').value })); go('/create'); };
  document.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { if (b.dataset.s === 'following' && !me) return login('/'); explore(b.dataset.s, $('#q').value); });
  if (sort === 'following' || sort === 'charts') $('#q').hidden = true;
  api('challenge').then(c => { if (!$('#chal')) return; $('#chal').innerHTML = `<div class="chal"><div><span class="chk">🏆 Daily Song Challenge · ${new Date(c.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span><h3>“${esc(c.prompt)}”</h3><p class="tips">${c.count ? c.count + ' song' + (c.count === 1 ? '' : 's') + ' so far. The most loved one wins the day.' : 'Be the first to answer today\'s prompt.'}${c.yesterday.winner ? ` Yesterday's winner: <a href="/song/${c.yesterday.winner.id}" data-nav>${esc(c.yesterday.winner.title)}</a> by @${esc(c.yesterday.winner.owner)}` : ''}</p></div><div class="row tight"><button class="btn go" id="chgo">Make a song for it</button>${c.count ? '<button class="btn" id="chsee">Listen to entries</button>' : ''}</div></div>`;
    $('#chgo').onclick = () => { sessionStorage.setItem('ss_prefill', JSON.stringify({ idea: c.prompt, challenge: c.date })); go('/create'); };
    if ($('#chsee')) $('#chsee').onclick = () => { $('#g').innerHTML = grid(c.entries, ''); bindCards(c.entries); $('#g').scrollIntoView({ behavior: 'smooth' }); }; }).catch(() => {});
  let t; $('#q').oninput = () => { clearTimeout(t); t = setTimeout(() => load($('#q').value), 300); };
  const load = async qq => {
    if (sort === 'charts') { const c = await api('charts'); $('#g').innerHTML = c.songs.length ? `<ol class="charts">${c.songs.map((x, i) => `<li data-cid="${x.id}"><span class="rank">${i + 1}</span><div class="ccov">${cover(x, true)}</div><div class="tt"><b>${esc(x.title)}</b><small>@${esc(x.owner)} · ${esc((x.style || '').slice(0, 50))}</small></div><span class="cm">▶ ${x.plays} · ♥ ${x.likes}</span></li>`).join('')}</ol>` : '<p class="empty">No songs this week yet.</p>';
      $$c('.charts li').forEach(li => li.onclick = e => { if (e.target.closest('a')) return; play(c.songs.find(x => x.id === li.dataset.cid), c.songs); }); return; }
    if (sort === 'following') { const f = await api('feed'); $('#g').innerHTML = grid(f.songs, f.follows ? 'The people you follow haven\'t posted songs yet.' : 'Follow people from their profile to see their new songs here.'); bindCards(f.songs); return; }
    const { songs, taste } = await api(`explore?sort=${sort}&q=${encodeURIComponent(qq || '')}`); $('#g').innerHTML = (sort === 'foryou' && taste && taste.length ? `<p class="tips">Picked for your taste: ${taste.slice(0, 6).map(esc).join(', ')} · <a href="/create" data-nav>edit your taste</a></p>` : '') + grid(songs, qq ? 'Nothing matches that.' : sort === 'foryou' ? 'Like a few songs and we will learn your taste.' : 'No songs yet. Be the first!'); bindCards(songs); };
  load(q);
}

const STYLE_CHIPS = ['pop', 'rock', 'hip hop', 'r&b', 'lo-fi', 'edm', 'acoustic', 'jazz', 'country', 'k-pop', 'bollywood', 'punjabi', 'reggaeton', 'afrobeats', 'cinematic', 'upbeat', 'sad', 'dreamy', 'epic', 'romantic'];
const IDEAS = ['a funny song about my cat who thinks she is a lion', 'a summer love song about meeting at a beach café in Lisbon', 'an epic anthem for a team that never gives up', 'a lo-fi song about studying late at night with chai', 'a birthday song for my best friend Riya', 'a monsoon love song in Hindi'];
function create(mode) {
  if (!me) return login('/create');
  const pre = JSON.parse(sessionStorage.getItem('ss_prefill') || 'null'); sessionStorage.removeItem('ss_prefill');
  mode = mode || (pre && pre.lyrics ? 'custom' : 'simple');
  const v = pre || {};
  const model = localStorage.getItem('ss_model') || (me.studio ? 'studio' : 'pro');
  $('#view').innerHTML = `<div class="create"><div class="card"><div class="row between"><h1 class="ch1">Create</h1><div class="dd"><button class="btn small modelpick" data-dd>${model === 'studio' && me.studio ? '⚡ Fast' : '🎙 Pro'} ▾</button><div class="ddm right">
        ${me.studio ? '<button data-model="studio"><b>⚡ Fast</b><small>Ready in about 40 seconds. Pick length (up to 4 min), BPM and key</small></button>' : ''}<button data-model="pro"><b>🎙 Pro</b><small>Richest vocals, takes 2 to 4 minutes</small></button></div></div></div>
      <p class="lead small">${quota(true)} · each create makes two versions.${me.plan === 'free' ? ' <a href="/plans" data-nav>Get more songs</a>' : ''}</p>
      <div class="seg"><button data-m="simple" class="${mode === 'simple' ? 'on' : ''}">Simple</button><button data-m="custom" class="${mode === 'custom' ? 'on' : ''}">Custom</button><button data-m="audio" class="${mode === 'audio' ? 'on' : ''}">🎙️ Audio</button></div>
      ${mode === 'audio' ? `
        <label>Your audio <small>upload an MP3/WAV, or hum or sing a tune (up to 12 MB)</small></label>
        <div class="row"><label class="btn small filebtn">📁 Upload file<input id="afile" type="file" accept="audio/mpeg,audio/wav,.mp3,.wav" hidden></label><button class="btn small" id="arec" type="button">🎙️ Record</button><span id="astat" class="left"></span></div>
        <audio id="aprev" controls hidden style="width:100%;margin-top:8px"></audio>
        <label for="aorig">What's in it now? <small>e.g. humming, acoustic guitar, my band demo</small></label><input id="aorig" type="text" maxlength="200" placeholder="humming, vocals">
        <label for="lyrics">New lyrics <small>optional: leave empty to keep it instrumental</small></label><textarea id="lyrics" rows="5" maxlength="3000"></textarea>` : mode === 'simple' ? `
        <label for="idea">Song description <small>what it's about, the vibe, who it's for</small></label>
        <textarea id="idea" rows="4" maxlength="500" placeholder="${esc(IDEAS[Math.floor(Math.random() * IDEAS.length)])}">${esc(v.idea || '')}</textarea>
        <div class="chips">${IDEAS.slice(0, 4).map(i => `<button type="button" data-idea="${esc(i)}">${esc(i.slice(0, 32))}…</button>`).join('')}</div>` : `
        <label for="title">Title</label><input id="title" type="text" maxlength="80" placeholder="Untitled" value="${esc(v.title || '')}">
        <label for="lyrics">Lyrics <small>[Verse], [Chorus], [Bridge] on their own lines</small></label>
        <textarea id="lyrics" rows="11" maxlength="3000" placeholder="[Verse]\n…\n\n[Chorus]\n…">${esc(v.lyrics || '')}</textarea>
        <div class="lhelp" role="toolbar" aria-label="Lyrics helper"><span>✨ AI helper:</span><button type="button" data-la="rewrite" title="Select lines first, or it rewrites everything">Rewrite</button><button type="button" data-la="rhyme">Rhymes</button><button type="button" data-la="verse">+ Verse</button><button type="button" data-la="chorus">+ Chorus</button><button type="button" data-la="bridge">+ Bridge</button><button type="button" data-la="translate">Translate</button></div><div id="lhOut" class="lhout" hidden></div>
        <div class="row tight"><input id="about" type="text" maxlength="300" placeholder="No lyrics yet? Say what it's about…" style="flex:1"><button class="btn small" id="write" type="button">✍️ Write lyrics</button></div>`}
      <label for="style">Style of music <small>${mode === 'simple' ? 'optional' : 'genre, mood, instruments'}</small></label>
      <div class="row tight"><input id="style" type="text" maxlength="250" placeholder="e.g. dreamy indie pop, 100 bpm" value="${esc(v.style || '')}" style="flex:1"><button class="btn small" id="wand" type="button" title="Make the style richer">✨ Enhance</button></div>
      <div id="pz" class="personas"></div>
      <div class="chips">${STYLE_CHIPS.map(c => `<button type="button" data-chip="${c}">${c}</button>`).join('')}</div>
      <div id="taste" class="taste"></div>
      <details class="adv" ${model === 'studio' ? 'open' : ''}><summary>More options</summary>
        ${model === 'studio' && me.studio ? `<label>Song length <b id="lnv">2:00</b></label><input id="len" type="range" min="30" max="240" step="10" value="120" style="width:100%">
          <div class="row"><label style="flex:1">BPM <small>optional</small><input id="bpm" type="number" min="40" max="220" placeholder="auto"></label><label style="flex:1">Key <small>optional</small><input id="key" type="text" maxlength="12" placeholder="e.g. A minor"></label></div>` : ''}
        <label>Style influence <b id="siv">50%</b> <small>how strictly it follows your style words</small></label><input id="sinf" type="range" min="0" max="100" step="5" value="50" style="width:100%">
        <label>Weirdness <b id="wdv">50%</b> <small>low = safe and familiar, high = experimental</small></label><input id="weird" type="range" min="0" max="100" step="5" value="50" style="width:100%">
        <label>Vocals</label><div class="seg" id="vocal"><button type="button" data-v="" class="on">Auto</button><button type="button" data-v="female">Female</button><button type="button" data-v="male">Male</button></div>
        <label for="exclude">Exclude styles <small>things you don't want, e.g. autotune, heavy drums</small></label><input id="exclude" type="text" maxlength="100">
        <label>Versions</label><div class="seg" id="vers"><button type="button" data-n="2" class="on">2 versions</button><button type="button" data-n="1">1 version</button></div>
      </details>
      <div class="row"><label class="switch"><input type="checkbox" id="inst"> Instrumental</label><label class="switch"><input type="checkbox" id="pub" checked> Show in Discover</label></div>
      <div class="row"><button class="btn go big" id="make" ${me.left ? '' : 'disabled'}>🎵 Create</button><span class="left" id="mk"></span></div>
    </div>
    <div class="workspace"><div class="row between"><h2>Workspace</h2><input id="wsq" type="search" placeholder="Search your songs"></div><div id="ws"><p class="empty">Loading…</p></div></div></div>`;
  document.querySelectorAll('[data-model]').forEach(b => b.onclick = () => { localStorage.setItem('ss_model', b.dataset.model); create(mode); });
  if ($('#len')) $('#len').oninput = e => $('#lnv').textContent = fmtT(+e.target.value);
  $('#weird').oninput = e => $('#wdv').textContent = e.target.value + '%'; $('#sinf').oninput = e => $('#siv').textContent = e.target.value + '%';
  if (v.challenge) $('.create .card').insertAdjacentHTML('afterbegin', `<div class="chal small"><span class="chk">🏆 Daily Challenge</span> Your song will enter today's challenge.</div>`);
  api('taste').then(t => { if (!$('#taste')) return; const all = t.taste || [];
    $('#taste').innerHTML = all.length ? `<small>Your taste:</small> ${all.slice(0, 8).map(x => `<button type="button" data-chip="${esc(x)}" class="mine">${esc(x)}</button>`).join('')}<button type="button" class="linkish" id="tedit">edit</button>` : `<small>Your taste:</small> <button type="button" class="linkish" id="tedit">pick your favourite styles</button>`;
    $$c('#taste [data-chip]').forEach(b => b.onclick = () => { const i = $('#style'); i.value = (i.value ? i.value.replace(/,\s*$/, '') + ', ' : '') + b.dataset.chip; });
    $('#tedit').onclick = () => { const pick = new Set(t.pinned || []); const m = sheet(`<h3>Your taste</h3><p class="tips">Pick the styles you love. "For you" in Discover and these shortcuts follow your taste. It also learns from what you like.</p><div class="chips">${[...new Set([...STYLE_CHIPS, ...all])].map(c => `<button type="button" data-tp="${esc(c)}" class="${pick.has(c) ? 'on' : ''}">${esc(c)}</button>`).join('')}</div><div class="row"><button class="btn go" id="tsave">Save</button></div>`);
      m.querySelectorAll('[data-tp]').forEach(b => b.onclick = () => { b.classList.toggle('on'); b.classList.contains('on') ? pick.add(b.dataset.tp) : pick.delete(b.dataset.tp); });
      $('#tsave').onclick = async () => { await api('taste', { body: { tags: [...pick] } }); m.hidden = true; toast('Taste saved'); sessionStorage.setItem('ss_prefill', JSON.stringify({ ...v, idea: $('#idea') ? $('#idea').value : v.idea, style: $('#style') ? $('#style').value : v.style })); create(mode); }; }; }).catch(() => {});
  workspace(); lyricHelper();
  document.querySelectorAll('[data-m]').forEach(b => b.onclick = () => create(b.dataset.m));
  document.querySelectorAll('[data-idea]').forEach(b => b.onclick = () => { $('#idea').value = b.dataset.idea; });
  document.querySelectorAll('[data-chip]').forEach(b => b.onclick = () => { const s = $('#style'); s.value = (s.value ? s.value.replace(/,\s*$/, '') + ', ' : '') + b.dataset.chip; });
  const segPick = sel => document.querySelectorAll(sel + ' button').forEach(b => b.onclick = () => { document.querySelectorAll(sel + ' button').forEach(x => x.classList.toggle('on', x === b)); });
  segPick('#vocal'); segPick('#vers');
  $('#wand').onclick = async () => { const w = $('#wand'); w.disabled = true; w.textContent = '✨ …';
    try { const j = await api('style-boost', { body: { style: $('#style').value, idea: ($('#idea') || $('#about') || {}).value || '' } }); $('#style').value = j.style; } catch (e) { toast(e.message); } finally { w.disabled = false; w.textContent = '✨ Enhance'; } };
  api('personas').then(({ personas }) => { if (!personas.length || !$('#pz')) return;
    $('#pz').innerHTML = `<small>Your personas</small><div class="chips">${personas.map(p => `<button type="button" class="pzchip" data-pz="${p.id}" title="${esc(p.style)}"><i style="--h:${p.hue ?? 200}">${p.cover ? `<img src="${p.cover}" alt="">` : ''}</i>${esc(p.name)}</button>`).join('')}</div>`;
    document.querySelectorAll('[data-pz]').forEach(b => b.onclick = () => { const p = personas.find(x => x.id === b.dataset.pz); $('#style').value = p.style; document.querySelectorAll('[data-pz]').forEach(x => x.classList.toggle('on', x === b)); toast(`Using ${p.name}'s sound`); });
  }).catch(() => {});
  if ($('#write')) $('#write').onclick = async () => {
    const idea = $('#about').value.trim() || $('#title').value.trim(); if (!idea) return toast('Say what the song is about first.');
    $('#write').disabled = true; $('#write').textContent = 'Writing…';
    try { const j = await api('lyrics', { body: { idea, style: $('#style').value } }); $('#lyrics').value = j.lyrics; if (!$('#title').value) $('#title').value = j.title; if (!$('#style').value) $('#style').value = j.style; if (j.note) toast(j.note); }
    catch (e) { toast(e.message); } finally { $('#write').disabled = false; $('#write').textContent = '✍️ Write lyrics'; }
  };
  let audioBlob = null;
  if (mode === 'audio') {
    $('.adv').hidden = true; $('#inst').closest('label').hidden = true;
    const setBlob = (bl, label) => { audioBlob = bl; $('#aprev').src = URL.createObjectURL(bl); $('#aprev').hidden = false; $('#astat').textContent = label; };
    $('#afile').onchange = e => { const f = e.target.files[0]; if (!f) return; if (f.size > 12e6) return toast('Max 12 MB.'); setBlob(f, f.name); };
    let rec = null, chunks = [];
    $('#arec').onclick = async () => {
      if (rec) { rec.stop(); return; }
      try { const stream = await navigator.mediaDevices.getUserMedia({ audio: true }); rec = new MediaRecorder(stream); chunks = [];
        rec.ondataavailable = e => chunks.push(e.data);
        rec.onstop = async () => { stream.getTracks().forEach(t => t.stop()); $('#arec').textContent = '🎙️ Record'; rec = null;
          try { const ab = await new Blob(chunks).arrayBuffer(); const ctx = new AudioContext(); const buf = await ctx.decodeAudioData(ab); setBlob(toWav(buf), `Recording · ${Math.round(buf.duration)}s`); } catch (e) { toast('Could not read the recording.'); } };
        rec.start(); $('#arec').textContent = '⏹ Stop'; $('#astat').textContent = 'Recording… hum or sing';
      } catch (e) { toast('Allow the microphone to record.'); }
    };
  }
  $('#make').onclick = async () => {
    if (mode === 'audio') {
      if (!audioBlob) return toast('Upload or record your audio first.'); if (!$('#style').value.trim()) return toast('Describe the new style.');
      $('#make').disabled = true; $('#mk').textContent = 'Uploading…';
      try {
        const r = await fetch('/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': audioBlob.type && /wav/.test(audioBlob.type) ? 'audio/wav' : /wav$/i.test(audioBlob.name || '') ? 'audio/wav' : 'audio/mpeg' }, body: audioBlob });
        const up = await r.json(); if (!r.ok) throw new Error(up.error || 'Upload failed');
        const j = await api('songs/from-audio', { body: { upload: up.upload, style: $('#style').value, originalStyle: $('#aorig').value, lyrics: $('#lyrics').value, public: $('#pub').checked } });
        me.left = j.left; toast('Turning your audio into a song… about 1–2 min.'); go('/song/' + j.songs[0].id);
      } catch (e) { toast(e.message); $('#make').disabled = false; $('#mk').textContent = ''; }
      return;
    }
    const b = { mode, style: $('#style').value, instrumental: $('#inst').checked, public: $('#pub').checked, vocal: $('#vocal .on').dataset.v, exclude: $('#exclude').value, versions: +$('#vers .on').dataset.n, weird: +$('#weird').value, styleInf: +$('#sinf').value, challenge: v.challenge,
      model: model === 'studio' && me.studio ? 'studio' : 'pro', length: $('#len') ? +$('#len').value : undefined, bpm: $('#bpm') ? +$('#bpm').value || undefined : undefined, key: $('#key') ? $('#key').value : undefined };
    if (mode === 'simple') b.idea = $('#idea').value || $('#idea').placeholder; else { b.title = $('#title').value; b.lyrics = $('#lyrics').value; }
    $('#make').disabled = true; $('#mk').textContent = 'Sending…';
    try { const j = await api('songs', { body: b }); me.left = j.left; toast(b.model === 'studio' ? 'Your songs are on their way! About 40 seconds.' : 'Your songs are on their way! About 2–4 minutes.'); $('#make').disabled = false; $('#mk').textContent = ''; loadMe(); workspace(); }
    catch (e) { toast(e.message); $('#make').disabled = false; $('#mk').textContent = ''; }
  };
}

function lyricHelper() {
  document.querySelectorAll('[data-la]').forEach(b => b.onclick = async () => {
    const t = $('#lyrics'), a = b.dataset.la, s0 = t.selectionStart, s1 = t.selectionEnd, sel = t.value.slice(s0, s1);
    let lang; if (a === 'translate') { lang = prompt('Translate into which language?', 'Hindi'); if (!lang) return; }
    const out = $('#lhOut'); out.hidden = false; out.innerHTML = '<span class="dim">Thinking…</span>'; b.disabled = true;
    try { const j = await api('lyrics/assist', { body: { action: a, lyrics: t.value, selection: sel, style: $('#style') ? $('#style').value : '', lang } });
      if (a === 'rhyme') { out.innerHTML = `<b>Rhymes:</b> ${j.text.split(/,\s*/).map(w => `<button type="button" class="chip">${esc(w.trim())}</button>`).join('')}`; out.querySelectorAll('.chip').forEach(c => c.onclick = () => { t.setRangeText(c.textContent, t.selectionStart, t.selectionEnd, 'end'); t.focus(); }); }
      else { out.innerHTML = `<pre>${esc(j.text)}</pre><div class="row tight"><button type="button" class="btn small go" id="lhUse">${a === 'rewrite' || a === 'translate' ? 'Replace' : 'Add to lyrics'}</button><button type="button" class="btn small" id="lhNo">Dismiss</button></div>`;
        $('#lhNo').onclick = () => { out.hidden = true; };
        $('#lhUse').onclick = () => { if (a === 'rewrite' && sel) t.setRangeText(j.text, s0, s1, 'select'); else if (a === 'rewrite' || a === 'translate') t.value = j.text; else t.value = t.value.replace(/\s*$/, '') + '\n\n' + j.text; out.hidden = true; t.focus(); }; }
    } catch (e) { out.innerHTML = `<span class="dim">${esc(e.message)}</span>`; } finally { b.disabled = false; }
  });
}
// Hooks: a full-screen feed of song highlights, swipe up for the next one (like Suno Hooks / short videos)
async function hooks() {
  $('#view').innerHTML = `<div class="hooks" id="hk" tabindex="0" aria-label="Song highlights. Scroll for the next one."></div>`;
  if (!audio.paused) audio.pause();
  const box = $('#hk'), au = new Audio(); au.crossOrigin = 'anonymous'; let shown = [], cur = null, muted = false;
  const card = s => `<section class="hk" data-id="${s.id}"><div class="hkbg">${cover(s, true)}</div><div class="hkin">
      <div class="hkart">${cover(s, true)}</div><h2>${esc(s.title)}</h2><a class="hkby" href="/u/${s.owner}" data-nav>@${esc(s.owner)}</a><p class="hkst">${esc((s.style || '').slice(0, 90))}</p>
      <div class="hkly">${esc((s.lyrics || '').split('\n').filter(l => l && !/^\[/.test(l)).slice(2, 6).join('\n'))}</div><div class="hkbar"><i></i></div></div>
    <div class="hkside"><button data-hl="${s.id}" aria-label="Like">${s.liked ? '♥' : '♡'}<small>${s.likes}</small></button><a href="/song/${s.id}#cmts" data-nav aria-label="Comments">💬<small>${s.comments || 0}</small></a>
      <button data-hfull="${s.id}" aria-label="Play full song">▶<small>Full</small></button><button data-hshare="${s.id}" aria-label="Share">↗<small>Share</small></button><button data-hmute aria-label="Sound on or off">🔊</button></div></section>`;
  const more = async () => { const j = await api('hooks?skip=' + shown.map(x => x.id).join(',')); if (!j.songs.length && !shown.length) { box.innerHTML = '<p class="lead pad">No songs yet.</p>'; return; } shown = shown.concat(j.songs); box.insertAdjacentHTML('beforeend', j.songs.map(card).join('')); wire(); };
  const playOn = el => { const s = shown.find(x => x.id === el.dataset.id); if (!s || cur === s.id) return; cur = s.id; au.src = '/audio/' + s.id + '.mp3';
    const start = Math.max(0, (s.duration || 60) * .32); au.currentTime = 0; au.onloadedmetadata = () => { au.currentTime = Math.min(start, (au.duration || 60) - 30); }; au.muted = muted; au.play().catch(() => {}); };
  au.ontimeupdate = () => { const el = box.querySelector(`.hk[data-id="${cur}"] .hkbar i`), s = shown.find(x => x.id === cur); if (!el || !s) return; const st = Math.min((s.duration || 60) * .32, (au.duration || 60) - 30), pr = (au.currentTime - st) / 30;
    el.style.width = Math.max(0, Math.min(1, pr)) * 100 + '%'; if (pr >= 1) au.currentTime = st; };
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting && e.intersectionRatio > .6) { playOn(e.target); if (e.target === box.lastElementChild) more(); } }), { root: box, threshold: [.6] });
  const wire = () => { box.querySelectorAll('.hk:not([data-w])').forEach(el => { el.dataset.w = 1; io.observe(el);
    el.querySelector('[data-hl]').onclick = async e => { if (!me) return login('/hooks'); const s = shown.find(x => x.id === el.dataset.id), j = await api(`songs/${s.id}/like`, { body: {} }); s.liked = j.song.liked; s.likes = j.song.likes; e.currentTarget.innerHTML = `${s.liked ? '♥' : '♡'}<small>${s.likes}</small>`; };
    el.querySelector('[data-hfull]').onclick = () => { au.pause(); play(shown.find(x => x.id === el.dataset.id), shown); };
    el.querySelector('[data-hshare]').onclick = async () => { const s = shown.find(x => x.id === el.dataset.id), u = location.origin + '/song/' + s.id; try { if (navigator.share) await navigator.share({ title: s.title, url: u }); else { await navigator.clipboard.writeText(u); toast('Link copied'); } } catch (_) {} };
    el.querySelector('[data-hmute]').onclick = e => { muted = !muted; au.muted = muted; box.querySelectorAll('[data-hmute]').forEach(b => b.textContent = muted ? '🔇' : '🔊'); if (!muted && au.paused) au.play().catch(() => {}); };
    el.querySelector('.hkin').onclick = e => { if (e.target.closest('a')) return; au.paused ? au.play().catch(() => {}) : au.pause(); }; }); };
  box.onkeydown = e => { if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); box.scrollBy({ top: box.clientHeight, behavior: 'smooth' }); } if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); box.scrollBy({ top: -box.clientHeight, behavior: 'smooth' }); } };
  const stop = () => { au.pause(); au.src = ''; io.disconnect(); removeEventListener('popstate', stop); }; window._hooksStop = stop;
  await more(); box.focus();
}
// Suno-style workspace next to the create form: your newest songs, updating live while they're made
let wsT = null;
async function workspace() {
  clearTimeout(wsT); if (location.pathname !== '/create' || !$('#ws')) return;
  let songs; try { songs = (await api('songs')).songs; } catch (_) { return; }
  const q = ($('#wsq') && $('#wsq').value || '').toLowerCase(), list = songs.filter(x => !q || (x.title + ' ' + x.style).toLowerCase().includes(q)).slice(0, 40);
  $('#ws').innerHTML = list.length ? list.map(x => `<div class="wsrow ${current && current.id === x.id ? 'on' : ''}" data-ws="${x.id}"><div class="wcov">${cover(x)}${x.status === 'ready' ? '<span class="wplay">▶</span>' : ''}</div>
    <div class="wtxt"><b>${esc(x.title || 'Untitled')}${x.take ? ` <small class="takeb">v${x.take}</small>` : ''}</b><small>${x.status === 'ready' ? esc((x.style || '').slice(0, 60)) : x.status === 'failed' ? '⚠️ ' + esc(x.error || 'Failed') : '<span class="gen">Creating…</span>'}</small></div>
    <span class="wdur">${x.status === 'ready' ? fmtT(x.duration) : ''}</span>${x.status === 'ready' ? `<button class="wlike ${x.liked ? 'on' : ''}" data-wl="${x.id}" aria-label="Like">${x.liked ? '♥' : '♡'}</button>` : ''}<a class="wmore" href="/song/${x.id}" data-nav aria-label="Open">⋯</a></div>`).join('') : '<p class="empty">Your songs show up here.</p>';
  document.querySelectorAll('[data-ws]').forEach(r => r.onclick = e => { if (e.target.closest('a,[data-wl]')) return; const x = list.find(y => y.id === r.dataset.ws); if (x.status === 'ready') play(x, list.filter(y => y.status === 'ready')); else go('/song/' + x.id); });
  document.querySelectorAll('[data-wl]').forEach(b => b.onclick = async () => { await api(`songs/${b.dataset.wl}/like`, { body: {} }); workspace(); });
  if ($('#wsq')) $('#wsq').oninput = () => workspace();
  if (songs.some(x => x.status !== 'ready' && x.status !== 'failed')) wsT = setTimeout(workspace, 4000);
}

async function notifications() {
  if (!me) return login('/notifications'); const { notes } = await api('notifications'); me.unread = 0; badge();
  const t = n => ({ like: 'liked', comment: 'commented on', follow: 'started following you', mashup: 'made a mashup with' }[n.type] || n.type);
  $('#view').innerHTML = `<h1>Notifications</h1><div class="nlist">${notes.map(n => `<div class="nrow ${n.read ? '' : 'new'}"><a href="/u/${esc(n.from)}" data-nav><b>@${esc(n.from)}</b></a> ${t(n)} ${n.song ? `<a href="/song/${n.song}" data-nav>${esc(n.title || 'your song')}</a>` : ''}${n.text ? `: “${esc(n.text)}”` : ''}<small>${ago(n.at)}</small></div>`).join('') || '<p class="empty">No notifications yet. Share a song to get likes and comments.</p>'}</div>`;
}
function search() {
  const q = new URLSearchParams(location.search).get('q') || '';
  $('#view').innerHTML = `<h1>Search</h1><input id="sq2" type="search" placeholder="Songs, styles or @people" value="${esc(q)}" class="bigsearch"><div class="grid" id="sres"></div>`;
  let t; const run = async () => { const v = $('#sq2').value.trim(); history.replaceState(null, '', '/search' + (v ? '?q=' + encodeURIComponent(v) : '')); if (!v) { $('#sres').innerHTML = `<div class="chips">${STYLE_CHIPS.map(c => `<button data-sc="${c}">${c}</button>`).join('')}</div>`; document.querySelectorAll('[data-sc]').forEach(b => b.onclick = () => { $('#sq2').value = b.dataset.sc; run(); }); return; }
    const { songs } = await api('explore?sort=top&q=' + encodeURIComponent(v.replace(/^@/, ''))); $('#sres').innerHTML = grid(songs, 'Nothing matches that.'); bindCards(songs); };
  $('#sq2').oninput = () => { clearTimeout(t); t = setTimeout(run, 300); }; $('#sq2').focus(); run();
}
function badge() { const n = $('#navN'); if (n) n.innerHTML = 'Notifications' + (me && me.unread ? ` <span class="nbadge">${me.unread}</span>` : ''); }

async function library(tab = 'mine') {
  if (!me) return login('/library');
  $('#view').innerHTML = `<h1>Library</h1><p class="lead">${quota(true)}.</p>
    <div class="seg"><button data-t="mine" class="${tab === 'mine' ? 'on' : ''}">My songs</button><button data-t="liked" class="${tab === 'liked' ? 'on' : ''}">Liked</button><button data-t="playlists" class="${tab === 'playlists' ? 'on' : ''}">Playlists</button></div><div class="grid" id="g"><p class="empty">Loading…</p></div>`;
  document.querySelectorAll('[data-t]').forEach(b => b.onclick = () => library(b.dataset.t));
  if (tab === 'playlists') {
    const drawPl = async () => { const { playlists } = await api('playlists'); $('#g').innerHTML = `<button class="plcard new" id="npl"><span>＋</span>New playlist</button>` + playlists.map(plCard).join(''); $('#npl').onclick = async () => { const n = prompt('Playlist name'); if (!n) return; try { await api('playlists', { body: { name: n } }); drawPl(); } catch (e) { toast(e.message); } }; };
    return drawPl();
  }
  if (!$('#lf')) $('#g').insertAdjacentHTML('beforebegin', `<div class="lfilters" id="lf"><input type="search" id="lq" placeholder="Search titles, styles, lyrics" aria-label="Search library"><select id="lk" aria-label="Show"><option value="">All</option><option value="public">Public</option><option value="private">Private</option><option value="stems">With stems</option><option value="studio">Studio mixes</option><option value="edits">Edits & remixes</option></select><select id="ls" aria-label="Sort"><option value="new">Newest</option><option value="old">Oldest</option><option value="plays">Most played</option><option value="likes">Most liked</option><option value="title">Title A–Z</option></select></div>`);
  let curWs = tab === 'mine' ? localStorage.getItem('ss_ws') || '' : '';
  const wsRow = async () => { if (tab !== 'mine') return; const { workspaces } = await api('workspaces'); if (curWs && !workspaces.some(w => w.id === curWs)) curWs = '';
    let el = $('#wsr'); if (!el) { $('#lf').insertAdjacentHTML('beforebegin', '<div class="wsrow" id="wsr" role="tablist" aria-label="Workspaces"></div>'); el = $('#wsr'); }
    el.innerHTML = `<button class="${curWs ? '' : 'on'}" data-ws="">📂 All songs</button>${workspaces.map(w => `<button class="${curWs === w.id ? 'on' : ''}" data-ws="${w.id}">📁 ${esc(w.name)} <small>${w.count}</small></button>`).join('')}<button data-wsnew>＋ New workspace</button>${curWs ? '<button data-wsren title="Rename">✏️</button><button data-wsdel title="Delete workspace (songs stay in All songs)">🗑</button>' : ''}`;
    el.querySelectorAll('[data-ws]').forEach(b => b.onclick = () => { curWs = b.dataset.ws; localStorage.setItem('ss_ws', curWs); wsRow(); filt(); });
    el.querySelector('[data-wsnew]').onclick = async () => { const n = prompt('Workspace name'); if (!n) return; try { const j = await api('workspaces', { body: { name: n } }); curWs = j.workspace.id; localStorage.setItem('ss_ws', curWs); wsRow(); filt(); } catch (e) { toast(e.message); } };
    if (curWs) { el.querySelector('[data-wsren]').onclick = async () => { const n = prompt('New name'); if (n) { await api('workspaces/' + curWs, { method: 'PATCH', body: { name: n } }); wsRow(); } };
      el.querySelector('[data-wsdel]').onclick = async () => { if (!confirm('Delete this workspace? Its songs stay in All songs.')) return; await api('workspaces/' + curWs, { method: 'DELETE' }); curWs = ''; localStorage.setItem('ss_ws', ''); wsRow(); draw(); }; } };
  let all = []; const filt = () => { const q = $('#lq').value.trim().toLowerCase(), k = $('#lk').value, so = $('#ls').value;
    let L = all.filter(x => !q || [x.title, x.style, x.lyrics].join(' ').toLowerCase().includes(q)); if (curWs) L = L.filter(x => x.ws === curWs);
    if (k === 'public') L = L.filter(x => x.public); if (k === 'private') L = L.filter(x => !x.public); if (k === 'stems') L = L.filter(x => x.stems && x.stems.status === 'ready');
    if (k === 'studio') L = L.filter(x => x.editType === 'studio'); if (k === 'edits') L = L.filter(x => x.editOf || x.remixOf || x.coverOf);
    const cmp = { old: (a, b) => a.created - b.created, plays: (a, b) => b.plays - a.plays, likes: (a, b) => b.likes - a.likes, title: (a, b) => a.title.localeCompare(b.title) }[so]; if (cmp) L = L.slice().sort(cmp);
    $('#g').innerHTML = grid(L, all.length ? 'Nothing matches.' : tab === 'liked' ? 'Songs you ♥ show up here.' : `No songs yet. <a href="/create" data-nav>Make your first one</a>.`); bindCards(L); };
  ['#lq', '#lk', '#ls'].forEach(x => $(x).oninput = filt); wsRow();
  const draw = async () => {
    const { songs } = await api(tab === 'liked' ? 'liked' : 'songs'); if (location.pathname !== '/library') return; all = songs; if (curWs || $('#lq').value || $('#lk').value || $('#ls').value !== 'new') { filt(); clearTimeout(pollT); if (songs.some(s => s.status === 'queued' || s.status === 'making')) pollT = setTimeout(draw, 4000); return; }
    $('#g').innerHTML = grid(songs, tab === 'liked' ? 'Songs you ♥ show up here.' : `No songs yet. <a href="/create" data-nav>Make your first one</a>.`); bindCards(songs);
    clearTimeout(pollT); if (songs.some(s => s.status === 'queued' || s.status === 'making')) pollT = setTimeout(draw, 4000);
  };
  draw();
}

async function profile(name) {
  $('#view').innerHTML = '<p class="empty">Loading…</p>';
  const u = await api('users/' + name);
  $('#view').innerHTML = `<div class="prof"><div class="avatar" style="--h:${[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 360}">${esc(name[0].toUpperCase())}</div>
    <div><h1>@${esc(u.name)}</h1><p class="lead">${u.songs.length} songs · <b id="fc">${u.followers}</b> followers · ${u.following} following · ▶ ${u.plays} plays · ♥ ${u.likes} likes · joined ${new Date(u.since).toLocaleDateString()}</p>
    <div class="row">${u.songs.length ? `<button class="btn go" id="pa">▶ Play all</button>` : ''}${me && me.name !== u.name ? `<button class="btn" id="fol">${u.iFollow ? '✓ Following' : '＋ Follow'}</button>` : ''}</div></div></div>
    ${u.playlists.length ? `<h2>Playlists</h2><div class="grid">${u.playlists.map(plCard).join('')}</div><h2>Songs</h2>` : ''}<div class="grid">${grid(u.songs, 'No public songs yet.')}</div>`;
  if ($('#fol')) $('#fol').onclick = async () => { const j = await api(`users/${u.name}/follow`, { body: {} }); u.iFollow = j.following; u.followers += j.following ? 1 : -1; $('#fol').textContent = j.following ? '✓ Following' : '＋ Follow'; $('#fc').textContent = u.followers; };
  bindCards(u.songs); if ($('#pa')) $('#pa').onclick = () => play(u.songs[0], u.songs);
}

async function songPage(id) {
  $('#view').innerHTML = '<p class="empty">Loading…</p>';
  let s; try { s = (await api('songs/' + id)).song; } catch (e) { $('#view').innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
  const lines = s.instrumental ? [] : String(s.lyrics || '').split('\n');
  const lyr = s.instrumental ? '<p class="tips">Instrumental — no lyrics.</p>' : `<div class="lyrics" id="lyr">${lines.map((l, i) => /^\s*\[.*\]\s*$/.test(l) ? `<div class="tag">${esc(l)}</div>` : l.trim() ? `<div class="ln" data-i="${i}">${esc(l)}</div>` : '<div class="gap"></div>').join('')}</div>`;
  $('#view').innerHTML = `<div class="songpage"><div><div class="cover big">${cover(s, true)}${statusLayer(s)}</div></div>
    <div><h1>${esc(s.title)}${s.take ? ` <small class="takeb">v${s.take}</small>` : ''}</h1><div class="by">by <a href="/u/${esc(s.owner)}" data-nav>@${esc(s.owner)}</a>${s.coverOf ? ` · cover of <a href="/song/${s.coverOf}" data-nav>${esc(s.coverOfTitle || 'a song')}</a>` : ''}${s.editOf ? ` · ${s.editType === 'extend' ? 'extended from' : 'edited from'} <a href="/song/${s.editOf}" data-nav>${esc(s.editOfTitle || 'a song')}</a>` : ''}${s.fromUpload ? ' · made from uploaded audio' : ''} · ${ago(s.created)}${s.status === 'ready' ? ` · ▶ ${s.plays} plays` : ''}</div>
      ${s.mashupOf ? `<div class="by">mashup of ${s.mashupOf.map(x => `<a href="/song/${x.id}" data-nav>${esc(x.title)}</a>`).join(' × ')}</div>` : ''}${s.sampleOf ? `<div class="by">samples <a href="/song/${s.sampleOf.id}" data-nav>${esc(s.sampleOf.title)}</a></div>` : ''}${s.challenge ? `<div class="by">🏆 Daily Challenge entry · ${esc(s.challenge)}</div>` : ''}
      ${s.style ? `<div class="stylechip">${esc(s.style)}</div>` : ''}
      <div class="row actions">${s.status === 'ready' ? `<button class="btn go" id="sp">▶ Play</button><button class="btn" id="lk">${s.liked ? '♥' : '♡'} ${s.likes}</button><button class="btn" id="sh">Share</button>
        <div class="dd"><button class="btn" data-dd>🎛️ Remix / Edit ▾</button><div class="ddm">
          <button id="rmx"><b>🔁 Remix</b><small>Two new takes, same lyrics and style</small></button><button id="cov"><b>🎨 Cover</b><small>Same lyrics, a new style</small></button>
          <button id="ext"><b>⏩ Extend</b><small>Make the song longer</small></button><button id="rep"><b>✂️ Replace section</b><small>Rewrite part of the song</small></button>
          <button id="rem"><b>✨ Remaster</b><small>A cleaner, fuller mix</small></button><button id="addv"><b>🎤 Add vocals</b><small>Sing new lyrics over it</small></button><button id="addi"><b>🎸 Add instrumental</b><small>Build a band around the vocals</small></button>
          <button id="msh"><b>🧬 Mashup</b><small>Blend this song with another one</small></button><button id="smp"><b>🎚️ Use as sample</b><small>Build a new song around a part of it</small></button>
          <button id="crop"><b>🎚️ Crop & fade</b><small>Trim it in the editor, free</small></button>
          <button id="toStudio"><b>🎛️ Open in Studio</b><small>Multitrack editor: add parts, mix, export</small></button></div></div>
        <div class="dd"><button class="btn" data-dd aria-label="More">⋯</button><div class="ddm">
          <button id="stm"><b>🎛️ Get stems</b><small>Vocals, drums, bass, other</small></button><button id="vid"><b>🎬 Make video</b><small>Lyric video to share</small></button>
          <button id="mkpz"><b>👤 Make persona</b><small>Reuse this sound later</small></button><button id="apl"><b>＋ Add to playlist</b></button>
          <a href="/audio/${s.id}.mp3?download" download><b>⬇ Download MP3</b></a><button id="wav"><b>⬇ Download WAV</b><small>${me && me.plan !== 'free' ? 'Studio quality' : 'Pro and Premier'}</small></button>${s.mine ? '<button id="mvws"><b>📁 Move to workspace</b><small>Organise your library</small></button>' : ''}${s.public ? '<button id="emb"><b>&lt;/&gt; Embed</b><small>Put a player on your website</small></button>' : ''}<button id="reuse"><b>↺ Reuse prompt</b></button>
          ${s.mine ? `<button id="pubt"><b>${s.public ? '🔒 Make private' : '🌍 Make public'}</b></button><button id="ren"><b>✏️ Rename</b></button><button id="del" class="danger"><b>🗑 Delete</b></button>` : ''}</div></div>` : `<button class="btn small" id="reuse">Reuse prompt</button>${s.mine ? '<button class="btn small" id="del">Delete</button>' : ''}`}
        <span class="modelb">${s.model || 'Pro'}${s.length ? ' · ' + fmtT(s.length) : ''}</span></div><div id="stemsBox"></div>${lyr}<div id="cmts" class="cmts"></div></div></div>`;
  if (s.status === 'ready') { comments(s); drawStems(s); }
  $('#reuse').onclick = () => { sessionStorage.setItem('ss_prefill', JSON.stringify(s.lyrics && !s.instrumental ? { title: s.title, lyrics: s.lyrics, style: s.style } : { idea: s.idea || s.title, style: s.style })); go('/create'); };
  if (s.status === 'ready') {
    $('#sp').onclick = () => play(s, [s]);
    $('#lk').onclick = async () => { if (!me) return login(location.pathname); const j = await api(`songs/${s.id}/like`, { body: {} }); $('#lk').textContent = `${j.song.liked ? '♥' : '♡'} ${j.song.likes}`; if (current && current.id === s.id) { current.liked = j.song.liked; paintLike(); } };
    $('#rmx').onclick = async () => { if (!me) return login(location.pathname); try { const j = await api('songs', { body: { remixOf: s.id, public: true } }); me.left = j.left; toast('Two new takes are on their way!'); go('/library'); } catch (e) { toast(e.message); } };
    $('#apl').onclick = () => addToPlaylist(s);
    $('#cov').onclick = () => { if (!me) return login(location.pathname);
      const m = sheet(`<h3>Cover “${esc(s.title)}”</h3><p class="tips">Same lyrics, a brand-new sound. Makes 2 versions.</p><input id="cvs" type="text" maxlength="250" placeholder="e.g. acoustic folk, female vocals, warm" style="width:100%"><div class="chips">${STYLE_CHIPS.slice(0, 12).map(c => `<button type="button" data-cc="${c}">${c}</button>`).join('')}</div><div class="row"><button class="btn go" id="cvGo">🎨 Make cover</button></div>`);
      m.querySelectorAll('[data-cc]').forEach(b => b.onclick = () => { const i = $('#cvs'); i.value = (i.value ? i.value.replace(/,\s*$/, '') + ', ' : '') + b.dataset.cc; });
      $('#cvGo').onclick = async () => { const st = $('#cvs').value.trim(); if (!st) return toast('Pick a new style.'); try { const j = await api('songs', { body: { remixOf: s.id, coverStyle: st, public: true } }); me.left = j.left; m.hidden = true; toast('Your cover is on its way!'); go('/library'); } catch (e) { toast(e.message); } };
    };
    const edit = async (kind, body) => { try { const j = await api(`songs/${s.id}/${kind}`, { body }); me.left = j.left; $('#sheet').hidden = true; toast({ extend: 'Extending your song…', remaster: 'Remastering…', addvocals: 'Adding vocals…', addinstrumental: 'Adding the band…' }[kind] || 'Rewriting that part…');  go('/song/' + j.songs[0].id); } catch (e) { toast(e.message); } };
    $('#ext').onclick = () => { if (!me) return login(location.pathname);
      const m = sheet(`<h3>Extend “${esc(s.title)}”</h3><p class="tips">Adds a new part to the end. You get the whole song back, longer.</p>
        <label>Add <b id="exs">30</b> seconds</label><input id="exr" type="range" min="10" max="90" step="5" value="30" style="width:100%">
        <label>Lyrics for the new part <small>optional</small></label><textarea id="exl" rows="4" maxlength="1500" placeholder="[Verse 3]\n…" style="width:100%"></textarea>
        <label>Style <small>optional, keeps the song's style if empty</small></label><input id="exst" type="text" maxlength="250" placeholder="${esc(s.style || '')}" style="width:100%">
        <div class="row"><button class="btn go" id="exGo">⏩ Extend</button></div>`);
      $('#exr').oninput = e => { $('#exs').textContent = e.target.value; };
      $('#exGo').onclick = () => edit('extend', { seconds: +$('#exr').value, lyrics: $('#exl').value, style: $('#exst').value });
    };
    $('#rep').onclick = () => { if (!me) return login(location.pathname);
      const now = current && current.id === s.id ? Math.floor($('#audio').currentTime) : 0, dur = Math.floor((current && current.id === s.id && $('#audio').duration) || s.duration || 120);
      const m = sheet(`<h3>Replace a part</h3><p class="tips">Pick the seconds to rewrite. Everything else stays the same.</p>
        <div class="row"><label style="flex:1">From (sec)<input id="rpa" type="number" min="0" max="240" value="${now}" style="width:100%"></label><label style="flex:1">To (sec)<input id="rpb" type="number" min="1" max="240" value="${Math.min(dur, now + 20)}" style="width:100%"></label></div>
        <label>New lyrics for that part <small>optional</small></label><textarea id="rpl" rows="4" maxlength="1500" style="width:100%"></textarea>
        <label>Style <small>optional</small></label><input id="rpst" type="text" maxlength="250" placeholder="${esc(s.style || '')}" style="width:100%">
        <div class="row"><button class="btn go" id="rpGo">✂️ Replace</button></div>`);
      $('#rpGo').onclick = () => edit('replace', { start: +$('#rpa').value, end: +$('#rpb').value, lyrics: $('#rpl').value, style: $('#rpst').value });
    };
    $('#stm').onclick = async () => { if (!me) return login(location.pathname); try { const j = await api(`songs/${s.id}/stems`, { body: {} }); s.stems = j.song.stems; drawStems(s); toast(s.stems.status === 'ready' ? 'Stems are ready below.' : 'Splitting stems… about a minute.'); } catch (e) { toast(e.message); } };
    $('#vid').onclick = () => lyricVideo(s);
    if ($('#wav')) $('#wav').onclick = () => (me && me.plan !== 'free' ? downloadWav(s) : (toast('WAV downloads come with Pro and Premier.'), go('/plans')));
    if ($('#mvws')) $('#mvws').onclick = async () => { const { workspaces } = await api('workspaces');
      const m = document.createElement('div'); m.className = 'sheet'; m.innerHTML = `<div class="sheetcard" style="max-width:420px"><h3>Move "${esc(s.title)}" to</h3><div class="wsrow">${['<button data-to="">📂 No workspace</button>', ...workspaces.map(w => `<button data-to="${w.id}" class="${s.ws === w.id ? 'on' : ''}">📁 ${esc(w.name)}</button>`)].join('')}<button data-tonew>＋ New</button></div><button class="btn small" id="mvx" style="margin-top:12px">Cancel</button></div>`;
      document.body.appendChild(m); m.querySelector('#mvx').onclick = () => m.remove();
      const go = async to => { await api(`songs/${s.id}/move`, { body: { ws: to } }); s.ws = to || null; m.remove(); toast(to ? 'Moved' : 'Removed from workspace'); };
      m.querySelectorAll('[data-to]').forEach(b => b.onclick = () => go(b.dataset.to));
      m.querySelector('[data-tonew]').onclick = async () => { const n = prompt('Workspace name'); if (!n) return; const j = await api('workspaces', { body: { name: n } }); go(j.workspace.id); }; };
    if ($('#emb')) $('#emb').onclick = () => { const code = `<iframe src="${location.origin}/embed/${s.id}" width="100%" height="110" style="border:0;border-radius:12px;max-width:560px" loading="lazy" allow="autoplay" title="${esc(s.title)} on Songsmith"></iframe>`;
      const m = document.createElement('div'); m.className = 'sheet'; m.innerHTML = `<div class="sheetcard" style="max-width:600px"><h3>Embed this song</h3><iframe src="/embed/${s.id}" width="100%" height="110" style="border:0;border-radius:12px" title="Preview"></iframe><textarea readonly rows="4" style="margin-top:10px">${esc(code)}</textarea><div class="row tight" style="margin-top:10px"><button class="btn go small" id="ecp">Copy code</button><button class="btn small" id="ecx">Close</button></div></div>`;
      document.body.appendChild(m); m.querySelector('#ecx').onclick = () => m.remove(); m.onclick = e => { if (e.target === m) m.remove(); };
      m.querySelector('#ecp').onclick = async () => { try { await navigator.clipboard.writeText(code); toast('Embed code copied'); } catch (_) { m.querySelector('textarea').select(); } }; };
    $('#rem').onclick = () => { if (!me) return login(location.pathname); if (confirm('Make a remastered version? Uses 1 song from today.')) edit('remaster', {}); };
    $('#addi').onclick = () => { if (!me) return login(location.pathname);
      const m = sheet(`<h3>Add instrumental</h3><p class="tips">Keeps the vocals and builds new music around them. Works best on a vocals-only track (get stems first).</p><label>Style of the music</label><input id="ais" type="text" maxlength="200" placeholder="${esc(s.style || 'acoustic pop, piano, strings')}" style="width:100%"><div class="row"><button class="btn go" id="aiGo">🎸 Add instrumental</button></div>`);
      $('#aiGo').onclick = () => edit('addinstrumental', { style: $('#ais').value }); };
    $('#addv').onclick = () => { if (!me) return login(location.pathname);
      const m = sheet(`<h3>Add vocals</h3><p class="tips">Sings lyrics over this music. Works best on an instrumental.</p><label>Lyrics</label><textarea id="avl" rows="7" maxlength="3000" style="width:100%" placeholder="[Verse]\n…\n\n[Chorus]\n…">${esc(s.instrumental ? '' : s.lyrics || '')}</textarea>
        <label>Voice</label><div class="seg" id="avv"><button type="button" data-v="" class="on">Auto</button><button type="button" data-v="female">Female</button><button type="button" data-v="male">Male</button></div><div class="row"><button class="btn go" id="avGo">🎤 Add vocals</button></div>`);
      m.querySelectorAll('#avv button').forEach(b => b.onclick = () => m.querySelectorAll('#avv button').forEach(x => x.classList.toggle('on', x === b)));
      $('#avGo').onclick = () => edit('addvocals', { lyrics: $('#avl').value, vocal: m.querySelector('#avv .on').dataset.v }); };
    $('#crop').onclick = () => cropEditor(s);
    $('#msh').onclick = async () => { if (!me) return login(location.pathname); const [mine, top] = await Promise.all([api('songs'), api('explore?sort=top')]); const pool = [...mine.songs, ...top.songs].filter((x, i, a) => x.status === 'ready' && x.id !== s.id && a.findIndex(y => y.id === x.id) === i).slice(0, 40);
      const m = sheet(`<h3>Mashup “${esc(s.title)}” with…</h3><p class="tips">Takes the music of this song and blends in the style and lyrics of another one.</p><input id="mhq" type="search" placeholder="Search" style="width:100%"><div class="mhl" id="mhl">${pool.map(x => `<button data-mh="${x.id}"><b>${esc(x.title)}</b><small>@${esc(x.owner)} · ${esc((x.style || '').slice(0, 40))}</small></button>`).join('') || '<p class="tips">No other songs yet.</p>'}</div>
        <label>Style <small>optional, mixes both styles if empty</small></label><input id="mhs" type="text" maxlength="250" style="width:100%"><label>Audio influence <b id="mhav">50%</b> <small>high = keeps this song's melody, low = free reinterpretation</small></label><input id="mha" type="range" min="0" max="100" step="5" value="50" style="width:100%"><div class="row"><button class="btn go" id="mhGo" disabled>🧬 Make mashup</button></div>`);
      let pick = null; m.querySelectorAll('[data-mh]').forEach(b => b.onclick = () => { pick = b.dataset.mh; m.querySelectorAll('[data-mh]').forEach(x => x.classList.toggle('on', x === b)); $('#mhGo').disabled = false; });
      $('#mhq').oninput = e => m.querySelectorAll('[data-mh]').forEach(b => { b.hidden = !b.textContent.toLowerCase().includes(e.target.value.toLowerCase()); }); $('#mha').oninput = e => { $('#mhav').textContent = e.target.value + '%'; };
      $('#mhGo').onclick = async () => { try { const j = await api('songs/mashup', { body: { a: s.id, b: pick, style: $('#mhs').value, audioInf: +$('#mha').value } }); me.left = j.left; m.hidden = true; toast('Mashing them up… about 1–2 min.'); go('/song/' + j.songs[0].id); } catch (e) { toast(e.message); } }; };
    $('#smp').onclick = () => { if (!me) return login(location.pathname); const dur = Math.floor(s.duration || ($('#audio').duration) || 120), now = current && current.id === s.id ? Math.floor($('#audio').currentTime) : 0;
      const m = sheet(`<h3>Use as sample</h3><p class="tips">Pick up to 30 seconds of “${esc(s.title)}”. Songsmith builds a brand-new song around it.</p>
        <div class="row"><label style="flex:1">From (sec)<input id="spa" type="number" min="0" max="${dur}" value="${Math.min(now, Math.max(0, dur - 10))}" style="width:100%"></label><label style="flex:1">To (sec)<input id="spb" type="number" min="1" max="${dur}" value="${Math.min(dur, now + 15)}" style="width:100%"></label><button class="btn small" id="spl" type="button" style="align-self:flex-end">▶ Preview</button></div>
        <label>New style</label><input id="sps" type="text" maxlength="250" placeholder="e.g. boom bap hip hop, vinyl crackle" style="width:100%"><label>Lyrics <small>optional</small></label><textarea id="spy" rows="4" maxlength="3000" style="width:100%"></textarea>
        <label>Audio influence <b id="spav">60%</b></label><input id="spi" type="range" min="0" max="100" step="5" value="60" style="width:100%"><div class="row"><button class="btn go" id="spGo">🎚️ Make song from sample</button><span id="spst" class="left"></span></div>`);
      $('#spi').oninput = e => { $('#spav').textContent = e.target.value + '%'; };
      const cut = async () => { const a = Math.max(0, +$('#spa').value), b2 = +$('#spb').value; if (!(b2 - a >= 2 && b2 - a <= 30)) throw new Error('Pick between 2 and 30 seconds.');
        const buf = await (await fetch('/audio/' + s.id + '.mp3')).arrayBuffer(), ac = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 44100, 44100), au = await ac.decodeAudioData(buf);
        const sr = au.sampleRate, from = Math.floor(a * sr), len = Math.min(au.length - from, Math.floor((b2 - a) * sr)), oc = new OfflineAudioContext(1, len, sr), src = oc.createBufferSource(); src.buffer = au; src.connect(oc.destination); src.start(0, a, b2 - a); return oc.startRendering(); };
      $('#spl').onclick = async () => { try { const r = await cut(), ctx = new AudioContext(), n = ctx.createBufferSource(); n.buffer = r; n.connect(ctx.destination); n.start(); } catch (e) { toast(e.message); } };
      $('#spGo').onclick = async () => { if (!$('#sps').value.trim()) return toast('Describe the new style.'); $('#spGo').disabled = true; $('#spst').textContent = 'Cutting the sample…';
        try { const wav = toWav(await cut()), r = await fetch('/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'audio/wav' }, body: wav }), up = await r.json(); if (!r.ok) throw new Error(up.error);
          const j = await api('songs/from-audio', { body: { upload: up.upload, style: $('#sps').value, lyrics: $('#spy').value, originalStyle: s.style, title: 'Sampled: ' + s.title, sampleOf: s.id, audioInf: +$('#spi').value, public: true } }); me.left = j.left; m.hidden = true; toast('Building your song around the sample… about 1–2 min.'); go('/song/' + j.songs[0].id);
        } catch (e) { toast(e.message); $('#spGo').disabled = false; $('#spst').textContent = ''; } }; };
    $('#toStudio').onclick = () => me ? openInStudio(s) : login(location.pathname);
    $('#mkpz').onclick = async () => { if (!me) return login(location.pathname); const n = prompt('Name this persona (its sound and style get saved for new songs)', s.title); if (!n) return; try { await api('personas', { body: { song: s.id, name: n } }); toast('Persona saved. Find it on the Create page.'); } catch (e) { toast(e.message); } };
    $('#sh').onclick = async () => { const u = location.origin + '/song/' + s.id; try { if (navigator.share) await navigator.share({ title: s.title, url: u }); else { await navigator.clipboard.writeText(u); toast('Link copied'); } } catch (_) {} };
  } else if (s.status !== 'failed') { clearTimeout(pollT); pollT = setTimeout(() => location.pathname === '/song/' + id && songPage(id), 4000); }
  if (s.mine) {
    if ($('#pubt')) $('#pubt').onclick = async () => { const j = await api('songs/' + s.id, { method: 'PATCH', body: { public: !s.public } }); s.public = j.song.public; toast(s.public ? 'Now public' : 'Now private'); songPage(s.id); };
    if ($('#ren')) $('#ren').onclick = async () => { const t = prompt('New title', s.title); if (!t) return; await api('songs/' + s.id, { method: 'PATCH', body: { title: t } }); songPage(s.id); };
    $('#del').onclick = async () => { if (!confirm('Delete this song for good?')) return; await api('songs/' + s.id, { method: 'DELETE' }); go('/library'); };
  }
}

function forgot() {
  const t = new URLSearchParams(location.search).get('t'), reset = location.pathname === '/reset';
  $('#view').innerHTML = `<div class="auth card"><h1 style="font-size:32px">${reset ? 'Choose a new password' : 'Forgot your password?'}</h1><p class="lead">${reset ? 'At least 6 characters.' : 'Type your username or the e-mail on your account. We will e-mail you a link.'}</p>
    <form id="ff">${reset ? '<label for="fp">New password</label><input id="fp" type="password" autocomplete="new-password">' : '<label for="fw">Username or e-mail</label><input id="fw" type="text" autocomplete="username">'}
    <div class="row"><button class="btn go">${reset ? 'Save new password' : 'Send me a link'}</button><a href="/login" data-nav class="btn">Back</a></div><div class="err" id="ferr"></div><p class="small" id="fok"></p></form></div>`;
  $('#ff').onsubmit = async e => { e.preventDefault(); $('#ferr').textContent = ''; try {
    if (reset) { const j = await api('reset', { body: { t, password: $('#fp').value } }); token = j.token; localStorage.setItem('ss_token', token); await loadMe(); toast('New password saved'); go('/'); }
    else { await api('forgot', { body: { who: $('#fw').value.trim() } }); $('#fok').textContent = 'If that account has an e-mail, a link is on its way. Check your inbox (and spam) in a minute.'; }
  } catch (er) { $('#ferr').textContent = er.message; } };
}
function login(next = '/') {
  $('#view').innerHTML = `<div class="auth card"><h1 style="font-size:32px">Join Songsmith</h1><p class="lead">Free: ${(window._daily || 10)} songs a day.</p>
    <form id="af"><label for="u">Username <span class="dim small">(or e-mail to log in)</span></label><input id="u" type="text" autocomplete="username" maxlength="120">
    <label for="p">Password</label><input id="p" type="password" autocomplete="current-password">
    <label for="em">E-mail <span class="dim small">(new accounts: only for password resets)</span></label><input id="em" type="email" autocomplete="email">
    <div class="row"><button class="btn go" id="reg" type="button">Create account</button><button class="btn" id="lin">Log in</button></div><div class="err" id="err"></div>
    <p class="small" style="margin-top:12px"><a href="/forgot" data-nav>Forgot password?</a></p></form></div>`;
  const go2 = async path => { try { const j = await api(path, { body: { name: $('#u').value, password: $('#p').value, email: path === 'register' ? $('#em').value.trim() : undefined } }); token = j.token; localStorage.setItem('ss_token', token); await loadMe(); go(next === '/login' ? '/' : next); } catch (e) { $('#err').textContent = e.message; } };
  $('#reg').onclick = () => go2('register'); $('#af').onsubmit = e => { e.preventDefault(); go2('login'); };
}
const quota = long => { const per = me.per === 'month' ? 'this month' : 'today'; return long ? `${me.left} of ${me.allowance} songs left ${per}` : `${me.left}/${me.allowance} ${per}`; };
// ---------- plans: Free, Pro, Premier (monthly, paid with Stripe) ----------
async function plans() {
  const q = new URLSearchParams(location.search), paid = q.get('paid');
  if (paid && me) { try { await api('billing/confirm', { body: { session: paid } }); await loadMe(); toast('Welcome to ' + (me.plan === 'premier' ? 'Premier' : 'Pro') + '! Your songs are topped up.'); } catch (e) { toast(e.message); } history.replaceState(null, '', '/plans'); }
  const { plans: P, currency, payments } = await api('plans'), cur = me ? me.plan : 'free';
  const money = n => new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase(), maximumFractionDigits: 0 }).format(n);
  const perks = { free: ['All tools: Create, Studio, Extend, Cover, Stems', 'Two versions each time', 'Personal use only'], pro: ['Everything in Free', 'Commercial use of new songs', 'WAV downloads (studio quality)', 'Cancel any time'], premier: ['Everything in Pro', `${Math.round(P[2].songs / P[1].songs)}× the songs of Pro`, 'Lowest price per song'] };
  $('#view').innerHTML = `<h1>Plans</h1><p class="lead">Make more music. Change or cancel any time.</p>
    ${me && me.plan !== 'free' ? `<p class="tips">You're on <b>${me.plan === 'pro' ? 'Pro' : 'Premier'}</b> until ${new Date(me.planUntil).toLocaleDateString()} (renews automatically). ${me.canManage ? '<button class="btn small" id="manage">Manage billing</button>' : ''}</p>` : ''}
    <div class="plans">${P.map(p => `<div class="plan ${p.id === cur ? 'cur' : ''} ${p.id === 'pro' ? 'pop' : ''}">${p.id === 'pro' ? '<span class="badge">Most popular</span>' : ''}<h2>${p.name}</h2>
      <p class="price">${money(p.price)}<small>${p.price ? '/month' : ' forever'}</small></p><p class="songs"><b>${p.songs.toLocaleString()}</b> songs a ${p.per}</p>
      <ul>${perks[p.id].map(x => `<li>${x}</li>`).join('')}</ul>
      ${p.id === cur ? '<button class="btn" disabled>Your plan</button>' : p.id === 'free' ? '' : `<button class="btn go" data-plan="${p.id}" ${payments ? '' : 'disabled'}>${payments ? 'Get ' + p.name : 'Coming soon'}</button>`}</div>`).join('')}</div>
    <p class="tips">Songs made on a paid plan can be used commercially (YouTube, streaming, ads). Free songs are for personal use.</p>`;
  $$c('[data-plan]').forEach(b => b.onclick = async () => { if (!me) return login('/plans'); b.disabled = true; try { const j = await api('billing/checkout', { body: { plan: b.dataset.plan } }); location.href = j.url; } catch (e) { toast(e.message); b.disabled = false; } });
  if ($('#manage')) $('#manage').onclick = async () => { try { const j = await api('billing/portal', { body: {} }); location.href = j.url; } catch (e) { toast(e.message); } };
}
// lossless WAV (16-bit, 44.1/48 kHz) made in the browser from the song's audio, like Suno's WAV download on paid plans
async function downloadWav(s) {
  toast('Preparing WAV…');
  try {
    const buf = await (await fetch('/audio/' + s.id + '.mp3')).arrayBuffer(), ac = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, 44100, 44100);
    const au = await ac.decodeAudioData(buf), ch = Math.min(2, au.numberOfChannels), n = au.length, sr = au.sampleRate, out = new DataView(new ArrayBuffer(44 + n * ch * 2));
    const w = (o, str) => [...str].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); out.setUint32(4, 36 + n * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
    out.setUint32(24, sr, true); out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, n * ch * 2, true);
    const data = [...Array(ch)].map((_, c) => au.getChannelData(c)); let o = 44;
    for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const v = Math.max(-1, Math.min(1, data[c][i])); out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([out], { type: 'audio/wav' })); a.download = (s.title || 'song').replace(/[^\w\- ]/g, '') + '.wav'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  } catch (e) { toast('Could not make the WAV. Try again.'); }
}
async function loadMe() {
  me = null; if (token) try { me = await api('me'); window._daily = me.daily; } catch (_) {}
  badge();
  $('#who').innerHTML = me ? `<a href="/u/${esc(me.name)}" data-nav>@${esc(me.name)}</a><span class="credits">${quota()}</span><a class="plantag ${me.plan}" href="/plans" data-nav>${me.plan === 'free' ? '⚡ Upgrade' : (me.plan === 'pro' ? 'Pro' : 'Premier') + ' plan'}</a>${me.email ? '' : '<button id="addem" title="So you can reset your password">⚠ Add e-mail</button>'}<button id="out">Log out</button>` : `<a class="btn small" href="/login" data-nav>Log in</a>`;
  if ($('#addem')) $('#addem').onclick = async () => { const e = prompt('Your e-mail (only used to reset your password):'); if (!e) return; try { await api('me/email', { method: 'PUT', body: { email: e.trim() } }); toast('E-mail saved'); loadMe(); } catch (er) { toast(er.message); } };
  if ($('#out')) $('#out').onclick = async () => { try { await api('logout', { body: {} }); } catch (_) {} token = ''; localStorage.removeItem('ss_token'); loadMe(); go('/'); };
}

// ---------- router ----------
function go(p) { history.pushState(null, '', p); route(); }
function route() {
  clearTimeout(pollT); const p = location.pathname; if ($('#sheet')) $('#sheet').hidden = true;
  document.querySelectorAll('.side nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === p || (a.getAttribute('href') === '/studio' && p.startsWith('/studio'))));
  const m = p.match(/^\/song\/([\w-]+)/), u = p.match(/^\/u\/([a-z0-9_]{3,24})/), pl = p.match(/^\/p\/([\w-]+)/);
  if (!p.startsWith('/studio/') && window.studioLeave) studioLeave();
  if (window._hooksStop && p !== '/hooks') { window._hooksStop(); window._hooksStop = null; }
  Promise.resolve().then(() => p === '/plans' ? plans() : p === '/hooks' ? hooks() : p.startsWith('/studio') ? studio() : m ? songPage(m[1]) : pl ? playlistPage(pl[1]) : u ? profile(u[1]) : p === '/create' ? create() : p === '/library' ? library() : p === '/search' ? search() : p === '/notifications' ? notifications() : p === '/login' ? login() : (p === '/forgot' || p === '/reset') ? forgot() : explore()).catch(e => toast(e.message));
  if (me) api('me').then(j => { me = j; const c = document.querySelector('.credits'); if (c) c.textContent = quota(); badge(); }).catch(() => {});
  window.scrollTo(0, 0);
}
document.addEventListener('click', e => { const a = e.target.closest('a[data-nav]'); if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); go(a.getAttribute('href')); } });
window.onpopstate = route;

// ---------- player: queue, likes, volume, keyboard, visualiser ----------
const audio = $('#audio'); let actx, analyser, freq;
function play(s, list) {
  if (!s) return;
  if (list) queue = list.filter(x => x.status === 'ready');
  if (current && current.id === s.id) { audio.paused ? audio.play() : audio.pause(); return; }
  current = s; audio.src = '/audio/' + s.id + '.mp3'; audio.play().catch(() => {});
  $('#player').hidden = false; $('#pTitle').textContent = s.title + (s.take ? ` (v${s.take})` : ''); $('#pBy').textContent = '@' + s.owner; $('#pCover').innerHTML = cover(s, true); paintLike();
  $('#pTitle').onclick = () => go('/song/' + s.id); $('#pCover').onclick = openNp; if (!$('#np').hidden) npFill();
  fetch(`/api/songs/${s.id}/play`, { method: 'POST' });
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: s.title, artist: '@' + s.owner, album: 'Songsmith', artwork: s.cover ? [{ src: s.cover, sizes: '512x512' }] : [] });
  try { if (!actx) { actx = new AudioContext(); const src = actx.createMediaElementSource(audio); analyser = actx.createAnalyser(); analyser.fftSize = 128; freq = new Uint8Array(analyser.frequencyBinCount); src.connect(analyser); analyser.connect(actx.destination); } actx.resume(); } catch (_) {}
}
let played = [];
let shuffle = localStorage.getItem('ss_shuf') === '1', repeat = localStorage.getItem('ss_rep') || 'off'; // off | all | one
const step = async d => { if (!current) return; const i = queue.findIndex(x => x.id === current.id);
  if (shuffle && d > 0 && queue.length > 1) { let n; do { n = queue[Math.floor(Math.random() * queue.length)]; } while (n.id === current.id); return play(n); }
  if (repeat === 'all' && d > 0 && i === queue.length - 1 && queue.length) { const n = queue[0]; if (n.id === current.id) { audio.currentTime = 0; audio.play(); return; } return play(n); }
  if (d > 0 && i === queue.length - 1 && localStorage.getItem('ss_radio') !== '0') { // song radio: keep the music going with similar songs
    try { played = [...new Set([...played, ...queue.map(x => x.id)])].slice(-80); const j = await api(`songs/${current.id}/similar?skip=${played.join(',')}`); if (j.songs.length) { queue = [...queue, ...j.songs]; play(j.songs[0]); toast('Song radio: playing similar songs'); return; } } catch (_) {} }
  const n = queue[(i + d + queue.length) % queue.length]; if (n && n.id !== current.id) play(n); else { audio.currentTime = 0; audio.play(); } };
function paintLike() { $('#pLike').textContent = $('#npLike').textContent = current && current.liked ? '♥' : '♡'; }
$('#pLike').onclick = async () => { if (!current) return; if (!me) return login(location.pathname); const j = await api(`songs/${current.id}/like`, { body: {} }); current.liked = j.song.liked; paintLike(); };
$('#pPrev').onclick = () => audio.currentTime > 3 ? (audio.currentTime = 0) : step(-1);
$('#pNext').onclick = () => step(1);
audio.onended = () => repeat === 'one' ? (audio.currentTime = 0, audio.play()) : step(1);
$('#pVol').oninput = e => { audio.volume = +e.target.value; localStorage.setItem('ss_vol', e.target.value); };
audio.volume = +(localStorage.getItem('ss_vol') || 1); $('#pVol').value = audio.volume;
if ('mediaSession' in navigator) { navigator.mediaSession.setActionHandler('nexttrack', () => step(1)); navigator.mediaSession.setActionHandler('previoustrack', () => step(-1)); }
document.addEventListener('keydown', e => { if (e.code === 'Space' && current && !/INPUT|TEXTAREA|BUTTON/.test(document.activeElement.tagName)) { e.preventDefault(); audio.paused ? audio.play() : audio.pause(); } });
audio.onplay = audio.onpause = () => { $('#pPlay').textContent = $('#npPlay').textContent = audio.paused ? '▶' : '❚❚'; $('#np').classList.toggle('paused', audio.paused); document.querySelectorAll('.song').forEach(el => el.classList.toggle('playing', !!current && el.dataset.id === current.id && !audio.paused)); };
audio.ontimeupdate = () => {
  $('#pNow').textContent = $('#npNow').textContent = fmtT(audio.currentTime); $('#pDur').textContent = $('#npDur').textContent = fmtT(audio.duration); $('#pFill').style.width = $('#npFill').style.width = (100 * audio.currentTime / (audio.duration || 1)) + '%';
  npSync();
  // lyrics follow the music: the line at the same point through the song lights up
  const box = document.getElementById('lyr'); if (!box || !current || location.pathname !== '/song/' + current.id) return;
  const ls = [...box.querySelectorAll('.ln')]; if (!ls.length || !audio.duration) return;
  const k = Math.min(ls.length - 1, Math.floor(ls.length * Math.max(0, (audio.currentTime - audio.duration * .06)) / (audio.duration * .88)));
  ls.forEach((l, i) => l.classList.toggle('now', i === k)); const el = ls[k]; if (el && !box._hover) box.scrollTo({ top: el.offsetTop - box.clientHeight / 2, behavior: 'smooth' });
};
document.addEventListener('mouseover', e => { const b = document.getElementById('lyr'); if (b) b._hover = b.contains(e.target); });
$('#pPlay').onclick = () => current && (audio.paused ? audio.play() : audio.pause());
$('#pTrack').onclick = e => { const r = e.currentTarget.getBoundingClientRect(); if (audio.duration) audio.currentTime = audio.duration * (e.clientX - r.left) / r.width; };
// ---------- full-screen Now Playing (like Suno's app): big cover, live lyrics, shuffle and repeat ----------
function npLines() { return current && !current.instrumental ? String(current.lyrics || '').split('\n').map(x => x.trim()).filter(x => x && !/^\[.*\]$/.test(x)) : []; }
function npFill() { if (!current) return; const s = current;
  $('#npCov').innerHTML = cover(s, true); $('#npT').textContent = s.title; $('#npB').textContent = '@' + s.owner + (s.style ? ' · ' + s.style.split(',').slice(0, 3).join(', ') : '');
  $('#npBg').style.backgroundImage = s.cover ? `url('${s.cover}')` : `linear-gradient(135deg,hsl(${s.hue || 280} 70% 35%),hsl(${(s.hue || 280) + 60} 70% 20%))`;
  const L = npLines(); $('#npL').innerHTML = L.length ? L.map(l => `<p>${esc(l)}</p>`).join('') : `<p class="dim">${s.instrumental ? 'Instrumental' : 'No lyrics'}</p>`; $('#npL').scrollTop = 0; paintLike(); npSync(); }
function npSync() { const np = $('#np'); if (np.hidden || !audio.duration) return; const ps = [...$('#npL').querySelectorAll('p')]; if (ps.length < 2) return;
  const k = Math.min(ps.length - 1, Math.floor(ps.length * Math.max(0, audio.currentTime - audio.duration * .06) / (audio.duration * .88)));
  if (ps[k].classList.contains('now')) return; ps.forEach((p, i) => { p.classList.toggle('now', i === k); p.classList.toggle('past', i < k); });
  if (!$('#npL')._hold) $('#npL').scrollTo({ top: ps[k].offsetTop - $('#npL').clientHeight * .35, behavior: 'smooth' }); }
function openNp() { if (!current) return; $('#np').hidden = false; document.body.classList.add('noscroll'); npFill(); paintModes(); history.pushState({ np: 1 }, '', location.href); }
function closeNp() { $('#np').hidden = true; document.body.classList.remove('noscroll'); }
function paintModes() { $('#npShuf').classList.toggle('on', shuffle); $('#npRep').classList.toggle('on', repeat !== 'off'); $('#npRep').textContent = repeat === 'one' ? '🔂' : '🔁'; }
$('#npX').onclick = () => history.state && history.state.np ? history.back() : closeNp();
addEventListener('popstate', () => { if (!$('#np').hidden) closeNp(); });
$('#npGo').onclick = () => { const id = current && current.id; closeNp(); if (id) go('/song/' + id); };
$('#npPlay').onclick = () => $('#pPlay').click(); $('#npPrev').onclick = () => $('#pPrev').click(); $('#npNext').onclick = () => $('#pNext').click(); $('#npLike').onclick = () => $('#pLike').click();
$('#npShuf').onclick = () => { shuffle = !shuffle; localStorage.setItem('ss_shuf', shuffle ? '1' : '0'); paintModes(); toast(shuffle ? 'Shuffle on' : 'Shuffle off'); };
$('#npRep').onclick = () => { repeat = { off: 'all', all: 'one', one: 'off' }[repeat]; localStorage.setItem('ss_rep', repeat); paintModes(); toast({ off: 'Repeat off', all: 'Repeat all', one: 'Repeat this song' }[repeat]); };
$('#npTrack').onclick = e => { const r = e.currentTarget.getBoundingClientRect(); if (audio.duration) audio.currentTime = audio.duration * (e.clientX - r.left) / r.width; };
$('#npL').addEventListener('pointerdown', () => { $('#npL')._hold = true; clearTimeout($('#npL')._t); }); $('#npL').addEventListener('pointerup', () => { $('#npL')._t = setTimeout(() => { $('#npL')._hold = false; }, 3000); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#np').hidden) $('#npX').click(); });
(function viz() {
  const c = $('#pViz'), g = c.getContext('2d');
  const draw = () => {
    requestAnimationFrame(draw); if ($('#player').hidden) return;
    const w = c.width = c.clientWidth * devicePixelRatio, h = c.height = c.clientHeight * devicePixelRatio; g.clearRect(0, 0, w, h);
    const n = 64, bw = w / n, pos = audio.currentTime / (audio.duration || 1);
    if (analyser && !audio.paused) analyser.getByteFrequencyData(freq);
    for (let i = 0; i < n; i++) {
      const v = analyser && freq ? freq[Math.floor(i / n * freq.length * .8)] / 255 : .2, bh = Math.max(2, v * h * .9);
      g.fillStyle = i / n < pos ? '#ff8a3d' : '#6ef2c455'; g.fillRect(i * bw + 1, (h - bh) / 2, bw - 2, bh);
    }
  }; draw();
})();

loadMe().then(route);
fetch('/api/health').then(r => r.json()).then(h => { if (h.paused) document.body.insertAdjacentHTML('afterbegin', '<div style="position:fixed;top:0;left:0;right:0;z-index:60;background:#f59e57;color:#1b1020;text-align:center;padding:8px 16px;font-weight:600;font-size:14px">Our music studio is paused for maintenance for a short while. Listening and your library still work.</div>'); }).catch(() => {});
