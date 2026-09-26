# Who Dealt It? — spec

Real-time party game, 2–8 players, each on their own device, joining a room by 4-letter code over the internet.
Zero dependencies: Node 22 stdlib only. No build step.

## Rules (approved by the user — do not change)

Every round someone dealt it. Everyone else smelled it and knows exactly what it smells like. The culprit
can't smell their own, so they must bluff.

- **Suspects** = every player in the round **plus the Dog** ("Biscuit"). Each round the culprit is picked
  uniformly at random from participants + Dog (with n participants the Dog has a 1/(n+1) chance).
- **Whiff** — everyone sees the same smell board: a theme + 12 smells. Sniffers see which smell it is.
  The Farter sees the board but not the smell, and is told "You dealt it". In a Dog round everyone is a
  Sniffer and nobody is told it was the Dog.
- **Describe** — participants take turns in a random order, each typing a short description of the smell
  (1–30 chars). A description may not contain any word that appears on the board (rule below).
  30 s per turn; timing out records "said nothing" (text `null`). Descriptions appear live to everyone.
- **Sniff out** — 90 s of in-app chat + secret vote for one suspect: another participant or the Dog.
  No self-votes. Votes can be changed until voting closes. Voting closes when the timer ends OR every
  *connected* participant has voted.
- **Verdict** — all votes revealed. The culprit is **busted** iff
  `votesForCulprit > electorate.length / 2`, where electorate = round participants excluding the culprit
  (for the Dog: all participants). A missed vote counts as no vote (still in the electorate).
  - Busted player-Farter → **Last Gasp**: 15 s to pick the real smell off the board (one guess).
  - Not busted → culprit gets away.
- **Scoring** (applied when the round's reveal starts):
  - every voter whose vote === culprit (player or Dog): +1
  - player-Farter not busted: +3
  - player-Farter busted but Last Gasp guess correct: +2
  - player-Farter busted and wrong / no guess: 0
  - Dog not busted: Dog +3 (the Dog is on the scoreboard and can "win")
- **Game over** after the host-chosen number of rounds (5 / 8 / 12, default 8). Highest score wins; ties
  share the crown (the Dog counts). Joke awards: **Silent But Deadly** = player with most escapes
  (rounds as Farter where they scored: got away or Last Gasp hit), **Most Framed** = player with most votes
  received while innocent. An award needs a count ≥ 1; ties → earliest-joined player.
- **Edge cases** — late arrivals join mid-game as spectators and become participants at the next round
  start. Round participants = players connected at round start. If fewer than 2 players are connected at a
  round start, the game ends (phase `over`). Disconnected players' turns time out normally. If the host
  disconnects, host passes to the earliest-joined connected player.

### Banned-word rule
Normalize text: lowercase, strip diacritics (NFD), split on non `[a-z0-9]`. A board word is any normalized
word of length ≥ 3 from any of the 12 smells. Compare after stripping a trailing `es` or `s` from both sides
(`nachos`→`nacho`, `nacho`→`nacho`). If any description word matches any board word → reject with
`That word is on the board — describe it another way`. The rule is identical for Farter and Sniffers
(no information leak).

## Constants
`MIN_PLAYERS 2, MAX_PLAYERS 8`, rounds options `[5, 8, 12]` default 8.
Timers (seconds, multiplied by env `TIME_SCALE`, default 1): `WHIFF 8, TURN 30, VOTE 90, GASP 15, REVEAL 15`.
Name 1–16 chars trimmed, unique case-insensitive in room. Clue 1–30 chars trimmed. Chat 1–120 chars trimmed,
keep last 50 per round. Room code: 4 chars from `BCDFGHJKLMNPQRSTVWXZ` (no vowels → no accidental words),
input is case-insensitive. Env `PORT` default 3000; bind `0.0.0.0`.

## Files
```
package.json        {"name":"who-dealt-it","type":"module","scripts":{"start":"node server.js","test":"node --test"}}
boards.js           export default [{ theme, smells: [12 strings] }, ...]   (already written — do not edit)
game.js             pure game logic, no I/O (below)
server.js           http + SSE + timers + static file; imports game.js
game.test.js        node:test + node:assert tests of the rules
public/index.html   the whole client: inline CSS + JS, no libraries
```

## game.js API (pure; `now` = epoch ms passed in; randomness via `room.rand`, default `Math.random`)
```
createRoom(code, hostName, now, opts?)  -> { room, player }   opts: { timeScale=1, rand=Math.random, boards=default }
join(room, name, now)                   -> player   (throws Error(msg)); reclaim rule below
act(room, playerId, action, now)        -> void     (throws Error(msg) for any invalid action)
tick(room, now)                         -> void     advance if room.deadline && now >= deadline
setConnected(room, playerId, bool, now) -> void     (handles host handoff, early vote close)
view(room, playerId, now)               -> view object (below) — the ONLY thing ever sent to a client
```
Player: `{ id: 'p1'.., token (crypto.randomUUID), name, score, connected, inRound, escapes, framed }`.
**Reclaim**: joining with a name equal (case-insensitive) to a *disconnected* player takes over that seat with
a new token (old token invalid). Blocked while that player is a participant and the phase is whiff/describe/vote/lastgasp
(`That player is mid-round — try again after the reveal`) — the seat holds secrets (approved by the user). Name equal to a connected player → `That name is taken`.
Room full (8 players, counting disconnected) → `Room is full`.

### Phase machine
```
lobby  --start (host, ≥2 connected)-->  whiff(round 1)
whiff  --timer--> describe(turn 0)
describe --clue by order[turn] or timer--> turn+1 ; after last turn --> vote
vote   --timer or all connected participants voted--> lastgasp (player culprit busted) | reveal
lastgasp --gasp by culprit or timer--> reveal
reveal --timer or host 'next'--> whiff(next round) | over (round == rounds)
over   --host 'again'--> lobby (scores/stats reset, round 0; late joiners become normal players)
```
Round start: participants = connected players (all set `inRound=true`, others `inRound=false`); if < 2 →
`over`. Pick unused board (reset pool if exhausted), smell index, culprit, shuffled order.

### Actions `{ type, ...payload }`
| type | who / when | payload |
|---|---|---|
| `settings` | host, lobby | `{ rounds: 5\|8\|12 }` |
| `start` | host, lobby, ≥2 connected | — |
| `clue` | `order[turn]`, describe | `{ text }` |
| `vote` | participant, vote phase | `{ suspect: playerId\|'dog' }` — must be another participant or `'dog'` |
| `chat` | participant, vote phase | `{ text }` |
| `gasp` | culprit, lastgasp | `{ index: 0..11 }` |
| `next` | host, reveal | — |
| `again` | host, over | — |

### View (per player, JSON) — never include tokens, never leak secrets
```
{
  code, now, you: playerId, hostId,
  phase, round, rounds, deadline: ms|null,
  players: [{ id, name, score, connected, inRound }],        // join order
  dog: { name: 'Biscuit', score },
  board: { theme, smells[12] } | null,                        // null in lobby
  role: 'sniffer'|'farter'|'spectator'|null,                  // null in lobby/over
  smell: index|null,        // sniffers only; farter & spectators get null until reveal/over, then everyone
  order: [ids], turn: index,                                   // turn === order.length when describing is done
  clues: [{ id, text|null }],                                  // completed turns in order
  voted: [ids], myVote: suspect|null,                          // who has voted — NOT whom
  chat: [{ id, text }],
  culprit: id|'dog'|null,   // null until lastgasp (then the busted id) / reveal & over (id|'dog')
  votes: { voterId: suspect }|null,                            // reveal & over only
  busted: bool|null,        // lastgasp & reveal & over
  gasp: index|null,         // reveal & over: the Last Gasp guess (null if none)
  points: { [id|'dog']: delta }|null,                          // reveal & over: this round's deltas
  awards: { winners: [id|'dog'], deadly: id|null, framed: id|null }|null   // over only
}
```

## server.js
- `GET /` → `public/index.html`. `GET /events?code=&token=` → long-poll over SSE (`text/event-stream`),
  because buffering proxies (Cloudflare quick tunnels) never deliver an open stream. Every response carries
  exactly one event, `retry: 100\nid: <room version>\ndata: <view JSON>\n\n`, and then ends; EventSource
  reconnects and sends `Last-Event-ID`. If that differs from the room's version (or is missing) the view is
  sent at once; if it matches, the request is held until the next change, or ends with `: ping\n\n` after
  HOLD = 25 s. Unknown code/token → 404. A player may have several requests at once (two tabs).
  Any request marks the player connected and cancels their disconnect timer; when a response closes and
  none is left held, a timer marks them disconnected after GRACE = 6 s without a new request.
- `POST /api/create {name}` → `{ code, token, id }` (creator is host).
  `POST /api/join {code, name}` → `{ code, token, id }` (`No room with that code` / game.js errors).
  `POST /api/action {code, token, type, ...}` → `{ ok: true }` or HTTP 400 `{ error }`.
  Bodies ≤ 4 KB JSON; anything malformed → 400. Unknown token → 403.
- After every act/join/tick/connect change: reschedule the room's single `setTimeout` for `room.deadline`,
  then answer every held request with its `view()`. Server is authoritative for all timers.
- Sweep every 5 min: delete rooms with no connected players for 30 min.
- On start print `http://localhost:PORT` and the LAN URL(s).

## public/index.html
Mobile-first single page, big tap targets, works on phone + desktop, dark/light via `prefers-color-scheme`.
- Session in **sessionStorage** (`wdi` = `{code, token}`) so several tabs on one machine can be different
  players; reclaim-by-name covers a closed tab. `?room=CODE` in the URL prefills the join code.
- EventSource to `/events`. Each response ending (error, then reconnect) is normal. Any non-200 closes it
  (readyState CLOSED); then fetch the same URL once: 404 → clear session, home; anything else (a proxy's
  502) → reconnect after 2 s. Reconnects failing back to back → "Reconnecting…" after 4 s, back off up to
  4 s. No open/message for 35 s (HOLD + 10 s: a silently dead poll) → "Reconnecting…" and a new EventSource.
- Clock offset = `view.now - Date.now()` per message; countdowns update every 250 ms from `deadline`.
- **Re-rendering must not destroy typing**: preserve focused element, input values and selection across
  renders (clue box, chat box) — updates arrive while people type.
- Escape all user text. Show server errors inline next to the control that caused them.
- Screens: home (create / join), lobby (code, share link `origin/?room=CODE` + copy, player list with host
  crown + connection dot, host: rounds 5/8/12 + Start, needs ≥2), whiff, describe (board with the smell
  highlighted for sniffers, order + clues so far, whose turn, your input when it's you), vote (clues,
  suspect buttons incl. 🐕 Biscuit, who has voted, chat), lastgasp (culprit taps a smell; others watch),
  reveal (culprit, smell, busted/escaped, gasp result, who voted for whom, point deltas, scoreboard,
  host Next), over (final scores, winners, awards, host Play again). Spectator banner for late joiners.
- Farter screen copy: "💨 You dealt it. You can't smell your own — blend in."

## UI v2 — "The Table" (approved by the user: circle + stage moments, realistic look)
Supersedes the screen descriptions above where they conflict. Game rules, server, protocol: unchanged.

**Art direction — realistic, not flat.** An evening parlour: dim room, vignette, warm pendant-lamp pool of
light over a polished round/oval **wooden table** (wood grain, rim highlight, contact shadow), seen from
above at a slight angle like a premium poker-table app. Fixed dark "evening" palette (ignore
prefers-color-scheme). Depth from layered soft shadows and radial light; subtle static texture/grain via SVG
`feTurbulence` (never animate filters — phones). All art is inline SVG/CSS generated in code: no images,
no libraries, no CDNs, still one file `public/index.html`.

**Characters.** Each player is an illustrated, shaded bust sitting in a chair at the table rim, facing the
viewer. Look is generated deterministically from the player's index in `view.players` (join order): skin tone
(6 realistic tones), hair style + colour (short, long, curly, bun, bald, cap…), shirt colour, optional
glasses/beard. Expressions: neutral, thinking, talking (mouth moves), shocked, smug, sweating/flushed, sleepy
(offline: closed eyes + zzz), happy. **Expressions must never leak secrets**: before the reveal every character
looks the same way on every screen regardless of role (including your own avatar). Name on a brass plaque
under the character, score chip, host crown, "you" marker, ✋ badge when they have voted.
**Biscuit** is an illustrated dog lying on a rug at one seat position (a suspect like anyone else).

**Table centre.** A murky green translucent gas cloud (turbulence-displaced, blurred, slowly drifting via
transform only) with the phase title and a circular countdown ring (total = deadline minus the time the
client first saw that deadline). Lobby: the room code sits on a card in the centre.
**Speech bubbles** next to each character hold their description (≤30 chars); the current speaker shows
animated typing dots. Bubbles never cover faces or leave the screen. The 12-smell board is below the scene as
paper-textured cards (smell highlighted for sniffers only).

**Stage moments.** Red velvet curtains (fold shading, gold fringe) part at each round start revealing
"Round N · <Theme>". A theatrical spotlight follows the current speaker, the busted culprit at last gasp,
and the culprit at the reveal; the rest of the room dims.
Reveal choreography — client-only, once per round, ~4 s; skipped (final state shown) if this client did not
see the preceding phase (e.g. reload) or prefers-reduced-motion: arrows draw from each voter to their pick
across the table (staggered) → room dims + drumroll → spotlight snaps to the culprit, gas bursts from them,
"DEALT IT!" stamp → outcome banner (BUSTED! + red siren flash + shake / GOT AWAY + sneaky / IT WAS THE DOG)
→ floating +N deltas from seats → scoreboard.
Whiff: gas puffs out from the centre + fart sound. Last gasp: culprit sweats under the spotlight; their
own screen shows the board to tap; others see "<name> is taking a last gasp…".
Game over: curtain call — winner(s) centre stage with crown + confetti, awards as trophy plaques.

**Voting** = tap a character (another participant or Biscuit). Characters are real `<button>`s with
aria-labels; your pick gets a marker/ring. Everyone can see who has voted (✋) but not whom.

**Sound** — Web Audio synthesis only: `sfx.fart() drumroll() busted() sneak() ding() tick() pop() fanfare()`
plus `sfx.unlock()` (call on first user gesture) and `sfx.muted` (toggle in header, remembered in
localStorage inside try/catch). Your turn also calls `navigator.vibrate` where available. Tick on each of the
last 5 seconds of any timer.

**Engineering.** Build the scene once per phase/round and then only update classes/attributes/text —
unrelated updates (chat, votes, reconnects) must not restart animations or rebuild characters. Keep every
existing client behaviour (sessions, reload fix, reconnect banner, inline errors, input/caret preservation,
chat). Replace the global busy lock (it swallowed a quick second tap) with a per-control lock.
prefers-reduced-motion: no shake/confetti/curtain motion. Layout: 2–8 players + Biscuit readable at 375 px
portrait; below the scene: descriptions list, chat, board, controls; at ≥ 700 px wide, scene left and panel
right.
