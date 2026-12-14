# Singlepagers

> Collection of standalone single-page web applications.

## Apps

- `yatzy.html` — 2-player Finnish Yatzy scorecard with persistent per-seat statistics, a Settings modal (dice as numbers) and an optional agent link. Live at https://mase.fi/yatzy.html
- `chess.html` — 2-player same-screen (hot-seat) chess with full rules, SAN move list, undo, a persistent per-seat win/draw/loss tally and an optional agent link. Live at https://mase.fi/chess.html
- `graze.html` — pixel-art puzzle: tapped colour balls send snakes that eat the picture. Pictures are shape scenes rasterised to a 44-cell-wide grid; levels are generated from them and are solvable by construction; rules, generator and how to add a picture: [`docs/graze.md`](docs/graze.md). Live at https://mase.fi/graze.html
- `palaute.html` — operator-driven Finnish event-feedback entry for *Työhyvinvoinnin huipulla 2026* (attendance, ratings, recommend, four free-text fields with a fuzzy-bigram suggestion engine, review/edit, Excel/JSON export). Live at https://mase.fi/palaute.html

## Key Patterns

- Each app is a single self-contained HTML file
- No build process or external dependencies (ExcelJS in palaute.html is the one optional exception; graze.html links the mase.fi design system `https://mase.fi/base.css`; chess and yatzy optionally talk to the `relay/` service, off by default)
- All logic, styles, and markup in one file per app
- UI is rendered via `innerHTML` template literals — every user-controlled value must go through that file's `escapeHtml()` helper
- palaute.html's CSP allows `script-src 'self' 'unsafe-inline'` plus cdnjs (it needs ExcelJS); yatzy.html's and chess.html's allow `'self' 'unsafe-inline'` only; graze.html's adds `https://mase.fi` to `style-src` and `font-src` only, for base.css. Each is a `<meta http-equiv="Content-Security-Policy">` tag near the top of each file. The mase.fi nginx `sub_filter` injects the Cloudflare Insights beacon (`static.cloudflareinsights.com`) into every HTML response; these meta policies must keep blocking it, and the console violation is expected.

## Agent link (`chess.html`, `yatzy.html`)

An agent on the VPS plays a seat through a loopback relay (`relay/`, unit
`singlepagers-relay`, port 3560): pages reach it as `/play/…` behind the hub
login, agents as `/agent/…` on loopback only. Off until a seat is picked;
with it off a page makes no network request. The link client is one block
kept identical in both pages (`test/link-drift.test.mjs`). `/agent/wait` and
`/agent/rooms/:id/commands` are a contract with pulse. Details:
[`docs/agent-link.md`](docs/agent-link.md).

## Deploy

Push to `origin` (`forgejo@localhost:mase/singlepagers.git`) fires Forgejo's
post-receive hook → `forgejo-deploy singlepagers <branch>`. The usual path is
`deploy`, which lands the worktree on `master` and pushes to every configured
remote. That includes `github` (public mirror, github.com/myaiexp/singlepagers);
only origin's hook publishes pages. The hook checks the pushed ref out to a
temp dir and copies each top-level `*.html` into `/var/www/html/`
(chowned to `www-data`, mode 644). `test/` is not copied, so
`test/smoke.html` is not published. Confirm a deploy by fetching the two live URLs above;
`https://mase.fi/test/smoke.html` must 404. `deploy` also restarts
`singlepagers-relay`, which runs `relay/` from the main checkout; the hook
never publishes `relay/`.

## Storage

Browser localStorage is the only data store. Never overwrite a blob that
failed to parse — divert later writes to `<key>_recovery`, and clear that
copy together with the canonical key on reset. A recovery blob or a palaute
deleted-list that itself fails to parse is left in place too. A palaute row
leaves the store only with a written tombstone: with both deleted-lists
unreadable, single deletes are refused and only `clearAll` replaces the copy. A palaute row
that is not a plain object with a string id is held back from the views and
the export, and written back unchanged on save.
Details: [`docs/storage.md`](docs/storage.md).

## Data handling (`palaute.html`)

Optional raffle name and phone live in each saved form (`blankForm`), persist
unencrypted in localStorage (typically a shared venue device), and are written
into both the `.xlsx` and the JSON fallback export. The page promises they stay
in this browser for the raffle — nothing may transmit form data off-device (no
upload, no sync). Other pages on https://mase.fi share that localStorage and
can read the contacts; an own origin is an export-first migration
([`docs/storage.md`](docs/storage.md)). After the event: export, then Tarkastele → Tyhjennä kaikki
(`clearAll`). The raffle inputs carry `autocomplete="off"`, and the note tells
the operator that `clearAll` cannot reach the browser's autofill store (use a
private window or clear saved form data).

## ExcelJS (`palaute.html`)

One optional CDN dependency: ExcelJS 4.4.0, SRI-pinned, loaded inside
`exportForms()` (not at page load). Offline / CDN down / 8s hang falls back to
JSON via `exportJsonFallback()`. Version bumps, SRI regeneration, and CVE
monitoring: [`docs/exceljs.md`](docs/exceljs.md).

## Tests

Run `node --test test/*.test.mjs` (no deps). `loadPage` in `test/dom-stub.mjs`
runs each page's inline script under `node:vm` against a fake DOM, with shared
`patch` helpers (`stableElements`, `captureAlerts`, `captureCreated`,
`captureDownloads`, `queueTimers`, `spyOn`), event
`dispatch`, and page paths in `test/pages.mjs`. Coverage gate, from an empty
`.coverage/`: `NODE_V8_COVERAGE=.coverage node --test test/*.test.mjs && node test/coverage.mjs`
(floors in `test/coverage.mjs`: chess and graze functions 100% / blocks 98%, palaute functions 100% / blocks 98%, yatzy
functions 96% / blocks 94%, every `relay/*.mjs` 100% functions / ≥90% blocks). Harness, coverage rationale, and the manual
`test/smoke.html` check: [`docs/testing.md`](docs/testing.md).
