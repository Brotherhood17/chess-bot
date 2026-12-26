# Chess Autopilot — Brave extension

Plays chess.com live games automatically. Bundled engine, no server, no CDN, no permissions.

## Files

| file | role |
|---|---|
| `manifest.json` | MV3 manifest, injects into `https://www.chess.com/*` in the main world; `key` pins the extension ID to `ggdflghpamlhgddihpdkmoddbpecjmoa` |
| `engine.js` | standalone 0x88 chess engine: movegen, zobrist, alpha-beta, TT, null-move, LMR, quiescence, iterative deepening, time budget |
| `bot.js` | board reader, game-state sync, engine driver, move execution (API → drag → click), humanized timing, panel UI |
| `release/release.mjs` | release tool: version bump, signed CRX3 build, update manifest, policy `.reg` |
| `release/crx3.mjs` | dependency-free CRX3 packer/verifier + zip writer |
| `release/key.pem` | signing key for self-hosted releases (git-ignored, never pack into a public repo) |

## Install (Brave)

1. Open `brave://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and select `C:\Users\Marti\chess-bot`
4. Open a chess.com live game (`/play/online`, `/play/computer`, `/game/live/...`). The panel appears bottom-right and auto-play is **ON**.

After editing any file, press the reload arrow on the extension card and refresh the chess.com tab.

## Panel

- **Eval card** — live score (`#n` for mate, ±cp for eval), depth · nodes · ms · chosen move, PV line, and a centre-anchored eval bar (±12 pawns full scale; dead even under ±0.4 shows neutral). `book ·` for prep moves.
- **AUTO-PLAY** switch / `Alt+Q` — pause / resume. Resume clears any blocked-move state.
- **Think** — search time per move in ms (default 700). The engine uses the full budget when it can; forced moves and book moves skip the search.
- **Human timing** — log-normal pause (typical ≈ 810 ms, clamped to 125–3840 ms, capped at 7% of your remaining clock), shorter when few legal moves exist, rare 1.9× hesitation. Search budget = pause − 60 ms, floor 140 ms, ceiling **Think**.
- **Max pause** — upper bound of the humanized delay.
- **Variety** — 42% of the time picks an alternative from the engine's `near` list: after the main search, the engine probes every root move at the completed depth (LMR off, null window just below best − 14 cp) and only moves that prove they sit within 14 cp of the best are offered. Never fires on a mate. The `top` array in the result is informational only (PVS bounds) and is not used for picking.
- **Opening book** — tiny first-move book for speed + opening variety.
- **Auto-rematch** — clicks Rematch / Play Again / New Game in the game-over modal. Verified against the live modal: `.game-over-modal-shell-buttons > .game-over-secondary-actions-row-component > button` with text "Rematch" (hashed `cc-button-*` class, no `data-cy`), plus the older selector set as fallback.
- **Decline draws** — clicks decline/reject/dismiss on draw-offer buttons; never touches an accept control. Making a move also declines a draw offer.
- Drag the header to move the panel (position saved, clamped inside the viewport on resize/collapse/expand); chevron collapses it to a title bar.

## How a move happens

1. **Trigger** — `MutationObserver` on the board (child list + classes) + 650 ms watchdog + body observer for SPA board swaps.
2. **Read** — `board.game.getFEN()`, `getTurn()`, `getPlayingAs()`, `getLegalMoves()` from the `wc-chess-board` element. If a field is missing or mid-animation (turn disagrees with FEN), it waits. If `getFEN` is unavailable it falls back to reading `.piece` DOM classes (`wp square-52` → file 5, rank 2) + last-move `.highlight` squares + tracked castling rights.
3. **Decide** — book move, or `Position(fen)` → `Searcher.search()`; the result is filtered against `getLegalMoves()` at execution time.
4. **Play** — Layer 1: `board.game.move({...legalMove, animate:false, userGenerated:true})` (the UI's own drop path). Layer 2: synthetic pointer drag with a jittered curve on `elementFromPoint` coordinates. Layer 3: pointer click-click. Promotion picker clicked via `[data-piece="q"]`. Each attempt is verified by FEN change; 3 failed attempts mark the position blocked.
5. **After the move** — `lastHandledFen` is set so the same position is never played twice; when the opponent's reply lands the FEN changes and the loop fires again.

## Engine notes

- Search: iterative deepening, PVS, transposition table (Map, capped at 250k entries), null-move pruning, late move reductions, check-aware move ordering (TT move, MVV-LVA, promotions, killers, history), quiescence with delta pruning.
- Eval: tapered mg/eg with piece-square tables, bishop pair, doubled/isolated/passed pawns, rook files.
- Verified with perft on the six standard positions (startpos d4 = 197,281; kiwipete d3 = 97,862; positions 3–5) and mate-in-1/2 tests. ~350–780k nodes/s depending on position; depth 7–10 at 700 ms.
- `near` list verified against brute-force LMR-free full-window scores: zero false positives; moves missing from the list are only those the 70 ms probe slice did not reach.
- Runs on the page thread, time-boxed to the move budget plus at most a 70 ms near-probe slice. Short budgets keep the tab responsive.
- Known LMR caveat: late move reductions can understate a quiet root move by ~10 cp versus an LMR-free search; move choice is unaffected in tested positions (same best move), the reported score can differ by that much.

## Sharing & auto-update

The extension ID is fixed by `manifest.json` → `key` (`ggdflghpamlhgddihpdkmoddbpecjmoa`), so every machine installs the same identity. `release/key.pem` is the matching private key (git-ignored); whoever holds it can publish updates that installed copies accept.

### GitHub repo + Cloudflare Worker

- Source: `https://github.com/Brotherhood17/chess-bot`
- Update feed + worker: `https://chess-bot.warp-autoreset-admin.workers.dev` (stored in `release/config.json` as `baseUrl`)
- Worker config: `wrangler.jsonc` — name `chess-bot`, assets from `dist/site`
- Prereqs on the release machine (one-time): Node 20+, `npm install` (installs `wrangler`), `wrangler login` (Cloudflare OAuth), `gh auth login` (GitHub CLI, scope `repo`)

**Release flow**

```
node release/release.mjs bump patch      # bump manifest version
node release/release.mjs release         # pack -> wrangler deploy -> gh release create
git add -A && git commit -m "release x.y.z" && git push
```

`release` does three things in order:

1. aborts if GitHub Release `v<version>` already exists
2. packs the signed CRX3, `updates.xml`, `install-*.reg` into `dist/` and verifies the signature round-trip
3. deploys `dist/site` to the `chess-bot` Worker (`wrangler deploy`), then cuts GitHub Release `v<version>` with `chess-bot-<ver>.crx`, `.zip`, `updates.xml`, `install-brave.reg`, `install-chrome.reg`

**Install on another Windows machine (silent + auto-updating)**

Download `https://chess-bot.warp-autoreset-admin.workers.dev/install-brave.reg` (or `install-chrome.reg`) and run as admin, or:

```
reg add "HKLM\SOFTWARE\Policies\BraveSoftware\Brave\ExtensionInstallForcelist" /v 1 /t REG_SZ /d "ggdflghpamlhgddihpdkmoddbpecjmoa;https://chess-bot.warp-autoreset-admin.workers.dev/updates.xml" /f
```

Restart the browser. The policy installs the extension on startup and polls `updates.xml` a few times a day (~5 h), hot-swapping new versions with no interaction. Force a check: `brave://extensions` Developer mode → **Update**, or restart the browser. Remove the registry value to detach the machine from auto-update.

**Pack output (`dist/`)**

| path | what it is |
|---|---|
| `dist/site/updates.xml` | update manifest (`<app appid='…'><updatecheck codebase='…/chess-bot-<ver>.crx' version='…' />`) |
| `dist/site/chess-bot-<ver>.crx` | signed CRX3 package |
| `dist/site/install-brave.reg`, `install-chrome.reg` | force-install policy entries (`ExtensionInstallForcelist`) with the base URL filled in |
| `dist/chess-bot-<ver>.zip` | plain zip for Chrome Web Store upload |
| `dist/build/manifest.json` | manifest with `update_url` injected |

Worker behavior: `/` → version card, `/updates.xml` → `text/xml` no-cache, `*.crx` → `application/x-chrome-extension`, `*.reg` → attachment download, anything else passes through to static assets. `node test/worker.test.mjs` smoke-tests every route against the last pack.

Changing the Worker hostname (e.g. binding a custom domain): edit `baseUrl` in `release/config.json` and `name` in `wrangler.jsonc`, bump the version, run `release`, and point machines at the new `install-brave.reg` (policy holds the old URL otherwise).

## Tuning when chess.com changes markup

All site-dependent selectors live in `bot.js`:
- `getCtx()` — board element candidates and `el.game` lookup
- `readDomFEN()` — fallback piece/square/highlight classes
- `tryRematch()` / `declineDraws()` — button selectors
- `pointerPlay()` — pointer event sequence
- Book — `BOOK` map keyed by `placement side`

If moves stop landing: open DevTools console, look for `[autopilot]` lines, check whether `document.querySelector('wc-chess-board').game.getFEN()` still works. The API layer is the only one that touches the real move submission, so a `game` API change breaks everything; a DOM class change only breaks the fallback reader and pointer fallback.
