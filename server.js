import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import * as game from './game.js'

const PORT = Number(process.env.PORT) || 3000
const TIME_SCALE = Number(process.env.TIME_SCALE) || 1
const INDEX = path.join(import.meta.dirname, 'public', 'index.html')
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'

// code -> { room, conns: Map<playerId, Set<held res>>, gone: Map<playerId, disconnect timer>, v: version, timer, idle }
const rooms = new Map()

const fail = (status, msg) => { throw Object.assign(new Error(msg), { status }) }

function send(res, status, body) {
  if (res.headersSent) return
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = ''
    req.setEncoding('utf8')
    req.on('data', c => { if (s.length <= 4096) s += c }) // keep draining past the cap so we can still answer 400
    req.on('error', reject)
    req.on('end', () => {
      let b
      const big = Buffer.byteLength(s) > 4096
      try { b = !big && JSON.parse(s) } catch {}
      if (b && typeof b === 'object' && !Array.isArray(b)) resolve(b)
      else reject(new Error(big ? 'Body too large' : 'Bad JSON'))
    })
  })
}

// One event per response, then close: buffering proxies (Cloudflare quick tunnels, some corporate
// networks) hold an open stream back forever, but always deliver a finished response.
// EventSource reconnects after `retry` ms and sends Last-Event-ID, so nothing is missed.
const event = (entry, id) => `retry: 100\nid: ${entry.v}\ndata: ${JSON.stringify(game.view(entry.room, id, Date.now()))}\n\n`

function broadcast(entry) {
  for (const [id, set] of entry.conns) {
    if (!set.size) continue
    const msg = event(entry, id)
    for (const res of set) { set.delete(res); res.end(msg) }
  }
}

// Call after every change: re-arm the room's one timer, then push views.
// tick() ignores early fires, and the next update() re-arms, so stale timers are harmless.
function update(entry) {
  entry.v++
  clearTimeout(entry.timer)
  const { room } = entry
  if (room.deadline) entry.timer = setTimeout(() => {
    try { game.tick(room, Date.now()); update(entry) } catch (e) { console.error(e) }
  }, room.deadline - Date.now())
  broadcast(entry)
}

const findRoom = code => rooms.get(String(code ?? '').trim().toUpperCase())

async function api(route, b) {
  const now = Date.now()
  if (route === 'create') {
    if (rooms.size >= 5000) fail(503, 'Server is full, try again later') // keeps the 160k code space sparse so the loop below ends
    let code
    do code = Array.from({ length: 4 }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join('')
    while (rooms.has(code))
    const { room, player } = game.createRoom(code, b.name, now, { timeScale: TIME_SCALE })
    rooms.set(code, { room, conns: new Map(), gone: new Map(), v: 0, timer: null, idle: now })
    return { code, token: player.token, id: player.id }
  }
  const entry = findRoom(b.code)
  if (route === 'join') {
    if (!entry) fail(400, 'No room with that code')
    const p = game.join(entry.room, b.name, now)
    update(entry)
    return { code: entry.room.code, token: p.token, id: p.id }
  }
  if (route === 'action') {
    const p = entry?.room.players.find(p => p.token === b.token)
    if (!p) fail(403, 'Unknown player')
    game.act(entry.room, p.id, b, now)
    update(entry)
    return { ok: true }
  }
  fail(404, 'Not found')
}

const GRACE = 6000 // no request for this long = disconnected (covers reconnect gaps and brief signal loss)
const HOLD = 25000 // an unchanged view is held back at most this long

// Long-poll over SSE: answer at once if the client is behind, else hold until the next update().
function events(req, res, q) {
  const entry = findRoom(q.get('code'))
  const p = entry?.room.players.find(p => p.token === q.get('token'))
  if (!p) return send(res, 404, { error: 'Not found' })
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  const { room, conns, gone } = entry
  if (!conns.has(p.id)) conns.set(p.id, new Set())
  const set = conns.get(p.id)
  clearTimeout(gone.get(p.id)) // any request = still here; the last response's 'close' re-arms it
  if (!p.connected) { game.setConnected(room, p.id, true, Date.now()); update(entry) }
  if (req.headers['last-event-id'] !== String(entry.v)) res.end(event(entry, p.id)) // behind (or first load)
  else set.add(res)
  // also bounds half-open sockets. Leave the set first, like broadcast(): under backpressure 'close' comes late,
  // and a second end() with data emits an unhandled 'error' that kills the process.
  const hold = setTimeout(() => { set.delete(res); res.writableEnded || res.end(': ping\n\n') }, HOLD)
  res.on('close', () => {
    clearTimeout(hold)
    set.delete(res)
    clearTimeout(gone.get(p.id))
    gone.set(p.id, setTimeout(() => {
      if (set.size || !p.connected || rooms.get(room.code) !== entry) return
      try { game.setConnected(room, p.id, false, Date.now()); update(entry) } catch (e) { console.error(e) }
    }, GRACE))
  })
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x')
    if (req.method === 'GET' && url.pathname === '/') {
      const html = await readFile(INDEX).catch(() => null)
      if (!html) return send(res, 404, { error: 'public/index.html not found' })
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(html)
    }
    if (req.method === 'GET' && url.pathname === '/events') return events(req, res, url.searchParams)
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) return send(res, 200, await api(url.pathname.slice(5), await readBody(req)))
    send(res, 404, { error: 'Not found' })
  } catch (e) {
    send(res, e.status || 400, { error: e.message || 'Bad request' })
  }
})

// Drop rooms that have had nobody connected for 30 min.
setInterval(() => {
  const now = Date.now()
  for (const [code, entry] of rooms) {
    if (entry.room.players.some(p => p.connected)) entry.idle = now
    else if (now - entry.idle > 30 * 60_000) { clearTimeout(entry.timer); rooms.delete(code) }
  }
}, 5 * 60_000)

server.listen(PORT, '0.0.0.0', () => {
  console.log(`http://localhost:${PORT}`)
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list) if (a.family === 'IPv4' && !a.internal) console.log(`http://${a.address}:${PORT}`)
  console.log(`Testing with many tabs? A browser allows only 6 connections per host, so open at most 5 players per address (mix http://localhost:${PORT}, http://127.0.0.1:${PORT}, the LAN URL).`)
})
