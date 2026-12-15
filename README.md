# Songsmith

Make full songs (vocals + music + lyrics) from a one-line idea, or from your own lyrics. A Suno-style app.

- **Create:** Simple (idea → AI lyrics) or Custom (your lyrics, title, style). Options: vocals (female/male), exclude styles, instrumental, 1 or 2 versions.
- **Two takes per create**, like Suno. **Remix** an existing song for new takes. **Reuse prompt** to edit and try again.
- **Discover:** newest / most loved, search. **Library:** my songs and liked songs. **Profiles** at `/u/<name>`.
- **Song page:** AI album cover (with fal), lyrics that follow the music, like, share, download.
- **Player:** queue (prev/next, auto-next), like, volume, space bar, lock-screen controls, live visualiser.

## Music engines (set one)
| Env | Engine | Cost |
|---|---|---|
| `FAL_KEY` | fal.ai, MiniMax Music v2 by default (`FAL_MUSIC_MODEL=fal-ai/ace-step` for open-source ACE-Step). Also makes AI covers. | about $0.03 per song (ACE-Step about $0.0002 per second) |
| `MINIMAX_API_KEY` | MiniMax's own Music API (`MINIMAX_MUSIC_MODEL`, default music-3.0). Also writes lyrics. | depends on the MiniMax account |
| `ACESTEP_URL` | Your own ACE-Step 1.5 API server (free model on a GPU) | GPU time |

Lyrics come from MiniMax when `MINIMAX_API_KEY` is set, otherwise from an LLM through fal (`LYRICS_MODEL`, default google/gemini-2.5-flash). So `FAL_KEY` alone runs the whole app. `MUSIC_ENGINE=minimax|fal|acestep` forces one engine.
Other settings: `DAILY_SONGS` (default 10 per user per day), `DATA_DIR` (keep it on a persistent volume: it holds the songs).

Run locally: `node server.js` (Node 18+, no packages). `DEMO_MUSIC=1` plays a test tone instead of calling an engine.
