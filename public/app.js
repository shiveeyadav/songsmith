// Songsmith front end: explore, create, library, song pages and a player with a live audio visualiser.
const $ = s => document.querySelector(s);
let token = localStorage.getItem('ss_token') || '', me = null, current = null, pollT = null;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtT = s => !isFinite(s) ? '0:00' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('on'), 3200); }
async function api(path, opts = {}) {
  const r = await fetch('/api/' + path, { method: opts.method || (opts.body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await r.json().catch(() => ({})); if (r.status === 401 && token) { token = ''; localStorage.removeItem('ss_token'); me = null; }
  if (!r.ok) throw new Error(j.error || 'Something went wrong'); return j;
}

// generative cover: every song gets its own gradient "record sleeve" from its hue
function cover(s, big) {
  const h = s.hue ?? 280, h2 = (h + 40) % 360, h3 = (h + 300) % 360;
  return `<div class="art" style="background:
    radial-gradient(circle at 30% 25%, hsl(${h2} 95% 68% / .95), transparent 45%),
    radial-gradient(circle at 75% 70%, hsl(${h3} 90% 55% / .9), transparent 50%),
    conic-gradient(from ${h}deg at 60% 40%, hsl(${h} 70% 35%), hsl(${h2} 80% 45%), hsl(${h3} 70% 30%), hsl(${h} 70% 35%))"></div>
    <div class="eq"><i></i><i></i><i></i></div>${big ? '' : `<div class="title">${esc(s.title)}</div>`}`;
}
function statusLayer(s) {
  if (s.status === 'ready') return '';
  if (s.status === 'failed') return `<div class="status bad">Couldn't make this one<br><small>${esc(s.error || '')}</small></div>`;
  return `<div class="status"><div><div class="spin"></div>${s.status === 'queued' ? 'Waiting…' : 'Making your song…'}<br><small style="color:var(--dim)">usually 1–3 min</small></div></div>`;
}
function card(s) {
  return `<div class="song${current && current.id === s.id && !$('#audio').paused ? ' playing' : ''}" data-id="${s.id}">
    <div class="cover">${cover(s)}${statusLayer(s)}${s.status === 'ready' ? `<button class="playbtn" data-play="${s.id}" aria-label="Play ${esc(s.title)}">▶</button>` : ''}</div>
    <h3>${esc(s.title)}</h3><div class="meta"><span>@${esc(s.owner)}</span>${s.status === 'ready' ? `<span>▶ ${s.plays}</span><span>♥ ${s.likes}</span>` : ''}</div></div>`;
}
function bindCards(list) {
  const byId = Object.fromEntries(list.map(s => [s.id, s]));
  document.querySelectorAll('.song').forEach(el => el.onclick = e => {
    const pb = e.target.closest('[data-play]'); if (pb) { e.stopPropagation(); play(byId[pb.dataset.play]); return; }
    go('/song/' + el.dataset.id);
  });
}

// ---------- pages ----------
async function explore(sort = 'new') {
  $('#view').innerHTML = `<h1>Every song starts as a sentence.</h1><p class="lead">Describe a feeling, a story or a joke. Songsmith writes the lyrics, picks the sound and sings it back to you.</p>
    <a class="btn go" href="/create" data-nav="/create">Make a song</a>
    <h2>Fresh from the community</h2><div class="seg"><button data-s="new" class="${sort === 'new' ? 'on' : ''}">Newest</button><button data-s="top" class="${sort === 'top' ? 'on' : ''}">Most loved</button></div><div class="grid" id="g"><p class="empty">Loading…</p></div>`;
  document.querySelectorAll('[data-s]').forEach(b => b.onclick = () => explore(b.dataset.s));
  const { songs } = await api('explore?sort=' + sort);
  $('#g').innerHTML = songs.length ? songs.map(card).join('') : '<p class="empty">No songs yet. Be the first!</p>'; bindCards(songs);
}

const STYLE_CHIPS = ['pop', 'rock', 'hip hop', 'r&b', 'lo-fi', 'edm', 'acoustic', 'jazz', 'country', 'k-pop', 'bollywood', 'reggaeton', 'cinematic', 'female vocals', 'male vocals', 'upbeat', 'sad', 'dreamy', 'epic'];
const IDEAS = ['a funny song about my cat who thinks she is a lion', 'a summer love song about meeting at a beach café in Lisbon', 'an epic anthem for a team that never gives up', 'a lo-fi song about studying late at night with chai', 'a birthday song for my best friend Riya'];
function create(mode = 'simple') {
  if (!me) return login('/create');
  $('#view').innerHTML = `<h1>Make a song</h1><p class="lead">${me.left} of ${me.daily} songs left today.</p>
    <div class="create"><div class="card">
      <div class="seg"><button data-m="simple" class="${mode === 'simple' ? 'on' : ''}">Simple</button><button data-m="custom" class="${mode === 'custom' ? 'on' : ''}">Custom</button></div>
      ${mode === 'simple' ? `
        <label for="idea">Song description <small>what it's about, the vibe, who it's for</small></label>
        <textarea id="idea" rows="4" maxlength="500" placeholder="${esc(IDEAS[Math.floor(Math.random() * IDEAS.length)])}"></textarea>
        <div class="chips">${IDEAS.slice(0, 3).map(i => `<button type="button" data-idea="${esc(i)}">${esc(i.slice(0, 34))}…</button>`).join('')}</div>` : `
        <label for="title">Title</label><input id="title" type="text" maxlength="80" placeholder="Untitled">
        <label for="lyrics">Lyrics <small>use [Verse], [Chorus], [Bridge] on their own lines</small></label>
        <textarea id="lyrics" rows="10" maxlength="3000" placeholder="[Verse]\n…\n\n[Chorus]\n…"></textarea>
        <div class="row" style="margin-top:8px"><input id="about" type="text" maxlength="300" placeholder="No lyrics yet? Say what it's about…" style="flex:1"><button class="btn small" id="write" type="button">✍️ Write lyrics</button></div>`}
      <label for="style">Style <small>${mode === 'simple' ? 'optional' : 'genre, mood, instruments, voice'}</small></label>
      <input id="style" type="text" maxlength="300" placeholder="e.g. dreamy indie pop, female vocals, 100 bpm">
      <div class="chips">${STYLE_CHIPS.map(c => `<button type="button" data-chip="${c}">${c}</button>`).join('')}</div>
      <div class="row"><label class="switch"><input type="checkbox" id="inst"> Instrumental</label><label class="switch"><input type="checkbox" id="pub" checked> Show in Explore</label></div>
      <div class="row"><button class="btn go" id="make" ${me.left ? '' : 'disabled'}>🎵 Create song</button><span class="left" id="mk"></span></div>
    </div>
    <div><h2 style="margin-top:0">Tips for great songs</h2><ul class="tips">
      <li>Be specific: names, places and little details make lyrics feel real.</li>
      <li>Name 2–4 style words: a genre, a mood, an instrument and a voice.</li>
      <li>Write in any language: Hindi, Portuguese, English and more.</li>
      <li>In Custom, keep each chorus the same so it becomes the hook.</li></ul></div></div>`;
  document.querySelectorAll('[data-m]').forEach(b => b.onclick = () => create(b.dataset.m));
  document.querySelectorAll('[data-idea]').forEach(b => b.onclick = () => { $('#idea').value = b.dataset.idea; });
  document.querySelectorAll('[data-chip]').forEach(b => b.onclick = () => { const s = $('#style'); s.value = (s.value ? s.value.replace(/,\s*$/, '') + ', ' : '') + b.dataset.chip; });
  if ($('#write')) $('#write').onclick = async () => {
    const idea = $('#about').value.trim() || $('#title').value.trim(); if (!idea) return toast('Say what the song is about first.');
    $('#write').disabled = true; $('#write').textContent = 'Writing…';
    try { const j = await api('lyrics', { body: { idea, style: $('#style').value } }); $('#lyrics').value = j.lyrics; if (!$('#title').value) $('#title').value = j.title; if (!$('#style').value) $('#style').value = j.style; if (j.note) toast(j.note); }
    catch (e) { toast(e.message); } finally { $('#write').disabled = false; $('#write').textContent = '✍️ Write lyrics'; }
  };
  $('#make').onclick = async () => {
    const b = { mode, style: $('#style').value, instrumental: $('#inst').checked, public: $('#pub').checked };
    if (mode === 'simple') b.idea = $('#idea').value || $('#idea').placeholder; else { b.title = $('#title').value; b.lyrics = $('#lyrics').value; }
    $('#make').disabled = true; $('#mk').textContent = 'Sending…';
    try { const j = await api('songs', { body: b }); me.left = j.left; go('/library'); toast('Your song is on its way! It takes 1–3 minutes.'); }
    catch (e) { toast(e.message); $('#make').disabled = false; $('#mk').textContent = ''; }
  };
}

async function library() {
  if (!me) return login('/library');
  $('#view').innerHTML = `<h1>My songs</h1><p class="lead">${me.left} of ${me.daily} songs left today.</p><div class="grid" id="g"><p class="empty">Loading…</p></div>`;
  const draw = async () => {
    const { songs } = await api('songs'); if (location.pathname !== '/library') return;
    $('#g').innerHTML = songs.length ? songs.map(card).join('') : `<p class="empty">No songs yet. <a href="/create" data-nav="/create">Make your first one</a>.</p>`; bindCards(songs);
    clearTimeout(pollT); if (songs.some(s => s.status === 'queued' || s.status === 'making')) pollT = setTimeout(draw, 4000);
  };
  draw();
}

async function songPage(id) {
  $('#view').innerHTML = '<p class="empty">Loading…</p>';
  let s; try { s = (await api('songs/' + id)).song; } catch (e) { $('#view').innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
  const lyr = s.instrumental ? '<p class="tips">Instrumental — no lyrics.</p>' : `<div class="lyrics">${esc(s.lyrics || '').replace(/\[([^\]]+)\]/g, '<span class="tag">[$1]</span>')}</div>`;
  $('#view').innerHTML = `<div class="songpage"><div><div class="cover">${cover(s, true)}${statusLayer(s)}</div></div>
    <div><h1>${esc(s.title)}</h1><div>by <b>@${esc(s.owner)}</b>${s.status === 'ready' ? ` · ▶ ${s.plays} plays` : ''}</div>
      ${s.style ? `<div class="stylechip">${esc(s.style)}</div>` : ''}
      <div class="row" style="margin:6px 0 18px">${s.status === 'ready' ? `<button class="btn go" id="sp">▶ Play</button><button class="btn" id="lk">${s.liked ? '♥' : '♡'} ${s.likes}</button><button class="btn" id="sh">Share</button><a class="btn" href="/audio/${s.id}.mp3?download" download>Download</a>` : ''}
        ${s.mine ? `<button class="btn small" id="pubt">${s.public ? 'Public' : 'Private'}</button><button class="btn small" id="del">Delete</button>` : ''}</div>${lyr}</div></div>`;
  if (s.status === 'ready') {
    $('#sp').onclick = () => play(s);
    $('#lk').onclick = async () => { if (!me) return login(location.pathname); const j = await api(`songs/${s.id}/like`, { body: {} }); $('#lk').textContent = `${j.song.liked ? '♥' : '♡'} ${j.song.likes}`; };
    $('#sh').onclick = async () => { const u = location.origin + '/song/' + s.id; try { if (navigator.share) await navigator.share({ title: s.title, url: u }); else { await navigator.clipboard.writeText(u); toast('Link copied'); } } catch (_) {} };
  } else if (s.status !== 'failed') { clearTimeout(pollT); pollT = setTimeout(() => location.pathname === '/song/' + id && songPage(id), 4000); }
  if (s.mine) {
    $('#pubt').onclick = async () => { const j = await api('songs/' + s.id, { method: 'PATCH', body: { public: !s.public } }); s.public = j.song.public; $('#pubt').textContent = s.public ? 'Public' : 'Private'; };
    $('#del').onclick = async () => { if (!confirm('Delete this song for good?')) return; await api('songs/' + s.id, { method: 'DELETE' }); go('/library'); };
  }
}

function login(next = '/') {
  $('#view').innerHTML = `<div class="auth card"><h1 style="font-size:32px">Join Songsmith</h1><p class="lead">Free: ${(window._daily || 10)} songs a day.</p>
    <label for="u">Username</label><input id="u" type="text" autocomplete="username" maxlength="24">
    <label for="p">Password</label><input id="p" type="password" autocomplete="current-password">
    <div class="row"><button class="btn go" id="reg">Create account</button><button class="btn" id="lin">Log in</button></div><div class="err" id="err"></div></div>`;
  const go2 = async path => { try { const j = await api(path, { body: { name: $('#u').value, password: $('#p').value } }); token = j.token; localStorage.setItem('ss_token', token); await loadMe(); go(next); } catch (e) { $('#err').textContent = e.message; } };
  $('#reg').onclick = () => go2('register'); $('#lin').onclick = () => go2('login');
}
async function loadMe() {
  me = null; if (token) try { me = await api('me'); window._daily = me.daily; } catch (_) {}
  $('#who').innerHTML = me ? `Signed in as <b>@${esc(me.name)}</b><br><button id="out">Log out</button>` : `<a href="/login" data-nav="/login">Log in</a>`;
  if ($('#out')) $('#out').onclick = async () => { try { await api('logout', { body: {} }); } catch (_) {} token = ''; localStorage.removeItem('ss_token'); loadMe(); go('/'); };
}

// ---------- router ----------
function go(p) { history.pushState(null, '', p); route(); }
function route() {
  clearTimeout(pollT); const p = location.pathname;
  document.querySelectorAll('.side nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === p));
  const m = p.match(/^\/song\/([\w-]+)/);
  Promise.resolve().then(() => m ? songPage(m[1]) : p === '/create' ? create() : p === '/library' ? library() : p === '/login' ? login() : explore()).catch(e => toast(e.message));
  window.scrollTo(0, 0);
}
document.addEventListener('click', e => { const a = e.target.closest('a[data-nav]'); if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); go(a.getAttribute('href')); } });
window.onpopstate = route;

// ---------- player with a frequency visualiser ----------
const audio = $('#audio'); let actx, analyser, freq;
function play(s) {
  if (!s) return;
  if (current && current.id === s.id) { audio.paused ? audio.play() : audio.pause(); return; }
  current = s; audio.src = '/audio/' + s.id + '.mp3'; audio.play().catch(() => {});
  $('#player').hidden = false; $('#pTitle').textContent = s.title; $('#pBy').textContent = '@' + s.owner; $('#pCover').innerHTML = cover(s, true);
  fetch(`/api/songs/${s.id}/play`, { method: 'POST' });
  try { if (!actx) { actx = new AudioContext(); const src = actx.createMediaElementSource(audio); analyser = actx.createAnalyser(); analyser.fftSize = 128; freq = new Uint8Array(analyser.frequencyBinCount); src.connect(analyser); analyser.connect(actx.destination); } actx.resume(); } catch (_) {}
}
audio.onplay = audio.onpause = () => { $('#pPlay').textContent = audio.paused ? '▶' : '❚❚'; document.querySelectorAll('.song').forEach(el => el.classList.toggle('playing', !!current && el.dataset.id === current.id && !audio.paused)); };
audio.ontimeupdate = () => { $('#pNow').textContent = fmtT(audio.currentTime); $('#pDur').textContent = fmtT(audio.duration); $('#pFill').style.width = (100 * audio.currentTime / (audio.duration || 1)) + '%'; };
$('#pPlay').onclick = () => current && (audio.paused ? audio.play() : audio.pause());
$('#pTrack').onclick = e => { const r = e.currentTarget.getBoundingClientRect(); if (audio.duration) audio.currentTime = audio.duration * (e.clientX - r.left) / r.width; };
(function viz() {
  const c = $('#pViz'), g = c.getContext('2d');
  const draw = () => {
    requestAnimationFrame(draw); if ($('#player').hidden) return;
    const w = c.width = c.clientWidth * devicePixelRatio, h = c.height = c.clientHeight * devicePixelRatio; g.clearRect(0, 0, w, h);
    const n = 48, bw = w / n, pos = audio.currentTime / (audio.duration || 1);
    if (analyser && !audio.paused) analyser.getByteFrequencyData(freq);
    for (let i = 0; i < n; i++) {
      const v = analyser && freq ? freq[Math.floor(i / n * freq.length * .8)] / 255 : .2, bh = Math.max(2, v * h * .9);
      g.fillStyle = i / n < pos ? '#ff8a3d' : '#6ef2c455'; g.fillRect(i * bw + 1, (h - bh) / 2, bw - 2, bh);
    }
  }; draw();
})();

loadMe().then(route);
