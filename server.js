const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const DIR = __dirname;

const FOODS = [
  ['strawberry', '🍓', '草莓'], ['pizza', '🍕', '披萨'], ['burger', '🍔', '汉堡'],
  ['fries', '🍟', '薯条'], ['donut', '🍩', '甜甜圈'], ['cookie', '🍪', '曲奇'],
  ['lollipop', '🍭', '棒棒糖'], ['grape', '🍇', '葡萄'], ['watermelon', '🍉', '西瓜'],
  ['banana', '🍌', '香蕉'], ['cherry', '🍒', '樱桃'], ['avocado', '🥑', '牛油果'],
  ['cupcake', '🧁', '纸杯蛋糕'], ['choco', '🍫', '巧克力'], ['popcorn', '🍿', '爆米花'],
  ['carrot', '🥕', '胡萝卜'],
].map(([id, emoji, name]) => ({ id, emoji, name }));

const AVATARS = ['🐶', '🐱', '🐼', '🦊', '🐯', '🐵', '🐷', '🐸', '🐰', '🦁', '🐨', '🐙', '🐳', '🦄', '⭐', '👾'];

const players = new Map(); // id -> {id,name,avatar,score}
const sockets = new Set(); // {ws, pid}

const round = {
  n: 0, phase: 'idle', target: null, startAt: 0, left: 0,
  winner: null, results: [], wrong: [], finished: false, timer: null, order: [],
};

function shuffleArr(a) {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

function snapshot() {
  return {
    phase: round.phase, n: round.n, target: round.target, left: round.left,
    winner: round.winner, results: round.results, wrong: round.wrong, order: round.order,
    players: [...players.values()].map(p => ({ id: p.id, name: p.name, avatar: p.avatar, score: p.score })),
    ts: Date.now(),
  };
}

function broadcast() {
  const msg = JSON.stringify({ type: 'state', payload: snapshot() });
  for (const s of sockets) {
    try { if (s.ws.readyState === 1) s.ws.send(msg); } catch (e) { /* ignore */ }
  }
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function sendFile(res, rel, type) {
  fs.readFile(path.join(DIR, rel), (err, buf) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

function readBody(req, cb) {
  if (!req || typeof req.on !== 'function') { try { cb({}); } catch (e) {} return; }
  let data = '';
  req.on('data', c => { data += c; if (data.length > 1e6) req.destroy(); });
  req.on('end', () => {
    try { cb(JSON.parse(data || '{}')); } catch (e) { cb({}); }
  });
}

function startRound(targetId) {
  if (round.timer) { clearTimeout(round.timer); round.timer = null; }
  const target = FOODS.find(f => f.id === targetId) || FOODS[Math.floor(Math.random() * FOODS.length)];
  round.n += 1;
  round.phase = 'preparing';
  round.target = { id: target.id, emoji: target.emoji, name: target.name };
  round.startAt = 0; round.left = 0; round.winner = null; round.results = []; round.wrong = []; round.finished = false;
  round.order = FOODS.map(f => f.id);
  broadcast();

  setTimeout(() => {
    if (round.phase !== 'preparing') return;
    round.phase = 'count';
    let c = 3;
    round.left = c;
    broadcast();
    const tick = () => {
      if (round.phase !== 'count') return;
      c -= 1;
      round.left = c;
      if (c > 0) {
        broadcast();
        setTimeout(tick, 1000);
      } else {
        round.phase = 'running';
        round.startAt = Date.now();
        round.left = 0;
        round.order = shuffleArr(FOODS.map(f => f.id));
        broadcast();
      }
    };
    setTimeout(tick, 1000);
  }, 700);
}

function finishRound() {
  if (round.finished) return;
  round.finished = true;
  const sorted = [...round.results].sort((a, b) => a.t - b.t);
  sorted.forEach((r, i) => {
    const p = players.get(r.pid);
    if (!p) return;
    r.rank = i + 1;
    if (i === 0) p.score += 3;
    else if (i === 1) p.score += 2;
    else if (i === 2) p.score += 1;
  });
  round.phase = 'result';
  broadcast();
}

function handleTap(pid, foodId) {
  const p = players.get(pid);
  if (!p) return { ok: false, reason: 'no-player' };
  if (round.phase !== 'running') return { ok: false, reason: 'not-running' };
  const targetId = round.target && round.target.id;
  const t = Date.now() - round.startAt;

  if (foodId !== targetId) {
    if (!round.wrong.includes(pid)) round.wrong.push(pid);
    broadcast();
    return { ok: false, reason: 'wrong', t };
  }
  if (round.results.some(r => r.pid === pid)) return { ok: false, reason: 'dup' };

  const entry = { pid, name: p.name, avatar: p.avatar, t };
  round.results.push(entry);
  if (!round.winner) {
    round.winner = { pid, name: p.name, avatar: p.avatar, t };
    round.timer = setTimeout(finishRound, 2600);
  }
  broadcast();
  return { ok: true, t, first: round.results.length === 1 };
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;

  if (req.method === 'GET' && (p === '/' || p === '/play')) return sendFile(res, 'play.html', 'text/html; charset=utf-8');
  if (req.method === 'GET' && p === '/host') return sendFile(res, 'host.html', 'text/html; charset=utf-8');
  if (req.method === 'GET' && p === '/api/state') return sendJson(res, 200, snapshot());
  if (req.method === 'GET' && p === '/api/config') {
    return sendJson(res, 200, { foods: FOODS, avatars: AVATARS, playerCount: players.size });
  }

  if (req.method === 'GET' && p === '/api/qr') {
    const host = (req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0];
    const proto = req.headers['x-forwarded-proto'] || 'http';
    const joinUrl = `${proto}://${host}/play`;
    QRCode.toString(joinUrl, { type: 'svg', margin: 1, width: 512, color: { dark: '#43264A', light: '#ffffff' } })
      .then(svg => {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' });
        res.end(svg);
      })
      .catch(() => { res.writeHead(500); res.end('qr error'); });
    return;
  }

  if (req.method === 'POST' && p === '/api/join') {
    return readBody(req, b => {
      const name = String(b.name || '').trim().slice(0, 12) || '无名侠';
      const avatar = AVATARS.includes(b.avatar) ? b.avatar : AVATARS[Math.floor(Math.random() * AVATARS.length)];
      const id = crypto.randomBytes(8).toString('hex');
      players.set(id, { id, name, avatar, score: 0 });
      broadcast();
      sendJson(res, 200, { id, name, avatar, playerCount: players.size });
    });
  }

  if (req.method === 'POST' && p === '/api/tap') {
    return readBody(req, b => {
      const out = handleTap(String(b.pid || ''), String(b.food || ''));
      sendJson(res, 200, out);
    });
  }

  if (req.method === 'POST' && p === '/api/host/start') {
    return readBody(req, b => {
      startRound(b.target || null);
      sendJson(res, 200, { ok: true });
    });
  }

  if (req.method === 'POST' && p === '/api/host/reset') {
    return readBody(req, () => {
      if (round.timer) clearTimeout(round.timer);
      round.n = 0; round.phase = 'idle'; round.target = null; round.startAt = 0; round.left = 0;
      round.winner = null; round.results = []; round.wrong = []; round.finished = false; round.timer = null;
      for (const pl of players.values()) pl.score = 0;
      players.clear();
      broadcast();
      sendJson(res, 200, { ok: true });
    });
  }

  if (req.method === 'POST' && p === '/api/host/clear') {
    return readBody(req, () => {
      if (round.timer) clearTimeout(round.timer);
      round.phase = 'idle'; round.target = null; round.winner = null; round.results = []; round.wrong = []; round.finished = false; round.timer = null;
      for (const pl of players.values()) pl.score = 0;
      players.clear();
      broadcast();
      sendJson(res, 200, { ok: true });
    });
  }

  res.writeHead(404); res.end('not found');
});

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws) => {
  const rec = { ws, pid: null };
  sockets.add(rec);
  try { ws.send(JSON.stringify({ type: 'state', payload: snapshot() })); } catch (e) {}
  ws.on('message', raw => {
    try {
      const m = JSON.parse(raw.toString());
      if (m.type === 'hello' && m.pid) rec.pid = String(m.pid);
    } catch (e) {}
  });
  ws.on('close', () => sockets.delete(rec));
  ws.on('error', () => sockets.delete(rec));
});
setInterval(() => {
  for (const s of sockets) { try { if (s.ws.readyState === 1) s.ws.ping(); } catch (e) {} }
}, 20000);

server.listen(PORT, '0.0.0.0', () => console.log(`抢糖大作战 server on ${PORT}`));
