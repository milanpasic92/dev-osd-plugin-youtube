# dev-osd-plugin-youtube

YouTube web plugin for **DevOsd** (MIT) — search, “More from &lt;channel&gt;”, and a
336×200 mini embedded video player with audio and playback controls inside a fixed 480 px
OSD panel. Result and recommendation cards use a compact 2-column grid; autoplay continues
from the list that started playback. Current plugin version: **0.2.1**.

- Plugin id: `youtube`
- Runtime: `web` (plain static HTML/JS/CSS package served in WebView2 by DevOsd at the virtual
  origin `https://plugin.devosd.example/`)
- Plugin API: `^2.0.0` (plugin model v2)
- Auth v1: bring-your-own **YouTube Data API v3 API key** stored as host secret
  `youtube_api_key` (Windows Credential Manager target `DevOsd:plugin:youtube:youtube_api_key`).
  No OAuth in v1.
- Playback: official **YouTube IFrame Player** embed only — no `yt-dlp`, no stream extraction, no
  audio-only scraping, no downloading.
- License: MIT (see [`LICENSE`](LICENSE)).

> Requires a DevOsd build with the plugin model v2 web runtime (plugin API 2.0.0). Not affiliated
> with or endorsed by YouTube/Google.

## Install in DevOsd

1. Open DevOsd → **Plugins** tab.
2. Paste the repository URL: `https://github.com/milanpasic92/dev-osd-plugin-youtube`
3. Preview the plugin. The trust warning for `runtime: "web"` states that this is trusted
   local HTML/JS/WebView2 code with **direct internet access to arbitrary HTTPS hosts** (it loads
   YouTube scripts/media/iframes and calls the YouTube Data API directly, no network allowlist),
   and that it can read/write the declared secret `youtube_api_key` and its own storage.
4. Confirm install. Review the third-party code before installing; DevOsd does not review it.

The package installs as `%APPDATA%\DevOsd\plugins\youtube\` with `devosd-plugin.json` and
`web/` (see layout below). Updates are manual re-installs; the host preserves settings and secrets
for the same plugin id.

After install:

- The OSD section **YouTube** shows the fixed 480 px plugin panel (player + controls +
  status/title + compact search + result/recommendation area + footer). There is no visible queue
  section.
- **Plugins → YouTube → Open settings** opens the separate settings window (`web/settings.html`)
  for the API key and options. It does not navigate the player page away or destroy playback.

## API key setup

Search and “More from &lt;channel&gt;” need a free YouTube Data API v3 key. Playback of an
already-loaded/selected video is done by the IFrame player and does not call the Data API.

In DevOsd: **Plugins → YouTube → Open settings** → paste the key → **Save key** → **Test key**
(`videos.list?part=id&id=M7lc1UVf-VE`, 1 quota unit).

How to create the key:

1. Open [Google Cloud Console](https://console.cloud.google.com/) and sign in.
2. Create or select a Google Cloud project.
3. Enable **YouTube Data API v3**:
   [APIs & Services → Library → YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com)
   → **Enable**.
4. Open [APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials) →
   **Create credentials** → **API key**.
5. Recommended restrictions:
   - **API restrictions:** restrict to **YouTube Data API v3** only.
   - **Application restrictions → HTTP referrers:** add `https://plugin.devosd.example/*`.
     If the console rejects the synthetic `.example` origin or requests fail with
     `403 ipRefererBlocked` (“Requests from referer … are blocked”), set **Application
     restrictions** to **None** and keep the API restriction to YouTube Data API v3 only.
     This is a personal bring-your-own key; IP restrictions do not work here because requests
     come from the end user’s machine.
6. Paste the key in the plugin settings page, save, and test it.

The key is stored by DevOsd in Windows Credential Manager, never in `config.json`, plugin storage,
`localStorage`, the page UI, or logs. The settings page shows only “Configured / Not configured”
and never echoes the full key. **Test key** tests the typed key if present, otherwise the saved
key.

## Usage & controls

### Panel layout (fixed 480 px)

- The manifest keeps `section.height: 480` and the page is a fixed-height flex column, so the OSD
  window/panel does **not** jump when content switches between video and search modes.
- Top to bottom: **336×200 player** (unchanged; RMF minimum player viewport 200×200 — the YouTube
  player controls stay visible and unmodified, the plugin never overlays anything on the player),
  **one compact controls row** (previous ⏮, play/pause ▶/⏸, next ⏭, mute 🔊/🔇, volume slider,
  current time, seek slider, total time), **status/title line**, optional player-error notice,
  **compact search form** (always reachable, typable while a video plays), optional search
  notice, the **content area** (key prompt in search mode, results or “More from” grid), and the
  footer (ToS/Privacy links, Clear cache & history, settings hint).
- Only the result / recommendation grids scroll internally; the panel height stays fixed. The
  seek slider is hidden/disabled for live streams (`LIVE` is shown instead).
- There is **no visible Queue UI** (no queue section, queue count, clear-queue button, queue list
  or queue position). An internal playback history/state is still kept for prev/next and for
  restoring the last state on load.

### Video mode vs search mode

- **Video mode** (a video is selected: playing, buffering, paused, cued, ended, or restored on
  load): search results and browsing notices are hidden. The player, controls, status/title and
  compact search input stay visible.
- **`More from <channel>` placement:** shown in video mode below the active player whenever a
  video is selected (playing, buffering, paused, cued, ended, or restored on load), so it stays
  visible under the video; in search mode it is hidden. Autoplay from More-from uses the same
  up-to-15 suggested uploads shown in that grid.
- **Search mode:** submitting the search form (non-empty or empty submit) **stops playback**
  with `stopVideo()` (not just pause), clears playback state/errors, switches to search mode and
  shows the search results (or the no-key/error notice). **Load more** is visible only in search
  mode.
- Clicking a result card plays that video and returns to video mode (results hidden again).
  Clicking a “More from” card does the same and sets the channel uploads list as the active
  source list. Submitting another search stops playback again and returns to search mode.

### Compact 2-column cards

- Search results and “More from &lt;channel&gt;” items share the same compact **2-column grid**
  within the 336 px content width (cards ~159 px wide; 5 px gap).
- Each card: smaller 96×54 thumbnail on top (16:9 YouTube `medium`/`mqdefault` thumbnail scaled
  down, no oversized images, aspect preserved), title below clamped to 2 lines. The whole card is
  a keyboard-focusable `<button>` with an `aria-label` (“Play &lt;title&gt; — &lt;channel&gt;”)
  and the channel name in the tooltip.
- Result/recommendation lists scroll internally; the grids are keyboard-focusable
  (`tabindex="0"`, `role="region"`) so keyboard users can scroll them, and the footer stays
  visible.

### Search

- Submit-only (no typeahead) using `search.list` with `part=snippet`, `type=video`, `q`,
  `maxResults` from settings (default 10, range 5–25), `videoEmbeddable=true`, `safeSearch`,
  `order=relevance`, and optional `regionCode`. Click a result to play it immediately.
- **Load more** paginates the last submitted query (the search box is reset to that query) using
  `nextPageToken` and costs one more search-bucket call.
- Identical queries are cached 24 h in host storage; API data is kept at most 30 days.

### Internal history, prev/next and restore

- Previous (⏮) navigates back through the internal playback history; at the first history entry
  it restarts the current video from 0:00.
- Next (⏭) moves forward in the internal history when available, otherwise picks the next item
  from the active source list (same selection rules as autoplay: skip current, recently played
  history ids and known-bad ids). If there is no next item it shows `End of list.`
- The internal playback state (`yt.state.v1`: history items, current index, volume/mute, last
  position) is persisted in host bridge storage. On load the last item is restored at its last
  position **cued/paused** — never autoplayed — and the panel starts in video mode (More from
  loads for that item).
- History is capped at 60 items; the oldest entries are trimmed automatically (no queue-full
  error).

### Autoplay

- When a video ends and `autoplayNext` is on (default), the plugin automatically plays the next
  item from **the list that started playback**:
  - **search results list** if the video was started from the search results grid;
  - **“More from &lt;channel&gt;” suggested uploads list** if the video was started from that
    grid or was restored on load: the up-to-15 suggested uploads shown for that channel
    (channel uploads list fetched via `channels.list` + `playlistItems.list`, filtered to 15,
    **0 search-bucket calls**). When those suggested items are exhausted, autoplay stays ended.
- Before choosing, it skips the current video, recently played ids from playback history, and
  known-bad ids that failed this session. Player errors skip to the following item with max **3
  consecutive automatic skips**, then stop with a message. If no next item is available (or the
  More-from suggested items are exhausted), the player stays ended and `More from` is shown
  again.
- **Never auto-advances while the OSD is collapsed/hidden** (`document.hidden` / visibility
  signal). If a video ends while hidden, the next item is marked queued in the status line; after
  expanding, press ▶ or ⏭ to continue (or the player stays ended).
- When `autoplayNext` is off, ending leaves the video ended: ▶ replays the current video and ⏭
  advances using the same source-list selection.
- Collapse/expand keeps working as before; `pauseOnCollapse` (default `false`, ToS caveat below)
  pauses when WebView2 reports the page hidden/collapsed.

### More from &lt;channel&gt;

- On starting a video (and for a restored/cued item), the plugin shows up to 15 unwatched uploads
  from the same channel (label **“More from &lt;channel&gt;”**), using **zero `search.list`
  calls**:
  1. get `channelId` from the search result/history item, or `videos.list` (1 unit) if missing;
  2. `channels.list?part=contentDetails` → uploads playlist (cached 30 days);
  3. `playlistItems.list?part=snippet,contentDetails&maxResults=15` (cached 8 h), plus one
     `videos.list?part=status,snippet,contentDetails` (1 unit) to hide non-embeddable/private/
     upcoming uploads; failures fall back to the raw uploads list;
  4. filter out the current video and recently played videos (history), show up to 15.
- Clicking a recommendation plays it now, returns to video mode and sets this uploads list as the
  active source list for autoplay/next. “Find similar” is deferred from v1 (no button; a clean
  seam is left in `web/api.js`).

### Errors

- Player errors `2 / 5 / 100 / 101 / 150` show a message and auto-skip to the next item from the
  active source list after 1.5 s (max 3 automatic skips in a row; never while collapsed/hidden;
  failed ids are skipped afterwards). `101/150` also offer **Watch on YouTube** via the system
  browser. Error `153` shows a player configuration/Referer error and is logged without
  auto-skipping.
- `onAutoplayBlocked` shows a hint to press the plugin’s ▶ button below the player.
- API errors `keyInvalid`, `ipRefererBlocked`, `accessNotConfigured`, `quotaExceeded`,
  `rateLimitExceeded` and `keyExpired`/`keyDisabled` show clear messages (quota errors keep
  playback working). A missing/rejected key shows the key prompt in search mode; “More from”
  shows its own inline message in video mode.
- **Settings:** the settings window is opened from **Plugins → YouTube → Open settings**. The
  main page only shows a hint pointing there; it never navigates to `settings.html` during
  playback.
- **External links:** “Watch on YouTube”, YouTube Terms of Service, Google Privacy Policy and
  Google Cloud Console links open in the system browser through the bridge `open_external` op
  (never top-level navigation inside the plugin panel).

## Settings

Persisted in host bridge storage `yt.settings.v1` (managed by the plugin’s own settings page;
the manifest `settings` array is empty so there is no duplicate host-rendered form):

| Option | Values | Default | Notes |
| --- | --- | --- | --- |
| `resultsPerPage` | 5–25 | `10` | `search.list` `maxResults` |
| `safeSearch` | `none` / `moderate` / `strict` | `moderate` | `search.list` `safeSearch` |
| `regionCode` | `auto` or 2-letter code (`RS`, `US`, …) | `auto` | `auto` omits `regionCode` and lets YouTube infer from the network |
| `autoplayNext` | boolean | `true` | when a video ends while visible, continue to the next item from the list that started playback (search results or More from uploads); never while collapsed/hidden |
| `pauseOnCollapse` | boolean | `false` | if on, pause playback when WebView2 reports the page hidden/collapsed |
| `historySize` | 10–100 | `50` | played-item metadata kept to filter “More from” and autoplay skips |

Also on the settings page:

- API key save / clear / **Test key** (status only, never the key).
- **Clear cache & history** — removes only cached API data (`yt.cache.*`) and playback history
  (`yt.history.v1`); internal playback state/history (`yt.state.v1`), options and the API key are
  kept.
- Short key-creation guide, `ipRefererBlocked` workaround, quota notes, ToS/Privacy links and
  the background-playback ToS caveat.

The main page footer also has **Clear cache & history**.

### Storage keys

| Key | Content | Lifetime |
| --- | --- | --- |
| `yt.settings.v1` | options above | until cleared/changed |
| `yt.state.v1` | internal playback history (items), current index, volume/muted, last position (no visible queue UI) | until changed |
| `yt.history.v1` | recently played `{videoId,title,channelId,channelTitle,ts}` (no media) | trimmed to `historySize`; removed by Clear |
| `yt.cache.index.v1` | index of `yt.cache.*` keys + expiry | used for purge/clear |
| `yt.cache.search.<hash>` | search result metadata + `nextPageToken` | 24 h |
| `yt.cache.ch.<channelId>` | channel uploads playlist id | 30 days |
| `yt.cache.uploads.<playlistId>` | up to 15 upload metadata items | 8 h |
| `yt.cache.video.<videoId>` | video metadata | 7 days |
| secret `youtube_api_key` | API key in Windows Credential Manager | until cleared |

No video or audio content is ever stored — only IDs, titles, channel names, thumbnail URLs,
durations and timestamps. Expired cache entries are purged on startup, cache writes also prune
expired entries and cap per-category cache entries (search 40 pages, uploads 40, video metadata
80, channel ids 100) to stay well inside the host 1 MiB storage quota, and API data is capped at
30 days. The bridge has no key-enumeration op, so cache entries are tracked in
`yt.cache.index.v1` to make “Clear cache & history” remove every `yt.cache.*` entry.

## Quota model

Google’s granular quota model changed 2026-06-01:

- `search.list` has its own bucket: **100 calls/day**, 1 quota per call (each “Load more” page is
  another call).
- All other endpoints (`videos.list`, `channels.list`, `playlistItems.list`) share
  **10,000 units/day**, 1 unit each.
- Quotas reset at **midnight Pacific Time**.

The plugin spends **0 search-bucket calls** for “More from &lt;channel&gt;” and for autoplay from
it. Starting a video costs at most a few units-bucket units on a cold cache (channel id, uploads
playlist, embeddable filter, or video metadata if the channel id is unknown), and 0 while caches
are warm. Identical search queries are cached for 24 h so re-running them does not spend quota.
The API key is yours, so limits apply per your Google Cloud project.

## Terms of Service, privacy & limitations

- **Uses YouTube API Services.** By using this plugin you agree to the
  [YouTube Terms of Service](https://www.youtube.com/t/terms) and the
  [Google Privacy Policy](https://policies.google.com/privacy). The plugin links both on the
  main panel and settings page.
- **Playback is the official embed**: video and audio together, player controls and ads intact.
  The plugin does **not** download, extract, proxy or cache audiovisual content, does not block
  or modify ads/player, does not put overlays/frames over the player, and uses no `yt-dlp` or
  audio-only scraping. Some videos are not embeddable (owner disabled, age/region-restricted,
  private/removed) and surface as player errors `100/101/150`; the plugin shows a message and
  offers “Watch on YouTube” where useful.
- **Background playback caveat:** by project decision, playback continues when the OSD is
  collapsed (`pauseOnCollapse` default `false`). YouTube Developer Policies III.I.9 prohibit
  “background player” playback (playing while the player is not displayed on the screen the user
  is viewing), so this default carries ToS risk; enable **Pause when OSD collapses** if you want
  to pause on visibility loss. The plugin never auto-advances to a new video or auto-skips a
  player error while the page is hidden/collapsed — it marks the next item in the status line and
  waits for you to expand and press next/play.
- **Visibility detection:** plugin model v2 does not define a host→plugin visibility event, so
  collapse detection uses `document.hidden` / `visibilitychange` (WebView2 reporting the hidden
  state) together with the host keeping the WebView2 alive with background playback flags. Live
  behaviour of `IsVisible=false` vs `document.hidden` must be verified against the core host; if
  the host later adds an `osd:visibility` event, the handler is a one-line seam in `web/app.js`.
- **Referer / error 153:** the plugin page sets
  `<meta name="referrer" content="strict-origin-when-cross-origin">`, embeds the IFrame API with
  `origin=https://plugin.devosd.example` and `widget_referrer=https://plugin.devosd.example/`,
  and its CSP allows YouTube scripts/frames/media/thumbnails and `www.googleapis.com`. The
  canonical contract also requires the **host** to serve the page at
  `https://plugin.devosd.example/`, never strip `Referer`, and keep the defensive
  `*youtube.com/*` `WebResourceRequested` Referer fallback active. Without that
  host behaviour, the embedded player can show error 153.
- **API key BYO:** no OAuth in v1, no central proxy/rate limiter; the key is used directly from
  the plugin page against `www.googleapis.com`. Keys must be restricted to YouTube Data API v3
  (and ideally `https://plugin.devosd.example/*` HTTP referrer; fallback is no application
  restriction). The key is never stored outside Windows Credential Manager or logged.
- **No ad blocking, no fullscreen:** `fs=0`; fullscreen inside the OSD is not supported.
- **CSP/limits:** plugin-owned CSP is in the HTML `<meta>` tags; WebView2 lockdown, origin
  checks, permission denial and download blocking are host responsibilities per plugin model v2.
  The package is static, small, and has no build step.

## Repository layout

```text
devosd-plugin.json      Manifest v2 (id youtube, version 0.2.1, runtime web,
                        entry web/index.html, settingsEntry web/settings.html,
                        secret youtube_api_key, settings [], section title
                        YouTube, height 480)
LICENSE                 MIT (Copyright (c) 2026 milanpasic92)
README.md               This file
web/
  index.html            Main panel: fixed 480 px layout (336×200 player, compact
                        controls, status, search, results/More from, footer)
  settings.html         Separate settings page (API key guide/test, options, data, ToS)
  theme.css             Shared dark OSD palette (#121212/#abb2bf, ok/warn/crit, Consolas)
  app.css               Main panel layout (336 px width, fixed height, internal list scroll)
  settings.css          Settings layout (resizable desktop window)
  dev-mock.js           DEV-ONLY window.devosd fallback when opened outside DevOsd
  bridge.js             Thin wrapper around window.devosd (documented bridge ops only)
  store.js              Bridge storage model, settings, history, cache index/purge/clear
  api.js                YouTube Data API v3 client, error mapping, caching, More-from logic
  yt.js                 YouTube IFrame Player API wrapper (336×200, events)
  app.js                Main UI state machine: video/search modes, 2-col grids, internal
                        playback history, source-list autoplay, player events, visibility
  settings.js           Settings page logic
```

### Development notes

- **No build step:** plain static HTML/CSS/JS. `devosd-plugin.json` + `web/` are the whole plugin.
- **Bridge:** uses only plugin model v2 `window.devosd`: `storage.get/set/remove`,
  `secret.get/set/delete`, `log`, `info`, and `open_external` (optional host op; failures show
  the URL and log without secrets). Direct `fetch` to `https://www.googleapis.com/youtube/v3/`
  and the YouTube IFrame embed is allowed for web plugins; there is no host HTTP proxy.
- **Dev mock (`web/dev-mock.js`, dev-only):** loaded before `bridge.js` on both pages. It returns
  immediately inside DevOsd because the host injects `window.devosd` first. In a normal browser
  it provides a localStorage-backed storage mock and an **in-memory, per-page** secret mock (a
  saved key is not persisted and not shared between pages/reloads), logs to the console, and
  marks the UI with a `dev mock` badge. Never use real secrets with the dev mock. Serve `web/`
  over a local HTTP(S) origin for browser checks (not `file://`; the app uses CSP `'self'` and
  the YouTube embed expects a real origin). Static checks can be run without the core runtime:

  ```powershell
  ConvertFrom-Json (Get-Content -Raw devosd-plugin.json)
  Get-ChildItem web -Filter *.js | ForEach-Object { node --check $_.FullName }
  git diff --check
  ```

- **Verification status (0.2.0 E2E baseline; 0.2.1 visual changes verified manually in DevOsd):** static checks (manifest JSON + JSON Schema validation,
  `node --check` on all JS, HTML local asset/ID references + focusable grid regions, UTF-8/encoding
  scan, secret grep, `git diff --check`) and isolated live E2E against the prebuilt DevOsd core
  0.3.0 (`dev-osd-0.3.0.exe`) with throwaway `APPDATA`/`LOCALAPPDATA` profiles. Evidence is kept
  under `F:\OpenCodeWorkspace\tmp\yt-ux-evidence\final\reverify\` (captured transcripts:
  `install.log`, `flow-cached.log`, `flow-morefrom.log`, `flow-hidden.log`, `flow-nokey.log`,
  `flow-settings.log`, `static.log`, plus `*-assertions.log` and `r2-*.png` screenshots).
  Live checks cover: install of the exact commit from `…/tree/feature/youtube-ux`, fixed 480 px
  panel (336×480 page in the 360×607 OSD window in video and search modes), 336×200 player,
  cued restore with More-from 2-column grid, playback progressing while collapsed/expanded,
  search submit calling `stopVideo` and switching to the 2-column results grid (internal list
  scrolling, footer unchanged), clicking a result returning to video mode, autoplay from search
  results and from the More-from suggested uploads list, no auto-advance when the video ends
  while collapsed (then next plays the queued source item), prev/next history, the separate
  settings window showing v0.2.0 (v0.2.1 after update), and no orphan `msedgewebview2.exe` processes after exit.
  In the final captured runs, search-result and More-from E2E runs used **only cached data
  already present in the isolated test profile** (no Data API requests were made; cache `ts`
  values unchanged — see `flow-cached-assertions.log`, `flow-morefrom-assertions.log`,
  `flow-hidden-assertions.log`). No Credential Manager secret was created, modified or deleted,
  and the final captured runs made zero Data API requests. The no-key/mode-switch/settings live
  run used an isolated test manifest id `youtube-ux-test` (plugin code identical; no `youtube`
  secret present) so the real `DevOsd:plugin:youtube:youtube_api_key` entry was never read for
  that run.
  Not verified live in 0.2.0/0.2.1: forced player-error auto-skip (1.5 s, max 3), `keyInvalid`
  response mapping, `pauseOnCollapse=true` pause, external-link browser launch, Clear cache &
  history click, real `search.list`/quota usage with a valid key, and Google Cloud key
  restriction setup.

## License

MIT — see [`LICENSE`](LICENSE). Copyright (c) 2026 milanpasic92.
