import test from 'node:test'
import assert from 'node:assert/strict'
import { createRoom, join, act, tick, setConnected, view, isBanned } from './game.js'

const ZERO = () => 0 // board 0, smell 0, culprit = first participant, order p2,p3,..,p1
const DOG = () => 0.999 // last board, smell 11, culprit = Dog, order unshuffled

// n connected players in a lobby at t=0
function setup(n, rand = ZERO, opts = {}) {
  const { room, player } = createRoom('BCDF', 'P1', 0, { rand, ...opts })
  const ps = [player]
  for (let i = 2; i <= n; i++) ps.push(join(room, 'P' + i, 0))
  for (const p of ps) setConnected(room, p.id, true, 0)
  return { room, ids: ps.map(p => p.id), ps }
}

// start, then let whiff and every describe turn time out
function toVote(room) {
  act(room, room.hostId, { type: 'start' }, 0)
  while (room.phase !== 'vote') tick(room, room.deadline)
}

function voteAndClose(room, votes) {
  for (const [id, s] of Object.entries(votes)) act(room, id, { type: 'vote', suspect: s }, room.deadline - 1)
  if (room.phase === 'vote') tick(room, room.deadline)
}

test('busted needs a strict majority of the electorate', () => {
  const cases = [
    // [n, rand, votes (voter -> suspect), busted]
    [2, ZERO, { p2: 'p1' }, true],
    [2, ZERO, { p2: 'dog' }, false],
    [3, ZERO, { p2: 'p1', p3: 'dog' }, false],
    [3, ZERO, { p2: 'p1', p3: 'p1' }, true],
    [5, ZERO, { p2: 'p1', p3: 'p1', p4: 'dog', p5: 'dog' }, false],
    [5, ZERO, { p2: 'p1', p3: 'p1', p4: 'p1' }, true],
    [2, DOG, { p1: 'dog' }, false],
    [2, DOG, { p1: 'dog', p2: 'dog' }, true],
    [3, DOG, { p1: 'dog', p2: 'p1' }, false],
    [3, DOG, { p1: 'dog', p2: 'dog' }, true],
    [5, DOG, { p1: 'dog', p2: 'dog', p3: 'p1' }, false],
    [5, DOG, { p1: 'dog', p2: 'dog', p3: 'dog' }, true],
  ]
  for (const [n, rand, votes, busted] of cases) {
    const { room } = setup(n, rand)
    toVote(room)
    voteAndClose(room, votes)
    assert.equal(room.busted, busted, `${n} players, culprit ${room.culprit}, ${JSON.stringify(votes)}`)
    assert.equal(room.phase, busted && room.culprit !== 'dog' ? 'lastgasp' : 'reveal')
  }
})

test('scoring outcomes', () => {
  // good nose +1 each, busted Farter guesses wrong -> 0
  let { room } = setup(3)
  toVote(room)
  voteAndClose(room, { p2: 'p1', p3: 'p1' })
  act(room, 'p1', { type: 'gasp', index: 5 }, room.deadline - 1)
  assert.deepEqual(room.points, { dog: 0, p1: 0, p2: 1, p3: 1 })
  assert.equal(room.players[0].escapes, 0)

  // Last Gasp hit +2
  ;({ room } = setup(3))
  toVote(room)
  voteAndClose(room, { p2: 'p1', p3: 'p1' })
  act(room, 'p1', { type: 'gasp', index: room.smell }, room.deadline - 1)
  assert.deepEqual(room.points, { dog: 0, p1: 2, p2: 1, p3: 1 })
  assert.equal(room.players[0].escapes, 1)

  // busted, no guess (timer) -> 0
  ;({ room } = setup(3))
  toVote(room)
  voteAndClose(room, { p2: 'p1', p3: 'p1' })
  tick(room, room.deadline)
  assert.equal(room.phase, 'reveal')
  assert.equal(room.gasp, null)
  assert.equal(room.points.p1, 0)

  // escape +3, innocent votes count as framed
  ;({ room } = setup(3))
  toVote(room)
  voteAndClose(room, { p2: 'p3', p3: 'dog', p1: 'p3' })
  assert.deepEqual(room.points, { dog: 0, p1: 3, p2: 0, p3: 0 })
  assert.equal(room.players[0].escapes, 1)
  assert.equal(room.players[2].framed, 2)

  // Dog escapes +3, a correct Dog vote still +1
  ;({ room } = setup(3, DOG))
  toVote(room)
  voteAndClose(room, { p1: 'dog', p2: 'p3', p3: 'p1' })
  assert.deepEqual(room.points, { dog: 3, p1: 1, p2: 0, p3: 0 })
  assert.equal(room.dogScore, 3)

  // Dog busted -> no Last Gasp, voters +1
  ;({ room } = setup(2, DOG))
  toVote(room)
  voteAndClose(room, { p1: 'dog', p2: 'dog' })
  assert.deepEqual(room.points, { dog: 0, p1: 1, p2: 1 })
})

test('scoring is applied exactly once', () => {
  const { room } = setup(2)
  toVote(room)
  voteAndClose(room, { p2: 'dog' })
  const scores = () => room.players.map(p => p.score)
  assert.deepEqual(scores(), [3, 0])
  tick(room, room.deadline - 1) // early fire: no-op
  assert.throws(() => act(room, 'p1', { type: 'gasp', index: 0 }, 0))
  tick(room, room.deadline) // -> round 2
  assert.equal(room.phase, 'whiff')
  assert.deepEqual(scores(), [3, 0])
})

test('banned-word rule', () => {
  const smells = ['Nachos', 'Hot Dog', 'Jalapeno', 'Ox Tail', 'Pickles', 'Crème Brûlée', 'A', 'B', 'C', 'D', 'E', 'F']
  for (const s of ['nacho', 'NACHOS!', 'a hot-dog', 'dogs', 'jalapeño', 'pickle', 'creme', 'brulee', 'tails'])
    assert.ok(isBanned(s, smells), s)
  for (const s of ['ox', 'an ox', 'spicy chip', 'nach', 'x', 'hotter'])
    assert.ok(!isBanned(s, smells), s)

  // same rule and message for Farter and Sniffer
  const boards = [{ theme: 'Test', smells }]
  const { room } = setup(3, ZERO, { boards })
  act(room, 'p1', { type: 'start' }, 0)
  tick(room, room.deadline)
  assert.deepEqual(room.order, ['p2', 'p3', 'p1'])
  assert.equal(room.culprit, 'p1')
  const msg = { message: 'That word is on the board — describe it another way' }
  assert.throws(() => act(room, 'p2', { type: 'clue', text: 'Nacho' }, 1), msg)
  act(room, 'p2', { type: 'clue', text: '  cheesy ox ' }, 1)
  act(room, 'p3', { type: 'clue', text: 'crunchy' }, 1)
  assert.throws(() => act(room, 'p1', { type: 'clue', text: 'Nacho' }, 1), msg)
  assert.throws(() => act(room, 'p1', { type: 'clue', text: 'Na\u200Bcho' }, 1), msg) // invisible split can't dodge the ban
  act(room, 'p1', { type: 'clue', text: 'like a stadium' }, 1)
  assert.deepEqual(room.clues, [{ id: 'p2', text: 'cheesy ox' }, { id: 'p3', text: 'crunchy' }, { id: 'p1', text: 'like a stadium' }])
  assert.equal(room.phase, 'vote')
})

test('full round through act and tick', () => {
  const { room } = setup(3, ZERO, { timeScale: 0.5 })
  assert.throws(() => act(room, 'p2', { type: 'start' }, 0), /host/)
  act(room, 'p1', { type: 'settings', rounds: 5 }, 0)
  assert.throws(() => act(room, 'p1', { type: 'settings', rounds: 7 }, 0))
  act(room, 'p1', { type: 'start' }, 1000)
  assert.equal(room.phase, 'whiff')
  assert.equal(room.deadline, 1000 + 8 * 1000 * 0.5)
  assert.equal(room.board.theme, 'Movie Night')
  tick(room, 4999)
  assert.equal(room.phase, 'whiff')
  tick(room, 5000)
  assert.equal(room.phase, 'describe')
  assert.equal(room.deadline, 5000 + 15000)
  assert.throws(() => act(room, 'p1', { type: 'clue', text: 'hi' }, 5001), /turn/)
  assert.throws(() => act(room, 'p2', { type: 'clue', text: ' ' }, 5001))
  assert.throws(() => act(room, 'p2', { type: 'clue', text: 'x'.repeat(31) }, 5001))
  act(room, 'p2', { type: 'clue', text: 'salty crunch' }, 6000)
  assert.equal(room.deadline, 6000 + 15000)
  tick(room, 21000) // p3 says nothing
  act(room, 'p1', { type: 'clue', text: 'yummy' }, 22000)
  assert.deepEqual(room.clues.map(c => c.text), ['salty crunch', null, 'yummy'])
  assert.equal(room.phase, 'vote')
  assert.equal(room.turn, 3)
  assert.equal(room.deadline, 22000 + 45000)

  assert.throws(() => act(room, 'p2', { type: 'vote', suspect: 'p2' }, 22001), /yourself/)
  assert.throws(() => act(room, 'p2', { type: 'vote', suspect: 'p9' }, 22001))
  act(room, 'p2', { type: 'chat', text: ' it was p1 ' }, 22001)
  act(room, 'p2', { type: 'vote', suspect: 'p3' }, 22002)
  act(room, 'p2', { type: 'vote', suspect: 'p1' }, 22003) // changed mind
  act(room, 'p3', { type: 'vote', suspect: 'p1' }, 22004)
  assert.equal(room.phase, 'vote')
  act(room, 'p1', { type: 'vote', suspect: 'dog' }, 22005) // everyone voted -> closes
  assert.equal(room.phase, 'lastgasp')
  assert.equal(room.busted, true)
  assert.throws(() => act(room, 'p2', { type: 'gasp', index: 0 }, 22006))
  assert.throws(() => act(room, 'p1', { type: 'gasp', index: 12 }, 22006))
  act(room, 'p1', { type: 'gasp', index: 0 }, 23000) // Popcorn: correct
  assert.equal(room.phase, 'reveal')
  assert.deepEqual(room.chat, [{ id: 'p2', text: 'it was p1' }])
  assert.deepEqual(room.players.map(p => p.score), [2, 1, 1])
  assert.throws(() => act(room, 'p2', { type: 'next' }, 23001), /host/)
  act(room, 'p1', { type: 'next' }, 23001)
  assert.equal(room.phase, 'whiff')
  assert.equal(room.round, 2)
  assert.notEqual(room.board.theme, 'Movie Night')
  assert.deepEqual(room.chat, [])
})

test('view never leaks secrets', () => {
  const { room, ps } = setup(4, ZERO)
  const late = ps[3]
  const tokens = ps.map(p => p.token)
  const ids = ps.map(p => p.id)
  const check = () => {
    for (const id of ids) {
      const s = JSON.stringify(view(room, id, 0))
      for (const t of tokens) assert.ok(!s.includes(t), `token leaked to ${id} in ${room.phase}`)
      const v = view(room, id, 0)
      assert.deepEqual(Object.keys(v.players[0]).sort(), ['connected', 'id', 'inRound', 'name', 'score'])
      if (!['reveal', 'over'].includes(room.phase)) assert.equal(v.votes, null)
      if (!['lastgasp', 'reveal', 'over'].includes(room.phase)) assert.equal(v.culprit, null)
    }
  }
  const v = id => view(room, id, 0)
  check()
  assert.equal(v('p1').board, null)
  assert.equal(v('p1').role, null)
  act(room, 'p1', { type: 'start' }, 0)
  const spec = join(room, 'Spec', 0)
  setConnected(room, spec.id, true, 0)
  tokens.push(spec.token), ids.push(spec.id)
  for (;;) {
    check()
    if (room.phase === 'reveal') break
    if (['whiff', 'describe', 'vote'].includes(room.phase)) {
      assert.equal(v('p1').role, 'farter')
      assert.equal(v('p1').smell, null)
      assert.equal(v('p2').role, 'sniffer')
      assert.equal(v('p2').smell, room.smell)
      assert.equal(v(spec.id).role, 'spectator')
      assert.equal(v(spec.id).smell, null)
    }
    if (room.phase === 'vote') {
      act(room, 'p2', { type: 'vote', suspect: 'p1' }, 0)
      act(room, 'p3', { type: 'vote', suspect: 'p1' }, 0)
      act(room, late.id, { type: 'vote', suspect: 'p1' }, 0)
      assert.deepEqual(v('p1').voted, ['p2', 'p3', late.id])
      assert.equal(v('p2').myVote, 'p1')
      assert.equal(v('p1').myVote, null)
      assert.equal(v('p2').votes, null)
      tick(room, room.deadline)
      continue
    }
    if (room.phase === 'lastgasp') {
      for (const id of ids) {
        assert.equal(v(id).culprit, 'p1')
        assert.equal(v(id).busted, true)
        assert.equal(v(id).gasp, null)
        assert.equal(v(id).points, null)
      }
      assert.equal(v('p1').smell, null)
      assert.equal(v(spec.id).smell, null)
    }
    tick(room, room.deadline)
  }
  for (const id of ids) {
    assert.equal(v(id).smell, room.smell)
    assert.equal(v(id).culprit, 'p1')
    assert.deepEqual(v(id).votes, { p2: 'p1', p3: 'p1', [late.id]: 'p1' })
  }

  // Dog round: nobody is told it was the Dog
  const d = setup(3, DOG).room
  act(d, 'p1', { type: 'start' }, 0)
  for (const id of ['p1', 'p2', 'p3']) {
    assert.equal(view(d, id, 0).role, 'sniffer')
    assert.equal(view(d, id, 0).smell, 11)
    assert.equal(view(d, id, 0).culprit, null)
  }
})

test('late joiner is a spectator until the next round', () => {
  const { room } = setup(2)
  act(room, 'p1', { type: 'start' }, 0)
  const late = join(room, 'Late', 0)
  setConnected(room, late.id, true, 0)
  assert.equal(late.inRound, false)
  assert.equal(view(room, late.id, 0).role, 'spectator')
  while (room.phase !== 'vote') tick(room, room.deadline)
  assert.throws(() => act(room, late.id, { type: 'vote', suspect: 'p1' }, 0), /Spectators/)
  assert.throws(() => act(room, late.id, { type: 'chat', text: 'hi' }, 0))
  assert.throws(() => act(room, 'p2', { type: 'vote', suspect: late.id }, 0))
  act(room, 'p2', { type: 'vote', suspect: 'dog' }, 0)
  act(room, 'p1', { type: 'vote', suspect: 'dog' }, 0) // closes without the spectator
  assert.equal(room.phase, 'reveal')
  act(room, 'p1', { type: 'next' }, 0)
  assert.equal(late.inRound, true)
  assert.notEqual(view(room, late.id, 0).role, 'spectator')
  assert.equal(room.order.length, 3)
})

test('join: validation, reclaim by name, room full', () => {
  const { room, ps } = setup(2)
  assert.throws(() => join(room, '   ', 0), /1–16/)
  assert.throws(() => join(room, 'x'.repeat(17), 0), /1–16/)
  assert.throws(() => join(room, 42, 0), /1–16/)
  assert.throws(() => join(room, ' p2 ', 0), { message: 'That name is taken' })
  assert.throws(() => join(room, 'P\u200B2', 0), { message: 'That name is taken' }) // no invisible lookalikes
  assert.throws(() => join(room, '\u200B\u2060', 0), /1–16/)
  const oldToken = ps[1].token
  setConnected(room, 'p2', false, 0)
  const back = join(room, 'P2', 0)
  assert.equal(back.id, 'p2')
  assert.notEqual(back.token, oldToken)
  assert.equal(room.players.length, 2)
  for (let i = 3; i <= 8; i++) join(room, 'Q' + i, 0)
  assert.throws(() => join(room, 'Nine', 0), { message: 'Room is full' })
  assert.equal(join(room, 'q3', 0).id, 'p3') // reclaim still works when full (q3 never connected)
})

test('reclaim by name is blocked mid-round for participants, allowed between rounds', () => {
  const { room } = setup(3)
  act(room, 'p1', { type: 'start' }, 0)
  const late = join(room, 'Late', 0) // spectator: no secrets, reclaimable any time
  setConnected(room, 'p2', false, 0)
  for (const phase of ['whiff', 'describe', 'vote']) {
    while (room.phase !== phase) tick(room, room.deadline)
    assert.throws(() => join(room, 'p2', 0), { message: 'That player is mid-round — try again after the reveal' })
  }
  assert.equal(join(room, 'late', 0).id, late.id)
  while (room.phase !== 'reveal') tick(room, room.deadline)
  assert.equal(join(room, 'P2', 0).id, 'p2')
})

test('host handoff', () => {
  const { room } = setup(3)
  setConnected(room, 'p1', false, 0)
  assert.equal(room.hostId, 'p2')
  setConnected(room, 'p1', true, 0)
  assert.equal(room.hostId, 'p2')
  setConnected(room, 'p3', false, 0)
  assert.equal(room.hostId, 'p2')
  // host leaves an empty room: next arrival takes over
  setConnected(room, 'p1', false, 0)
  setConnected(room, 'p2', false, 0)
  assert.equal(room.hostId, 'p2')
  setConnected(room, 'p3', true, 0)
  assert.equal(room.hostId, 'p3')
})

test('vote closes early when every connected participant has voted', () => {
  const { room } = setup(3)
  toVote(room)
  act(room, 'p2', { type: 'vote', suspect: 'dog' }, 0)
  setConnected(room, 'p3', false, 0)
  assert.equal(room.phase, 'vote')
  act(room, 'p1', { type: 'vote', suspect: 'p2' }, 0)
  assert.equal(room.phase, 'reveal')

  // disconnecting the last non-voter closes it too
  const r = setup(3).room
  toVote(r)
  act(r, 'p1', { type: 'vote', suspect: 'dog' }, 0)
  act(r, 'p2', { type: 'vote', suspect: 'dog' }, 0)
  assert.equal(r.phase, 'vote')
  setConnected(r, 'p3', false, 5)
  assert.equal(r.phase, 'reveal')
  assert.equal(r.deadline, 5 + 15000)

  // nobody connected: "every connected participant has voted" holds vacuously -> closes
  const e = setup(2).room
  toVote(e)
  setConnected(e, 'p1', false, 0)
  assert.equal(e.phase, 'vote')
  setConnected(e, 'p2', false, 0)
  assert.equal(e.phase, 'reveal')

  // ...including when voting opens with nobody connected
  const z = setup(2).room
  act(z, 'p1', { type: 'start' }, 0)
  setConnected(z, 'p1', false, 0)
  setConnected(z, 'p2', false, 0)
  while (z.phase === 'whiff' || z.phase === 'describe') tick(z, z.deadline)
  assert.equal(z.phase, 'reveal')
  assert.equal(z.busted, false)
})

test('fewer than 2 connected at round start ends the game', () => {
  const { room } = setup(2)
  assert.throws(() => { setConnected(room, 'p2', false, 0); act(room, 'p1', { type: 'start' }, 0) }, /at least 2/)
  setConnected(room, 'p2', true, 0)
  toVote(room)
  voteAndClose(room, { p2: 'dog' })
  setConnected(room, 'p2', false, 0)
  tick(room, room.deadline)
  assert.equal(room.phase, 'over')
  assert.equal(room.deadline, null)
  assert.deepEqual(view(room, 'p1', 0).awards, { winners: ['p1'], deadly: 'p1', framed: null })
  assert.equal(view(room, 'p1', 0).role, null)
  assert.equal(view(room, 'p1', 0).culprit, 'p1')
})

test('awards, winners, the Dog winning, play again', () => {
  // Dog escapes every round of a 5-round game
  const { room } = setup(3, DOG)
  act(room, 'p1', { type: 'settings', rounds: 5 }, 0)
  act(room, 'p1', { type: 'start' }, 0)
  while (room.phase !== 'over') tick(room, room.deadline)
  assert.equal(room.round, 5)
  assert.equal(room.dogScore, 15)
  assert.deepEqual(view(room, 'p2', 0).awards, { winners: ['dog'], deadly: null, framed: null })
  assert.equal(new Set(room.used).size, 5)

  // play again resets everything
  assert.throws(() => act(room, 'p2', { type: 'again' }, 0))
  act(room, 'p1', { type: 'again' }, 0)
  const v = view(room, 'p1', 0)
  assert.equal(v.phase, 'lobby')
  assert.equal(v.round, 0)
  assert.equal(v.dog.score, 0)
  assert.equal(v.board, null)
  assert.equal(v.awards, null)
  assert.ok(room.players.every(p => p.score === 0 && !p.escapes && !p.framed && !p.inRound))

  // ties share the crown; award ties go to the earliest-joined player
  const r = setup(3).room
  act(r, 'p1', { type: 'settings', rounds: 5 }, 0)
  act(r, 'p1', { type: 'start' }, 0)
  while (r.phase !== 'over') {
    // rand ZERO -> p1 is always the culprit; everyone frames p2, who blames the Dog
    if (r.phase === 'vote') for (const id of r.order) act(r, id, { type: 'vote', suspect: id === 'p2' ? 'dog' : 'p2' }, 0)
    else tick(r, r.deadline)
  }
  assert.equal(r.players[0].score, 15)
  assert.deepEqual(r.awards, { winners: ['p1'], deadly: 'p1', framed: 'p2' })

  // last round: force a three-way tie (Dog included) and a framed tie
  const t = setup(2).room
  toVote(t)
  tick(t, t.deadline)
  t.round = t.rounds
  t.players[0].score = t.players[1].score = t.dogScore = 9
  t.players[0].framed = t.players[1].framed = 2
  act(t, 'p1', { type: 'next' }, 0)
  assert.equal(t.phase, 'over')
  assert.deepEqual(t.awards, { winners: ['p1', 'p2', 'dog'], deadly: 'p1', framed: 'p1' })
})

test('bad input throws readable errors', () => {
  const { room } = setup(2)
  for (const a of [null, {}, { type: 'nope' }, { type: 'vote', suspect: 'dog' }, { type: 'gasp', index: '0' }, { type: 'next' }])
    assert.throws(() => act(room, 'p1', a, 0), Error)
  assert.throws(() => act(room, 'p99', { type: 'start' }, 0), /Unknown player/)
})
