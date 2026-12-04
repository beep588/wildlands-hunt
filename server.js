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
// Email Account Authentication & Persistent Hunter Profiles (Disk + Vault Sync)
// ============================================================================
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const AUTH_SECRET = String(process.env.AUTH_SECRET || 'wildlands-hunt-persistent-hmac-v1-9c4e7a2b5180fd36');
const usersDb = new Map();
const authTokens = new Map();
const guestSessions = new Map(); // token -> ephemeral guest userRec (not saved to users.json)

function signHmac(dataStr) {
  return crypto.createHmac('sha256', AUTH_SECRET).update(String(dataStr)).digest('hex');
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !a.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch (_) {
    return false;
  }
}

function issueToken(email) {
  const norm = String(email || '').trim().toLowerCase();
  const b64 = Buffer.from(norm, 'utf8').toString('base64url');
  const sig = signHmac(`tok:${norm}`).slice(0, 32);
  const token = `wl1.${b64}.${sig}`;
  authTokens.set(token, norm);
  return token;
}

function verifySignedToken(token) {
  if (typeof token !== 'string' || !token.startsWith('wl1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const email = Buffer.from(parts[1], 'base64url').toString('utf8').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return null;
    const expected = signHmac(`tok:${email}`).slice(0, 32);
    if (!safeEqualHex(parts[2], expected)) return null;
    authTokens.set(token, email);
    return email;
  } catch (_) {
    return null;
  }
}

function normalizeVaultCore(rec) {
  return {
    email: String(rec.email || '').trim().toLowerCase(),
    name: sanitizeText(rec.name || 'Hunter', 18) || 'Hunter',
    salt: String(rec.salt || ''),
    hash: String(rec.hash || ''),
    score: 0, // Points start fresh each session; all items, coins, wood, outfits, trophies & Home Land stay saved!
    wood: Math.max(0, Math.round(Number(rec.wood ?? 450))),
    coins: Math.max(0, Math.round(Number(rec.coins ?? 250))),
    traps: Math.max(0, Math.round(Number(rec.traps ?? 3))),
    medkits: Math.max(0, Math.round(Number(rec.medkits ?? 2))),
    outfit: String(rec.outfit || 'default').slice(0, 32),
    ownedItems: Array.isArray(rec.ownedItems) ? rec.ownedItems.slice(0, 60).map(String) : [],
    trophies: Array.isArray(rec.trophies) ? rec.trophies.slice(0, 30).map(String) : [],
    clanTag: typeof rec.clanTag === 'string' ? rec.clanTag.slice(0, 8) : '',
    friends: Array.isArray(rec.friends) ? rec.friends.slice(0, 80).map(String) : [],
    createdAt: Number(rec.createdAt) || 1700000000000
  };
}

function buildVaultPayload(rec) {
  if (!rec || rec.isGuest || !rec.email) return null;
  if (!rec.createdAt) rec.createdAt = Date.now();
  const core = normalizeVaultCore(rec);
  return { ...core, sig: signHmac(`vault:${JSON.stringify(core)}`) };
}

function verifyVaultPayload(vault) {
  if (!vault || typeof vault !== 'object' || !vault.email || !vault.sig) return null;
  const core = normalizeVaultCore(vault);
  const expected = signHmac(`vault:${JSON.stringify(core)}`);
  if (!safeEqualHex(String(vault.sig), expected)) return null;
  return core;
}

// Optional Zero-Dependency Cloud KV Sync (Upstash Redis REST — keeps accounts forever across Render free deploys!)
const CLOUD_KV_URL = String(process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const CLOUD_KV_TOKEN = String(process.env.UPSTASH_REDIS_REST_TOKEN || '');
const HAS_CLOUD_KV = !!(CLOUD_KV_URL && CLOUD_KV_TOKEN);

async function cloudKvGet(key) {
  if (!HAS_CLOUD_KV) return null;
  try {
    const r = await fetch(`${CLOUD_KV_URL}/get/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${CLOUD_KV_TOKEN}` }
    });
    if (!r.ok) return null;
    const j = await r.json();
    return j && typeof j.result === 'string' ? JSON.parse(j.result) : null;
  } catch (_) { return null; }
}

async function cloudKvSet(key, obj) {
  if (!HAS_CLOUD_KV) return;
  try {
    await fetch(`${CLOUD_KV_URL}/set/${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${CLOUD_KV_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(JSON.stringify(obj))
    });
  } catch (_) { /* ignore transient network errors */ }
}

function sanitizeHomeBackup(homeLand) {
  if (!homeLand || typeof homeLand !== 'object') return null;
  const buildings = Array.isArray(homeLand.buildings) ? homeLand.buildings.slice(0, 600) : [];
  const traps = Array.isArray(homeLand.traps) ? homeLand.traps.slice(0, 200) : [];
  const mapId = homeLand.mapId === 'rocky' ? 'rocky' : 'pine';
  if (!buildings.length && !traps.length && mapId === 'pine') return null;
  return { mapId, buildings, traps, updatedAt: Date.now() };
}

function resolveUserByToken(token) {
  if (!token) return null;
  if (guestSessions.has(token)) return guestSessions.get(token);
  const email = authTokens.get(token) || verifySignedToken(token);
  return email ? usersDb.get(email) : null;
}

function loadUsersDb() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(USERS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        Object.entries(parsed).forEach(([em, rec]) => usersDb.set(String(em).toLowerCase(), rec));
      }
    }
  } catch (err) {
    console.warn('Could not load users.json, using in-memory store:', err.message);
  }
}

let saveUsersTimer = null;
function saveUsersNow() {
  if (saveUsersTimer) { clearTimeout(saveUsersTimer); saveUsersTimer = null; }
  const obj = Object.fromEntries(usersDb.entries());
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(USERS_FILE, JSON.stringify(obj, null, 2), 'utf8');
  } catch (_) { /* ignore read-only fs errors */ }
  if (HAS_CLOUD_KV) cloudKvSet('wildlands:users', obj);
}

function scheduleSaveUsers() {
  if (saveUsersTimer) return;
  saveUsersTimer = setTimeout(saveUsersNow, 500);
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}

function emitProfileVaultToOnline(rec) {
  if (!rec || rec.isGuest || !rec.email) return;
  const on = onlineByEmail.get(rec.email);
  if (!on) return;
  const sock = io.sockets.sockets.get(on.socketId);
  if (!sock) return;
  const vault = buildVaultPayload(rec);
  if (vault) sock.emit('profileBackup', { vault });
}

function persistPlayerProgress(player) {
  if (!player || !player.email) return;
  const rec = usersDb.get(player.email);
  if (!rec) {
    // Update in-memory guest session so switching servers keeps session progress without writing to disk!
    for (const g of guestSessions.values()) {
      if (g.email === player.email) {
        g.score = Math.max(g.score || 0, player.score || 0);
        g.wood = Math.round(player.wood || 0);
        g.coins = Math.round(player.coins || 0);
        g.traps = Math.max(0, Math.round(player.traps ?? 3));
        g.medkits = Math.max(0, Math.round(player.medkits ?? 2));
        g.outfit = player.outfit || 'default';
        if (Array.isArray(player.ownedItems)) g.ownedItems = [...player.ownedItems];
        if (Array.isArray(player.trophies)) g.trophies = [...player.trophies];
        break;
      }
    }
    return;
  }
  // Points don't need to save; persist all inventory, coins, wood, outfits, upgrades & trophies!
  rec.score = 0;
  rec.wood = Math.round(player.wood || 0);
  rec.coins = Math.round(player.coins || 0);
  rec.traps = Math.max(0, Math.round(player.traps ?? 3));
  rec.medkits = Math.max(0, Math.round(player.medkits ?? 2));
  rec.outfit = player.outfit || 'default';
  if (Array.isArray(player.ownedItems)) rec.ownedItems = [...player.ownedItems];
  if (Array.isArray(player.trophies)) rec.trophies = [...player.trophies];
  scheduleSaveUsers();
  emitProfileVaultToOnline(rec);
}

loadUsersDb();
if (HAS_CLOUD_KV) {
  (async () => {
    const cloudUsers = await cloudKvGet('wildlands:users');
    if (cloudUsers && typeof cloudUsers === 'object') {
      Object.entries(cloudUsers).forEach(([em, rec]) => {
        const k = String(em).toLowerCase();
        if (!usersDb.has(k)) usersDb.set(k, rec);
      });
      console.log(`Cloud KV hydrated ${usersDb.size} hunter accounts!`);
    }
    const cloudClans = await cloudKvGet('wildlands:clans');
    if (cloudClans && typeof cloudClans === 'object') {
      Object.entries(cloudClans).forEach(([tag, rec]) => {
        if (rec && rec.tag && !clansDb.has(tag.toUpperCase())) clansDb.set(tag.toUpperCase(), rec);
      });
    }
  })();
}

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

function saveHomeDataNow(email, payload) {
  if (!email || String(email).startsWith('guest:')) return;
  const norm = String(email).trim().toLowerCase();
  const hash = homeEmailHash(norm);
  if (homeSaveTimers.has(hash)) {
    clearTimeout(homeSaveTimers.get(hash));
    homeSaveTimers.delete(hash);
  }
  homePendingData.delete(hash);
  try {
    if (!fs.existsSync(HOMES_DIR)) fs.mkdirSync(HOMES_DIR, { recursive: true });
    fs.writeFileSync(path.join(HOMES_DIR, `${hash}.json`), JSON.stringify(payload, null, 2), 'utf8');
  } catch (_) { /* ignore read-only fs errors */ }
  if (HAS_CLOUD_KV) cloudKvSet(`wildlands:home:${hash}`, payload);
}

function saveHomeData(email, payload) {
  if (!email || String(email).startsWith('guest:')) return;
  const norm = String(email).trim().toLowerCase();
  // Mirror Home Land immediately to the owner's browser vault so even Render free-tier deploys never lose builds!
  const on = onlineByEmail.get(norm);
  if (on) {
    const sock = io.sockets.sockets.get(on.socketId);
    if (sock) sock.emit('homeBackup', { email: norm, homeLand: payload });
  }
  const hash = homeEmailHash(norm);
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
    if (HAS_CLOUD_KV) cloudKvSet(`wildlands:home:${hash}`, data);
  }, 250);
  homeSaveTimers.set(hash, timer);
}

// ============================================================================
// Persistent Clans & Friends System (data/clans.json + user friends lists)
// ============================================================================
const CLANS_FILE = path.join(DATA_DIR, 'clans.json');
const clansDb = new Map(); // UPPERCASE_TAG -> { tag, name, color, leaderEmail, members: [email], createdAt }
const onlineByEmail = new Map(); // normalized email -> { socketId, realm }

function loadClansDb() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(CLANS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CLANS_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        Object.entries(parsed).forEach(([tag, rec]) => {
          if (rec && rec.tag && Array.isArray(rec.members)) clansDb.set(tag.toUpperCase(), rec);
        });
      }
    }
  } catch (err) {
    console.warn('Could not load clans.json:', err.message);
  }
}

let saveClansTimer = null;
function scheduleSaveClans() {
  if (saveClansTimer) return;
  saveClansTimer = setTimeout(() => {
    saveClansTimer = null;
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(CLANS_FILE, JSON.stringify(Object.fromEntries(clansDb.entries()), null, 2), 'utf8');
    } catch (_) { /* ignore */ }
  }, 400);
}

loadClansDb();

function ensureUserSocialFields(rec) {
  if (!rec) return;
  if (!Array.isArray(rec.friends)) rec.friends = [];
  if (!Array.isArray(rec.friendRequests)) rec.friendRequests = [];
  if (typeof rec.clanTag !== 'string') rec.clanTag = '';
}

function getClanMeta(email) {
  const rec = email ? usersDb.get(String(email).toLowerCase()) : null;
  if (!rec || !rec.clanTag) return { clanTag: '', clanColor: '' };
  const clan = clansDb.get(rec.clanTag.toUpperCase());
  return clan ? { clanTag: clan.tag, clanColor: clan.color || '#f59e0b' } : { clanTag: '', clanColor: '' };
}

function areAllies(emailA, emailB) {
  if (!emailA || !emailB) return false;
  const a = String(emailA).toLowerCase();
  const b = String(emailB).toLowerCase();
  if (a === b) return true;
  const recA = usersDb.get(a);
  const recB = usersDb.get(b);
  if (!recA || !recB) return false;
  if (recA.clanTag && recB.clanTag && recA.clanTag.toUpperCase() === recB.clanTag.toUpperCase()) return true;
  if (Array.isArray(recA.friends) && recA.friends.includes(b)) return true;
  return false;
}

function findUserByQuery(query) {
  const raw = String(query || '').trim().toLowerCase();
  if (!raw) return null;
  if (usersDb.has(raw)) return usersDb.get(raw);
  for (const rec of usersDb.values()) {
    if (String(rec.name || '').trim().toLowerCase() === raw) return rec;
  }
  return null;
}

function buildSocialPayload(userRec, activeRealm, socketId) {
  ensureUserSocialFields(userRec);
  const friends = userRec.friends
    .map(em => {
      const f = usersDb.get(em);
      if (!f) return null;
      const on = onlineByEmail.get(em);
      const cm = getClanMeta(em);
      return {
        email: em,
        name: f.name,
        score: Math.round(f.score || 0),
        clanTag: cm.clanTag,
        clanColor: cm.clanColor,
        online: !!on,
        serverId: on && on.realm ? on.realm.id : '',
        serverName: on && on.realm ? on.realm.name : 'Offline',
        serverMode: on && on.realm ? on.realm.mode : ''
      };
    })
    .filter(Boolean)
    .sort((a, b) => Number(b.online) - Number(a.online) || b.score - a.score);

  const requests = userRec.friendRequests
    .map(em => {
      const r = usersDb.get(em);
      if (!r) return null;
      const cm = getClanMeta(em);
      return { email: em, name: r.name, score: Math.round(r.score || 0), clanTag: cm.clanTag };
    })
    .filter(Boolean);

  let myClan = null;
  if (userRec.clanTag && clansDb.has(userRec.clanTag.toUpperCase())) {
    const c = clansDb.get(userRec.clanTag.toUpperCase());
    let totalScore = 0;
    const members = c.members
      .map(em => {
        const m = usersDb.get(em);
        if (!m) return null;
        totalScore += Math.round(m.score || 0);
        const on = onlineByEmail.get(em);
        return {
          email: em,
          name: m.name,
          score: Math.round(m.score || 0),
          online: !!on,
          serverName: on && on.realm ? on.realm.name : 'Offline',
          isLeader: em === c.leaderEmail
        };
      })
      .filter(Boolean)
      .sort((a, b) => Number(b.online) - Number(a.online) || b.score - a.score);
    myClan = {
      tag: c.tag,
      name: c.name,
      color: c.color || '#f59e0b',
      leaderEmail: c.leaderEmail,
      totalScore,
      members
    };
  }

  const topClans = Array.from(clansDb.values())
    .map(c => {
      let totalScore = 0;
      let onlineCount = 0;
      for (const em of c.members) {
        const m = usersDb.get(em);
        if (m) totalScore += Math.round(m.score || 0);
        if (onlineByEmail.has(em)) onlineCount++;
      }
      return {
        tag: c.tag,
        name: c.name,
        color: c.color || '#f59e0b',
        memberCount: c.members.length,
        onlineCount,
        totalScore
      };
    })
    .sort((a, b) => b.totalScore - a.totalScore || b.memberCount - a.memberCount)
    .slice(0, 24);

  const serverHunters = activeRealm && typeof activeRealm.getOnlineHunters === 'function'
    ? activeRealm.getOnlineHunters(socketId).map(h => ({
      id: h.id,
      name: h.name,
      clanTag: h.clanTag || '',
      score: Math.round(h.score || 0),
      isFriend: userRec.friends.includes(h.email)
    }))
    : [];

  return {
    selfEmail: userRec.email,
    friendEmails: userRec.friends,
    clanTag: myClan ? myClan.tag : '',
    friends,
    requests,
    myClan,
    topClans,
    serverHunters
  };
}

function pushSocialToEmail(email, toastMsg = null) {
  const on = onlineByEmail.get(String(email || '').toLowerCase());
  if (!on) return;
  const sock = io.sockets.sockets.get(on.socketId);
  const rec = usersDb.get(String(email || '').toLowerCase());
  if (!sock || !rec) return;
  const payload = buildSocialPayload(rec, on.realm, sock.id);
  if (toastMsg) payload.message = toastMsg;
  sock.emit('socialState', payload);
}

function broadcastClanChat(clanTag, senderName, senderColor, text) {
  const clan = clansDb.get(String(clanTag || '').toUpperCase());
  if (!clan) return;
  const entry = {
    id: `clan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    system: false,
    isClan: true,
    name: `[${clan.tag}] ${senderName}`,
    color: clan.color || senderColor || '#c084fc',
    text,
    timestamp: Date.now()
  };
  for (const em of clan.members) {
    const on = onlineByEmail.get(em);
    if (!on) continue;
    const sock = io.sockets.sockets.get(on.socketId);
    if (sock) sock.emit('chatMessage', entry);
  }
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
    { io, usersDb, authTokens, persistPlayerProgress, sanitizeText, getFleetSummary, loadHomeData, saveHomeData, getClanMeta, areAllies, broadcastClanChat }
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
    { io, usersDb, authTokens, persistPlayerProgress, sanitizeText, getFleetSummary, loadHomeData, saveHomeData, getClanMeta, areAllies, broadcastClanChat }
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
  const guestToken = String((req.body && req.body.guestToken) || '').trim();

  if (!EMAIL_RE.test(rawEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  if (usersDb.has(rawEmail)) {
    return res.status(409).json({ error: 'An account with this email already exists. Please Sign In instead.' });
  }

  // Carry over any active Guest Mode progress seamlessly into the brand-new permanent account!
  const guestRec = guestToken && guestSessions.has(guestToken) ? guestSessions.get(guestToken) : null;
  const name = rawName || (guestRec && guestRec.name && !guestRec.name.startsWith('Guest_') ? guestRec.name : '') || rawEmail.split('@')[0].replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || `Hunter_${Math.floor(100 + Math.random() * 900)}`;
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPassword(password, salt);
  const record = {
    email: rawEmail,
    name,
    salt,
    hash,
    score: guestRec ? Math.round(guestRec.score || 0) : 0,
    wood: guestRec ? Math.round(guestRec.wood ?? 450) : 450,
    coins: guestRec ? Math.round(guestRec.coins ?? 250) : 250,
    traps: guestRec ? Math.max(0, Math.round(guestRec.traps ?? 3)) : 3,
    medkits: guestRec ? Math.max(0, Math.round(guestRec.medkits ?? 2)) : 2,
    outfit: (guestRec && guestRec.outfit) || 'default',
    ownedItems: guestRec && Array.isArray(guestRec.ownedItems) ? [...guestRec.ownedItems] : [],
    trophies: guestRec && Array.isArray(guestRec.trophies) ? [...guestRec.trophies] : [],
    friends: [],
    friendRequests: [],
    clanTag: '',
    createdAt: Date.now()
  };

  usersDb.set(rawEmail, record);
  saveUsersNow();
  const token = issueToken(rawEmail);

  return res.json({
    token,
    user: { email: record.email, name: record.name, score: record.score, wood: record.wood, coins: record.coins },
    vault: buildVaultPayload(record)
  });
});

function restoreAccountFromVault(rawEmail, vault, homeLand) {
  const verified = verifyVaultPayload(vault);
  if (!verified || verified.email !== rawEmail) return null;
  const existing = usersDb.get(rawEmail);
  let record;
  if (!existing) {
    record = {
      ...verified,
      friendRequests: []
    };
    usersDb.set(rawEmail, record);
    saveUsersNow();
  } else {
    // Merge higher progress if server was freshly rebuilt
    existing.score = Math.max(existing.score || 0, verified.score || 0);
    existing.coins = Math.max(existing.coins || 0, verified.coins || 0);
    existing.wood = Math.max(existing.wood || 0, verified.wood || 0);
    if ((!existing.ownedItems || !existing.ownedItems.length) && verified.ownedItems.length) existing.ownedItems = [...verified.ownedItems];
    if ((!existing.trophies || !existing.trophies.length) && verified.trophies.length) existing.trophies = [...verified.trophies];
    if (existing.outfit === 'default' && verified.outfit && verified.outfit !== 'default') existing.outfit = verified.outfit;
    record = existing;
    saveUsersNow();
  }
  const cleanHome = sanitizeHomeBackup(homeLand);
  if (cleanHome && !loadHomeData(rawEmail)) {
    saveHomeDataNow(rawEmail, cleanHome);
    // Evict any stale empty cached Home Realm so next visit loads the restored buildings!
    if (homeRealms.has(rawEmail)) homeRealms.delete(rawEmail);
  }
  return record;
}

app.post('/api/auth/login', (req, res) => {
  const rawEmail = String((req.body && req.body.email) || '').trim().toLowerCase();
  const password = String((req.body && req.body.password) || '');
  const backupVault = req.body && req.body.vault;
  const backupHome = req.body && req.body.homeLand;

  if (!EMAIL_RE.test(rawEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  let record = usersDb.get(rawEmail);
  if (!record && backupVault) {
    // Server disk was reset (e.g. Render free-tier deploy) — transparently restore from browser's verified vault!
    const verified = verifyVaultPayload(backupVault);
    if (verified && verified.email === rawEmail && verified.salt && verified.hash) {
      const candidateHash = Buffer.from(hashPassword(password, verified.salt), 'hex');
      const storedHash = Buffer.from(verified.hash, 'hex');
      if (candidateHash.length === storedHash.length && crypto.timingSafeEqual(candidateHash, storedHash)) {
        record = restoreAccountFromVault(rawEmail, backupVault, backupHome);
      } else {
        return res.status(401).json({ error: 'Incorrect password. Please try again.' });
      }
    }
  }
  if (!record) {
    return res.status(401).json({ error: 'No account found with that email. Create an account first!' });
  }

  const candidateHash = Buffer.from(hashPassword(password, record.salt), 'hex');
  const storedHash = Buffer.from(record.hash, 'hex');
  if (candidateHash.length !== storedHash.length || !crypto.timingSafeEqual(candidateHash, storedHash)) {
    return res.status(401).json({ error: 'Incorrect password. Please try again.' });
  }

  // If server's home land is empty but browser vault has saved builds, restore them too!
  const cleanHome = sanitizeHomeBackup(backupHome);
  if (cleanHome && !loadHomeData(rawEmail)) {
    saveHomeDataNow(rawEmail, cleanHome);
    if (homeRealms.has(rawEmail)) homeRealms.delete(rawEmail);
  }

  const token = issueToken(rawEmail);
  return res.json({
    token,
    user: { email: record.email, name: record.name, score: record.score || 0, wood: record.wood ?? 450, coins: record.coins ?? 250 },
    vault: buildVaultPayload(record),
    homeLand: loadHomeData(rawEmail) || null
  });
});

// 1-Click Portable Account + Home Land Save Code Restore (works across ANY browser/device/Render deploy!)
app.post('/api/auth/import-code', (req, res) => {
  const rawCode = String((req.body && req.body.code) || '').trim();
  if (!rawCode.startsWith('WL-SAVE-')) {
    return res.status(400).json({ error: 'Invalid Save Code (must start with WL-SAVE-).' });
  }
  try {
    const decoded = JSON.parse(Buffer.from(rawCode.slice(8), 'base64url').toString('utf8'));
    if (!decoded || !decoded.vault) {
      return res.status(400).json({ error: 'Save Code is incomplete or corrupted.' });
    }
    const verified = verifyVaultPayload(decoded.vault);
    if (!verified) {
      return res.status(401).json({ error: 'Save Code signature failed verification.' });
    }
    const record = restoreAccountFromVault(verified.email, decoded.vault, decoded.homeLand || null);
    if (!record) return res.status(400).json({ error: 'Could not restore account from Save Code.' });
    const token = issueToken(record.email);
    return res.json({
      token,
      restored: true,
      user: { email: record.email, name: record.name, score: record.score || 0, wood: record.wood ?? 450, coins: record.coins ?? 250 },
      vault: buildVaultPayload(record),
      homeLand: loadHomeData(record.email) || null
    });
  } catch (_) {
    return res.status(400).json({ error: 'Could not read Save Code — make sure you copied the whole code!' });
  }
});

app.post('/api/auth/restore', (req, res) => {
  const token = String((req.body && req.body.token) || '').trim();
  const backupVault = req.body && req.body.vault;
  const backupHome = req.body && req.body.homeLand;
  const verifiedEmail = verifySignedToken(token);
  if (!verifiedEmail || !backupVault) {
    return res.status(401).json({ error: 'Session expired' });
  }
  const record = restoreAccountFromVault(verifiedEmail, backupVault, backupHome);
  if (!record) {
    return res.status(401).json({ error: 'Could not verify saved account backup.' });
  }
  const freshToken = issueToken(record.email);
  return res.json({
    token: freshToken,
    restored: true,
    user: { email: record.email, name: record.name, score: record.score || 0, wood: record.wood ?? 450, coins: record.coins ?? 250 },
    vault: buildVaultPayload(record),
    homeLand: loadHomeData(record.email) || null
  });
});

app.post('/api/auth/guest', (req, res) => {
  const rawName = sanitizeText((req.body && req.body.name) || '', 18);
  const suffix = Math.floor(100 + Math.random() * 900);
  const name = rawName || `Guest_${suffix}`;
  const guestId = crypto.randomBytes(8).toString('hex');
  const token = 'guest_' + crypto.randomBytes(20).toString('hex');
  const record = {
    isGuest: true,
    email: `guest:${guestId}`,
    name,
    score: 0,
    wood: 450,
    coins: 250,
    traps: 3,
    medkits: 2,
    outfit: 'default',
    ownedItems: [],
    trophies: [],
    friends: [],
    friendRequests: [],
    clanTag: '',
    createdAt: Date.now()
  };
  guestSessions.set(token, record);
  // Keep guestSessions bounded if server runs for weeks
  if (guestSessions.size > 4000) {
    const oldest = guestSessions.keys().next().value;
    if (oldest) guestSessions.delete(oldest);
  }
  return res.json({
    token,
    user: { email: record.email, name: record.name, score: 0, wood: 450, isGuest: true }
  });
});

app.get('/api/auth/me', (req, res) => {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const record = resolveUserByToken(token);
  if (!record) return res.status(401).json({ error: 'Session expired' });
  return res.json({
    user: { email: record.email, name: record.name, score: record.score || 0, wood: record.wood ?? 450, coins: record.coins ?? 250, isGuest: !!record.isGuest },
    vault: record.isGuest ? null : buildVaultPayload(record),
    homeLand: record.isGuest ? null : (loadHomeData(record.email) || null)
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
    let userRec = resolveUserByToken(token);
    if (!userRec && payload && payload.vault) {
      const verifiedEmail = verifySignedToken(token);
      if (verifiedEmail) {
        userRec = restoreAccountFromVault(verifiedEmail, payload.vault, payload.homeLand);
      }
    }
    if (!userRec) {
      socket.emit('authRequired', { error: 'Please sign in or play as Guest to enter the forest.' });
      return;
    }

    // Leave any previous realm cleanly if re-joining
    if (socket.data.realm) {
      socket.data.realm.leaveSocket(socket, 'switch');
    }

    const requestedMode = payload && payload.mode === 'home' ? 'home' : 'public';
    const requestedId = payload && typeof payload.serverId === 'string' ? payload.serverId.trim() : '';
    let joinedRealm = null;
    if (requestedMode === 'home' || requestedId === 'home') {
      joinedRealm = getOrCreateHomeRealm(userRec);
      joinedRealm.joinSocket(socket, userRec);
    } else {
      const targetRealm = pickBestRealm(requestedId);
      if (targetRealm.joinSocket(socket, userRec)) {
        joinedRealm = targetRealm;
      } else {
        joinedRealm = pickBestRealm('');
        joinedRealm.joinSocket(socket, userRec);
      }
    }
    if (joinedRealm) {
      onlineByEmail.set(userRec.email, { socketId: socket.id, realm: joinedRealm });
      socket.emit('socialState', buildSocialPayload(userRec, joinedRealm, socket.id));
      // Immediately mirror latest signed account vault & Home Land backup to client on join!
      if (!userRec.isGuest) {
        const freshRec = usersDb.get(userRec.email) || userRec;
        const vault = buildVaultPayload(freshRec);
        if (vault) socket.emit('profileBackup', { vault });
        const home = loadHomeData(freshRec.email);
        if (home) socket.emit('homeBackup', { email: freshRec.email, homeLand: home });
      }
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
      onlineByEmail.set(freshRec.email, { socketId: socket.id, realm: homeRealm });
      socket.emit('socialState', buildSocialPayload(freshRec, homeRealm, socket.id));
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
    onlineByEmail.set(freshRec.email, { socketId: socket.id, realm: targetRealm });
    socket.emit('socialState', buildSocialPayload(freshRec, targetRealm, socket.id));
  });

  // === CLANS & FRIENDS SOCIAL EVENTS (Cross-Server Persistent!) ===
  socket.on('socialSync', () => {
    const rawRec = socket.data && socket.data.userRec;
    const userRec = rawRec ? (usersDb.get(rawRec.email) || rawRec) : null;
    if (!userRec) return;
    socket.emit('socialState', buildSocialPayload(userRec, socket.data.realm, socket.id));
  });

  socket.on('friendAdd', (data) => {
    const rawRec = socket.data && socket.data.userRec;
    if (rawRec && rawRec.isGuest) {
      socket.emit('socialState', { ...buildSocialPayload(rawRec, socket.data.realm, socket.id), error: 'Guest Mode cannot save permanent Friends — Sign Up free with an email to add Friends!' });
      return;
    }
    const me = rawRec ? usersDb.get(rawRec.email) : null;
    if (!me || !data || !data.query) return;
    ensureUserSocialFields(me);
    const target = findUserByQuery(data.query);
    if (!target) {
      socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), error: `No hunter found matching "${sanitizeText(data.query, 32)}". Try their exact Hunter Name or Email.` });
      return;
    }
    if (target.email === me.email) {
      socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), error: "You can't add yourself as a friend!" });
      return;
    }
    ensureUserSocialFields(target);
    if (me.friends.includes(target.email)) {
      socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), message: `${target.name} is already your friend!` });
      return;
    }
    // If they already sent us a request, accept immediately!
    if (me.friendRequests.includes(target.email)) {
      me.friendRequests = me.friendRequests.filter(e => e !== target.email);
      if (!me.friends.includes(target.email)) me.friends.push(target.email);
      if (!target.friends.includes(me.email)) target.friends.push(me.email);
      scheduleSaveUsers();
      socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), message: `🤝 You and ${target.name} are now Friends!` });
      pushSocialToEmail(target.email, `🤝 ${me.name} accepted your Friend Request!`);
      return;
    }
    if (!target.friendRequests.includes(me.email)) {
      target.friendRequests.push(me.email);
      scheduleSaveUsers();
    }
    socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), message: `📨 Friend Request sent to ${target.name}!` });
    pushSocialToEmail(target.email, `📨 ${me.name} sent you a Friend Request! Press [F] to accept.`);
  });

  socket.on('friendRespond', (data) => {
    const me = socket.data && socket.data.userRec ? usersDb.get(socket.data.userRec.email) : null;
    if (!me || !data || !data.email) return;
    ensureUserSocialFields(me);
    const fromEmail = String(data.email).trim().toLowerCase();
    me.friendRequests = me.friendRequests.filter(e => e !== fromEmail);
    const other = usersDb.get(fromEmail);
    let msg = 'Request declined.';
    if (data.accept && other) {
      ensureUserSocialFields(other);
      if (!me.friends.includes(fromEmail)) me.friends.push(fromEmail);
      if (!other.friends.includes(me.email)) other.friends.push(me.email);
      msg = `🤝 ${other.name} added to your Friends list!`;
      pushSocialToEmail(fromEmail, `🤝 ${me.name} accepted your Friend Request!`);
    }
    scheduleSaveUsers();
    socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), message: msg });
  });

  socket.on('friendRemove', (data) => {
    const me = socket.data && socket.data.userRec ? usersDb.get(socket.data.userRec.email) : null;
    if (!me || !data || !data.email) return;
    ensureUserSocialFields(me);
    const targetEmail = String(data.email).trim().toLowerCase();
    me.friends = me.friends.filter(e => e !== targetEmail);
    const other = usersDb.get(targetEmail);
    if (other && Array.isArray(other.friends)) {
      other.friends = other.friends.filter(e => e !== me.email);
    }
    scheduleSaveUsers();
    socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), message: 'Removed from Friends.' });
    pushSocialToEmail(targetEmail);
  });

  socket.on('joinFriend', (data) => {
    const me = socket.data && socket.data.userRec ? usersDb.get(socket.data.userRec.email) : null;
    if (!me || !data || !data.email) return;
    ensureUserSocialFields(me);
    const targetEmail = String(data.email).trim().toLowerCase();
    if (!me.friends.includes(targetEmail)) {
      socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), error: 'You must be Friends to join their server or Home Land.' });
      return;
    }
    const on = onlineByEmail.get(targetEmail);
    if (!on || !on.realm) {
      socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), error: 'That friend is currently offline.' });
      return;
    }
    const currentRealm = socket.data.realm;
    if (currentRealm && currentRealm.id === on.realm.id) {
      socket.emit('socialState', { ...buildSocialPayload(me, currentRealm, socket.id), message: 'You are already in the same server!' });
      return;
    }
    if (on.realm.online >= on.realm.capacity) {
      socket.emit('socialState', { ...buildSocialPayload(me, currentRealm, socket.id), error: `${on.realm.name} is currently full!` });
      return;
    }
    if (currentRealm) currentRealm.leaveSocket(socket, 'switch');
    on.realm.joinSocket(socket, me);
    onlineByEmail.set(me.email, { socketId: socket.id, realm: on.realm });
    socket.emit('socialState', buildSocialPayload(me, on.realm, socket.id));
  });

  socket.on('clanCreate', (data) => {
    const rawRec = socket.data && socket.data.userRec;
    if (rawRec && rawRec.isGuest) {
      socket.emit('socialState', { ...buildSocialPayload(rawRec, socket.data.realm, socket.id), error: 'Sign Up free with an email to create or join a permanent Clan!' });
      return;
    }
    const me = rawRec ? usersDb.get(rawRec.email) : null;
    if (!me || !data) return;
    ensureUserSocialFields(me);
    const tag = String(data.tag || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 5);
    const name = sanitizeText(data.name, 20);
    const palette = ['#f59e0b', '#ef4444', '#38bdf8', '#10b981', '#a855f7', '#ec4899', '#eab308'];
    const color = palette.includes(data.color) ? data.color : '#f59e0b';
    if (tag.length < 2) {
      socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), error: 'Clan Tag must be 2–5 letters or numbers (e.g. APEX).' });
      return;
    }
    if (name.length < 2) {
      socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), error: 'Clan Name must be at least 2 characters.' });
      return;
    }
    if (clansDb.has(tag)) {
      socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), error: `Clan [${tag}] already exists! Try another tag.` });
      return;
    }
    // Leave previous clan cleanly if in one
    if (me.clanTag && clansDb.has(me.clanTag.toUpperCase())) {
      const old = clansDb.get(me.clanTag.toUpperCase());
      old.members = old.members.filter(e => e !== me.email);
      if (old.members.length === 0) clansDb.delete(old.tag);
      else if (old.leaderEmail === me.email) old.leaderEmail = old.members[0];
    }
    const clan = { tag, name, color, leaderEmail: me.email, members: [me.email], createdAt: Date.now() };
    clansDb.set(tag, clan);
    me.clanTag = tag;
    scheduleSaveClans();
    scheduleSaveUsers();
    if (socket.data.realm && typeof socket.data.realm.updatePlayerClan === 'function') {
      socket.data.realm.updatePlayerClan(socket.id, clan.tag, clan.color);
    }
    socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), message: `🛡 Created Clan [${clan.tag}] ${clan.name}!` });
  });

  socket.on('clanJoin', (data) => {
    const rawRec = socket.data && socket.data.userRec;
    if (rawRec && rawRec.isGuest) {
      socket.emit('socialState', { ...buildSocialPayload(rawRec, socket.data.realm, socket.id), error: 'Sign Up free with an email to join a permanent Clan!' });
      return;
    }
    const me = rawRec ? usersDb.get(rawRec.email) : null;
    if (!me || !data || !data.tag) return;
    ensureUserSocialFields(me);
    const tag = String(data.tag).trim().toUpperCase();
    const clan = clansDb.get(tag);
    if (!clan) {
      socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), error: `Clan [${tag}] not found.` });
      return;
    }
    if (me.clanTag && me.clanTag.toUpperCase() === tag) return;
    if (me.clanTag && clansDb.has(me.clanTag.toUpperCase())) {
      const old = clansDb.get(me.clanTag.toUpperCase());
      old.members = old.members.filter(e => e !== me.email);
      if (old.members.length === 0) clansDb.delete(old.tag);
      else if (old.leaderEmail === me.email) old.leaderEmail = old.members[0];
    }
    if (!clan.members.includes(me.email)) clan.members.push(me.email);
    me.clanTag = clan.tag;
    scheduleSaveClans();
    scheduleSaveUsers();
    if (socket.data.realm && typeof socket.data.realm.updatePlayerClan === 'function') {
      socket.data.realm.updatePlayerClan(socket.id, clan.tag, clan.color);
    }
    broadcastClanChat(clan.tag, 'Clan', clan.color, `${me.name} joined [${clan.tag}] ${clan.name}!`);
    socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), message: `🛡 Joined Clan [${clan.tag}] ${clan.name}!` });
  });

  socket.on('clanLeave', () => {
    const me = socket.data && socket.data.userRec ? usersDb.get(socket.data.userRec.email) : null;
    if (!me) return;
    ensureUserSocialFields(me);
    if (me.clanTag && clansDb.has(me.clanTag.toUpperCase())) {
      const old = clansDb.get(me.clanTag.toUpperCase());
      old.members = old.members.filter(e => e !== me.email);
      if (old.members.length === 0) clansDb.delete(old.tag);
      else if (old.leaderEmail === me.email) old.leaderEmail = old.members[0];
      scheduleSaveClans();
    }
    me.clanTag = '';
    scheduleSaveUsers();
    if (socket.data.realm && typeof socket.data.realm.updatePlayerClan === 'function') {
      socket.data.realm.updatePlayerClan(socket.id, '', '');
    }
    socket.emit('socialState', { ...buildSocialPayload(me, socket.data.realm, socket.id), message: 'Left your Clan.' });
  });

  socket.on('clanChat', (data) => {
    const me = socket.data && socket.data.userRec ? usersDb.get(socket.data.userRec.email) : null;
    if (!me || !me.clanTag || !data) return;
    const text = sanitizeText(data.text, 160);
    if (!text) return;
    broadcastClanChat(me.clanTag, me.name, '#c084fc', text);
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
    const em = socket.data && socket.data.userRec && socket.data.userRec.email;
    if (em) {
      const cur = onlineByEmail.get(em);
      if (cur && cur.socketId === socket.id) onlineByEmail.delete(em);
    }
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

function flushAllSaves() {
  saveUsersNow();
  if (saveClansTimer) {
    clearTimeout(saveClansTimer);
    saveClansTimer = null;
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(CLANS_FILE, JSON.stringify(Object.fromEntries(clansDb.entries()), null, 2), 'utf8');
    } catch (_) { /* ignore */ }
  }
  for (const [hash, data] of homePendingData.entries()) {
    try {
      if (!fs.existsSync(HOMES_DIR)) fs.mkdirSync(HOMES_DIR, { recursive: true });
      fs.writeFileSync(path.join(HOMES_DIR, `${hash}.json`), JSON.stringify(data, null, 2), 'utf8');
    } catch (_) { /* ignore */ }
  }
  homePendingData.clear();
}
process.on('SIGINT', () => { flushAllSaves(); process.exit(0); });
process.on('SIGTERM', () => { flushAllSaves(); process.exit(0); });

server.listen(PORT, '0.0.0.0', () => {
  const fleet = getFleetSummary();
  console.log(`Wildlands Hunt Multi-Server Fleet [${NODE_ID}] running on http://localhost:${PORT} (${fleet.totalServers} servers • ${fleet.totalCapacity} player capacity)`);
});
