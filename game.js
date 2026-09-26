// Pure game logic: no I/O. `now` is always passed in; randomness comes from room.rand.
import BOARDS from './boards.js'

const MIN_PLAYERS = 2, MAX_PLAYERS = 8, ROUNDS = [5, 8, 12]
const SECS = { whiff: 8, describe: 30, vote: 90, lastgasp: 15, reveal: 15 }

const need = (ok, msg) => { if (!ok) throw new Error(msg) }
const byId = (room, id) => room.players.find(p => p.id === id)

function text(s, max, msg) {
  s = typeof s === 'string' ? s.replace(/\p{Cf}/gu, '').trim() : '' // drop zero-width/bidi chars: no invisible lookalike names or ban dodges
  need(s.length >= 1 && s.length <= max, msg)
  return s
}

// Banned-word rule. "Strip a trailing es or s" is ambiguous for words like "pickles",
// so a word's forms are both strippings and two words match if any forms are equal.
const words = s => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/[^a-z0-9]+/).filter(Boolean)
const forms = w => [w.replace(/s$/, ''), w.replace(/es$/, '')]
export function isBanned(clue, smells) {
  const banned = new Set(smells.flatMap(words).filter(w => w.length >= 3).flatMap(forms))
  return words(clue).some(w => forms(w).some(f => banned.has(f)))
}

const roundState = () => ({ board: null, smell: null, culprit: null, order: [], turn: 0, clues: [], votes: {}, chat: [], busted: null, gasp: null, points: null })

function setPhase(room, phase, now) {
  room.phase = phase
  room.deadline = SECS[phase] ? now + SECS[phase] * 1000 * room.timeScale : null
}

export function createRoom(code, hostName, now, { timeScale = 1, rand = Math.random, boards = BOARDS } = {}) {
  const room = { code, timeScale, rand, boards, used: [], players: [], hostId: null, phase: 'lobby', round: 0, rounds: 8, deadline: null, dogScore: 0, awards: null, ...roundState() }
  const player = join(room, hostName, now)
  room.hostId = player.id
  return { room, player }
}

export function join(room, name, now) {
  name = text(name, 16, 'Name must be 1–16 characters')
  const same = room.players.find(p => p.name.toLowerCase() === name.toLowerCase())
  need(!same?.connected, 'That name is taken')
  // A mid-round seat holds secrets (smell, vote), so it can only be reclaimed between rounds.
  need(!(same?.inRound && ['whiff', 'describe', 'vote', 'lastgasp'].includes(room.phase)), 'That player is mid-round — try again after the reveal')
  if (same) { same.token = crypto.randomUUID(); return same } // reclaim: old token dies
  need(room.players.length < MAX_PLAYERS, 'Room is full')
  const p = { id: 'p' + (room.players.length + 1), token: crypto.randomUUID(), name, score: 0, connected: false, inRound: false, escapes: 0, framed: 0 }
  room.players.push(p)
  return p
}

function startRound(room, now) {
  for (const p of room.players) p.inRound = p.connected
  const ps = room.players.filter(p => p.inRound)
  if (ps.length < MIN_PLAYERS) return endGame(room, now)
  if (room.used.length >= room.boards.length) room.used = []
  const free = room.boards.map((_, i) => i).filter(i => !room.used.includes(i))
  const b = free[Math.floor(room.rand() * free.length)]
  room.used.push(b)
  const board = room.boards[b]
  const smell = Math.floor(room.rand() * board.smells.length)
  const k = Math.floor(room.rand() * (ps.length + 1)) // k === ps.length -> the Dog
  const order = ps.map(p => p.id)
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(room.rand() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  Object.assign(room, roundState(), { round: room.round + 1, board, smell, culprit: k < ps.length ? ps[k].id : 'dog', order })
  setPhase(room, 'whiff', now)
}

function nextTurn(room, clue, now) {
  room.clues.push({ id: room.order[room.turn], text: clue })
  room.turn++
  if (room.turn < room.order.length) return setPhase(room, 'describe', now)
  setPhase(room, 'vote', now)
  maybeCloseVote(room, now) // closes at once if nobody is connected
}

// Rule: closes when every *connected* participant has voted — vacuously true with nobody connected.
function maybeCloseVote(room, now) {
  if (room.players.every(p => !p.inRound || !p.connected || room.votes[p.id])) closeVote(room, now)
}

function closeVote(room, now) {
  const electorate = room.players.filter(p => p.inRound && p.id !== room.culprit)
  const hits = electorate.filter(p => room.votes[p.id] === room.culprit).length
  room.busted = hits > electorate.length / 2
  if (room.busted && room.culprit !== 'dog') setPhase(room, 'lastgasp', now)
  else reveal(room, now)
}

// The only place scoring happens; every path into 'reveal' goes through here once.
function reveal(room, now) {
  const c = room.culprit, pts = { dog: 0 }
  for (const p of room.players) if (p.inRound) pts[p.id] = 0
  for (const [voter, s] of Object.entries(room.votes)) {
    if (s === c) pts[voter]++
    else if (s !== 'dog') byId(room, s).framed++
  }
  if (!room.busted) pts[c] += 3 // c may be 'dog'
  else if (c !== 'dog' && room.gasp === room.smell) pts[c] += 2
  if (c !== 'dog' && pts[c] > 0) byId(room, c).escapes++
  for (const p of room.players) p.score += pts[p.id] ?? 0
  room.dogScore += pts.dog
  room.points = pts
  setPhase(room, 'reveal', now)
}

function endGame(room, now) {
  const all = [...room.players.map(p => [p.id, p.score]), ['dog', room.dogScore]]
  const top = Math.max(...all.map(a => a[1]))
  const best = k => { let b = null; for (const p of room.players) if (p[k] > (b ? b[k] : 0)) b = p; return b ? b.id : null }
  room.awards = { winners: all.filter(a => a[1] === top).map(a => a[0]), deadly: best('escapes'), framed: best('framed') }
  setPhase(room, 'over', now)
}

export function act(room, playerId, action, now) {
  const me = byId(room, playerId)
  need(me, 'Unknown player')
  const a = action ?? {}
  const host = me.id === room.hostId
  switch (a.type) {
    case 'settings':
      need(host && room.phase === 'lobby', 'Only the host can change settings in the lobby')
      need(ROUNDS.includes(a.rounds), 'Rounds must be 5, 8 or 12')
      room.rounds = a.rounds
      return
    case 'start':
      need(host && room.phase === 'lobby', 'Only the host can start from the lobby')
      need(room.players.filter(p => p.connected).length >= MIN_PLAYERS, 'Need at least 2 players')
      return startRound(room, now)
    case 'clue': {
      need(room.phase === 'describe' && room.order[room.turn] === me.id, 'Not your turn')
      const clue = text(a.text, 30, 'Clue must be 1–30 characters')
      need(!isBanned(clue, room.board.smells), 'That word is on the board — describe it another way')
      return nextTurn(room, clue, now)
    }
    case 'vote':
      need(room.phase === 'vote', 'Voting is closed')
      need(me.inRound, "Spectators can't vote")
      need(a.suspect !== me.id, "You can't vote for yourself")
      need(a.suspect === 'dog' || byId(room, a.suspect)?.inRound, 'Pick another player or the Dog')
      room.votes[me.id] = a.suspect
      return maybeCloseVote(room, now)
    case 'chat':
      need(room.phase === 'vote' && me.inRound, 'Chat is open to players during voting')
      room.chat.push({ id: me.id, text: text(a.text, 120, 'Message must be 1–120 characters') })
      if (room.chat.length > 50) room.chat.shift()
      return
    case 'gasp':
      need(room.phase === 'lastgasp' && room.culprit === me.id, 'Not your Last Gasp')
      need(Number.isInteger(a.index) && a.index >= 0 && a.index < room.board.smells.length, 'Pick a smell on the board')
      room.gasp = a.index
      return reveal(room, now)
    case 'next':
      need(host && room.phase === 'reveal', 'Only the host can skip ahead')
      return afterReveal(room, now)
    case 'again':
      need(host && room.phase === 'over', 'Only the host can restart')
      for (const p of room.players) Object.assign(p, { score: 0, escapes: 0, framed: 0, inRound: false })
      Object.assign(room, roundState(), { round: 0, dogScore: 0, awards: null })
      return setPhase(room, 'lobby', now)
    default:
      need(false, 'Unknown action')
  }
}

function afterReveal(room, now) {
  if (room.round >= room.rounds) endGame(room, now)
  else startRound(room, now)
}

export function tick(room, now) {
  if (!room.deadline || now < room.deadline) return
  if (room.phase === 'whiff') setPhase(room, 'describe', now)
  else if (room.phase === 'describe') nextTurn(room, null, now)
  else if (room.phase === 'vote') closeVote(room, now)
  else if (room.phase === 'lastgasp') reveal(room, now)
  else if (room.phase === 'reveal') afterReveal(room, now)
}

export function setConnected(room, playerId, on, now) {
  const p = byId(room, playerId)
  if (!p) return
  p.connected = on
  // Also covers "host left while nobody else was here": the next arrival takes over.
  if (!byId(room, room.hostId)?.connected) room.hostId = room.players.find(q => q.connected)?.id ?? room.hostId
  if (room.phase === 'vote') maybeCloseVote(room, now)
}

export function view(room, playerId, now) {
  const me = byId(room, playerId)
  const { phase } = room
  const done = phase === 'reveal' || phase === 'over'
  const outed = done || phase === 'lastgasp'
  const role = phase === 'lobby' || phase === 'over' ? null
    : !me?.inRound ? 'spectator' : me.id === room.culprit ? 'farter' : 'sniffer'
  return {
    code: room.code, now, you: playerId, hostId: room.hostId,
    phase, round: room.round, rounds: room.rounds, deadline: room.deadline,
    players: room.players.map(({ id, name, score, connected, inRound }) => ({ id, name, score, connected, inRound })),
    dog: { name: 'Biscuit', score: room.dogScore },
    board: room.board && { theme: room.board.theme, smells: room.board.smells },
    role,
    smell: done || role === 'sniffer' ? room.smell : null,
    order: room.order, turn: room.turn, clues: room.clues,
    voted: Object.keys(room.votes), myVote: room.votes[playerId] ?? null,
    chat: room.chat,
    culprit: outed ? room.culprit : null,
    votes: done ? room.votes : null,
    busted: outed ? room.busted : null,
    gasp: done ? room.gasp : null,
    points: done ? room.points : null,
    awards: phase === 'over' ? room.awards : null,
  }
}
