// Songsmith — make full songs (vocals + music) from an idea or your own lyrics. A Suno-style app.
// Zero dependencies: Node 18+ (built-in fetch). Data in DATA_DIR (db.json + audio files).
//
// Music engines (the first one configured is used):
//   MINIMAX_API_KEY  -> MiniMax Music (music-3.0 by default, set MINIMAX_MUSIC_MODEL to change)
//   FAL_KEY          -> fal.ai (fal-ai/ace-step by default, open-source ACE-Step; FAL_MUSIC_MODEL to change)
//   ACESTEP_URL      -> your own ACE-Step 1.5 API server (free open model on a GPU box / RunPod pod)
// Lyrics: MiniMax chat model when MINIMAX_API_KEY is set, otherwise a built-in song-writer.
// DAILY_SONGS (default 10) limits songs per user per day to keep costs under control.
const http = require('http'), crypto = require('crypto'), fs = require('fs'), path = require('path'), zlib = require('zlib');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const AUDIO_DIR = path.join(DATA_DIR, 'audio');
const PUB = path.join(__dirname, 'public');
fs.mkdirSync(AUDIO_DIR, { recursive: true });
const MM_KEY = process.env.MINIMAX_API_KEY || '';
const MM_BASE = (process.env.MINIMAX_BASE_URL || 'https://api.minimax.io/v1').replace(/\/$/, '');
const MM_CHAT = process.env.MINIMAX_MODEL || 'MiniMax-M3';
const MM_MUSIC = process.env.MINIMAX_MUSIC_MODEL || 'music-3.0';
const FAL_KEY = process.env.FAL_KEY || '';
const FAL_MODEL = process.env.FAL_MUSIC_MODEL || 'fal-ai/ace-step';
const ACE_URL = (process.env.ACESTEP_URL || '').replace(/\/$/, '');
const DAILY = +(process.env.DAILY_SONGS || 10);
// DEMO_MUSIC=1 (tests only) makes a short tone instead of calling a real engine
const ENGINE = MM_KEY ? 'minimax' : FAL_KEY ? 'fal' : ACE_URL ? 'acestep' : process.env.DEMO_MUSIC ? 'demo' : null;

// ---------- storage ----------
const DB_FILE = path.join(DATA_DIR, 'db.json');
let db = { users: {}, sessions: {}, songs: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch (_) {}
let saveT = null;
const save = () => { clearTimeout(saveT); saveT = setTimeout(() => { fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db)); fs.renameSync(DB_FILE + '.tmp', DB_FILE); }, 150); };
const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const checkPw = (pw, h) => { const [salt, x] = String(h).split(':'); const y = crypto.scryptSync(pw, salt, 32).toString('hex'); return x && crypto.timingSafeEqual(Buffer.from(x, 'hex'), Buffer.from(y, 'hex')); };
const id = (n = 9) => crypto.randomBytes(n).toString('base64url');
const today = () => new Date().toISOString().slice(0, 10);
const clean = (s, n) => String(s || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, n);

// ---------- song writing ----------
const stripThink = s => String(s || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
async function chat(system, user) {
  const r = await fetch(MM_BASE + '/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + MM_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MM_CHAT, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.9 }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.choices) throw new Error((j.base_resp && j.base_resp.status_msg) || (j.error && j.error.message) || 'lyrics service error ' + r.status);
  return stripThink(j.choices[0].message.content);
}
const STYLES = ['upbeat pop, bright synths, catchy hook, female vocals', 'acoustic folk, warm guitar, heartfelt male vocals', 'lo-fi hip hop, mellow keys, chill drums', 'epic cinematic rock, big drums, soaring vocals', 'r&b soul, smooth groove, silky vocals', 'country, twangy guitar, storytelling vocals', 'edm dance, four on the floor, euphoric drop', 'indie rock, jangly guitars, dreamy vocals'];
// Built-in writer used when no AI key is set: turns the idea into a simple verse/chorus song.
function fallbackLyrics(idea) {
  const STOP = new Set('a an the my our your his her their about song songs funny sad happy love for with and that this who what when from into over under like just very really some make makes made want wants is are was were be been its it about'.split(' '));
  const w = idea.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(x => x.length > 2 && !STOP.has(x)).slice(0, 6);
  const a = w[0] || 'tonight', b = w[1] || 'heart', c = w[2] || 'light';
  return {
    title: (w.slice(0, 3).join(' ') || 'Untitled').replace(/\b\w/g, m => m.toUpperCase()),
    style: STYLES[Math.abs([...idea].reduce((h, ch) => h * 31 + ch.charCodeAt(0) | 0, 7)) % STYLES.length],
    lyrics: `[Verse]\nWoke up thinking 'bout ${a}\nEvery road leads back to ${b}\nCity lights and open sky\nI can feel it, you and I\n\n[Chorus]\nOh, ${a}, ${a}\nYou're the ${c} that pulls me in\nOh, ${a}, ${a}\nLet the night begin\n\n[Verse]\nEvery word I never said\nEchoes 'round inside my head\nHold the moment, hold it near\nAll I need is right here\n\n[Chorus]\nOh, ${a}, ${a}\nYou're the ${c} that pulls me in\nOh, ${a}, ${a}\nLet the night begin\n\n[Outro]\nLet the night begin`,
  };
}
async function writeSong(idea, wantStyle) {
  if (!MM_KEY) return fallbackLyrics(idea);
  const out = await chat('You are a hit songwriter. Reply ONLY with JSON: {"title": short catchy title, "style": music style tags for an AI music model (genre, mood, instruments, vocal type, tempo; under 200 characters), "lyrics": full song lyrics using section tags on their own lines like [Verse], [Pre-Chorus], [Chorus], [Bridge], [Outro]; 2 verses, a repeated chorus, a bridge; natural, singable, rhyming lines; under 1500 characters}. Write in the language the user writes in.',
    `Song idea: ${idea}${wantStyle ? `\nWanted style: ${wantStyle}` : ''}`);
  const m = out.match(/\{[\s\S]*\}/); const j = m ? JSON.parse(m[0]) : null;
  if (!j || !j.lyrics) throw new Error('could not write lyrics');
  return { title: clean(j.title, 80) || 'Untitled', style: clean(wantStyle || j.style, 300), lyrics: clean(j.lyrics, 3000) };
}

// ---------- music engines ----------
async function grab(url, file) { const r = await fetch(url); if (!r.ok) throw new Error('audio download ' + r.status); fs.writeFileSync(file, Buffer.from(await r.arrayBuffer())); }
async function makeMusic(song, file) {
  if (ENGINE === 'minimax') {
    const models = [MM_MUSIC, ...['music-2.6', 'music-2.5', 'music-2.0'].filter(m => m !== MM_MUSIC)];
    let lastErr;
    for (const model of models) {
      const body = { model, prompt: song.style || 'pop', audio_setting: { sample_rate: 44100, bitrate: 256000, format: 'mp3' }, output_format: 'url' };
      if (song.instrumental) body.is_instrumental = true; else body.lyrics = song.lyrics;
      const r = await fetch(MM_BASE + '/music_generation', { method: 'POST', headers: { Authorization: 'Bearer ' + MM_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      const code = j.base_resp ? j.base_resp.status_code : (r.ok ? 0 : r.status);
      if (code === 0 && j.data && j.data.audio) {
        const a = j.data.audio;
        if (/^https?:/.test(a)) await grab(a, file); else fs.writeFileSync(file, Buffer.from(a, 'hex'));
        return { duration: j.extra_info && j.extra_info.music_duration ? Math.round(j.extra_info.music_duration / 1000) : null, engine: 'MiniMax ' + model };
      }
      lastErr = new Error((j.base_resp && j.base_resp.status_msg) || 'music service error ' + r.status);
      if (!/model|support|invalid params|not exist|permission/i.test(lastErr.message)) break; // only retry when the model itself is the problem
    }
    throw lastErr;
  }
  if (ENGINE === 'fal') {
    const input = /ace-step/.test(FAL_MODEL) ? { tags: song.style, lyrics: song.instrumental ? '[inst]' : song.lyrics, duration: 120 } : { prompt: song.style, lyrics_prompt: song.instrumental ? '[instrumental]' : song.lyrics };
    const r = await fetch('https://fal.run/' + FAL_MODEL, { method: 'POST', headers: { Authorization: 'Key ' + FAL_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    const j = await r.json().catch(() => ({}));
    const url = j.audio && (j.audio.url || j.audio);
    if (!r.ok || !url) throw new Error((j.detail && JSON.stringify(j.detail).slice(0, 160)) || 'music service error ' + r.status);
    await grab(url, file); return { duration: null, engine: 'fal ' + FAL_MODEL };
  }
  if (ENGINE === 'acestep') {
    // ACE-Step 1.5 api_server: submit a task, then poll for the result
    const r = await fetch(ACE_URL + '/release_task', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: song.style, lyrics: song.instrumental ? '[inst]' : song.lyrics, audio_duration: 120, audio_format: 'mp3' }) });
    const j = await r.json(); const tid = (j.data && j.data.task_id) || j.task_id; if (!tid) throw new Error('ACE-Step: no task id');
    for (let i = 0; i < 120; i++) {
      await new Promise(res => setTimeout(res, 3000));
      const q = await (await fetch(ACE_URL + '/query_result', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ task_id_list: [tid] }) })).json();
      const t = (q.data || [])[0] || {}; const res = typeof t.result === 'string' ? JSON.parse(t.result || '[]') : t.result;
      if (t.status === 2 || t.status === 'failed') throw new Error('ACE-Step generation failed');
      const f = Array.isArray(res) && res[0] && (res[0].file || res[0].url);
      if (f) { await grab(/^https?:/.test(f) ? f : ACE_URL + f, file); return { duration: null, engine: 'ACE-Step 1.5' }; }
    }
    throw new Error('ACE-Step timed out');
  }
  if (ENGINE === 'demo') {
    await new Promise(r => setTimeout(r, 1500));
    const sr = 22050, n = sr * 6, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / sr * 2 * Math.PI * (220 * Math.pow(2, Math.floor(i / sr * 2) % 5 / 12))) * 8000), 44 + i * 2);
    fs.writeFileSync(file, b); return { duration: 6, engine: 'demo tone' };
  }
  throw new Error('No music engine is set up on the server yet.');
}

// one song at a time per engine call; a small queue keeps the server calm
const queue = []; let running = 0;
function enqueue(song) { queue.push(song.id); pump(); }
async function pump() {
  while (running < 2 && queue.length) {
    const sid = queue.shift(), s = db.songs[sid]; if (!s) continue;
    running++;
    (async () => {
      s.status = 'making'; s.startedAt = Date.now(); save();
      try {
        if (s.needsLyrics) { const w = await writeSong(s.idea, s.style); s.title = s.title || w.title; s.style = s.style || w.style; if (!s.instrumental) s.lyrics = w.lyrics; s.needsLyrics = false; save(); }
        const r = await makeMusic(s, path.join(AUDIO_DIR, s.id + '.mp3'));
        s.status = 'ready'; s.duration = r.duration; s.engine = r.engine; s.readyAt = Date.now();
      } catch (e) { s.status = 'failed'; s.error = String(e.message || e).slice(0, 300); console.error('song', s.id, s.error); }
      save(); running--; pump();
    })();
  }
}
// songs that were mid-way when the server restarted get another try
Object.values(db.songs).forEach(s => { if (s.status === 'making' || s.status === 'queued') { s.status = 'queued'; queue.push(s.id); } });
setTimeout(pump, 1000);

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const userOf = req => { const t = (req.headers.authorization || '').replace(/^Bearer /, ''); const u = db.sessions[t]; return u && db.users[u] ? db.users[u] : null; };
const pub = (s, me) => ({ id: s.id, title: s.title || 'Writing your song…', style: s.style, lyrics: s.lyrics, instrumental: !!s.instrumental, status: s.status, error: s.status === 'failed' ? s.error : undefined,
  owner: s.owner, duration: s.duration, created: s.created, plays: s.plays || 0, likes: (s.likes || []).length, liked: !!(me && (s.likes || []).includes(me.name)), mine: !!(me && me.name === s.owner), public: s.public !== false, hue: s.hue, engine: s.engine });
const usedToday = u => (u.day === today() ? u.made : 0);
const rate = new Map(); // login attempts per IP
async function body(req) { let n = 0; const chunks = []; for await (const c of req) { n += c.length; if (n > 64e3) throw new Error('too big'); chunks.push(c); } try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { return {}; } }

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname;
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  try {
    if (p.startsWith('/api/')) {
      const me = userOf(req), b = req.method === 'POST' || req.method === 'PATCH' ? await body(req) : {};
      if (p === '/api/health') return send(res, 200, { ok: true, engine: ENGINE, lyricsAI: !!MM_KEY, daily: DAILY });
      if (p === '/api/register' || p === '/api/login') {
        const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress, r0 = rate.get(ip) || []; const recent = r0.filter(t => Date.now() - t < 6e5);
        if (recent.length > 20) return send(res, 429, { error: 'Too many tries. Wait a few minutes.' }); recent.push(Date.now()); rate.set(ip, recent);
        const name = clean(b.name, 24).toLowerCase(), pw = String(b.password || '');
        if (!/^[a-z0-9_]{3,24}$/.test(name)) return send(res, 400, { error: 'Username: 3–24 letters, numbers or _' });
        if (pw.length < 6) return send(res, 400, { error: 'Password: at least 6 characters' });
        if (p === '/api/register') { if (db.users[name]) return send(res, 409, { error: 'That username is taken.' }); db.users[name] = { name, pw: hash(pw), created: Date.now(), made: 0, day: today() }; }
        else if (!db.users[name] || !checkPw(pw, db.users[name].pw)) return send(res, 401, { error: 'Wrong username or password.' });
        const tok = id(24); db.sessions[tok] = name; save();
        return send(res, 200, { token: tok, name });
      }
      if (p === '/api/explore') {
        const sort = url.searchParams.get('sort') === 'top' ? 'top' : 'new';
        let list = Object.values(db.songs).filter(s => s.status === 'ready' && s.public !== false);
        list.sort(sort === 'top' ? (a, b) => ((b.likes || []).length * 3 + (b.plays || 0)) - ((a.likes || []).length * 3 + (a.plays || 0)) : (a, b) => b.created - a.created);
        return send(res, 200, { songs: list.slice(0, 60).map(s => pub(s, me)) });
      }
      const sm = p.match(/^\/api\/songs\/([\w-]+)(?:\/(like|play))?$/);
      if (sm && req.method === 'GET') { const s = db.songs[sm[1]]; if (!s || (s.public === false && (!me || me.name !== s.owner))) return send(res, 404, { error: 'Song not found' }); return send(res, 200, { song: pub(s, me) }); }
      if (sm && sm[2] === 'play' && req.method === 'POST') { const s = db.songs[sm[1]]; if (s) { s.plays = (s.plays || 0) + 1; save(); } return send(res, 200, { ok: true }); }
      if (!me) return send(res, 401, { error: 'Please log in.' });
      if (p === '/api/me') return send(res, 200, { name: me.name, left: Math.max(0, DAILY - usedToday(me)), daily: DAILY, engine: ENGINE });
      if (p === '/api/logout') { delete db.sessions[(req.headers.authorization || '').slice(7)]; save(); return send(res, 200, { ok: true }); }
      if (p === '/api/lyrics' && req.method === 'POST') {
        const idea = clean(b.idea, 500); if (!idea) return send(res, 400, { error: 'Tell me what the song is about.' });
        try { return send(res, 200, await writeSong(idea, clean(b.style, 300))); } catch (e) { return send(res, 200, { ...fallbackLyrics(idea), note: 'Used the simple song-writer: ' + e.message }); }
      }
      if (p === '/api/songs' && req.method === 'GET') return send(res, 200, { songs: Object.values(db.songs).filter(s => s.owner === me.name).sort((a, b) => b.created - a.created).map(s => pub(s, me)) });
      if (p === '/api/songs' && req.method === 'POST') {
        if (!ENGINE) return send(res, 503, { error: 'Music engine not set up yet. The admin needs to add a MiniMax, fal or ACE-Step key on the server.' });
        if (usedToday(me) >= DAILY) return send(res, 429, { error: `You've made ${DAILY} songs today. Come back tomorrow!` });
        const custom = b.mode === 'custom', instrumental = !!b.instrumental;
        const s = { id: id(8), owner: me.name, created: Date.now(), status: 'queued', public: b.public !== false, hue: Math.floor(Math.random() * 360),
          idea: clean(b.idea, 500), title: clean(b.title, 80), style: clean(b.style, 300), lyrics: clean(b.lyrics, 3000), instrumental, plays: 0, likes: [] };
        if (custom) { if (!s.style) return send(res, 400, { error: 'Add a style (for example: indie pop, dreamy, female vocals).' }); if (!instrumental && s.lyrics.length < 10) return send(res, 400, { error: 'Add some lyrics, or switch on Instrumental.' }); s.title = s.title || 'Untitled'; }
        else { if (!s.idea) return send(res, 400, { error: 'Describe the song you want.' }); s.needsLyrics = true; s.style = ''; }
        if (me.day !== today()) { me.day = today(); me.made = 0; } me.made++;
        db.songs[s.id] = s; save(); enqueue(s);
        return send(res, 200, { song: pub(s, me), left: Math.max(0, DAILY - me.made) });
      }
      if (sm && sm[2] === 'like' && req.method === 'POST') { const s = db.songs[sm[1]]; if (!s) return send(res, 404, { error: 'Song not found' }); s.likes = s.likes || []; const i = s.likes.indexOf(me.name); i < 0 ? s.likes.push(me.name) : s.likes.splice(i, 1); save(); return send(res, 200, { song: pub(s, me) }); }
      if (sm && req.method === 'PATCH') { const s = db.songs[sm[1]]; if (!s || s.owner !== me.name) return send(res, 404, { error: 'Song not found' }); if ('title' in b) s.title = clean(b.title, 80) || s.title; if ('public' in b) s.public = !!b.public; save(); return send(res, 200, { song: pub(s, me) }); }
      if (sm && req.method === 'DELETE') { const s = db.songs[sm[1]]; if (!s || s.owner !== me.name) return send(res, 404, { error: 'Song not found' }); delete db.songs[s.id]; fs.rm(path.join(AUDIO_DIR, s.id + '.mp3'), () => {}); save(); return send(res, 200, { ok: true }); }
      return send(res, 404, { error: 'Not found' });
    }
    // audio with range support so the player can seek
    const am = p.match(/^\/audio\/([\w-]+)\.mp3$/);
    if (am) {
      const s = db.songs[am[1]], f = path.join(AUDIO_DIR, am[1] + '.mp3');
      if (!s || s.status !== 'ready' || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      const size = fs.statSync(f).size, m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      const dl = url.searchParams.has('download') ? { 'Content-Disposition': `attachment; filename="${(s.title || 'song').replace(/[^\w\- ]/g, '')}.mp3"` } : {};
      if (m) { const a = m[1] ? +m[1] : 0, z = m[2] ? +m[2] : size - 1; res.writeHead(206, { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${a}-${z}/${size}`, 'Content-Length': z - a + 1, ...dl }); return fs.createReadStream(f, { start: a, end: z }).pipe(res); }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Content-Length': size, 'Cache-Control': 'public, max-age=86400', ...dl }); return fs.createReadStream(f).pipe(res);
    }
    // static files; every other path (/, /song/:id, /create, /library) is the app
    let f = path.normalize(path.join(PUB, p));
    if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PUB, 'index.html');
    const ext = path.extname(f), buf = fs.readFileSync(f);
    const head = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' };
    if (/\.(js|css|html|svg|json)$/.test(ext) && /gzip/.test(req.headers['accept-encoding'] || '')) { res.writeHead(200, { ...head, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' }); return res.end(zlib.gzipSync(buf)); }
    res.writeHead(200, head); res.end(buf);
  } catch (e) { console.error(e); if (!res.headersSent) send(res, 500, { error: 'Server error' }); }
});
server.listen(PORT, () => console.log(`Songsmith on :${PORT} — music engine: ${ENGINE || 'NONE (set MINIMAX_API_KEY, FAL_KEY or ACESTEP_URL)'}`));
