# dev-osd-plugin-youtube

YouTube web plugin for **DevOsd** (MIT) — search, queue, “More from &lt;channel&gt;”, and a
336×200 mini embedded video player with audio and playback controls inside the OSD.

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

- The OSD section **YouTube** shows the plugin panel (player + controls + search + queue +
  recommendations).
- **Plugins → YouTube → Open settings** opens the separate settings window (`web/settings.html`)
  for the API key and options. It does not navigate the player page away or destroy playback.

## API key setup

Search and “More from &lt;channel&gt;” need a free YouTube Data API v3 key. Playback of an
already-queued video is done by the IFrame player and does not call the Data API.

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

- **Player:** official YouTube IFrame Player, fixed **336×200 px** inside the 336 px OSD content
  width (RMF minimum player viewport 200×200). The YouTube player controls stay visible and
  unmodified; the plugin never overlays anything on the player and never blocks/modifies ads or the
  player. Our controls sit in a row **below** it.
- **Controls below the player:** previous (⏮), play/pause (▶/⏸), next (⏭), mute (🔊/🔇), volume
  slider, queue index (`3/12`), seek slider + time display. The seek slider is hidden/disabled for
  live streams (`LIVE` is shown instead). The player's own controls are untouched.
- **Search:** submit-only (no typeahead) using `search.list` with `part=snippet`, `type=video`,
  `q`, `maxResults` from settings (default 10, range 5–25), `videoEmbeddable=true`, `safeSearch`,
  `order=relevance`, and optional `regionCode`. Results show thumbnail, title and channel. Click a
  result to play it immediately and add it to the queue. **Load more** paginates the last
  submitted query (the search box is reset to that query) using `nextPageToken` and
  costs one more search-bucket call. Identical queries are cached 24 h in host storage; API data
  is kept at most 30 days.
- **Queue:** own queue persisted in host bridge storage (`yt.state.v1`). Play/pause, next/prev,
  click an item to jump, remove one item (×), clear queue. Queue index is shown in the controls.
  On startup the last state (queue, index, volume/mute, position) is restored **cued/paused**, never
  autoplayed.
- **More from &lt;channel&gt;:** when a video starts playing (`PLAYING`), the plugin shows up to
  5 unwatched uploads from the same channel (label **“More from &lt;channel&gt;”**), using
  **zero `search.list` calls**:
  1. get `channelId` from the search result/queue item, or `videos.list` (1 unit) if missing;
  2. `channels.list?part=contentDetails` → uploads playlist (cached 30 days);
  3. `playlistItems.list?part=snippet,contentDetails&maxResults=15` (cached 8 h), plus one
     `videos.list?part=status,snippet,contentDetails` (1 unit) to hide non-embeddable/private/
     upcoming uploads; failures fall back to the raw uploads list;
  4. filter out the current video and recently played videos (history), show up to 5.
  Clicking a recommendation plays it now and adds it to the queue. “Find similar” is deferred
  from v1 (no button; a clean seam is left in `web/api.js`).
- **Errors:** player errors `2 / 5 / 100 / 101 / 150` show a message and auto-skip to the next
  queue item after 1.5 s (max 3 automatic skips in a row; never while collapsed/hidden).
  `101/150` also offer **Watch on YouTube** via the system browser. Error `153` shows a player
  configuration/Referer error and is logged without auto-skipping. `onAutoplayBlocked` shows a
  hint to press the plugin’s ▶ button below the player. API errors `keyInvalid`,
  `ipRefererBlocked`, `accessNotConfigured`, `quotaExceeded`, `rateLimitExceeded` and
  `keyExpired`/`keyDisabled` show clear messages (quota errors keep queue/playback working).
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
| `autoplayNext` | boolean | `true` | auto-advance to the next queue item when a video ends while the OSD is visible; when off, ▶ after the end replays the current video and ⏭ advances to the next item |
| `pauseOnCollapse` | boolean | `false` | if on, pause playback when WebView2 reports the page hidden/collapsed |
| `historySize` | 10–100 | `50` | played-item metadata kept to filter “More from” |

Also on the settings page:

- API key save / clear / **Test key** (status only, never the key).
- **Clear cache & history** — removes only cached API data (`yt.cache.*`) and playback history
  (`yt.history.v1`); queue, playback state, options and the API key are kept.
- Short key-creation guide, `ipRefererBlocked` workaround, quota notes, ToS/Privacy links and
  the background-playback ToS caveat.

The main page footer also has **Clear cache & history**.

### Storage keys

| Key | Content | Lifetime |
| --- | --- | --- |
| `yt.settings.v1` | options above | until cleared/changed |
| `yt.state.v1` | queue, current index, volume/muted, last position | until changed |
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
30 days. The bridge has no key-enumeration op, so
cache entries are tracked in `yt.cache.index.v1` to make “Clear cache & history” remove every
`yt.cache.*` entry.

## Quota model

Google’s granular quota model changed 2026-06-01:

- `search.list` has its own bucket: **100 calls/day**, 1 quota per call (each “Load more” page
  is another call).
- All other endpoints (`videos.list`, `channels.list`, `playlistItems.list`) share
  **10,000 units/day**, 1 unit each.
- Quotas reset at **midnight Pacific Time**.

The plugin spends **0 search-bucket calls** for “More from &lt;channel&gt;”. Starting a video
costs at most a few units-bucket units on a cold cache (channel id, uploads playlist, embeddable
filter, or video metadata if the channel id is unknown), and 0 while caches are warm. Identical
search queries are cached for 24 h so re-running them does not spend quota. The API key is
yours, so limits apply per your Google Cloud project.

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
  player error while the page is hidden/collapsed — it marks the next item as queued and waits
  for you to expand/press next or play.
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
devosd-plugin.json      Manifest v2 (id youtube, runtime web, entry web/index.html,
                        settingsEntry web/settings.html, secret youtube_api_key,
                        settings [], section title YouTube, height 480)
LICENSE                 MIT (Copyright (c) 2026 milanpasic92)
README.md               This file
web/
  index.html            Main panel: 336×200 player, controls below, search, queue, More from, ToS
  settings.html         Separate settings page (API key guide/test, options, data, ToS)
  theme.css             Shared dark OSD palette (#121212/#abb2bf, ok/warn/crit, Consolas)
  app.css               Main panel layout (336 px width, internal scrolling)
  settings.css          Settings layout (resizable desktop window)
  dev-mock.js           DEV-ONLY window.devosd fallback when opened outside DevOsd
  bridge.js             Thin wrapper around window.devosd (documented bridge ops only)
  store.js              Bridge storage model, settings, history, cache index/purge/clear
  api.js                YouTube Data API v3 client, error mapping, caching, More-from logic
  yt.js                 YouTube IFrame Player API wrapper (336×200, events)
  app.js                Main UI state machine, queue, player events, search, visibility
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

- **Verification status:** this repository was validated statically only (JSON/JS syntax, HTML
  asset references, manifest rules, secret grep). The core DevOsd web runtime (plugin model v2,
  WP2–WP4) is developed separately and was not runnable at implementation time; live checks
  against DevOsd remain for integration: virtual-origin embed playback without error 153,
  336×200 player inside the OSD, bridge storage/secrets/log/open_external, settings window
  behaviour, collapse/visibility detection with `IsVisible=false`, background playback flags,
  and actual Data API quota usage with a real key.

## License

MIT — see [`LICENSE`](LICENSE). Copyright (c) 2026 milanpasic92.
