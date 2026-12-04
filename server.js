'use strict';
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { createRealm, REALM_EVENTS } = require('./realm.js');

const PORT = Number(process.env.PORT) || 3000;
const NODE_ID = process.env.NODE_ID || 'primary';
const SERVER_CAPACITY = Number(process.env.REALM_CAPACITY) || 50;
const TICK_RATE = 20;

// Optional multi-machine / multi-process federated server URLs (comma-separated)
// Example: EXTRA_SERVER_NODES="http://localhost:3001,http://localhost:3002"
const EXTRA_SERVER_NODES = String(process.env.EXTRA_SERVER_NODES || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  // Tuned for 1,000+ concurrent WebSocket players with low CPU & memory overhead
  perMessageDeflate: false,
  maxHttpBufferSize: 1e5,
  pingInterval: 25000,
  pingTimeout: 20000,
  transports: ['websocket', 'polling']
});

// Embed-friendly headers (Google Sites / external iframes)
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-cache');
  res.removeHeader('X-Frame-Options');
  next();
});
app.use(express.json({ limit: '64kb' }));

function sanitizeText(str, maxLen) {
  return String(str || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

// ============================================================================
// Email Account Authentication & Persistent Hunter Profiles
// ============================================================================
const DATA_DIR = path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const usersDb = new Map();
const authTokens = new Map();

function loadUsersDb() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(USERS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        Object.entries(parsed).forEach(([em, rec]) => usersDb.set(em, rec));
      }
    }
  } catch (err) {
    console.warn('Could not load users.json, using in-memory store:', err.message);
  }
}

let saveUsersTimer = null;
function scheduleSaveUsers() {
  if (saveUsersTimer) return;
  saveUsersTimer = setTimeout(() => {
    saveUsersTimer = null;
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      const obj = Object.fromEntries(usersDb.entries());
      fs.writeFileSync(USERS_FILE, JSON.stringify(obj, null, 2), 'utf8');
    } catch (_) { /* ignore read-only fs errors */ }
  }, 600);
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}

function issueToken(email) {
  const token = crypto.randomBytes(24).toString('hex');
  authTokens.set(token, email);
  return token;
}

function persistPlayerProgress(player) {
  if (!player || !player.email) return;
  const rec = usersDb.get(player.email);
  if (!rec) return;
  rec.score = Math.max(rec.score || 0, player.score || 0);
  rec.wood = Math.round(player.wood || 0);
  rec.coins = Math.round(player.coins || 0);
  rec.traps = Math.max(0, Math.round(player.traps ?? 3));
  rec.medkits = Math.max(0, Math.round(player.medkits ?? 2));
  rec.outfit = player.outfit || 'default';
  if (Array.isArray(player.ownedItems)) rec.ownedItems = [...player.ownedItems];
  if (Array.isArray(player.trophies)) rec.trophies = [...player.trophies];
  scheduleSaveUsers();
}

loadUsersDb();

// ============================================================================
// Permanent Private Home Hunting Land Storage (data/homes/<hash>.json)
// Everything placed on a player's Home Hunting Land stays FOREVER unless deleted!
// ============================================================================
const HOMES_DIR = path.join(DATA_DIR, 'homes');
const homeSaveTimers = new Map();
const homePendingData = new Map();

function homeEmailHash(email) {
  return crypto.createHash('sha256').update(String(email || '').trim().toLowerCase()).digest('hex').slice(0, 16);
}

function loadHomeData(email) {
  try {
    const file = path.join(HOMES_DIR, `${homeEmailHash(email)}.json`);
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (err) {
    console.warn('Could not load home land data:', err.message);
  }
  return null;
}

function saveHomeData(email, payload) {
  const hash = homeEmailHash(email);
  homePendingData.set(hash, payload);
  if (homeSaveTimers.has(hash)) return;
  const timer = setTimeout(() => {
    homeSaveTimers.delete(hash);
    const data = homePendingData.get(hash);
    homePendingData.delete(hash);
    if (!data) return;
    try {
      if (!fs.existsSync(HOMES_DIR)) fs.mkdirSync(HOMES_DIR, { recursive: true });
      fs.writeFileSync(path.join(HOMES_DIR, `${hash}.json`), JSON.stringify(data, null, 2), 'utf8');
    } catch (_) { /* ignore read-only fs errors */ }
  }, 250);
  homeSaveTimers.set(hash, timer);
}

// ============================================================================
// Multi-Server Realm Fleet (20 Sharded Servers x 50 Players = 1,000+ Capacity)
// ============================================================================
const DEFAULT_REALMS = [
  { id: 'na-east-1', name: 'NA-East #1 • Pine Valley', region: 'NA-East', mapId: 'pine' },
  { id: 'na-east-2', name: 'NA-East #2 • Rocky Peaks', region: 'NA-East', mapId: 'rocky' },
  { id: 'na-east-3', name: 'NA-East #3 • Pine Valley', region: 'NA-East', mapId: 'pine' },
  { id: 'na-east-4', name: 'NA-East #4 • Rocky Peaks', region: 'NA-East', mapId: 'rocky' },
  { id: 'na-east-5', name: 'NA-East #5 • Pine Valley', region: 'NA-East', mapId: 'pine' },
  { id: 'na-west-1', name: 'NA-West #1 • Pine Valley', region: 'NA-West', mapId: 'pine' },
  { id: 'na-west-2', name: 'NA-West #2 • Rocky Peaks', region: 'NA-West', mapId: 'rocky' },
  { id: 'na-west-3', name: 'NA-West #3 • Pine Valley', region: 'NA-West', mapId: 'pine' },
  { id: 'na-west-4', name: 'NA-West #4 • Rocky Peaks', region: 'NA-West', mapId: 'rocky' },
  { id: 'na-west-5', name: 'NA-West #5 • Pine Valley', region: 'NA-West', mapId: 'pine' },
  { id: 'eu-west-1', name: 'Europe #1 • Pine Valley', region: 'Europe', mapId: 'pine' },
  { id: 'eu-west-2', name: 'Europe #2 • Rocky Peaks', region: 'Europe', mapId: 'rocky' },
  { id: 'eu-west-3', name: 'Europe #3 • Pine Valley', region: 'Europe', mapId: 'pine' },
  { id: 'eu-west-4', name: 'Europe #4 • Rocky Peaks', region: 'Europe', mapId: 'rocky' },
  { id: 'eu-west-5', name: 'Europe #5 • Pine Valley', region: 'Europe', mapId: 'pine' },
  { id: 'ap-east-1', name: 'Asia-Pacific #1 • Pine Valley', region: 'Asia', mapId: 'pine' },
  { id: 'ap-east-2', name: 'Asia-Pacific #2 • Rocky Peaks', region: 'Asia', mapId: 'rocky' },
  { id: 'ap-east-3', name: 'Asia-Pacific #3 • Pine Valley', region: 'Asia', mapId: 'pine' },
  { id: 'peaceful-1', name: 'Peaceful #1 • Pine Sanctuary', region: 'Peaceful', mapId: 'pine', peaceful: true },
  { id: 'peaceful-2', name: 'Peaceful #2 • Alpine Sanctuary', region: 'Peaceful', mapId: 'rocky', peaceful: true }
];

const realms = new Map();
const homeRealms = new Map(); // normalized email -> private permanent Home Hunting Land realm
let overflowCount = 0;

function getFleetSummary() {
  let totalOnline = 0;
  let totalCapacity = 0;
  let activeRealms = 0;
  for (const r of realms.values()) {
    totalOnline += r.online;
    totalCapacity += r.capacity;
    if (r.online > 0) activeRealms++;
  }
  for (const h of homeRealms.values()) {
    if (h.online > 0) {
      totalOnline += h.online;
      activeRealms++;
    }
  }
  return {
    nodeId: NODE_ID,
    totalOnline,
    totalCapacity,
    activeRealms,
    totalServers: realms.size
  };
}

function registerRealm(cfg) {
  const r = createRealm(
    { ...cfg, mode: 'public', capacity: cfg.capacity || SERVER_CAPACITY },
    { io, usersDb, authTokens, persistPlayerProgress, sanitizeText, getFleetSummary, loadHomeData, saveHomeData }
  );
  realms.set(r.id, r);
  return r;
}

function getOrCreateHomeRealm(userRec) {
  const key = String(userRec.email || '').trim().toLowerCase();
  if (homeRealms.has(key)) return homeRealms.get(key);
  const hash = homeEmailHash(key);
  const r = createRealm(
    {
      id: `home-${hash}`,
      name: `${userRec.name}'s Home Land`,
      region: 'Home',
      mode: 'home',
      ownerEmail: key,
      mapId: 'pine',
      capacity: 16
    },
    { io, usersDb, authTokens, persistPlayerProgress, sanitizeText, getFleetSummary, loadHomeData, saveHomeData }
  );
  homeRealms.set(key, r);
  return r;
}

DEFAULT_REALMS.forEach(registerRealm);

function ensureOverflowCapacity() {
  let freeSlots = 0;
  for (const r of realms.values()) freeSlots += Math.max(0, r.capacity - r.online);
  if (freeSlots < 20) {
    overflowCount++;
    const mapId = overflowCount % 2 === 0 ? 'rocky' : 'pine';
    registerRealm({
      id: `overflow-${overflowCount}`,
      name: `Global Overflow #${overflowCount} • ${mapId === 'rocky' ? 'Rocky Peaks' : 'Pine Valley'}`,
      region: 'Global',
      mapId,
      capacity: SERVER_CAPACITY
    });
  }
}

function pickBestRealm(requestedId) {
  ensureOverflowCapacity();
  if (requestedId && realms.has(requestedId)) {
    const req = realms.get(requestedId);
    if (req.online < req.capacity) return req;
  }
  // Prefer a populated-but-comfortable server (between 1 and 38 players) so players meet others without crowding,
  // falling back to the first open server (NA-East #1) if the fleet is empty.
  let best = null;
  for (const r of realms.values()) {
    if (r.online >= r.capacity) continue;
    if (!best) { best = r; continue; }
    const rSweet = r.online > 0 && r.online <= Math.round(r.capacity * 0.76);
    const bSweet = best.online > 0 && best.online <= Math.round(best.capacity * 0.76);
    if (rSweet && !bSweet) best = r;
    else if (rSweet && bSweet && r.online > best.online) best = r;
  }
  return best || realms.values().next().value;
}

// ============================================================================
// REST Endpoints (Auth, Health Telemetry & Live Multi-Server Directory)
// ============================================================================
app.post('/api/auth/signup', (req, res) => {
  const rawEmail = String((req.body && req.body.email) || '').trim().toLowerCase();
  const password = String((req.body && req.body.password) || '');
  const rawName = sanitizeText((req.body && req.body.name) || '', 18);

  if (!EMAIL_RE.test(rawEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  if (usersDb.has(rawEmail)) {
    return res.status(409).json({ error: 'An account with this email already exists. Please Sign In instead.' });
  }

  const name = rawName || rawEmail.split('@')[0].replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || `Hunter_${Math.floor(100 + Math.random() * 900)}`;
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPassword(password, salt);
  const record = { email: rawEmail, name, salt, hash, score: 0, wood: 450, traps: 3, medkits: 2, createdAt: Date.now() };

  usersDb.set(rawEmail, record);
  scheduleSaveUsers();
  const token = issueToken(rawEmail);

  return res.json({
    token,
    user: { email: record.email, name: record.name, score: record.score, wood: record.wood }
  });
});

app.post('/api/auth/login', (req, res) => {
  const rawEmail = String((req.body && req.body.email) || '').trim().toLowerCase();
  const password = String((req.body && req.body.password) || '');

  if (!EMAIL_RE.test(rawEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  const record = usersDb.get(rawEmail);
  if (!record) {
    return res.status(401).json({ error: 'No account found with that email. Create an account first!' });
  }

  const candidateHash = Buffer.from(hashPassword(password, record.salt), 'hex');
  const storedHash = Buffer.from(record.hash, 'hex');
  if (candidateHash.length !== storedHash.length || !crypto.timingSafeEqual(candidateHash, storedHash)) {
    return res.status(401).json({ error: 'Incorrect password. Please try again.' });
  }

  const token = issueToken(rawEmail);
  return res.json({
    token,
    user: { email: record.email, name: record.name, score: record.score || 0, wood: record.wood ?? 450 }
  });
});

app.get('/api/auth/me', (req, res) => {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const email = authTokens.get(token);
  const record = email ? usersDb.get(email) : null;
  if (!record) return res.status(401).json({ error: 'Session expired' });
  return res.json({
    user: { email: record.email, name: record.name, score: record.score || 0, wood: record.wood ?? 450 }
  });
});

app.get('/api/servers', (req, res) => {
  const fleet = getFleetSummary();
  const servers = Array.from(realms.values()).map(r => ({
    ...r.getSummary(),
    nodeId: NODE_ID
  }));
  return res.json({
    ...fleet,
    federatedNodes: EXTRA_SERVER_NODES,
    servers
  });
});

let lastTickDurationMs = 0;
app.get('/api/health', (req, res) => {
  const mem = process.memoryUsage();
  return res.json({
    ok: true,
    ...getFleetSummary(),
    lastTickMs: +lastTickDurationMs.toFixed(2),
    rssMb: Math.round(mem.rss / 1048576),
    uptimeSec: Math.round(process.uptime())
  });
});

app.get('/healthz', (req, res) => res.status(200).send('ok'));

app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/three', express.static(path.join(__dirname, 'node_modules', 'three', 'build')));

// ============================================================================
// Socket.io Connection Router & Instant Server Switching
// ============================================================================
io.on('connection', (socket) => {
  socket.on('join', (payload) => {
    const token = payload && typeof payload.token === 'string' ? payload.token.trim() : '';
    const email = authTokens.get(token);
    const userRec = email ? usersDb.get(email) : null;
    if (!userRec) {
      socket.emit('authRequired', { error: 'Please sign in with your email to enter the forest.' });
      return;
    }

    // Leave any previous realm cleanly if re-joining
    if (socket.data.realm) {
      socket.data.realm.leaveSocket(socket, 'switch');
    }

    const requestedMode = payload && payload.mode === 'home' ? 'home' : 'public';
    const requestedId = payload && typeof payload.serverId === 'string' ? payload.serverId.trim() : '';
    if (requestedMode === 'home' || requestedId === 'home') {
      const homeRealm = getOrCreateHomeRealm(userRec);
      homeRealm.joinSocket(socket, userRec);
      return;
    }

    const targetRealm = pickBestRealm(requestedId);
    if (!targetRealm.joinSocket(socket, userRec)) {
      const fallback = pickBestRealm('');
      fallback.joinSocket(socket, userRec);
    }
  });

  socket.on('switchServer', (payload) => {
    const userRec = socket.data && socket.data.userRec;
    if (!userRec) return;
    const requestedMode = payload && payload.mode === 'home' ? 'home' : 'public';
    const requestedId = payload && typeof payload.serverId === 'string' ? payload.serverId.trim() : '';
    const currentRealm = socket.data.realm;

    if (requestedMode === 'home' || requestedId === 'home') {
      const homeRealm = getOrCreateHomeRealm(userRec);
      if (currentRealm && currentRealm.id === homeRealm.id) return;
      if (currentRealm) currentRealm.leaveSocket(socket, 'switch');
      const freshRec = usersDb.get(userRec.email) || userRec;
      homeRealm.joinSocket(socket, freshRec);
      return;
    }

    const targetRealm = (requestedId && realms.has(requestedId)) ? realms.get(requestedId) : pickBestRealm('');
    if (!targetRealm) return;
    if (currentRealm && currentRealm.id === targetRealm.id) return;
    if (targetRealm.online >= targetRealm.capacity) {
      socket.emit('serverFull', {
        serverId: targetRealm.id,
        serverName: targetRealm.name,
        message: `${targetRealm.name} is full (${targetRealm.online}/${targetRealm.capacity})!`
      });
      return;
    }
    if (currentRealm) currentRealm.leaveSocket(socket, 'switch');
    // Reload fresh persisted userRec before joining new server
    const freshRec = usersDb.get(userRec.email) || userRec;
    targetRealm.joinSocket(socket, freshRec);
  });

  // Route all 31 gameplay events directly to the socket's active server shard!
  for (let i = 0; i < REALM_EVENTS.length; i++) {
    const ev = REALM_EVENTS[i];
    socket.on(ev, (data) => {
      const realm = socket.data && socket.data.realm;
      if (realm) realm.dispatch(ev, socket, data);
    });
  }

  socket.on('disconnect', () => {
    const realm = socket.data && socket.data.realm;
    if (realm) realm.leaveSocket(socket, 'disconnect');
  });
});

// ============================================================================
// Master Staggered 20Hz Simulation Scheduler (Zero-CPU Sleep for Empty Servers)
// ============================================================================
let tickCount = 0;
setInterval(() => {
  tickCount++;
  const t0 = performance.now();
  const now = Date.now();
  for (const r of realms.values()) {
    if (r.online > 0 || tickCount % 200 === 0) r.step(tickCount, now);
  }
  for (const h of homeRealms.values()) {
    if (h.online > 0) h.step(tickCount, now);
  }
  lastTickDurationMs = performance.now() - t0;

  // Broadcast lightweight global fleet online counts every 4 seconds
  if (tickCount % (TICK_RATE * 4) === 0) {
    const fleet = getFleetSummary();
    if (fleet.totalOnline > 0) {
      for (const r of realms.values()) {
        if (r.online > 0) {
          io.to('realm:' + r.id).emit('fleetStatus', { ...fleet, server: r.getSummary() });
        }
      }
      for (const h of homeRealms.values()) {
        if (h.online > 0) {
          io.to('realm:' + h.id).emit('fleetStatus', { ...fleet, server: h.getSummary() });
        }
      }
    }
  }
}, Math.round(1000 / TICK_RATE));

server.listen(PORT, '0.0.0.0', () => {
  const fleet = getFleetSummary();
  console.log(`Wildlands Hunt Multi-Server Fleet [${NODE_ID}] running on http://localhost:${PORT} (${fleet.totalServers} servers • ${fleet.totalCapacity} player capacity)`);
});
