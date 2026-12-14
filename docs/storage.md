# Storage

Browser localStorage is the only data store. A blob that fails to parse is
damaged, not absent — writing over it destroys the last chance of recovery.
Both apps mark such a key unreadable, tell the user once, and divert later
writes to `<key>_recovery`, which is read back in the canonical key's place
so ids and counters stay stable across reloads. A recovery value that fails
to parse is left in place too: palaute keeps new rows in memory and tells the
operator to export; yatzy does not write fresh seat ids over it. A palaute
deleted-list that fails to parse diverts to its own `_recovery` sibling
(`…_deleted_recovery`). If that copy fails to parse too, no delete can be
recorded (`tombstonesBlocked`), and a row leaves the store only together
with its tombstone. A row removed without a tombstone is put back by the other
tab's next merge, raffle name and phone included. So `deleteForm` refuses
before its confirm, `persist` writes back stored rows whose ids this tab
holds as deleted (still hidden here), and `clearAll`'s wipe removes the
unreadable `_deleted_recovery` so its ids can be recorded there.

A readable palaute store can still hold damaged rows. `splitRows` keeps a row
in `forms` only when it is a plain object with a string id (`isKeptRow`), and
alerts once per key about the rest. Held rows are not rendered or exported.
`persist` writes them back unchanged after the merged rows, and only
`clearAll`'s wipe (`persist({ wipeHeld: true })`) removes them; its confirm
names their count. The store is not marked corrupt, so the good rows stay
reviewable. A held row is never coerced into `blankForm()`, which would
export a fake empty response. A kept row may lack `ratings` or `free`: review, both sheets,
suggestions and the edit form read it through `ratingsOf` / `freeOf` /
`textOf` / `editableForm`, and those defaults are never written back unless
the operator saves an edit.

`palaute_huippu2026_v1` holds the raffle name and phone unencrypted.
localStorage is the origin, not the path, so every other page on
https://mase.fi can read that key, and so can a script-injection bug in one
of them. Moving palaute to its own origin orphans any rows still stored on
this origin. Export, then clear, as a deliberate migration — not an in-place
change. Whether the venue device for *Työhyvinvoinnin huipulla 2026* still
holds the key cannot be checked from this repo.

| App | Keys | Invariants |
| --- | --- | --- |
| palaute.html | `palaute_huippu2026_v1` + siblings `_recovery`, `_deleted`, `_recovery_deleted`, and `_deleted_recovery` when that list fails to parse | Never overwrite a blob that failed to parse (`load` sets `storageUnreadable`; `persist` writes `STORAGE_RECOVERY_KEY`). A `_deleted` list that fails to parse is not overwritten; new deletes go to `…_deleted_recovery`. If the forms recovery blob itself fails to parse, new rows stay in memory. `persist` re-reads the writable key and merges by id; ids in the matching deleted-list stay deleted, so another tab's save cannot drop or resurrect a response. `clearAll` records this tab's ids as deleted and merges. A corrupt canonical blob is deleted on that explicit wipe; recovery rows this tab never had are written to the canonical key, then the recovery pair is removed and `storageUnreadable` clears. `saveForm` refuses a fully blank form. |
| yatzy.html | `yatzy_players`, `yatzy_statistics`, and legacy `yatzy_playerNames` (read only when no seats exist, but still written in sync on every seat save); each has a `_recovery` sibling | Never clear seats or statistics on load — a stats reset is `confirmResetStats()`. Unreadable blobs use `readStore` / `writeStore` over `unreadableStores`. A `<key>_recovery` value that fails to parse is left in place (`unreadableRecovery`); `initSeats` does not replace it with fresh seat ids. The stats map is read once into `statsMemory` and kept for the session, so games still show when a write is refused or both stats copies are unreadable; a `storage` event naming either stats key (or `clear()`) reloads it, so another tab's game or reset is not overwritten. `updateGameStatistics` writes both seats in one `setItem`. A stored counter is read through `statNum` (number, numeric string → its value, anything else → 0) by the modal, `getPlayerStats` and `mergeStats`, so a game adds onto the value the modal shows. |
| chess.html | `chess_v1` + `chess_v1_recovery` | One blob holds seats (name + tally), colours, the UCI move list, `times` (ms per ply, parallel to `moves`), `running` (ms of the ply in progress), `banked` (`{w,b}` ms that belong to a side but no longer sit on a ply: undo banks the running ms of the side on move and the undone ply's ms become the new `running`; a side's total is its plies + bank + running when on move), result, `counted` and settings, so a move and a tally update are one `setItem`. A blob that fails to parse or validate — including a move list that is illegal when replayed — is left untouched, alerted once (`canonicalBad`), and writes divert to `_recovery`, read back in its place. A recovery blob that fails too is left in place (`recoveryBad`) and the page runs in memory. A refused `setItem` is caught and alerted once. Counters read through `statNum`. `times` / `running` are written with each move and on pause, `visibilitychange` to hidden and `pagehide`, never per tick; a `times` list of the wrong length, non-numeric entries, or a missing or malformed `banked` are repaired to 0s and never marks the blob corrupt. `settleTally` counts a result once (`counted`); reset stats removes both keys. |
| yatzy.html (settings) | `yatzy_settings`, with a `_recovery` sibling | Display preferences only, `{ diceNumbers: boolean }` (the Settings modal's "Show dice as numbers" switch); nothing in it reaches the game state, statistics or the agent link. Read once at `init` through `readStore` (`isSettings`), so an unreadable or wrong-shape blob reads as the defaults and later writes divert to `yatzy_settings_recovery`. Unknown keys are kept on write. |
| graze.html | `graze_v1` + `graze_v1_recovery` | `{ cleared: [pictureId], current: pictureId \| null, fast: boolean }`. `fast` is the 2× speed toggle, always written; on load a missing or non-boolean `fast` reads as false and does not mark the blob corrupt (the next write repairs it). Written on a win, when a level is picked from the Levels list and when 2× is toggled; mid-level state is never stored. A blob that fails to parse or validate is left untouched, alerted once (`canonicalBad`), and writes divert to `_recovery`, read back in its place; a recovery blob that fails too is left in place (`recoveryBad`) and progress stays in memory. A refused `setItem` is caught and alerted once. Reset progress (confirm) removes both keys. An unknown `current` id falls back to the first uncleared level. |
| chess.html, yatzy.html (agent link) | `chess_link` / `yatzy_link`, each with a `_recovery` sibling | The agent-link preference `{ agentSeat: 0 \| 1 \| null, roomId: null \| 32 hex }` ([`agent-link.md`](agent-link.md)). Choosing Off keeps the room id, so the page returns to the same room. A value that fails to parse or has the wrong shape reads as Off and is never overwritten: chess mirrors `canonicalBad` / `recoveryBad` with its own `linkCanonicalBad` / `linkRecoveryBad` (one alert, writes divert to `chess_link_recovery`, both unreadable means memory only); yatzy goes through `readStore` / `writeStore`. The chess blob also stores `gameId` (16 hex) and `rev`; a missing or malformed value is replaced and never marks `chess_v1` corrupt. Stats resets (`resetStats`, `confirmResetStats`) leave the link keys alone. |

A "reset" action must clear the recovery copy alongside the canonical key, or
the diverted data is simply read back afterwards. palaute's readable `clearAll`
does not delete the canonical key first: it records the ids this tab had and
merges, so a row only another tab has written is kept. Do not "simplify" a
diverted write back into a direct `setItem`.

A write the browser refuses (storage blocked, quota full, `localStorage` null)
must not throw out of its caller: palaute's `persist()` and yatzy's
`writeStore` / `clearStore` catch it, alert, and the page keeps working in
memory. yatzy's `endGame` shows the game-over overlay before writing stats.
palaute's `persist()` adopts its merge (`forms`, `baseJson`, the conflict and
revived alerts) only after `setItem` succeeds; a refused write leaves memory
as it was, so the retry finds the same conflict once instead of minting a
second copy of the other tab's row.

No dialog may open between palaute's read of the store and its write. While
an `alert` is open the other tab can save, and a write built from the earlier
read would drop that save's rows and deletes (nothing listens for the
`storage` event). `persist()` and `clearAll`'s `wipeStorage` run inside
`holdWarnings`, which queues `warnStorage` messages and shows them after the
write. Any new alert or confirm in that path must go after the write too.
