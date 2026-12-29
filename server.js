// Songsmith — make full songs (vocals + music) from an idea or your own lyrics. A Suno-style app.
// Zero dependencies: Node 18+ (built-in fetch). Data in DATA_DIR (db.json + audio files).
//
// Music engines (the first one configured is used):
//   FAL_KEY          -> fal.ai: MiniMax Music v2 by default ($0.03/song); FAL_MUSIC_MODEL=fal-ai/ace-step for the open ACE-Step model
//                       (also makes AI album covers with FAL_IMAGE_MODEL, default flux/schnell)
//   MINIMAX_API_KEY  -> MiniMax's own Music API (music-3.0; MINIMAX_MUSIC_MODEL to change). Also writes the lyrics.
//   ACESTEP_URL      -> your own ACE-Step 1.5 API server (free open model on a GPU box / RunPod pod)
// Lyrics: MiniMax chat model when MINIMAX_API_KEY is set, otherwise a built-in song-writer.
// DAILY_SONGS (default 10) limits songs per user per day to keep costs under control.
const http = require('http'), crypto = require('crypto'), fs = require('fs'), path = require('path'), zlib = require('zlib');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const AUDIO_DIR = path.join(DATA_DIR, 'audio'), COVER_DIR = path.join(DATA_DIR, 'covers'), UP_DIR = path.join(DATA_DIR, 'uploads'), STEM_DIR = path.join(DATA_DIR, 'stems');
for (const d of [UP_DIR, STEM_DIR]) fs.mkdirSync(d, { recursive: true });
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
// e-mail through Resend (optional): password reset links
const RESEND = process.env.RESEND_API_KEY || '', MAIL_FROM = process.env.MAIL_FROM || 'Songsmith <onboarding@resend.dev>', EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
async function mail(to, subject, html) { if (!RESEND || !to) return false; try { const r = await fetch(process.env.RESEND_API || 'https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + RESEND, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: MAIL_FROM, to: [to], subject, html }), signal: AbortSignal.timeout(10000) }); return r.ok; } catch (e) { return false; } }
const ACE = 'fal-ai/ace-step'; // extend / replace / audio-to-audio
const audioMime = file => { try { const fd = fs.openSync(file, 'r'), b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd); return b.toString() === 'RIFF' ? 'audio/wav' : b.toString() === 'OggS' ? 'audio/ogg' : 'audio/mpeg'; } catch { return 'audio/mpeg'; } };
async function falCall(model, input) {
  const r = await fetch('https://fal.run/' + model, { method: 'POST', headers: { Authorization: 'Key ' + FAL_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error((j.detail && JSON.stringify(j.detail).slice(0, 180)) || model + ' error ' + r.status); return j;
}
const PUB = path.join(__dirname, 'public');
fs.mkdirSync(AUDIO_DIR, { recursive: true }); fs.mkdirSync(COVER_DIR, { recursive: true });
const MM_KEY = process.env.MINIMAX_API_KEY || '';
const MM_BASE = (process.env.MINIMAX_BASE_URL || 'https://api.minimax.io/v1').replace(/\/$/, '');
const MM_CHAT = process.env.MINIMAX_MODEL || 'MiniMax-M3';
const MM_MUSIC = process.env.MINIMAX_MUSIC_MODEL || 'music-3.0';
const FAL_KEY = process.env.FAL_KEY || '';
const FAL_MODEL = process.env.FAL_MUSIC_MODEL || 'fal-ai/minimax-music/v2';
const FAL_IMAGE = process.env.FAL_IMAGE_MODEL || 'fal-ai/flux/schnell'; // album covers (about $0.003 each)
const ACE_URL = (process.env.ACESTEP_URL || '').replace(/\/$/, '');
const DAILY = +(process.env.DAILY_SONGS || 10);
// DEMO_MUSIC=1 (tests only) makes a short tone instead of calling a real engine
const ENGINE = process.env.MUSIC_ENGINE || (FAL_KEY ? 'fal' : MM_KEY ? 'minimax' : ACE_URL ? 'acestep' : process.env.DEMO_MUSIC ? 'demo' : null); // MUSIC_ENGINE=minimax|fal|acestep forces one

// ---------- storage ----------
const DB_FILE = path.join(DATA_DIR, 'db.json');
let db = { users: {}, sessions: {}, songs: {}, comments: [], playlists: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch (_) {}
let saveT = null;
const save = () => { clearTimeout(saveT); saveT = setTimeout(() => { fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db)); fs.renameSync(DB_FILE + '.tmp', DB_FILE); }, 150); };

// write pending changes before a redeploy or restart stops the server
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { clearTimeout(saveT); fs.writeFileSync(DB_FILE, JSON.stringify(db)); } catch (_) {} process.exit(0); });
const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const checkPw = (pw, h) => { const [salt, x] = String(h).split(':'); const y = crypto.scryptSync(pw, salt, 32).toString('hex'); return x && crypto.timingSafeEqual(Buffer.from(x, 'hex'), Buffer.from(y, 'hex')); };
const id = (n = 9) => crypto.randomBytes(n).toString('base64url');
const today = () => new Date().toISOString().slice(0, 10);
const clean = (s, n) => String(s || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, n);

// ---------- song writing ----------
const stripThink = s => String(s || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
// Lyrics model: MiniMax when its key is set, otherwise any LLM through fal (OpenRouter, OpenAI-compatible)
const LLM_MODEL = process.env.LYRICS_MODEL || 'google/gemini-2.5-flash';
async function chat(system, user) {
  if (MM_KEY) {
    const r = await fetch(MM_BASE + '/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + MM_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: MM_CHAT, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.9 }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.choices) throw new Error((j.base_resp && j.base_resp.status_msg) || (j.error && j.error.message) || 'lyrics service error ' + r.status);
    return stripThink(j.choices[0].message.content);
  }
  // fal: OpenRouter LLMs (fal's own format), then the older any-llm endpoint
  let last;
  for (const ep of ['openrouter/router', 'fal-ai/any-llm']) {
    const r = await fetch('https://fal.run/' + ep, { method: 'POST', headers: { Authorization: 'Key ' + FAL_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: LLM_MODEL, system_prompt: system, prompt: user, temperature: 0.9 }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.output) return stripThink(j.output);
    last = new Error(`lyrics service error ${r.status} ${JSON.stringify(j.detail || j.error || '').slice(0, 120)}`);
  }
  throw last;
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
  if (!MM_KEY && !FAL_KEY) return fallbackLyrics(idea);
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
  if (song.job && ENGINE !== 'demo') { // Suno-style edits of existing audio, all through fal ACE-Step
    if (!FAL_KEY) throw new Error('Editing needs the fal key on the server.');
    const J = song.job, tags = (song.style || 'pop').slice(0, 300), lyr = song.instrumental ? '[inst]' : (song.lyrics || '');
    let j;
    if (J.type === 'extend') j = await falCall(ACE + '/audio-outpaint', { audio_url: J.src, extend_before_duration: 0, extend_after_duration: J.seconds, tags, lyrics: J.lyrics || '' });
    else if (J.type === 'replace') j = await falCall(ACE + '/audio-inpaint', { audio_url: J.src, start_time: J.start, end_time: J.end, tags, lyrics: J.lyrics || lyr, variance: 0.6 });
    else if (J.type === 'a2a') j = await falCall(ACE + '/audio-to-audio', { audio_url: J.src, edit_mode: J.mode || 'remix', original_tags: J.originalTags || 'song', original_lyrics: J.originalLyrics || '', tags: J.tags || tags, lyrics: J.mode === 'lyrics' ? (J.lyrics || lyr) : '' });
    else throw new Error('unknown edit');
    const url = j.audio && (j.audio.url || j.audio); if (!url) throw new Error('no audio returned');
    await grab(url, file); return { duration: null, engine: 'fal ACE-Step ' + J.type };
  }
  if (song.model === 'ace15' && FAL_KEY) { // "Studio" model: song length, BPM and key control
    const j = await falCall('fal-ai/ace-step-1.5', { prompt: (song.style || 'pop').slice(0, 500), lyrics: song.instrumental ? '[Instrumental]' : (song.lyrics || '').slice(0, 4000), duration: song.length || 120,
      ...(song.bpm ? { bpm: song.bpm } : {}), ...(song.key ? { key_scale: song.key } : {}), lm_temperature: Math.round((0.55 + (song.weird ?? 50) / 100 * 0.8) * 100) / 100, thinking: true });
    const url = (j.audio && (j.audio.url || j.audio)) || (j.audios && j.audios[0] && j.audios[0].audio && j.audios[0].audio.url); if (!url) throw new Error('no audio returned');
    await grab(url, file); return { duration: j.duration ? Math.round(j.duration) : null, engine: 'fal ACE-Step 1.5' };
  }
  if (ENGINE === 'fal') {
    if ((song.weird ?? 50) >= 70 && !/experimental/.test(song.style || '')) song.style = ((song.style || '') + ', experimental, unexpected twists').replace(/^, /, '');
    const style = (song.style || 'pop').slice(0, 300).padEnd(10, ' ');
    const input = /ace-step/.test(FAL_MODEL) ? { tags: style, lyrics: song.instrumental ? '[inst]' : song.lyrics, duration: song.length || 150 } : { prompt: style, lyrics_prompt: song.instrumental ? '[Intro]\n[Instrumental]\n[Outro]' : song.lyrics.slice(0, 3000) };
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

// AI album cover for a song group (fal flux); returns the file name or null
const groupWork = {}, coverWork = {};
async function makeCover(s) {
  const r = await fetch('https://fal.run/' + FAL_IMAGE, { method: 'POST', headers: { Authorization: 'Key ' + FAL_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: `Album cover art for a ${s.style || 'pop'} song called "${s.title}". Bold, artistic, striking colours, painterly, no text, no letters, no words.`, image_size: 'square', num_images: 1 }) });
  const j = await r.json().catch(() => ({})); const u = j.images && j.images[0] && j.images[0].url; if (!u) throw new Error('no image');
  const name = s.group + '.jpg'; await grab(u, path.join(COVER_DIR, name)); return name;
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
        if (s.needsLyrics) {
          // both versions of one request share the same lyrics, written once
          const w = await (groupWork[s.group] = groupWork[s.group] || writeSong(s.idea, s.style).catch(e => { console.error('lyrics', e.message); return fallbackLyrics(s.idea); }));
          s.title = s.title || w.title; s.style = [s.style || w.style, s.extra].filter(Boolean).join(', ').slice(0, 300); if (!s.instrumental) s.lyrics = w.lyrics; s.needsLyrics = false; save();
        }
        if (FAL_KEY && !s.cover) { s.cover = await (coverWork[s.group] = coverWork[s.group] || makeCover(s).catch(e => { console.error('cover', e.message); return null; })); save(); }
        const r = await makeMusic(s, path.join(AUDIO_DIR, s.id + '.mp3')); AI_DOWN = 0;
        s.status = 'ready'; s.duration = r.duration; s.engine = r.engine; s.readyAt = Date.now();
      } catch (e) { s.status = 'failed'; s.error = String(e.message || e).slice(0, 300); console.error('song', s.id, s.error);
        if (/balance|locked|\b40[23]\b/i.test(s.error)) { AI_DOWN = Date.now(); s.error = 'Our music studio is paused for maintenance for a short while. This song did not use up your songs for today. Please try again later.'; }
        const u = db.users[s.owner]; if (u && u.day === today() && u.made > 0) u.made--; } // a failed song doesn't use up the day's allowance
      save(); running--; pump();
    })();
  }
}
// songs that were mid-way when the server restarted get another try
Object.values(db.songs).forEach(s => { if (s.status === 'making' || s.status === 'queued') { s.status = 'queued'; queue.push(s.id); } });
setTimeout(pump, 1000);

// ---------- http ----------
const MIME = { '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const userOf = req => { const t = (req.headers.authorization || '').replace(/^Bearer /, ''); const u = db.sessions[t]; return u && db.users[u] ? db.users[u] : null; };
db.comments = db.comments || []; db.playlists = db.playlists || {}; db.projects = db.projects || {};
const gens = new Map(), hits2 = new Map(); const limited2 = (k, max) => { const a = (hits2.get(k) || []).filter(t => Date.now() - t < 6e5); if (a.length >= max) return true; a.push(Date.now()); hits2.set(k, a); return false; };
const gensX = gens; // studio AI clip jobs (in memory; the audio file is what lasts)
function notify(to, n) { const u = db.users[to]; if (!u || to === n.from) return; (u.notes = u.notes || []).unshift({ at: Date.now(), read: false, ...n }); u.notes = u.notes.slice(0, 80); }
const plPub = (pl, me) => ({ id: pl.id, name: pl.name, owner: pl.owner, public: pl.public !== false, mine: !!(me && me.name === pl.owner), created: pl.created, count: pl.songs.length,
  cover: (pl.songs.map(i => db.songs[i]).find(x => x && x.cover) || {}).cover ? '/cover/' + pl.songs.map(i => db.songs[i]).find(x => x && x.cover).cover : null, hue: (db.songs[pl.songs[0]] || {}).hue });
const pub = (s, me) => ({ commercial: !!s.paid, id: s.id, title: s.title || 'Writing your song…', style: s.style, lyrics: s.lyrics, instrumental: !!s.instrumental, status: s.status, error: s.status === 'failed' ? s.error : undefined,
  owner: s.owner, ws: me && me.name === s.owner ? s.ws || null : undefined, duration: s.duration, created: s.created, plays: s.plays || 0, likes: (s.likes || []).length, liked: !!(me && (s.likes || []).includes(me.name)), mine: !!(me && me.name === s.owner), public: s.public !== false, hue: s.hue, engine: s.engine, cover: s.cover ? '/cover/' + s.cover : null, comments: db.comments.filter(c => c.song === s.id).length, take: s.take, group: s.group, idea: s.idea, remixOf: s.remixOf, coverOf: s.coverOf, editOf: s.editOf, editType: s.editKind || (s.job && s.job.type), model: s.model === 'ace15' ? 'Studio' : 'Pro', length: s.length, editOfTitle: s.editOf && db.songs[s.editOf] ? db.songs[s.editOf].title : undefined, stems: s.stems ? { status: s.stems.status, files: s.stems.files, error: s.stems.error } : undefined, fromUpload: !!s.fromUpload, coverOfTitle: s.coverOf && db.songs[s.coverOf] ? db.songs[s.coverOf].title : undefined, mashupOf: s.mashupOf ? s.mashupOf.map(x => ({ id: x, title: (db.songs[x] || {}).title || 'a song' })) : undefined, sampleOf: s.sampleOf ? { id: s.sampleOf, title: (db.songs[s.sampleOf] || {}).title || 'a song' } : undefined, challenge: s.challenge });
let AI_DOWN = 0; const aiPaused = () => Date.now() - AI_DOWN < 3 * 3600e3; // music engine out of balance
const usedToday = u => (u.day === today() ? u.made : 0);
// Plans like Suno: Free has a daily limit; Pro and Premier are monthly subscriptions (Stripe) with a bigger monthly allowance and commercial use.
const STRIPE = process.env.STRIPE_SECRET_KEY || '', CURRENCY = (process.env.CURRENCY || 'usd').toLowerCase();
const PLANS = { free: { name: 'Free', price: 0, songs: DAILY, per: 'day' },
  pro: { name: 'Pro', price: +(process.env.PRO_PRICE || 10), songs: +(process.env.PRO_SONGS || 500), per: 'month' },
  premier: { name: 'Premier', price: +(process.env.PREMIER_PRICE || 30), songs: +(process.env.PREMIER_SONGS || 2000), per: 'month' } };
const month = () => new Date().toISOString().slice(0, 7);
const planOf = u => (u.plan && PLANS[u.plan] && (u.planUntil || 0) > Date.now() ? u.plan : 'free');
const usedMonth = u => (u.mon === month() ? u.mMade || 0 : 0);
const left = u => { const p = planOf(u); return Math.max(0, p === 'free' ? DAILY - usedToday(u) : PLANS[p].songs - usedMonth(u)); };
const use = (u, n) => { if (u.day !== today()) { u.day = today(); u.made = 0; } u.made += n; if (u.mon !== month()) { u.mon = month(); u.mMade = 0; } u.mMade = (u.mMade || 0) + n; };
const noneLeft = u => planOf(u) === 'free' ? `You've used your ${DAILY} free songs today. Come back tomorrow, or upgrade for more.` : `You've used this month's ${PLANS[planOf(u)].songs} songs. Upgrade to Premier for more.`;
async function stripe(pathname, form) {
  const r = await fetch((process.env.STRIPE_API || 'https://api.stripe.com/v1/') + pathname, { method: form ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + STRIPE, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: form ? new URLSearchParams(form) : undefined });
  const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || 'Payment service error'); return j;
}
const periodEnd = sub => 1000 * (sub.current_period_end || (sub.items && sub.items.data && sub.items.data[0] && sub.items.data[0].current_period_end) || 0);
async function refreshPlan(u) { // a paid plan that has run out: check Stripe once an hour whether it renewed
  if (!STRIPE || !u.sub || planOf(u) !== 'free' || Date.now() - (u.subChecked || 0) < 36e5) return;
  u.subChecked = Date.now();
  try { const sub = await stripe('subscriptions/' + encodeURIComponent(u.sub)); if (['active', 'trialing'].includes(sub.status)) u.planUntil = periodEnd(sub) + 36e5 * 6; else if (sub.status === 'canceled') u.sub = null; save(); } catch (_) {}
}
const rate = new Map(); // login attempts per IP
async function body(req, lim = 64e3) { let n = 0; const chunks = []; for await (const c of req) { n += c.length; if (n > lim) throw new Error('too big'); chunks.push(c); } try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { return {}; } }

const ASSET_V = Date.now().toString(36);
// ---------- daily song challenge, taste, mashups ----------
const CHALLENGES = ['A song about the first sip of morning coffee', 'Your city at 3 a.m.', 'A love song to your favourite food', 'A breakup song from the point of view of a phone', 'The best day of summer', 'A lullaby for a robot', 'A protest song about Mondays', 'A road trip with your best friends', 'A song your grandmother would dance to', 'Rain on a tin roof',
  'An anthem for people who are always late', 'A sea shanty about working from home', 'A song about a plant that refuses to die', 'The last day of school', 'A villain who just wants a nap', 'Dancing in the kitchen', 'A song in two languages', 'Moving to a new country', 'A thank-you song to your mum', 'A festival night under fireworks',
  'A detective story in three verses', 'Your pet as a superhero', 'The sound of a train at night', 'A wedding song for an unlikely couple', 'Getting lost on purpose', 'A song about a secret only you know', 'Winning after losing many times', 'Monsoon season', 'A country song about a smartphone', 'The moon is tired of being looked at'];
const dayKey = () => new Date().toISOString().slice(0, 10);
const challengeOf = (d = dayKey()) => ({ date: d, prompt: CHALLENGES[Math.floor(Date.parse(d) / 864e5) % CHALLENGES.length] });
const tagsOf = st => String(st || '').toLowerCase().split(/\s*[,;/]\s*/).map(t => t.replace(/\b\d+\s*bpm\b/, '').trim()).filter(t => t && t.length < 30);
function tasteOf(u) { // what you make, like and play most -> your sound
  const w = {}; const add = (st, n) => tagsOf(st).forEach(t => { w[t] = (w[t] || 0) + n; });
  for (const s of Object.values(db.songs)) { if (s.owner === u.name) add(s.style, 1); if ((s.likes || []).includes(u.name)) add(s.style, 3); }
  (u.taste || []).forEach(t => { w[t] = (w[t] || 0) + 10; }); return Object.entries(w).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([t]) => t);
}
function mergeStyles(a, b) { const A = tagsOf(a), B = tagsOf(b), out = []; for (let i = 0; i < Math.max(A.length, B.length) && out.length < 8; i++) for (const t of [A[i], B[i]]) if (t && !out.includes(t)) out.push(t); return (out.join(', ') + ', mashup, seamless blend').slice(0, 300); }
function mixLyrics(a, b) { const parts = t => String(t || '').split(/\n(?=\s*\[)|\n\s*\n/).map(x => x.trim()).filter(Boolean); const A = parts(a), B = parts(b), out = [];
  for (let i = 0; i < Math.max(A.length, B.length) && out.join('\n\n').length < 2600; i++) out.push(i % 2 ? (B[i] || A[i]) : (A[i] || B[i])); return out.filter(Boolean).join('\n\n').slice(0, 3000); }
const influence = (style, styleInf, audioInf) => { const x = [style]; if (!String(style || '').trim()) return ''; if (styleInf >= 75) x.push('strictly in this style'); else if (styleInf <= 25) x.push('loosely inspired, genre-blending');
  if (audioInf >= 75) x.push('stay very close to the original melody and arrangement'); else if (audioInf !== undefined && audioInf <= 25) x.push('free reinterpretation, new arrangement'); return x.filter(Boolean).join(', ').slice(0, 300); };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname;
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  try {
    if (p.startsWith('/api/')) {
      const me = userOf(req), b = (req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT') && p !== '/api/upload' ? await body(req, p.startsWith('/api/projects/') ? 450e3 : 64e3) : {};
      const base = PUBLIC_URL || `${(req.headers['x-forwarded-proto'] || 'http').split(',')[0]}://${req.headers['x-forwarded-host'] || req.headers.host}`;
      if (p === '/api/plans') return send(res, 200, { plans: Object.entries(PLANS).map(([id, p]) => ({ id, ...p })), currency: CURRENCY, payments: !!STRIPE });
      if (p === '/api/health') return send(res, 200, { paused: aiPaused(), ok: true, engine: ENGINE, model: ENGINE === 'fal' ? FAL_MODEL : ENGINE === 'minimax' ? MM_MUSIC : null, lyricsAI: !!(MM_KEY || FAL_KEY), covers: !!FAL_KEY, daily: DAILY });
      if (p === '/api/challenge') { const c = challengeOf(), entries = Object.values(db.songs).filter(s => s.challenge === c.date && s.status === 'ready' && s.public !== false).sort((a, b) => ((b.likes || []).length * 3 + (b.plays || 0)) - ((a.likes || []).length * 3 + (a.plays || 0)));
        const y = challengeOf(new Date(Date.now() - 864e5).toISOString().slice(0, 10)), win = Object.values(db.songs).filter(s => s.challenge === y.date && s.status === 'ready' && s.public !== false).sort((a, b) => (b.likes || []).length - (a.likes || []).length)[0];
        return send(res, 200, { ...c, entries: entries.slice(0, 12).map(s => pub(s, me)), count: entries.length, yesterday: { prompt: y.prompt, winner: win ? pub(win, me) : null } }); }
      if (p === '/api/forgot' && req.method === 'POST') { // e-mail a one-hour reset link; same answer whether or not the account exists
        const ip0 = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress), f0 = (rate.get('f:' + ip0) || []).filter(t => Date.now() - t < 36e5); if (f0.length >= 5) return send(res, 429, { error: 'Too many tries. Wait a while and try again.' }); f0.push(Date.now()); rate.set('f:' + ip0, f0);
        if (!RESEND) return send(res, 400, { error: 'Password reset by e-mail is not switched on yet. Contact support.' });
        const w = clean(b.who, 120).toLowerCase(), u = db.users[w] || Object.values(db.users).find(x => x.email && x.email === w);
        if (u && u.email) { const t = id(24); db.resets = db.resets || {}; for (const [k, v] of Object.entries(db.resets)) if (Date.now() - v.at > 36e5 || v.user === u.name) delete db.resets[k]; db.resets[t] = { user: u.name, at: Date.now() }; save();
          const link = (PUBLIC_URL || `${(req.headers['x-forwarded-proto'] || 'http').split(',')[0]}://${req.headers.host}`) + '/reset?t=' + t;
          mail(u.email, 'Reset your Songsmith password', `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1b1020"><h2 style="margin:0 0 12px">Reset your password</h2><p>Someone (hopefully you) asked to reset the password for the Songsmith account <b>${u.name}</b>. The link works for 1 hour.</p><p style="margin:24px 0"><a href="${link}" style="background:#f59e57;color:#1b1020;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:700">Choose a new password</a></p><p style="color:#667;font-size:13px">If you did not ask for this, ignore this e-mail.</p></div>`); }
        return send(res, 200, { ok: true });
      }
      if (p === '/api/reset' && req.method === 'POST') {
        const r = (db.resets || {})[String(b.t || '')]; if (!r || Date.now() - r.at > 36e5 || !db.users[r.user]) return send(res, 400, { error: 'This link has expired. Ask for a new one.' });
        const pw = String(b.password || ''); if (pw.length < 6) return send(res, 400, { error: 'Password: at least 6 characters' });
        const u = db.users[r.user]; u.pw = hash(pw); delete db.resets[String(b.t)]; for (const [k, v] of Object.entries(db.sessions)) if (v === u.name) delete db.sessions[k];
        const tok = id(24); db.sessions[tok] = u.name; save(); return send(res, 200, { token: tok, name: u.name });
      }
      if (p === '/api/register' || p === '/api/login') {
        const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress, r0 = rate.get(ip) || []; const recent = r0.filter(t => Date.now() - t < 6e5);
        if (recent.length > 20) return send(res, 429, { error: 'Too many tries. Wait a few minutes.' }); recent.push(Date.now()); rate.set(ip, recent);
        let name = clean(b.name, 120).toLowerCase(); const pw = String(b.password || ''), email = clean(b.email, 120).toLowerCase();
        if (p === '/api/login' && name.includes('@')) { const u = Object.values(db.users).find(x => x.email === name); name = u ? u.name : ''; } // log in with username or e-mail
        if (p === '/api/register' && !/^[a-z0-9_]{3,24}$/.test(name)) return send(res, 400, { error: 'Username: 3–24 letters, numbers or _' });
        if (pw.length < 6) return send(res, 400, { error: 'Password: at least 6 characters' });
        if (p === '/api/register') { if (db.users[name]) return send(res, 409, { error: 'That username is taken.' }); if (!EMAIL_RE.test(email)) return send(res, 400, { error: 'Add your e-mail, so you can reset your password if you forget it.' });
          if (Object.values(db.users).some(x => x.email === email)) return send(res, 409, { error: 'That e-mail already has an account. Log in instead.' });
          db.users[name] = { name, email, pw: hash(pw), created: Date.now(), made: 0, day: today() }; }
        else if (!db.users[name] || !checkPw(pw, db.users[name].pw)) return send(res, 401, { error: 'Wrong username or password. Forgot it? Use "Forgot password".' });
        const tok = id(24); db.sessions[tok] = name; save();
        return send(res, 200, { token: tok, name });
      }
      if (p === '/api/charts') { // trending: songs from the last 7 days, ranked by likes and plays, newer songs get a small boost
        const wk = Date.now() - 7 * 864e5, list = Object.values(db.songs).filter(x => x.status === 'ready' && x.public !== false && x.created > wk);
        const score = x => ((x.likes || []).length * 3 + (x.plays || 0)) / Math.pow((Date.now() - x.created) / 3.6e6 + 2, 0.35);
        return send(res, 200, { songs: list.sort((a, b) => score(b) - score(a)).slice(0, 50).map(x => pub(x, me)) });
      }
      if (p === '/api/hooks') { // short-video style feed of song highlights: fresh, liked and a little random
        const seen = new Set(String(url.searchParams.get('skip') || '').split(',').filter(Boolean));
        const list = Object.values(db.songs).filter(x => x.status === 'ready' && x.public !== false && (x.duration || 0) >= 20 && !seen.has(x.id));
        const sc = x => ((x.likes || []).length * 3 + (x.plays || 0) + 4) * (0.6 + Math.random()) / Math.pow((Date.now() - x.created) / 864e5 + 1, 0.3);
        return send(res, 200, { songs: list.map(x => [sc(x), x]).sort((a, b) => b[0] - a[0]).slice(0, 12).map(([, x]) => ({ ...pub(x, me), lyrics: x.lyrics })) });
      }
      const sim = p.match(/^\/api\/songs\/([\w-]+)\/similar$/);
      if (sim) { // song radio: public songs that share style words with this one
        const o = db.songs[sim[1]]; if (!o) return send(res, 404, { error: 'Song not found' }); const words = new Set(String(o.style || '').toLowerCase().split(/[^a-z0-9&-]+/).filter(w => w.length > 2));
        const skip = new Set(String(url.searchParams.get('skip') || '').split(',')); skip.add(o.id);
        const list = Object.values(db.songs).filter(x => x.status === 'ready' && x.public !== false && !skip.has(x.id)).map(x => ({ x, n: String(x.style || '').toLowerCase().split(/[^a-z0-9&-]+/).filter(w => words.has(w)).length + Math.random() * .5 + (x.likes || []).length * .05 }));
        return send(res, 200, { songs: list.sort((a, b) => b.n - a.n).slice(0, 10).map(y => pub(y.x, me)) });
      }
      if (p === '/api/explore') {
        const sort = ['top', 'foryou'].includes(url.searchParams.get('sort')) ? url.searchParams.get('sort') : 'new';
        const q = clean(url.searchParams.get('q'), 60).toLowerCase();
        let list = Object.values(db.songs).filter(s => s.status === 'ready' && s.public !== false && (!q || `${s.title} ${s.style} ${s.owner}`.toLowerCase().includes(q)));
        if (sort === 'foryou' && me) { const T = new Set(tasteOf(me)), score = s => tagsOf(s.style).filter(t => T.has(t)).length * 5 + (s.likes || []).length + Math.max(0, 7 - (Date.now() - s.created) / 864e5); list = list.filter(s => s.owner !== me.name).sort((a, b) => score(b) - score(a)); return send(res, 200, { songs: list.slice(0, 60).map(s => pub(s, me)), taste: [...T] }); }
        list.sort(sort === 'top' ? (a, b) => ((b.likes || []).length * 3 + (b.plays || 0)) - ((a.likes || []).length * 3 + (a.plays || 0)) : (a, b) => b.created - a.created);
        const seen = new Set(); list = list.filter(s => { const k = s.owner + '|' + String(s.title || '').replace(/\s*\((remaster|edit|extended|with vocals|with instrumental)\)\s*$/i, '').toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }); // one card per song, not one per version or edit
        return send(res, 200, { songs: list.slice(0, 60).map(s => pub(s, me)) });
      }
      const sm = p.match(/^\/api\/songs\/([\w-]+)(?:\/(like|play))?$/);
      if (sm && req.method === 'GET') { const s = db.songs[sm[1]]; if (!s || (s.public === false && (!me || me.name !== s.owner))) return send(res, 404, { error: 'Song not found' }); return send(res, 200, { song: pub(s, me) }); }
      if (sm && sm[2] === 'play' && req.method === 'POST') { const s = db.songs[sm[1]]; if (s) { s.plays = (s.plays || 0) + 1; save(); } return send(res, 200, { ok: true }); }
      const cm2 = p.match(/^\/api\/songs\/([\w-]+)\/comments$/);
      if (cm2 && req.method === 'GET') { const s = db.songs[cm2[1]]; if (!s || (s.public === false && (!me || me.name !== s.owner))) return send(res, 404, { error: 'Song not found' });
        return send(res, 200, { comments: db.comments.filter(c => c.song === s.id).slice(-200).map(c => ({ ...c, mine: !!(me && (me.name === c.by || me.name === s.owner)) })) }); }
      const pm = p.match(/^\/api\/playlists\/([\w-]+)$/);
      if (pm && req.method === 'GET') { const pl = db.playlists[pm[1]]; if (!pl || (pl.public === false && (!me || me.name !== pl.owner))) return send(res, 404, { error: 'Playlist not found' });
        return send(res, 200, { playlist: plPub(pl, me), songs: pl.songs.map(i => db.songs[i]).filter(x => x && x.status === 'ready' && (x.public !== false || (me && x.owner === me.name))).map(x => pub(x, me)) }); }
      const um = p.match(/^\/api\/users\/([a-z0-9_]{3,24})$/);
      if (um) { if (!db.users[um[1]]) return send(res, 404, { error: 'No such user' }); const list = Object.values(db.songs).filter(s => s.owner === um[1] && s.status === 'ready' && s.public !== false).sort((a, b) => b.created - a.created);
        const U = db.users[um[1]]; return send(res, 200, { name: um[1], since: U.created, followers: Object.values(db.users).filter(x => (x.follows || []).includes(um[1])).length, following: (U.follows || []).length, iFollow: !!(me && (me.follows || []).includes(um[1])), playlists: Object.values(db.playlists).filter(pl => pl.owner === um[1] && pl.public !== false && pl.songs.length).map(pl => plPub(pl, me)), plays: list.reduce((n, s) => n + (s.plays || 0), 0), likes: list.reduce((n, s) => n + (s.likes || []).length, 0), songs: list.map(s => pub(s, me)) }); }
      if (!me) return send(res, 401, { error: 'Please log in.' });
      if (p === '/api/liked') return send(res, 200, { songs: Object.values(db.songs).filter(s => (s.likes || []).includes(me.name) && s.status === 'ready').sort((a, b) => b.created - a.created).map(s => pub(s, me)) });
      if (p === '/api/me/email' && req.method === 'PUT') { const e = clean(b.email, 120).toLowerCase(); if (!EMAIL_RE.test(e)) return send(res, 400, { error: 'Enter a valid e-mail.' });
        if (Object.values(db.users).some(x => x.email === e && x.name !== me.name)) return send(res, 409, { error: 'That e-mail is used by another account.' }); me.email = e; save(); return send(res, 200, { email: e }); }
      if (p === '/api/me') { await refreshPlan(me); return send(res, 200, { name: me.name, email: me.email || '', left: left(me), daily: DAILY, plan: planOf(me), planUntil: planOf(me) === 'free' ? null : me.planUntil, allowance: PLANS[planOf(me)].songs, per: PLANS[planOf(me)].per, canManage: !!(STRIPE && me.customer), engine: ENGINE, unread: (me.notes || []).filter(n => !n.read).length, studio: !!FAL_KEY }); }
      if (p === '/api/billing/checkout' && req.method === 'POST') { // start a Pro or Premier subscription with Stripe Checkout
        const plan = b.plan === 'premier' ? 'premier' : b.plan === 'pro' ? 'pro' : null; if (!plan) return send(res, 400, { error: 'Pick a plan.' });
        if (!STRIPE) return send(res, 400, { error: 'Paid plans are not switched on yet.' });
        if (aiPaused()) return send(res, 503, { error: 'Our music studio is paused for maintenance for a short while, so upgrades are paused too. Please come back later. You have not been charged.' });
        if (planOf(me) === plan) return send(res, 400, { error: `You are already on ${PLANS[plan].name}.` });
        if (me.sub && planOf(me) !== 'free') return send(res, 400, { error: 'Change or cancel your current plan from Manage billing first.' });
        const base = PUBLIC_URL || `${(req.headers['x-forwarded-proto'] || 'http').split(',')[0]}://${req.headers['x-forwarded-host'] || req.headers.host}`;
        try { const j = await stripe('checkout/sessions', { mode: 'subscription', success_url: base + '/plans?paid={CHECKOUT_SESSION_ID}', cancel_url: base + '/plans', client_reference_id: me.name, 'metadata[user]': me.name, 'metadata[plan]': plan,
            ...(me.customer ? { customer: me.customer } : {}), 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': CURRENCY, 'line_items[0][price_data][unit_amount]': String(Math.round(PLANS[plan].price * 100)),
            'line_items[0][price_data][recurring][interval]': 'month', 'line_items[0][price_data][product_data][name]': `Songsmith ${PLANS[plan].name}` });
          return send(res, 200, { url: j.url }); } catch (e) { return send(res, 502, { error: e.message }); }
      }
      if (p === '/api/billing/confirm' && req.method === 'POST') { // back from Stripe: check the payment with Stripe itself before switching the plan on
        if (!STRIPE) return send(res, 400, { error: 'Paid plans are off.' }); const sid = clean(b.session, 200); if (!/^cs_[\w]+$/.test(sid)) return send(res, 400, { error: 'Bad payment id.' });
        try { const j = await stripe('checkout/sessions/' + encodeURIComponent(sid) + '?expand[]=subscription');
          if (j.status !== 'complete' || (j.metadata || {}).user !== me.name || !j.subscription) return send(res, 400, { error: 'Payment not completed.' });
          const sub = typeof j.subscription === 'string' ? await stripe('subscriptions/' + j.subscription) : j.subscription;
          me.plan = j.metadata.plan === 'premier' ? 'premier' : 'pro'; me.sub = sub.id; me.customer = j.customer; me.planUntil = periodEnd(sub) + 36e5 * 6; me.subChecked = Date.now();
          if (me.mon !== month()) { me.mon = month(); me.mMade = 0; } save(); return send(res, 200, { plan: me.plan, left: left(me) });
        } catch (e) { return send(res, 502, { error: e.message }); }
      }
      if (p === '/api/billing/portal' && req.method === 'POST') { // Stripe's own page to change card, switch plan or cancel
        if (!STRIPE || !me.customer) return send(res, 400, { error: 'No paid plan to manage.' });
        const base = PUBLIC_URL || `${(req.headers['x-forwarded-proto'] || 'http').split(',')[0]}://${req.headers['x-forwarded-host'] || req.headers.host}`;
        const open = () => stripe('billing_portal/sessions', { customer: me.customer, return_url: base + '/plans', ...(db.portalConfig ? { configuration: db.portalConfig } : {}) });
        try { let j; try { j = await open(); } catch (e) { if (db.portalConfig || !/configuration/i.test(e.message)) throw e;
            // first use: set up Stripe's billing page ourselves (change card, see invoices, cancel at period end)
            const c = await stripe('billing_portal/configurations', { 'business_profile[headline]': 'Manage your Songsmith plan', 'features[payment_method_update][enabled]': 'true', 'features[invoice_history][enabled]': 'true',
              'features[subscription_cancel][enabled]': 'true', 'features[subscription_cancel][mode]': 'at_period_end', 'features[customer_update][enabled]': 'true', 'features[customer_update][allowed_updates][0]': 'email' });
            db.portalConfig = c.id; save(); j = await open(); }
          return send(res, 200, { url: j.url }); } catch (e) { return send(res, 502, { error: e.message }); }
      }
      if (p === '/api/logout') { delete db.sessions[(req.headers.authorization || '').slice(7)]; save(); return send(res, 200, { ok: true }); }
      if (p === '/api/lyrics' && req.method === 'POST') {
        const idea = clean(b.idea, 500); if (!idea) return send(res, 400, { error: 'Tell me what the song is about.' });
        try { return send(res, 200, await writeSong(idea, clean(b.style, 300))); } catch (e) { return send(res, 200, { ...fallbackLyrics(idea), note: 'Used the simple song-writer: ' + e.message }); }
      }
      if (p === '/api/lyrics/assist' && req.method === 'POST') { // Suno-style lyric helper: rewrite lines, rhymes, add a section
        const act = String(b.action || ''), lyr = clean(b.lyrics, 3000), sel = clean(b.selection, 600), style = clean(b.style, 200);
        if (limited2(me.name, 40)) return send(res, 429, { error: 'Lots of requests: try again in a few minutes.' });
        const asks = { rewrite: [`Rewrite these song lines so they sing better: same meaning, same number of lines, natural rhythm, fresh images. Only output the new lines.`, sel || lyr],
          rhyme: [`Give 12 words or short phrases that rhyme with the last word of this text, for song lyrics. Output them on one line separated by commas, nothing else.`, sel || lyr.split('\n').filter(Boolean).pop() || ''],
          verse: [`Write one more [Verse] for this song that fits its story, style and rhyme scheme. Start with the line [Verse]. Output only the verse.`, lyr],
          chorus: [`Write a catchy [Chorus] for this song (4 lines, easy to sing, with a hook). Start with the line [Chorus]. Output only the chorus.`, lyr],
          bridge: [`Write a short [Bridge] for this song that changes the mood a little before the last chorus. Start with the line [Bridge]. Output only the bridge.`, lyr],
          translate: [`Translate these song lyrics into ${clean(b.lang, 30) || 'Hindi'}, keeping them singable and keeping the [Section] tags. Output only the lyrics.`, lyr] };
        if (!asks[act] || !asks[act][1].trim()) return send(res, 400, { error: act in asks ? 'Write or select some lyrics first.' : 'Unknown action' });
        if (!MM_KEY && !FAL_KEY) return send(res, 503, { error: 'The lyrics helper needs an AI key on the server.' });
        try { const out = await chat('You are a skilled songwriter helping a user with their lyrics.' + (style ? ' Style: ' + style + '.' : ''), asks[act][0] + '\n\n---\n' + asks[act][1]); return send(res, 200, { text: String(out).trim().slice(0, 2000) }); }
        catch (e) { return send(res, 502, { error: 'The lyrics helper is busy. Try again.' }); }
      }
      if (p === '/api/songs' && req.method === 'GET') return send(res, 200, { songs: Object.values(db.songs).filter(s => s.owner === me.name).sort((a, b) => b.created - a.created).map(s => pub(s, me)) });
      if (p === '/api/songs' && req.method === 'POST') {
        if (!ENGINE) return send(res, 503, { error: 'Music engine not set up yet. The admin needs to add a MiniMax, fal or ACE-Step key on the server.' });
        // remix: a new take of an existing song (same lyrics and style)
        if (b.remixOf) { const o = db.songs[b.remixOf]; if (!o || (o.public === false && o.owner !== me.name)) return send(res, 404, { error: 'Song not found' }); const newStyle = clean(b.coverStyle, 250); Object.assign(b, { mode: 'custom', title: o.title, style: newStyle || o.style, lyrics: o.lyrics, instrumental: o.instrumental }); }
        const versions = b.versions === 1 ? 1 : 2; // like Suno, each create gives two takes to pick from
        if (left(me) < versions) return send(res, 429, { error: left(me) < 1 ? noneLeft(me) : 'Only 1 song left: switch to 1 version.' });
        const custom = b.mode === 'custom', instrumental = !!b.instrumental;
        // advanced options become part of the style prompt
        const extras = [], ex = clean(b.exclude, 100);
        if (b.vocal === 'female' || b.vocal === 'male') extras.push(b.vocal + ' vocals');
        if (ex) extras.push('no ' + ex.split(/\s*,\s*/).filter(Boolean).join(', no '));
        const extra = extras.join(', '), userStyle = clean(b.style, 300);
        const style = influence(b.mode === 'custom' ? [userStyle, extra].filter(Boolean).join(', ') : userStyle, +b.styleInf || 50);
        const base = { paid: planOf(me) !== 'free' || undefined, owner: me.name, created: Date.now(), status: 'queued', public: b.public !== false, group: id(6), hue: Math.floor(Math.random() * 360),
          idea: clean(b.idea, 500), title: clean(b.title, 80), style: style.slice(0, 300), extra: b.mode === 'custom' ? '' : extra, lyrics: clean(b.lyrics, 3000), instrumental, plays: 0, model: b.model === 'studio' && FAL_KEY ? 'ace15' : undefined, length: b.model === 'studio' ? Math.max(30, Math.min(240, Math.round(+b.length || 120))) : undefined, bpm: b.model === 'studio' && +b.bpm >= 40 && +b.bpm <= 220 ? Math.round(+b.bpm) : undefined, key: b.model === 'studio' ? clean(b.key, 12) || undefined : undefined, weird: Math.max(0, Math.min(100, Math.round(+b.weird || 50))), remixOf: b.remixOf || undefined, coverOf: b.remixOf && clean(b.coverStyle, 250) ? b.remixOf : undefined };
        if (custom) { if (!base.style) return send(res, 400, { error: 'Add a style (for example: indie pop, dreamy, female vocals).' }); if (!instrumental && base.lyrics.length < 10) return send(res, 400, { error: 'Add some lyrics, or switch on Instrumental.' }); base.title = base.title || 'Untitled'; }
        else { if (!base.idea) return send(res, 400, { error: 'Describe the song you want.' }); base.needsLyrics = true; }
        if (b.challenge && b.challenge === dayKey()) base.challenge = dayKey();
        use(me, versions);
        const made = [];
        for (let v = 0; v < versions; v++) { const s = { ...base, id: id(8), take: versions > 1 ? v + 1 : undefined, likes: [], hue: (base.hue + v * 47) % 360 }; db.songs[s.id] = s; made.push(s); }
        save(); made.forEach(enqueue);
        return send(res, 200, { songs: made.map(s => pub(s, me)), left: left(me) });
      }
      if (sm && sm[2] === 'like' && req.method === 'POST') { const s = db.songs[sm[1]]; if (!s) return send(res, 404, { error: 'Song not found' }); s.likes = s.likes || []; const i = s.likes.indexOf(me.name); i < 0 ? s.likes.push(me.name) : s.likes.splice(i, 1); if (i < 0) notify(s.owner, { type: 'like', from: me.name, song: s.id }); save(); return send(res, 200, { song: pub(s, me) }); }
      if (sm && req.method === 'PATCH') { const s = db.songs[sm[1]]; if (!s || s.owner !== me.name) return send(res, 404, { error: 'Song not found' }); if ('title' in b) s.title = clean(b.title, 80) || s.title; if ('public' in b) s.public = !!b.public; save(); return send(res, 200, { song: pub(s, me) }); }
      if (p === '/api/upload' && req.method === 'POST') { // your own audio or a hum (mp3/wav, up to 12 MB)
        const ct = req.headers['content-type'] || '', ext = /wav/.test(ct) ? 'wav' : /mpeg|mp3/.test(ct) ? 'mp3' : null; if (!ext) return send(res, 400, { error: 'Upload an MP3 or WAV file.' });
        const chunks = []; let n = 0; for await (const c of req) { n += c.length; if (n > 40e6) return send(res, 413, { error: 'File is too big (max 40 MB).' }); chunks.push(c); }
        const buf = Buffer.concat(chunks); if (buf.length < 2000) return send(res, 400, { error: 'That recording is too short.' });
        const uid = id(10) + '-' + me.name; fs.writeFileSync(path.join(UP_DIR, uid + '.' + ext), buf); (me.uploads = me.uploads || []).push(uid + '.' + ext); save();
        return send(res, 200, { upload: uid + '.' + ext, url: '/upload/' + uid + '.' + ext });
      }
      const em = p.match(/^\/api\/songs\/([\w-]+)\/(extend|replace|stems|remaster|addvocals|addinstrumental)$/);
      if (em && req.method === 'POST') {
        const o = db.songs[em[1]]; if (!o || o.status !== 'ready' || (o.public === false && o.owner !== me.name)) return send(res, 404, { error: 'Song not found' });
        if (!FAL_KEY) return send(res, 503, { error: 'Editing needs the fal key on the server.' });
        if (left(me) < 1) return send(res, 429, { error: noneLeft(me) });
        const src = base + '/audio/' + o.id + '.mp3';
        if (em[2] === 'stems') {
          if (o.stems && o.stems.status === 'ready') return send(res, 200, { song: pub(o, me) });
          if (o.stems && o.stems.status === 'making') return send(res, 200, { song: pub(o, me) });
          use(me, 1);
          o.stems = { status: 'making', by: me.name, at: Date.now() }; save();
          (async () => { try {
            const j = await falCall('fal-ai/demucs', { audio_url: src, model: 'htdemucs', stems: ['vocals', 'drums', 'bass', 'other'], output_format: 'mp3' });
            const files = {}; for (const k of ['vocals', 'drums', 'bass', 'other']) { const u = j[k] && (j[k].url || j[k]); if (u) { await grab(u, path.join(STEM_DIR, o.id + '-' + k + '.mp3')); files[k] = '/stems/' + o.id + '-' + k + '.mp3'; } }
            if (!Object.keys(files).length) throw new Error('no stems returned');
            o.stems = { status: 'ready', files, at: Date.now() };
          } catch (e) { o.stems = { status: 'failed', error: String(e.message).slice(0, 200) }; const u = db.users[me.name]; if (u && u.made > 0) u.made--; console.error('stems', e.message); } save(); })();
          return send(res, 200, { song: pub(o, me) });
        }
        const style = clean(b.style, 250) || o.style, J = { src };
        if (em[2] === 'remaster') Object.assign(J, { type: 'a2a', mode: 'remix', originalTags: o.style || 'song', originalLyrics: o.lyrics || '', tags: (style + ', remastered, polished mix, high fidelity, wide stereo').slice(0, 300) });
        else if (em[2] === 'addvocals') { const ly = clean(b.lyrics, 3000) || o.lyrics; if (!ly || ly.length < 10) return send(res, 400, { error: 'Write the lyrics to sing.' }); Object.assign(J, { type: 'a2a', mode: 'lyrics', originalTags: o.style || 'instrumental', originalLyrics: '', tags: (style + ', ' + (b.vocal === 'male' ? 'male' : b.vocal === 'female' ? 'female' : 'lead') + ' vocals').slice(0, 300), lyrics: ly }); }
        else if (em[2] === 'addinstrumental') Object.assign(J, { type: 'a2a', mode: 'remix', originalTags: 'vocals only, a cappella', originalLyrics: o.lyrics || '', tags: (style + ', full band, rich instrumental backing').slice(0, 300) });
        else if (em[2] === 'extend') { J.type = 'extend'; J.seconds = Math.max(10, Math.min(90, Math.round(+b.seconds || 30))); J.lyrics = clean(b.lyrics, 1500); }
        else { J.type = 'replace'; J.start = Math.max(0, +b.start || 0); J.end = Math.min(240, +b.end || 0); J.lyrics = clean(b.lyrics, 1500); if (!(J.end - J.start >= 3)) return send(res, 400, { error: 'Pick a part at least 3 seconds long.' }); }
        use(me, 1);
        const ns = { paid: planOf(me) !== 'free' || undefined, id: id(8), owner: me.name, created: Date.now(), status: 'queued', public: o.public !== false && o.owner === me.name ? o.public !== false : true, group: id(6), hue: o.hue,
          title: (o.title + ({ extend: ' (extended)', remaster: ' (remaster)', addvocals: ' (with vocals)', addinstrumental: ' (with instrumental)' }[em[2]] || ' (edit)')).slice(0, 80), style, lyrics: J.type === 'extend' && J.lyrics ? (o.lyrics || '') + '\n\n' + J.lyrics : em[2] === 'addvocals' ? J.lyrics : o.lyrics, instrumental: em[2] === 'addvocals' ? false : o.instrumental, editKind: em[2], plays: 0, likes: [], cover: o.cover, editOf: o.id, job: J };
        db.songs[ns.id] = ns; save(); enqueue(ns);
        return send(res, 200, { songs: [pub(ns, me)], left: left(me) });
      }
      if (p === '/api/songs/from-file' && req.method === 'POST') { // the in-browser editor (crop, fade, speed) saves its result as a new song: no AI, no credits
        const up = String(b.upload || ''), o = db.songs[b.editOf]; if (!/^[\w-]+\.(mp3|wav)$/.test(up) || !up.split('.')[0].endsWith('-' + me.name) || !fs.existsSync(path.join(UP_DIR, up))) return send(res, 400, { error: 'Upload the edited audio first.' });
        if (!o || (o.public === false && o.owner !== me.name)) return send(res, 404, { error: 'Song not found' });
        const ns = { paid: planOf(me) !== 'free' || undefined, id: id(8), owner: me.name, created: Date.now(), status: 'ready', public: o.owner === me.name ? o.public !== false : true, group: id(6), hue: o.hue, title: (clean(b.title, 80) || o.title + ' (edit)'), style: o.style, lyrics: o.lyrics, instrumental: o.instrumental, plays: 0, likes: [], cover: o.cover, editOf: o.id, editKind: 'crop', engine: 'editor', duration: Math.round(+b.duration) || null };
        fs.copyFileSync(path.join(UP_DIR, up), path.join(AUDIO_DIR, ns.id + '.mp3')); db.songs[ns.id] = ns; save(); return send(res, 200, { songs: [pub(ns, me)] });
      }
      // ---------- Studio (multitrack editor): projects and AI clips ----------
      // Workspaces: folders for your songs, like Suno's workspaces
      if (p === '/api/workspaces' && req.method === 'GET') return send(res, 200, { workspaces: (me.workspaces || []).map(w => ({ ...w, count: Object.values(db.songs).filter(x => x.owner === me.name && x.ws === w.id).length })) });
      if (p === '/api/workspaces' && req.method === 'POST') { const name = clean(b.name, 40); if (!name) return send(res, 400, { error: 'Name the workspace.' }); me.workspaces = me.workspaces || [];
        if (me.workspaces.length >= 30) return send(res, 400, { error: 'You have 30 workspaces already.' }); const w = { id: id(6), name }; me.workspaces.push(w); save(); return send(res, 200, { workspace: w }); }
      const wsm = p.match(/^\/api\/workspaces\/([\w-]+)$/);
      if (wsm && req.method === 'DELETE') { me.workspaces = (me.workspaces || []).filter(w => w.id !== wsm[1]); Object.values(db.songs).forEach(x => { if (x.owner === me.name && x.ws === wsm[1]) delete x.ws; }); save(); return send(res, 200, { ok: true }); }
      if (wsm && req.method === 'PATCH') { const w = (me.workspaces || []).find(x => x.id === wsm[1]); if (!w) return send(res, 404, { error: 'Not found' }); w.name = clean(b.name, 40) || w.name; save(); return send(res, 200, { workspace: w }); }
      const mvm = p.match(/^\/api\/songs\/([\w-]+)\/move$/);
      if (mvm && req.method === 'POST') { const x = db.songs[mvm[1]]; if (!x || x.owner !== me.name) return send(res, 404, { error: 'Song not found' });
        const ids = Array.isArray(b.ids) ? b.ids : [x.id]; const to = b.ws && (me.workspaces || []).some(w => w.id === b.ws) ? b.ws : null;
        for (const i of ids.slice(0, 100)) { const y = db.songs[i]; if (y && y.owner === me.name) { if (to) y.ws = to; else delete y.ws; } } save(); return send(res, 200, { ok: true, ws: to }); }
      if (p === '/api/projects' && req.method === 'GET') return send(res, 200, { projects: Object.values(db.projects).filter(x => x.owner === me.name).sort((a, b) => b.updated - a.updated).map(x => ({ id: x.id, name: x.name, updated: x.updated, tracks: (x.data.tracks || []).length, bpm: x.data.bpm })) });
      if (p === '/api/projects' && req.method === 'POST') {
        if (Object.values(db.projects).filter(x => x.owner === me.name).length >= 50) return send(res, 400, { error: 'You have 50 projects. Delete one first.' });
        const pr = { id: id(8), owner: me.name, name: clean(b.name, 60) || 'Untitled project', created: Date.now(), updated: Date.now(), data: { bpm: 120, sig: 4, tracks: [] } };
        db.projects[pr.id] = pr; save(); return send(res, 200, { project: pr });
      }
      const prm = p.match(/^\/api\/projects\/([\w-]+)$/);
      if (prm) {
        const pr = db.projects[prm[1]]; if (!pr || pr.owner !== me.name) return send(res, 404, { error: 'Project not found' });
        if (req.method === 'GET') return send(res, 200, { project: pr });
        if (req.method === 'DELETE') { delete db.projects[pr.id]; save(); return send(res, 200, { ok: true }); }
        if (req.method === 'PATCH') {
          const d = b.data || {}; if (JSON.stringify(d).length > 400e3) return send(res, 413, { error: 'Project is too big to save.' });
          const tracks = Array.isArray(d.tracks) ? d.tracks.slice(0, 16) : [];
          pr.data = { bpm: Math.max(40, Math.min(240, +d.bpm || 120)), sig: [3, 4, 6].includes(+d.sig) ? +d.sig : 4, loop: d.loop, tracks };
          if (b.name) pr.name = clean(b.name, 60); pr.updated = Date.now(); save(); return send(res, 200, { ok: true, updated: pr.updated });
        }
      }
      if (p === '/api/studio/gen' && req.method === 'POST') { // AI makes a clip for a track: a loop, a beat, a bass line, a vocal line
        if (!FAL_KEY) return send(res, 503, { error: 'AI clips need the fal key on the server.' });
        const d0 = today(); if (me.genDay !== d0) { me.genDay = d0; me.gens = 0; } if (me.gens >= 20) return send(res, 429, { error: 'You have made 20 AI clips today. Come back tomorrow!' });
        const prompt = clean(b.prompt, 300); if (!prompt) return send(res, 400, { error: 'Describe the clip.' });
        const dur = Math.max(10, Math.min(120, Math.round(+b.duration || 20))), g = { id: id(8), owner: me.name, status: 'working', prompt, created: Date.now() };
        me.gens++; save(); gens.set(g.id, g);
        (async () => {
          try {
            const j = await falCall('fal-ai/ace-step-1.5', { prompt: prompt.slice(0, 500), lyrics: clean(b.lyrics, 2000) || '[Instrumental]', duration: dur, ...(+b.bpm >= 40 && +b.bpm <= 220 ? { bpm: Math.round(+b.bpm) } : {}), ...(b.key ? { key_scale: clean(b.key, 12) } : {}), thinking: false });
            const url = (j.audio && (j.audio.url || j.audio)) || (j.audios && j.audios[0] && j.audios[0].audio && j.audios[0].audio.url); if (!url) throw new Error('no audio returned');
            const ext = /\.wav(\?|$)/i.test(url) ? 'wav' : 'mp3', fname = 'gen' + g.id + '-' + me.name + '.' + ext;
            await grab(url, path.join(UP_DIR, fname)); (me.uploads = me.uploads || []).push(fname); save();
            Object.assign(g, { status: 'ready', url: '/upload/' + fname });
          } catch (e) { Object.assign(g, { status: 'error', error: String(e.message || e).slice(0, 200) }); }
        })();
        return send(res, 200, { gen: g });
      }
      const gm = p.match(/^\/api\/studio\/gen\/([\w-]+)$/);
      if (gm) { const g = gens.get(gm[1]); if (!g || g.owner !== me.name) return send(res, 404, { error: 'Not found' }); return send(res, 200, { gen: g }); }
      if (p === '/api/songs/from-mix' && req.method === 'POST') { // Studio "Export": the mixdown becomes a song in your library
        const up = String(b.upload || ''); if (!/^[\w-]+\.(mp3|wav)$/.test(up) || !up.split('.')[0].endsWith('-' + me.name) || !fs.existsSync(path.join(UP_DIR, up))) return send(res, 400, { error: 'Upload the mixdown first.' });
        const pr = b.project && db.projects[b.project] && db.projects[b.project].owner === me.name ? db.projects[b.project] : null;
        const ns = { paid: planOf(me) !== 'free' || undefined, id: id(8), owner: me.name, created: Date.now(), status: 'ready', public: b.public !== false, group: id(6), hue: Math.floor(Math.random() * 360), title: clean(b.title, 80) || (pr ? pr.name : 'Studio mix'), style: clean(b.style, 200) || 'studio mix', lyrics: '', instrumental: true, plays: 0, likes: [], editKind: 'studio', engine: 'studio', duration: Math.round(+b.duration) || null, project: pr ? pr.id : undefined };
        fs.copyFileSync(path.join(UP_DIR, up), path.join(AUDIO_DIR, ns.id + '.mp3')); db.songs[ns.id] = ns; save(); return send(res, 200, { songs: [pub(ns, me)] });
      }
      if (p === '/api/notifications' && req.method === 'GET') { const n = (me.notes || []).slice(0, 60).map(x => ({ ...x, title: x.song && db.songs[x.song] ? db.songs[x.song].title : '' })); (me.notes || []).forEach(x => x.read = true); save(); return send(res, 200, { notes: n }); }
      if (p === '/api/taste' && req.method === 'GET') return send(res, 200, { taste: tasteOf(me), pinned: me.taste || [] });
      if (p === '/api/taste' && req.method === 'POST') { me.taste = (Array.isArray(b.tags) ? b.tags : []).map(t => clean(t, 30).toLowerCase()).filter(Boolean).slice(0, 12); save(); return send(res, 200, { taste: tasteOf(me), pinned: me.taste }); }
      if (p === '/api/songs/mashup' && req.method === 'POST') { // Suno-style Mashup: two songs become one
        if (!FAL_KEY && ENGINE !== 'demo') return send(res, 503, { error: 'Mashups need the fal key on the server.' });
        const A = db.songs[b.a], B = db.songs[b.b], ok = s => s && s.status === 'ready' && (s.public !== false || s.owner === me.name);
        if (!ok(A) || !ok(B) || A.id === B.id) return send(res, 400, { error: 'Pick two different songs.' }); if (left(me) < 1) return send(res, 429, { error: noneLeft(me) });
        const style = influence(clean(b.style, 250) || mergeStyles(A.style, B.style), 50, +b.audioInf || 50), lyrics = A.instrumental && B.instrumental ? '' : mixLyrics(A.instrumental ? '' : A.lyrics, B.instrumental ? '' : B.lyrics);
        use(me, 1);
        const ns = { paid: planOf(me) !== 'free' || undefined, id: id(8), owner: me.name, created: Date.now(), status: 'queued', public: b.public !== false, group: id(6), hue: Math.round(((A.hue || 0) + (B.hue || 0)) / 2), title: `${A.title} × ${B.title}`.slice(0, 80), style, lyrics, instrumental: !lyrics, plays: 0, likes: [], mashupOf: [A.id, B.id],
          job: { type: 'a2a', src: base + '/audio/' + A.id + '.mp3', mode: lyrics ? 'lyrics' : 'remix', originalTags: A.style || 'song', originalLyrics: A.lyrics || '', tags: style, lyrics } };
        db.songs[ns.id] = ns; save(); enqueue(ns); notify(A.owner, { type: 'mashup', from: me.name, song: A.id }); if (B.owner !== A.owner) notify(B.owner, { type: 'mashup', from: me.name, song: B.id });
        return send(res, 200, { songs: [pub(ns, me)], left: left(me) });
      }
      if (p === '/api/songs/from-audio' && req.method === 'POST') { // Suno-style "upload audio": remix your own audio or hum into a song
        if (!FAL_KEY && ENGINE !== 'demo') return send(res, 503, { error: 'This needs the fal key on the server.' });
        const up = String(b.upload || ''); if (!/^[\w-]+\.(mp3|wav)$/.test(up) || !up.split('.')[0].endsWith('-' + me.name) || !fs.existsSync(path.join(UP_DIR, up))) return send(res, 400, { error: 'Upload your audio first.' });
        const style = influence(clean(b.style, 250), 50, b.audioInf === undefined ? undefined : +b.audioInf); if (!clean(b.style, 250)) return send(res, 400, { error: 'Describe the new style.' });
        const sampleOf = db.songs[b.sampleOf] && (db.songs[b.sampleOf].public !== false || db.songs[b.sampleOf].owner === me.name) ? b.sampleOf : undefined;
        if (left(me) < 1) return send(res, 429, { error: noneLeft(me) });
        const lyrics = clean(b.lyrics, 3000);
        use(me, 1);
        const ns = { paid: planOf(me) !== 'free' || undefined, id: id(8), owner: me.name, created: Date.now(), status: 'queued', public: b.public !== false, group: id(6), hue: Math.floor(Math.random() * 360), title: clean(b.title, 80) || 'My audio remix', style, lyrics, instrumental: !lyrics, plays: 0, likes: [],
          ...(sampleOf ? { sampleOf } : { fromUpload: true }), job: { type: 'a2a', src: base + '/upload/' + up, mode: lyrics ? 'lyrics' : 'remix', originalTags: clean(b.originalStyle, 200) || 'song, vocals', tags: style } };
        db.songs[ns.id] = ns; save(); enqueue(ns);
        return send(res, 200, { songs: [pub(ns, me)], left: left(me) });
      }
      if (p === '/api/personas' && req.method === 'GET') return send(res, 200, { personas: me.personas || [] });
      if (p === '/api/personas' && req.method === 'POST') {
        const sg = db.songs[b.song]; if (!sg || (sg.owner !== me.name && sg.public === false)) return send(res, 404, { error: 'Song not found' });
        const name = clean(b.name, 40); if (!name) return send(res, 400, { error: 'Name your persona.' }); me.personas = me.personas || [];
        if (me.personas.length >= 30) return send(res, 400, { error: 'You have 30 personas already.' });
        const pz = { id: id(6), name, style: (sg.style || '').slice(0, 250), from: sg.id, fromTitle: sg.title, cover: sg.cover ? '/cover/' + sg.cover : null, hue: sg.hue, created: Date.now() };
        me.personas.unshift(pz); save(); return send(res, 200, { persona: pz });
      }
      const pzm = p.match(/^\/api\/personas\/([\w-]+)$/);
      if (pzm && req.method === 'DELETE') { me.personas = (me.personas || []).filter(x => x.id !== pzm[1]); save(); return send(res, 200, { ok: true }); }
      if (p === '/api/style-boost' && req.method === 'POST') {
        const st = clean(b.style, 250), idea = clean(b.idea, 400); if (!st && !idea) return send(res, 400, { error: 'Type a few style words or a song idea first.' });
        const bump = [st, 'polished modern production', 'catchy hook'].filter(Boolean).join(', ');
        if (!MM_KEY && !FAL_KEY) return send(res, 200, { style: bump.slice(0, 250) });
        try {
          const out = await chat('You write style prompts for an AI music model. Reply with ONLY one line of comma-separated tags (genre, sub-genre, mood, key instruments, vocal type, tempo in bpm). Max 180 characters. No quotes.', `Current style: ${st || '(none)'}\nSong idea: ${idea || '(none)'}\nMake it richer and more specific, keep what the user asked for.`);
          const line = clean(String(out).split('\n').find(l => l.trim()) || '', 250).replace(/^["']|["']$/g, '');
          return send(res, 200, { style: line || bump });
        } catch (e) { return send(res, 200, { style: bump.slice(0, 250) }); }
      }
      if (cm2 && req.method === 'POST') { const s = db.songs[cm2[1]]; const text = clean(b.text, 500); if (!s || (s.public === false && s.owner !== me.name)) return send(res, 404, { error: 'Song not found' }); if (!text) return send(res, 400, { error: 'Write a comment.' });
        const recent = db.comments.filter(c => c.by === me.name && Date.now() - c.at < 6e4).length; if (recent >= 6) return send(res, 429, { error: 'Slow down a little.' });
        const c = { id: id(6), song: s.id, by: me.name, text, at: Date.now() }; db.comments.push(c); notify(s.owner, { type: 'comment', from: me.name, song: s.id, text: text.slice(0, 80) }); save(); return send(res, 200, { comment: { ...c, mine: true } }); }
      const dc = p.match(/^\/api\/comments\/([\w-]+)$/);
      if (dc && req.method === 'DELETE') { const i = db.comments.findIndex(c => c.id === dc[1]); const c = db.comments[i]; if (!c || (c.by !== me.name && (db.songs[c.song] || {}).owner !== me.name)) return send(res, 404, { error: 'Comment not found' }); db.comments.splice(i, 1); save(); return send(res, 200, { ok: true }); }
      const fm = p.match(/^\/api\/users\/([a-z0-9_]{3,24})\/follow$/);
      if (fm && req.method === 'POST') { if (!db.users[fm[1]] || fm[1] === me.name) return send(res, 400, { error: "Can't follow that user." }); me.follows = me.follows || []; const i = me.follows.indexOf(fm[1]); i < 0 ? me.follows.push(fm[1]) : me.follows.splice(i, 1); if (i < 0) notify(fm[1], { type: 'follow', from: me.name }); save(); return send(res, 200, { following: i < 0 }); }
      if (p === '/api/feed') { const f = me.follows || []; return send(res, 200, { follows: f.length, songs: Object.values(db.songs).filter(x => f.includes(x.owner) && x.status === 'ready' && x.public !== false).sort((a, b) => b.created - a.created).slice(0, 60).map(x => pub(x, me)) }); }
      if (p === '/api/playlists' && req.method === 'GET') return send(res, 200, { playlists: Object.values(db.playlists).filter(pl => pl.owner === me.name).sort((a, b) => b.created - a.created).map(pl => plPub(pl, me)) });
      if (p === '/api/playlists' && req.method === 'POST') { const name = clean(b.name, 60); if (!name) return send(res, 400, { error: 'Name your playlist.' }); if (Object.values(db.playlists).filter(pl => pl.owner === me.name).length >= 50) return send(res, 400, { error: 'You have 50 playlists already.' });
        const pl = { id: id(7), owner: me.name, name, public: b.public !== false, songs: [], created: Date.now() }; if (b.song && db.songs[b.song]) pl.songs.push(b.song); db.playlists[pl.id] = pl; save(); return send(res, 200, { playlist: plPub(pl, me) }); }
      const pa = p.match(/^\/api\/playlists\/([\w-]+)\/(add|remove)$/);
      if (pa && req.method === 'POST') { const pl = db.playlists[pa[1]]; if (!pl || pl.owner !== me.name) return send(res, 404, { error: 'Playlist not found' }); const sg = db.songs[b.song]; if (!sg) return send(res, 404, { error: 'Song not found' });
        pl.songs = pl.songs.filter(x => x !== sg.id); if (pa[2] === 'add') { if (pl.songs.length >= 500) return send(res, 400, { error: 'Playlist is full.' }); pl.songs.push(sg.id); } save(); return send(res, 200, { playlist: plPub(pl, me) }); }
      if (pm && req.method === 'PATCH') { const pl = db.playlists[pm[1]]; if (!pl || pl.owner !== me.name) return send(res, 404, { error: 'Playlist not found' }); if ('name' in b) pl.name = clean(b.name, 60) || pl.name; if ('public' in b) pl.public = !!b.public; save(); return send(res, 200, { playlist: plPub(pl, me) }); }
      if (pm && req.method === 'DELETE') { const pl = db.playlists[pm[1]]; if (!pl || pl.owner !== me.name) return send(res, 404, { error: 'Playlist not found' }); delete db.playlists[pl.id]; save(); return send(res, 200, { ok: true }); }
      if (sm && req.method === 'DELETE') { const s = db.songs[sm[1]]; if (!s || s.owner !== me.name) return send(res, 404, { error: 'Song not found' }); delete db.songs[s.id]; db.comments = db.comments.filter(c => c.song !== s.id); fs.rm(path.join(AUDIO_DIR, s.id + '.mp3'), () => {}); save(); return send(res, 200, { ok: true }); }
      return send(res, 404, { error: 'Not found' });
    }
    const cm = p.match(/^\/cover\/([\w-]+\.jpg)$/);
    if (cm) { const f = path.join(COVER_DIR, cm[1]); if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=604800' }); return fs.createReadStream(f).pipe(res); }
    // audio with range support so the player can seek
    const um2 = p.match(/^\/(upload|stems)\/([\w-]+)\.(mp3|wav)$/);
    if (um2) { const f = path.join(um2[1] === 'upload' ? UP_DIR : STEM_DIR, um2[2] + '.' + um2[3]); if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': audioMime(f), 'Content-Length': fs.statSync(f).size, 'Cache-Control': 'public, max-age=86400', ...(url.searchParams.has('download') ? { 'Content-Disposition': `attachment; filename="${um2[2]}.${um2[3]}"` } : {}) }); return fs.createReadStream(f).pipe(res); }
    const am = p.match(/^\/audio\/([\w-]+)\.mp3$/);
    if (am) {
      const s = db.songs[am[1]], f = path.join(AUDIO_DIR, am[1] + '.mp3');
      if (!s || s.status !== 'ready' || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      const size = fs.statSync(f).size, m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      const dl = url.searchParams.has('download') ? { 'Content-Disposition': `attachment; filename="${(s.title || 'song').replace(/[^\w\- ]/g, '')}.${audioMime(f) === 'audio/wav' ? 'wav' : 'mp3'}"` } : {};
      if (m) { const a = m[1] ? +m[1] : 0, z = m[2] ? +m[2] : size - 1; const mt = audioMime(f); res.writeHead(206, { 'Content-Type': mt, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${a}-${z}/${size}`, 'Content-Length': z - a + 1, ...dl }); return fs.createReadStream(f, { start: a, end: z }).pipe(res); }
      res.writeHead(200, { 'Content-Type': audioMime(f), 'Accept-Ranges': 'bytes', 'Content-Length': size, 'Cache-Control': 'public, max-age=86400', ...dl }); return fs.createReadStream(f).pipe(res);
    }
    // static files; every other path (/, /song/:id, /create, /library) is the app
    let f = path.normalize(path.join(PUB, p));
    const emb = p.match(/^\/embed\/([\w-]+)$/);
    if (emb) { // a small player other sites can put in an iframe
      const x = db.songs[emb[1]]; const e = v => String(v || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      if (!x || x.status !== 'ready' || x.public === false) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Song not found'); }
      const h = x.hue ?? 280, art = x.cover ? `<img src="/cover/${e(x.cover)}" alt="">` : `<div class="g" style="background:conic-gradient(from ${h}deg,hsl(${h} 70% 40%),hsl(${(h + 40) % 360} 80% 50%),hsl(${(h + 300) % 360} 70% 35%),hsl(${h} 70% 40%))"></div>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'Content-Security-Policy': "frame-ancestors *" });
      return res.end(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(x.title)} · Songsmith</title><style>
*{box-sizing:border-box}body{margin:0;font:14px/1.3 Inter,system-ui,sans-serif;background:#170e1f;color:#f4ecf7;height:100vh;display:flex;align-items:center}
.w{display:flex;gap:12px;align-items:center;padding:10px;width:100%}.a{width:84px;height:84px;border-radius:10px;overflow:hidden;flex:none;position:relative}.a img,.a .g{width:100%;height:100%;object-fit:cover;display:block}
button{width:48px;height:48px;border-radius:50%;border:0;background:#ff8a3d;color:#2a1206;font-size:18px;cursor:pointer;flex:none}.m{flex:1;min-width:0}.t{font-weight:700;font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.s{color:#b4a3c4;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.bar{height:6px;background:#3d2b52;border-radius:3px;margin-top:8px;cursor:pointer}.bar i{display:block;height:100%;width:0;background:#ff8a3d;border-radius:3px}
a{color:#6ef2c4;font-size:12px;text-decoration:none}</style></head><body><div class="w"><div class="a">${art}</div><button id="b" aria-label="Play">▶</button><div class="m"><div class="t">${e(x.title)}</div><div class="s">@${e(x.owner)} · ${e((x.style || '').slice(0, 80))}</div>
<div class="bar" id="r"><i id="f"></i></div><a href="/song/${x.id}" target="_blank" rel="noopener">Listen on Songsmith ↗</a></div></div><audio id="au" src="/audio/${x.id}.mp3" preload="none"></audio>
<script>const a=document.getElementById('au'),b=document.getElementById('b');b.onclick=()=>a.paused?a.play():a.pause();a.onplay=a.onpause=()=>b.textContent=a.paused?'▶':'❚❚';a.ontimeupdate=()=>document.getElementById('f').style.width=(100*a.currentTime/(a.duration||1))+'%';document.getElementById('r').onclick=e=>{const r=e.currentTarget.getBoundingClientRect();if(a.duration)a.currentTime=a.duration*(e.clientX-r.left)/r.width};a.addEventListener('play',()=>fetch('/api/songs/${x.id}/play',{method:'POST'}),{once:true})</script></body></html>`);
    }
    if (p === '/manifest.webmanifest') { res.writeHead(200, { 'Content-Type': 'application/manifest+json' }); return res.end(JSON.stringify({ name: 'Songsmith', short_name: 'Songsmith', start_url: '/', display: 'standalone', background_color: '#170e1f', theme_color: '#170e1f', icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }] })); }
    if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PUB, 'index.html');
    const ext = path.extname(f); let buf = fs.readFileSync(f);
    if (ext === '.html') buf = Buffer.from(buf.toString().replace(/(src|href)="(\/[\w./-]+\.(?:js|css))"/g, `$1="$2?v=${ASSET_V}"`)); // new deploys never load stale scripts
    const ogm = p.match(/^\/song\/([\w-]+)$/), og = ogm && db.songs[ogm[1]];
    if (og && og.status === 'ready' && og.public !== false) { // link previews (WhatsApp, X, iMessage) show the song's cover and title
      const e = x => String(x || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])), base = PUBLIC_URL || `https://${req.headers['x-forwarded-host'] || req.headers.host}`;
      const tags = `<meta property="og:type" content="music.song"><meta property="og:title" content="${e(og.title)} · Songsmith"><meta property="og:description" content="${e((og.style || '') + ' — by @' + og.owner)}"><meta property="og:url" content="${base}/song/${og.id}">${og.cover ? `<meta property="og:image" content="${base}/cover/${og.cover}"><meta name="twitter:card" content="summary_large_image">` : ''}<meta property="og:audio" content="${base}/audio/${og.id}.mp3">`;
      buf = Buffer.from(buf.toString().replace('</head>', tags + '</head>').replace(/<title>[^<]*<\/title>/, `<title>${e(og.title)} · Songsmith</title>`));
    }
    const head = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' };
    if (/\.(js|css|html|svg|json)$/.test(ext) && /gzip/.test(req.headers['accept-encoding'] || '')) { res.writeHead(200, { ...head, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' }); return res.end(zlib.gzipSync(buf)); }
    res.writeHead(200, head); res.end(buf);
  } catch (e) { console.error(e); if (!res.headersSent) send(res, 500, { error: 'Server error' }); }
});
server.listen(PORT, () => console.log(`Songsmith on :${PORT} — music engine: ${ENGINE || 'NONE (set MINIMAX_API_KEY, FAL_KEY or ACESTEP_URL)'}`));
