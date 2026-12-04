'use strict';
const terrainModule = require('./public/terrain.js');

const ANIMAL_STATES = ['idle', 'wander', 'alert', 'flee', 'charge', 'curious', 'dead'];
const ANIMAL_STATE_IDX = Object.fromEntries(ANIMAL_STATES.map((s, i) => [s, i]));

function getCurrentDayKey(dateObj = new Date()) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getNextDayResetMs(dateObj = new Date()) {
  const next = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate() + 1, 0, 0, 0, 0);
  return next.getTime();
}

function createRealm(config, shared) {
  const { io, persistPlayerProgress, sanitizeText, getFleetSummary, loadHomeData, saveHomeData, getClanMeta, areAllies, broadcastClanChat } = shared;
  const realmId = config.id;
  const realmRoom = 'realm:' + realmId;
  const realmName = config.name;
  const realmRegion = config.region || 'NA-East';
  const realmMode = config.mode === 'home' ? 'home' : 'public';
  const ownerEmail = config.ownerEmail || null;
  const capacity = config.capacity || (realmMode === 'home' ? 16 : 50);
  const peaceful = !!config.peaceful;
  let initialized = false;
  let competitionDayKey = getCurrentDayKey();
  const dailyScores = new Map(); // email -> { name, color, dailyScore }

  function roomEmit(event, payload) {
    io.to(realmRoom).emit(event, payload);
  }

  function saveHomeEstate() {
    if (realmMode !== 'home' || !ownerEmail || typeof saveHomeData !== 'function') return;
    saveHomeData(ownerEmail, {
      mapId: currentMap,
      buildings: Array.from(buildings.values()),
      traps: Array.from(traps.values()),
      updatedAt: Date.now()
    });
  }

  function addPlayerScore(player, pts) {
    if (!player || !pts) return;
    player.score = (player.score || 0) + pts;
    if (player.score >= 5000 && Array.isArray(player.ownedItems) && !player.ownedItems.includes('bolt200_unlocked')) {
      player.ownedItems.push('bolt200_unlocked');
    }
    if (realmMode === 'public') {
      player.dailyScore = (player.dailyScore || 0) + pts;
      const key = player.email || player.id;
      dailyScores.set(key, { id: player.id, name: player.name, color: player.color, dailyScore: player.dailyScore });
    }
  }

let currentMap = config.mapId === 'rocky' ? 'rocky' : 'pine';
  const terrain = terrainModule.createInstance(currentMap);
let worldObjects = terrain.generateWorldObjects();
const TREE_CELL = 16;
let treeGrid = new Map();
function rebuildTreeGrid() {
  treeGrid = new Map();
  const list = worldObjects.trees || [];
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const cx = Math.floor(t.x / TREE_CELL);
    const cz = Math.floor(t.z / TREE_CELL);
    const key = (cx << 16) ^ (cz & 0xffff);
    let bucket = treeGrid.get(key);
    if (!bucket) { bucket = []; treeGrid.set(key, bucket); }
    bucket.push(t);
  }
}
rebuildTreeGrid();
let fastestLap = null; // { name, time }

// Population targets across all 18 wildlife species (rich living 880x880 frontier, tuned for 60 FPS!)
const CAPS = {
  deer: 10,
  rabbit: 10,
  bear: 5,
  wolf: 5,
  boar: 5,
  moose: 4,
  fox: 5,
  eagle: 5,
  duck: 7,
  ram: 4,
  cougar: 4,
  turkey: 5,
  bison: 4,
  elk: 5,
  raccoon: 5,
  otter: 4,
  goat: 5,
  owl: 4
};

const TICK_RATE = 20;
const TICK_DT = 1 / TICK_RATE;
const DAY_DURATION_SECONDS = 1200; // 20-minute slow day cycle
const START_DAY_TIME = 0.44; // ~10:35 AM bright sunny day

const PLAYER_COLORS = [
  '#f59e0b', '#ef4444', '#3b82f6', '#10b981',
  '#ec4899', '#8b5cf6', '#06b6d4', '#f97316',
  '#84cc16', '#eab308'
];

const FISH_TABLE = [
  { name: 'Bluegill', minLb: 0.6, maxLb: 1.8, points: 55, rarity: 'common', color: '#93c5fd', weight: 32 },
  { name: 'Rainbow Trout', minLb: 2.0, maxLb: 5.8, points: 110, rarity: 'uncommon', color: '#86efac', weight: 28 },
  { name: 'Largemouth Bass', minLb: 4.2, maxLb: 10.2, points: 165, rarity: 'rare', color: '#4ade80', weight: 21 },
  { name: 'Northern Pike', minLb: 8.5, maxLb: 19.0, points: 240, rarity: 'epic', color: '#c084fc', weight: 13 },
  { name: 'Legendary Golden Koi', minLb: 12.0, maxLb: 22.5, points: 450, rarity: 'legendary', color: '#fde047', weight: 6 }
];

const players = new Map();
const animals = new Map();
const outlaws = new Map();
const buildings = new Map();
const vehicles = new Map(); // Driveable Off-Road ATVs!
const barrels = new Map();  // Explosive Red Fuel Barrels!
const traps = new Map();    // Deployable Steel Hunting Traps!
const chests = new Map();   // Hidden Wilderness Treasure Chests!
const fishingSessions = new Map(); // socketId -> { bobberX, bobberZ, state: 'waiting'|'bite', biteAt, expireAt }
let nextAnimalId = 1;
let nextOutlawId = 1;
let nextBuildId = 1;
let nextCrateId = 1;
let nextTrapId = 1;
let colorIdx = 0;
let worldTime = START_DAY_TIME;
let weather = 'clear'; // 'clear' | 'mist' | 'rain'
let nextWeatherAt = Date.now() + 180000;
let activeCrate = null; // { id, x, y, targetY, z, landed, spawnedAt }
let nextCrateAt = Date.now() + 22000;
const SAFE_ZONE_RADIUS = 16;
const OUTLAW_NAMES = ['Outlaw Vance', 'Deadeye Jack', 'Redwood Raider', 'Ironjaw Cole', 'Shadow Buck', 'Cinder Kane'];

const MAX_BUILDINGS = 5000;
const BUILD_TYPES = {
  floor: { name: 'Wood Floor', cost: 5 },
  wall: { name: 'Log Wall', cost: 6 },
  window_wall: { name: 'Window Wall', cost: 8 },
  door_wall: { name: 'Doorway Wall', cost: 8 },
  roof: { name: 'Cabin Roof', cost: 10 },
  stairs: { name: 'Wood Stairs', cost: 10 },
  campfire: { name: 'Campfire', cost: 12 },
  lantern: { name: 'Lantern Post', cost: 6 },
  cabin_hut: { name: 'Little Cabin', cost: 40 },
  hunting_lodge: { name: 'Grand Lodge', cost: 75 },
  treehouse: { name: 'Forest Treehouse', cost: 55 },
  hunting_tower: { name: 'Hunting Tower', cost: 50 },
  mg_tower: { name: 'MG Turret Tower', cost: 65 }
};

let activeEvent = null;
let nextEventAt = Date.now() + 30000;

function clamp(v, min, max) {
  return v < min ? min : (v > max ? max : v);
}

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}



function getLeaderboard() {
  if (realmMode === 'public') {
    return Array.from(players.values())
      .map(p => ({
        id: p.id,
        name: p.name,
        clanTag: p.clanTag || '',
        clanColor: p.clanColor || '',
        color: p.color,
        score: p.dailyScore || 0,
        totalScore: p.score || 0,
        streak: p.streak
      }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  }
  return Array.from(players.values())
    .map(p => ({
      id: p.id,
      name: p.name,
      clanTag: p.clanTag || '',
      clanColor: p.clanColor || '',
      color: p.color,
      score: p.score || 0,
      totalScore: p.score || 0,
      streak: p.streak
    }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

function broadcastChat(entry) {
  roomEmit('chatMessage', entry);
}

const SHOP_ITEMS = [
  { id: 'medkit_pack', name: 'Field Medkit Pack', cat: 'supply', cost: 40, icon: '✚', desc: 'Add +3 Field Medkits & heal to 100 HP' },
  { id: 'trap_pack', name: 'Steel Bear Traps', cat: 'supply', cost: 45, icon: '⚙', desc: 'Add +3 Steel Bear Traps to your pack' },
  { id: 'wood_crate', name: 'Timber Lumber Crate', cat: 'supply', cost: 60, icon: '🪵', desc: 'Instant +250 Wood for building' },
  { id: 'firework_show', name: 'Firework Barrage', cat: 'supply', cost: 35, icon: '🎆', desc: 'Launch 5 celebratory sky fireworks!' },
  { id: 'boots', name: 'Alpine Trail Boots', cat: 'upgrade', cost: 180, icon: '🥾', desc: 'Permanent +22% run speed & stamina' },
  { id: 'hollow_point', name: 'Magnum Hollow-Points', cat: 'upgrade', cost: 240, icon: '🎯', desc: 'Permanent +35% weapon damage' },
  { id: 'lucky_lure', name: 'Golden Master Lure', cat: 'upgrade', cost: 160, icon: '🐟', desc: '2x Legendary Golden Koi fishing odds' },
  { id: 'turbo_atv', name: 'ATV Turbocharger', cat: 'upgrade', cost: 220, icon: '🏍', desc: 'Permanent +35% ATV top speed & jump!' },
  { id: 'outfit_ranger', name: 'Alpine Park Ranger', cat: 'outfit', cost: 150, icon: '🤠', desc: 'Tactical forest jacket & golden badge' },
  { id: 'outfit_ghillie', name: 'Woodland Ghillie Suit', cat: 'outfit', cost: 260, icon: '🌿', desc: 'Camo stealth hood (-30% animal spotting)' },
  { id: 'outfit_gold', name: 'Golden Outfitter Coat', cat: 'outfit', cost: 400, icon: '👑', desc: 'Prestige gold-trimmed frontier outfit' }
];
const SHOP_MAP = new Map(SHOP_ITEMS.map(it => [it.id, it]));

function awardCoins(player, socket, amount) {
  if (!player || !amount) return;
  player.coins = Math.min(999999, Math.round((player.coins || 0) + amount));
  if (socket) socket.emit('coinsUpdate', { coins: player.coins, gained: Math.round(amount) });
}

function pickRandomFish(lucky = false) {
  const weights = FISH_TABLE.map(f => lucky && (f.rarity === 'epic' || f.rarity === 'legendary') ? f.weight * 2.2 : f.weight);
  const total = weights.reduce((s, w) => s + w, 0);
  let r = Math.random() * total;
  for (let i = 0; i < FISH_TABLE.length; i++) {
    r -= weights[i];
    if (r <= 0) {
      const f = FISH_TABLE[i];
      const lbs = +(f.minLb + Math.random() * (f.maxLb - f.minLb)).toFixed(1);
      return { ...f, lbs };
    }
  }
  return { ...FISH_TABLE[0], lbs: 1.0 };
}

function getRandomSpawnPoint(minDistFromCamp, maxDist, preferredCenter = null, preferredSpread = 55) {
  for (let tries = 0; tries < 80; tries++) {
    let x, z;
    if (preferredCenter && tries < 40) {
      const a = Math.random() * Math.PI * 2;
      const d = 14 + Math.random() * preferredSpread;
      x = preferredCenter.x + Math.cos(a) * d;
      z = preferredCenter.z + Math.sin(a) * d;
      if (Math.hypot(x, z) > terrain.PLAYABLE_RADIUS - 14) continue;
    } else {
      const angle = Math.random() * Math.PI * 2;
      const dist = minDistFromCamp + Math.random() * (maxDist - minDistFromCamp);
      x = Math.cos(angle) * dist;
      z = Math.sin(angle) * dist;
    }
    if (terrain.isWater(x, z, 1.6)) continue;
    if (terrain.getSlope(x, z) > 0.65) continue;

    let nearPlayer = false;
    for (const p of players.values()) {
      if (Math.hypot(p.x - x, p.z - z) < 26) { nearPlayer = true; break; }
    }
    if (nearPlayer) continue;
    return { x, y: terrain.getHeight(x, z), z };
  }
  return { x: -48, y: terrain.getHeight(-48, -42), z: -42 };
}

function getPlayerSpawnPoint() {
  for (let tries = 0; tries < 40; tries++) {
    const angle = Math.random() * Math.PI * 2;
    const dist = 5 + Math.random() * 6.5;
    const x = terrain.CAMP_CENTER.x + Math.cos(angle) * dist;
    const z = terrain.CAMP_CENTER.z + Math.sin(angle) * dist;
    if (!terrain.isWater(x, z, 1.0)) return { x, y: terrain.getHeight(x, z), z };
  }
  return { x: 0, y: terrain.getHeight(0, 0), z: 0 };
}

function spawnAnimal(species, opts = {}) {
  const id = `a${nextAnimalId++}`;
  const isGolden = !!opts.isGolden;

  if (species === 'eagle' || species === 'owl') {
    const isOwl = species === 'owl';
    const orbitRadius = isOwl ? (34 + Math.random() * 68) : (55 + Math.random() * 145);
    const orbitAngle = Math.random() * Math.PI * 2;
    const centerX = (Math.random() - 0.5) * 240;
    const centerZ = (Math.random() - 0.5) * 240;
    const altitude = isOwl ? (19 + Math.random() * 17) : (34 + Math.random() * 26);
    const animal = {
      id, species, isBuck: false, isGolden: false,
      variant: Math.floor(Math.random() * 2),
      scale: isOwl ? (0.85 + Math.random() * 0.22) : (0.95 + Math.random() * 0.25),
      x: centerX + Math.cos(orbitAngle) * orbitRadius,
      y: altitude,
      z: centerZ + Math.sin(orbitAngle) * orbitRadius,
      yaw: orbitAngle + Math.PI / 2,
      speed: isOwl ? 8.5 : 11, state: 'wander', hp: isOwl ? 34 : 35, maxHp: isOwl ? 34 : 35,
      orbitCenterX: centerX, orbitCenterZ: centerZ,
      orbitRadius, orbitAngle, orbitDir: Math.random() < 0.5 ? 1 : -1,
      altitude, deadTimer: 0
    };
    animals.set(id, animal);
    return animal;
  }

  if (species === 'duck' || species === 'otter') {
    // Mallard Ducks & Wild River Otters swim gracefully on Emerald Pond / Glacial Lake!
    const isOtter = species === 'otter';
    const ang = Math.random() * Math.PI * 2;
    const rad = isOtter ? (10 + Math.random() * (terrain.POND_RADIUS * 0.78)) : (6 + Math.random() * (terrain.POND_RADIUS * 0.72));
    const dx = terrain.POND_CENTER.x + Math.cos(ang) * rad;
    const dz = terrain.POND_CENTER.z + Math.sin(ang) * rad;
    const animal = {
      id, species, isBuck: Math.random() < 0.55, isGolden: false,
      variant: Math.floor(Math.random() * 2),
      scale: 0.9 + Math.random() * 0.25,
      x: dx, y: terrain.WATER_LEVEL + (isOtter ? 0.03 : 0.08), z: dz,
      yaw: Math.random() * Math.PI * 2,
      speed: isOtter ? 2.8 : 1.6, state: 'wander', hp: isOtter ? 42 : 28, maxHp: isOtter ? 42 : 28,
      stateTimer: 3 + Math.random() * 4, fleeTimer: 0, fleeAngle: 0,
      targetX: dx, targetZ: dz, deadTimer: 0,
      flyAlt: 0
    };
    animals.set(id, animal);
    return animal;
  }

  // Habitat-flavored spawning across all landmarks!
  let prefCenter = null;
  let prefSpread = 75;
  if (isGolden) { prefCenter = worldObjects.ruins; prefSpread = 60; }
  else if (species === 'wolf') { prefCenter = worldObjects.cabin; prefSpread = 85; }
  else if (species === 'moose' || species === 'elk') { prefCenter = terrain.POND_CENTER; prefSpread = 105; }
  else if (species === 'fox' || species === 'raccoon') { prefCenter = worldObjects.ruins; prefSpread = 100; }
  else if (species === 'bear' || species === 'ram' || species === 'cougar' || species === 'goat') { prefCenter = worldObjects.peak; prefSpread = 125; }
  else if (species === 'bison') { prefCenter = { x: 120, z: 65 }; prefSpread = 75; }
  else if (species === 'turkey') { prefCenter = { x: -55, z: -45 }; prefSpread = 90; }

  const minD = (species === 'bear' || species === 'wolf' || species === 'cougar' || isGolden) ? 55 : 28;
  const pos = getRandomSpawnPoint(minD, terrain.PLAYABLE_RADIUS - 18, prefCenter, prefSpread);

  const hpTable = {
    deer: isGolden ? 145 : 100,
    rabbit: 30,
    bear: 185,
    wolf: 90,
    boar: 110,
    moose: 170,
    fox: 55,
    ram: 135,
    cougar: 125,
    turkey: 38,
    bison: 230,
    elk: 155,
    raccoon: 40,
    goat: 115
  };
  const scaleTable = {
    deer: isGolden ? 1.24 : (0.92 + Math.random() * 0.22),
    rabbit: 0.88 + Math.random() * 0.28,
    bear: 1.0 + Math.random() * 0.22,
    wolf: 0.95 + Math.random() * 0.2,
    boar: 0.92 + Math.random() * 0.22,
    moose: 1.08 + Math.random() * 0.18,
    fox: 0.9 + Math.random() * 0.22,
    ram: 0.95 + Math.random() * 0.2,
    cougar: 0.96 + Math.random() * 0.18,
    turkey: 0.95 + Math.random() * 0.2,
    bison: 1.08 + Math.random() * 0.18,
    elk: 1.05 + Math.random() * 0.18,
    raccoon: 0.9 + Math.random() * 0.22,
    goat: 0.95 + Math.random() * 0.2
  };

  const maxHp = hpTable[species] || 100;
  const animal = {
    id, species,
    isBuck: isGolden || species === 'moose' ? true : (species === 'deer' ? Math.random() < 0.58 : false),
    isGolden,
    variant: Math.floor(Math.random() * 3),
    scale: scaleTable[species] || 1.0,
    x: pos.x, y: pos.y, z: pos.z,
    yaw: Math.random() * Math.PI * 2,
    speed: 0, state: 'idle',
    hp: maxHp, maxHp,
    stateTimer: 1 + Math.random() * 4,
    fleeTimer: 0, fleeAngle: 0,
    zigzagPhase: Math.random() * Math.PI * 2,
    deadTimer: 0,
    targetX: pos.x, targetZ: pos.z,
    aggroTargetId: null, lastAttackAt: 0
  };
  animals.set(id, animal);
  return animal;
}

function initWildlife() {
  Object.entries(CAPS).forEach(([sp, count]) => {
    for (let i = 0; i < count; i++) spawnAnimal(sp);
  });
  spawnAnimal('deer', { isGolden: true });

  // Spawn 3 Driveable Off-Road ATVs (spread cleanly at Hunter's Camp + outside Timber Creek Cabin!)
  const atvSpawns = [
    { id: 'atv1', name: 'Forest 4x4 ATV', color: '#2d6a4f', x: -14.0, z: 14.0, yaw: 0.45 },
    { id: 'atv2', name: 'Blaze Orange ATV', color: '#ea580c', x: 18.0, z: 16.0, yaw: -0.65 },
    { id: 'atv3', name: 'Timber Tan ATV', color: '#b48a54', x: -154.0, z: -134.0, yaw: 0.9 }
  ];
  atvSpawns.forEach(s => {
    vehicles.set(s.id, {
      id: s.id, name: s.name, color: s.color,
      x: s.x, y: terrain.getHeight(s.x, s.z), z: s.z,
      yaw: s.yaw, speed: 0, steer: 0, driverId: null
    });
  });

  // Spawn 9 Explosive Red Fuel Barrels (Expanded Shooting Range + Wide Wilderness Trails!)
  const barrelSpots = [
    { id: 'bar1', x: 40, z: 8 },
    { id: 'bar2', x: 58, z: -2 },
    { id: 'bar3', x: 78, z: -10 },
    { id: 'bar4', x: -58, z: -42 },
    { id: 'bar5', x: -140, z: -118 },
    { id: 'bar6', x: 115, z: 52 },
    { id: 'bar7', x: 168, z: 138 },
    { id: 'bar8', x: -155, z: 132 },
    { id: 'bar9', x: -180, z: 32 }
  ];
  barrelSpots.forEach(b => {
    barrels.set(b.id, {
      id: b.id, x: b.x, y: terrain.getHeight(b.x, b.z), z: b.z,
      alive: true, respawnAt: 0
    });
  });

  // Spawn 7 Hidden Golden Wilderness Treasure Chests (spread across the entire 880x880 valley!)
  const chestSpots = [
    { id: 'ch1', x: -28, z: -54 },     // Pine hollow north of camp
    { id: 'ch2', x: 118, z: -98 },     // Far Emerald Pond / Glacial Lake shore
    { id: 'ch3', x: -178, z: -158 },   // Behind Timber Creek Cabin
    { id: 'ch4', x: 220, z: 184 },     // Eagle Peak / Granite Summit cliff nook
    { id: 'ch5', x: -198, z: 158 },    // Inside Whispering Stone Ruins
    { id: 'ch6', x: -64, z: -192 },    // Under Pine Canopy Treehouse
    { id: 'ch7', x: -118, z: 90 }      // Deep inside the Hidden Waterfall Crystal Cave!
  ];
  chestSpots.forEach(c => {
    chests.set(c.id, {
      id: c.id, x: c.x, y: terrain.getHeight(c.x, c.z), z: c.z,
      alive: true, respawnAt: 0
    });
  });
}

function stepFunWorld(dt, now) {
  // 1. Respawn exploded fuel barrels after 25s & treasure chests after 45s
  for (const b of barrels.values()) {
    if (!b.alive && now >= b.respawnAt) {
      b.alive = true;
      b.respawnAt = 0;
      roomEmit('barrelRespawned', b);
    }
  }
  for (const c of chests.values()) {
    if (!c.alive && now >= c.respawnAt) {
      const pos = getRandomSpawnPoint(20, terrain.PLAYABLE_RADIUS - 20);
      c.x = +pos.x.toFixed(2); c.y = +pos.y.toFixed(2); c.z = +pos.z.toFixed(2);
      c.alive = true; c.respawnAt = 0;
      roomEmit('chestRespawned', c);
    }
  }

  // 2. Check armed hunting traps against wildlife & rival PvP players!
  for (const [tid, trap] of traps.entries()) {
    if (!trap.armed) continue;
    let triggered = false;

    // Wildlife check
    for (const a of animals.values()) {
      if (a.state === 'dead' || a.species === 'eagle' || a.species === 'owl' || a.species === 'otter') continue;
      if (Math.hypot(a.x - trap.x, a.z - trap.z) <= 1.65) {
        triggered = true;
        trap.armed = false;
        traps.delete(tid); saveHomeEstate();
        const owner = players.get(trap.ownerId);
        const ownerSock = owner ? io.sockets.sockets.get(owner.id) : null;
        roomEmit('trapTriggered', { id: tid, x: trap.x, y: trap.y, z: trap.z, victimName: a.species, ownerId: trap.ownerId });
        roomEmit('animalWounded', { x: a.x, y: a.y, z: a.z, heavy: true });
        a.bleeding = true;
        a.bleedTimer = Math.max(a.bleedTimer || 0, 14);
        a.speed = 0;
        if (owner && ownerSock) {
          applyAnimalDamage(owner, ownerSock, a, 'rifle', true, 1.0);
        } else {
          a.hp = Math.max(0, a.hp - 95);
        }
        break;
      }
    }
    if (triggered) continue;

    // Rival PvP player check (outside Camp Safe Zone, not Safe Mode, & not the trap owner!)
    for (const p of players.values()) {
      if (p.id === trap.ownerId || p.hp <= 0 || p.safeMode || isInSafeZone(p.x, p.z) || now < (p.spawnShieldUntil || 0)) continue;
      if (Math.hypot(p.x - trap.x, p.z - trap.z) <= 1.35) {
        trap.armed = false;
        traps.delete(tid); saveHomeEstate();
        p.hp = Math.max(0, p.hp - 55);
        p.lastDamagedAt = now;
        roomEmit('trapTriggered', { id: tid, x: trap.x, y: trap.y, z: trap.z, victimName: p.name, ownerId: trap.ownerId });
        roomEmit('animalWounded', { x: p.x, y: p.y, z: p.z, heavy: true });
        const vSock = io.sockets.sockets.get(p.id);
        if (vSock) {
          vSock.emit('playerDamaged', { hp: p.hp, damage: 55, knockX: 0, knockZ: 0, source: `${trap.ownerName}'s Bear Trap`, species: 'trap' });
        }
        if (p.hp <= 0) {
          const owner = players.get(trap.ownerId) || { id: trap.ownerId, name: trap.ownerName, color: '#ef4444' };
          eliminatePlayer(p, owner, 'trap', Math.round(Math.hypot((owner.x || trap.x) - p.x, (owner.z || trap.z) - p.z)), false);
        }
        break;
      }
    }
  }
}

function isInSafeZone(x, z) {
  return Math.hypot(x - terrain.CAMP_CENTER.x, z - terrain.CAMP_CENTER.z) <= SAFE_ZONE_RADIUS;
}

function spawnOutlaw() {
  const id = `o${nextOutlawId++}`;
  const spots = [worldObjects.cabin, worldObjects.peak, worldObjects.ruins, { x: 75, z: -55 }];
  const home = spots[(nextOutlawId - 2) % spots.length];
  const pos = getRandomSpawnPoint(46, terrain.PLAYABLE_RADIUS - 22, home, 36);
  const outlaw = {
    id,
    name: OUTLAW_NAMES[(nextOutlawId - 2) % OUTLAW_NAMES.length],
    x: pos.x, y: pos.y, z: pos.z,
    yaw: Math.random() * Math.PI * 2,
    pitch: 0,
    hp: 100, maxHp: 100,
    state: 'wander', // wander | combat | dead
    aiming: false,
    strafeDir: Math.random() < 0.5 ? 1 : -1,
    targetX: pos.x, targetZ: pos.z,
    stateTimer: 3 + Math.random() * 4,
    lastShotAt: 0,
    deadTimer: 0
  };
  outlaws.set(id, outlaw);
  return outlaw;
}

function stepOutlawsAndDrops(dt, now) {
  // Weather cycle
  if (players.size > 0 && now >= nextWeatherAt) {
    const r = Math.random();
    weather = r < 0.55 ? 'clear' : (r < 0.8 ? 'mist' : 'rain');
    nextWeatherAt = now + (weather === 'rain' ? 95000 : 165000);
    roomEmit('weatherChange', { weather });
  }

  // Parachuting Supply Drop Crate
  if (activeCrate) {
    if (!activeCrate.landed) {
      activeCrate.y = Math.max(activeCrate.targetY, activeCrate.y - 7.5 * dt);
      if (activeCrate.y <= activeCrate.targetY + 0.05) {
        activeCrate.y = activeCrate.targetY;
        activeCrate.landed = true;
      }
    } else if (now - activeCrate.spawnedAt > 150000) {
      activeCrate = null;
      roomEmit('supplyDrop', null);
      nextCrateAt = now + 55000;
    }
  } else if (players.size > 0 && now >= nextCrateAt) {
    const pos = getRandomSpawnPoint(65, 285);
    activeCrate = {
      id: `c${nextCrateId++}`,
      x: +pos.x.toFixed(2),
      y: +(pos.y + 52).toFixed(2),
      targetY: +pos.y.toFixed(2),
      z: +pos.z.toFixed(2),
      landed: false,
      spawnedAt: now
    };
    roomEmit('supplyDrop', activeCrate);
    broadcastChat({
      id: `drop_${now}`, system: true, name: 'AIRDROP', color: '#fb923c',
      text: 'A Supply Drop Crate is parachuting into the valley! Follow the orange flare smoke! (+300 pts & +150 Wood)',
      timestamp: now
    });
  }
}

function serializeOutlaw(o) {
  return {
    id: o.id, name: o.name,
    x: +o.x.toFixed(2), y: +o.y.toFixed(2), z: +o.z.toFixed(2),
    yaw: +o.yaw.toFixed(2), state: o.state, aiming: !!o.aiming, hp: o.hp
  };
}

function eliminatePlayer(victim, killer, weapon, distance, isHeadshot) {
  const now = Date.now();
  victim.hp = 100;
  victim.streak = 0;
  victim.deaths = (victim.deaths || 0) + 1;
  victim.spawnShieldUntil = now + 4500;
  const sp = getPlayerSpawnPoint();
  const deathX = victim.x, deathY = victim.y, deathZ = victim.z;
  victim.x = sp.x; victim.y = sp.y; victim.z = sp.z;

  const victimSock = io.sockets.sockets.get(victim.id);
  if (victimSock) {
    victimSock.emit('playerEliminatedSelf', {
      killerName: killer.name, weapon, distance, isHeadshot,
      respawnX: sp.x, respawnY: sp.y, respawnZ: sp.z
    });
  }

  roomEmit('playerKilled', {
    victimId: victim.id, victimName: victim.name,
    killerId: killer.id, killerName: killer.name, killerColor: killer.color || '#ef4444',
    weapon, distance, isHeadshot,
    x: deathX, y: deathY, z: deathZ
  });
  roomEmit('leaderboard', getLeaderboard());
  broadcastChat({
    id: `pvp_${now}_${Math.random().toString(36).slice(2, 5)}`,
    system: true, name: 'PVP', color: '#f87171',
    text: `${killer.name} eliminated ${victim.name} from ${distance}m${isHeadshot ? ' (HEADSHOT!)' : ''}!`,
    timestamp: now
  });
}

function pickWanderTarget(animal) {
  const range = (animal.species === 'deer' || animal.species === 'moose' || animal.species === 'wolf') ? 46 : 28;
  for (let i = 0; i < 16; i++) {
    const angle = Math.random() * Math.PI * 2;
    const dist = 10 + Math.random() * range;
    const tx = animal.x + Math.cos(angle) * dist;
    const tz = animal.z + Math.sin(angle) * dist;
    if (Math.hypot(tx, tz) > terrain.PLAYABLE_RADIUS - 14) continue;
    if (terrain.isWater(tx, tz, 1.3)) continue;
    animal.targetX = tx;
    animal.targetZ = tz;
    return;
  }
  const toCenter = Math.atan2(-animal.z, -animal.x);
  animal.targetX = animal.x + Math.cos(toCenter) * 18;
  animal.targetZ = animal.z + Math.sin(toCenter) * 18;
}

function triggerFlee(animal, threatX, threatZ, duration) {
  if (animal.state === 'dead' || animal.species === 'eagle' || animal.species === 'owl') return;
  const dx = animal.x - threatX;
  const dz = animal.z - threatZ;
  let awayAngle = Math.atan2(dx, dz);
  if (dx === 0 && dz === 0) awayAngle = Math.random() * Math.PI * 2;
  awayAngle += (Math.random() - 0.5) * 0.55;
  animal.state = 'flee';
  animal.fleeAngle = awayAngle;
  animal.fleeTimer = Math.max(animal.fleeTimer, duration);
  animal.stateTimer = animal.fleeTimer;
}

function triggerPredatorCharge(animal, targetPlayerId, duration = 9) {
  if (animal.state === 'dead') return;
  const tp = players.get(targetPlayerId);
  if (tp && tp.safeMode) {
    triggerFlee(animal, tp.x, tp.z, 5.0);
    return;
  }
  animal.state = 'charge';
  animal.aggroTargetId = targetPlayerId;
  animal.stateTimer = duration;
  roomEmit('predatorAlert', { id: animal.id, species: animal.species, x: animal.x, y: animal.y, z: animal.z });
}

function alertWildlifeFromGunshot(gx, gz, shooterId, radiusMult = 1.0) {
  if (radiusMult <= 0.05) return;
  for (const animal of animals.values()) {
    if (animal.state === 'dead' || animal.species === 'eagle' || animal.species === 'owl') continue;
    const dist = Math.hypot(animal.x - gx, animal.z - gz);
    if (animal.species === 'bear' || animal.species === 'wolf' || animal.species === 'cougar') {
      if (dist <= 44 * radiusMult && shooterId) {
        triggerPredatorCharge(animal, shooterId, 9);
      }
      continue;
    }
    const hearRadius = (animal.species === 'deer' || animal.species === 'moose' || animal.species === 'elk' || animal.species === 'goat' ? 96 : 72) * radiusMult;
    if (dist <= hearRadius) {
      triggerFlee(animal, gx, gz, 5.5 + Math.random() * 4.0);
    }
  }
}

function stepEvents(now) {
  if (activeEvent && now >= activeEvent.endsAt) {
    broadcastChat({
      id: `evt_end_${now}`, system: true, name: 'Event', color: '#94a3b8',
      text: `${activeEvent.title} has ended!`, timestamp: now
    });
    activeEvent = null;
    roomEmit('forestEvent', null);
    nextEventAt = now + 45000 + Math.random() * 25000;
  } else if (!activeEvent && players.size > 0 && now >= nextEventAt) {
    const pool = [
      { type: 'fishing_frenzy', title: 'FISHING FRENZY — 2x Fish Points at Emerald Pond!', species: 'fish', multiplier: 2, dur: 55000 },
      { type: 'wolf_bounty', title: 'WOLF PACK BOUNTY — 2x Wolf Points near Cabin!', species: 'wolf', multiplier: 2, dur: 50000 },
      { type: 'bear_bounty', title: 'GRIZZLY BOUNTY — 2x Bear Points!', species: 'bear', multiplier: 2, dur: 50000 },
      { type: 'sky_hunter', title: 'SKY SHARPSHOOTER — 2x Eagle Points!', species: 'eagle', multiplier: 2, dur: 45000 },
      { type: 'rabbit_rush', title: 'SMALL GAME RUSH — 2x Rabbit & Fox Points!', species: 'rabbit', multiplier: 2, dur: 45000 }
    ];
    const pick = pool[Math.floor(Math.random() * pool.length)];
    activeEvent = { type: pick.type, title: pick.title, species: pick.species, multiplier: pick.multiplier, endsAt: now + pick.dur };
    roomEmit('forestEvent', activeEvent);
    broadcastChat({
      id: `evt_start_${now}`, system: true, name: 'Bounty', color: '#fbbf24',
      text: activeEvent.title, timestamp: now
    });
  }
}

function stepFishing(now) {
  for (const [socketId, sess] of fishingSessions.entries()) {
    const sock = io.sockets.sockets.get(socketId);
    const player = players.get(socketId);
    if (!sock || !player) {
      fishingSessions.delete(socketId);
      continue;
    }
    // Cancel if player walked away from water
    if (Math.hypot(player.x - sess.bobberX, player.z - sess.bobberZ) > 26 || player.weapon !== 'fishing_rod') {
      fishingSessions.delete(socketId);
      roomEmit('playerFishing', { playerId: socketId, active: false });
      continue;
    }
    if (sess.state === 'waiting' && now >= sess.biteAt) {
      sess.state = 'bite';
      sess.expireAt = now + 3100;
      sock.emit('fishBite', { durationMs: 3100 });
      roomEmit('playerFishing', { playerId: socketId, active: true, x: sess.bobberX, z: sess.bobberZ, biting: true });
    } else if (sess.state === 'bite' && now >= sess.expireAt) {
      // Missed the bite, keep line in water and schedule next bite!
      sess.state = 'waiting';
      sess.biteAt = now + 3000 + Math.random() * 4200;
      sock.emit('fishMissed', { reason: 'Too slow! Fish got off the hook — waiting for another bite...' });
      roomEmit('playerFishing', { playerId: socketId, active: true, x: sess.bobberX, z: sess.bobberZ, biting: false });
    }
  }
}

function stepWildlife(dt) {
  const counts = { deer: 0, golden: 0, rabbit: 0, bear: 0, wolf: 0, boar: 0, moose: 0, fox: 0, eagle: 0, duck: 0, ram: 0, cougar: 0, turkey: 0, bison: 0, elk: 0, raccoon: 0, otter: 0, goat: 0, owl: 0 };
  const now = Date.now();

  for (const [id, animal] of animals.entries()) {
    if (animal.state === 'dead') {
      animal.deadTimer -= dt;
      animal.speed = 0;
      if (animal.species === 'eagle' || animal.species === 'owl' || animal.species === 'duck') {
        const gY = Math.max(terrain.WATER_LEVEL, terrain.getHeight(animal.x, animal.z));
        if (animal.y > gY + 0.2) animal.y = Math.max(gY + 0.1, animal.y - 20 * dt);
      }
      if (animal.deadTimer <= 0) {
        animals.delete(id);
        roomEmit('animalRemoved', { id });
      }
      continue;
    }

    if (animal.species === 'deer' && animal.isGolden) counts.golden++;
    else if (counts[animal.species] !== undefined) counts[animal.species]++;

    if (animal.species === 'eagle' || animal.species === 'owl') {
      const angSpeed = (animal.speed / Math.max(20, animal.orbitRadius)) * animal.orbitDir;
      animal.orbitAngle += angSpeed * dt;
      const nx = animal.orbitCenterX + Math.cos(animal.orbitAngle) * animal.orbitRadius;
      const nz = animal.orbitCenterZ + Math.sin(animal.orbitAngle) * animal.orbitRadius;
      animal.yaw = Math.atan2(nx - animal.x, nz - animal.z);
      animal.x = nx;
      animal.z = nz;
      animal.y = animal.altitude + Math.sin(animal.orbitAngle * 2.5) * 3.5;
      continue;
    }

    if (animal.species === 'otter') {
      // Wild River Otters swim playfully around Emerald Pond & dart swiftly when startled!
      animal.stateTimer -= dt;
      const fleeing = animal.state === 'flee';
      if (fleeing) {
        animal.fleeTimer -= dt;
        if (animal.fleeTimer <= 0) animal.state = 'wander';
      }
      const dx = animal.targetX - animal.x, dz = animal.targetZ - animal.z;
      if (Math.hypot(dx, dz) < 2.2 || animal.stateTimer <= 0) {
        const a = Math.random() * Math.PI * 2;
        const r = 6 + Math.random() * (terrain.POND_RADIUS * 0.8);
        animal.targetX = terrain.POND_CENTER.x + Math.cos(a) * r;
        animal.targetZ = terrain.POND_CENTER.z + Math.sin(a) * r;
        animal.stateTimer = fleeing ? 1.8 : (3 + Math.random() * 4.5);
      } else {
        const desired = Math.atan2(dx, dz);
        animal.yaw = normalizeAngle(animal.yaw + normalizeAngle(desired - animal.yaw) * Math.min(1, dt * (fleeing ? 6 : 3.5)));
        animal.speed = fleeing ? 6.8 : 2.8;
        animal.x += Math.sin(animal.yaw) * animal.speed * dt;
        animal.z += Math.cos(animal.yaw) * animal.speed * dt;
      }
      animal.y = terrain.WATER_LEVEL + 0.03;
      if (!fleeing) {
        for (const p of players.values()) {
          if (Math.hypot(p.x - animal.x, p.z - animal.z) < 11) {
            animal.state = 'flee'; animal.fleeTimer = 5.0; animal.stateTimer = 0;
            break;
          }
        }
      }
      continue;
    }

    if (animal.species === 'duck') {
      // Mallard Ducks swim gracefully on Emerald Pond & burst into flapping flight when startled!
      if (animal.state === 'flee') {
        animal.fleeTimer -= dt;
        animal.speed = 13.5;
        animal.flyAlt = Math.min(14, (animal.flyAlt || 0) + 7.5 * dt);
        animal.yaw = normalizeAngle(animal.yaw + dt * 0.55);
        animal.x += Math.sin(animal.yaw) * animal.speed * dt;
        animal.z += Math.cos(animal.yaw) * animal.speed * dt;
        // Steer gently back toward pond if flying too far
        const dPond = Math.hypot(animal.x - terrain.POND_CENTER.x, animal.z - terrain.POND_CENTER.z);
        if (dPond > terrain.POND_RADIUS * 2.2) {
          const toP = Math.atan2(terrain.POND_CENTER.x - animal.x, terrain.POND_CENTER.z - animal.z);
          animal.yaw = normalizeAngle(animal.yaw + normalizeAngle(toP - animal.yaw) * Math.min(1, dt * 3));
        }
        animal.y = Math.max(terrain.getHeight(animal.x, animal.z) + 1.2, terrain.WATER_LEVEL + animal.flyAlt);
        if (animal.fleeTimer <= 0 && dPond < terrain.POND_RADIUS * 0.9) {
          animal.state = 'wander';
        }
      } else {
        animal.flyAlt = Math.max(0, (animal.flyAlt || 0) - 5.5 * dt);
        animal.stateTimer -= dt;
        const dx = animal.targetX - animal.x, dz = animal.targetZ - animal.z;
        if (Math.hypot(dx, dz) < 2.2 || animal.stateTimer <= 0) {
          const a = Math.random() * Math.PI * 2;
          const r = 5 + Math.random() * (terrain.POND_RADIUS * 0.72);
          animal.targetX = terrain.POND_CENTER.x + Math.cos(a) * r;
          animal.targetZ = terrain.POND_CENTER.z + Math.sin(a) * r;
          animal.stateTimer = 4 + Math.random() * 5;
        } else {
          const desired = Math.atan2(dx, dz);
          animal.yaw = normalizeAngle(animal.yaw + normalizeAngle(desired - animal.yaw) * Math.min(1, dt * 3.5));
          animal.speed = 1.9;
          animal.x += Math.sin(animal.yaw) * animal.speed * dt;
          animal.z += Math.cos(animal.yaw) * animal.speed * dt;
        }
        animal.y = terrain.WATER_LEVEL + 0.08 + animal.flyAlt;
        for (const p of players.values()) {
          if (Math.hypot(p.x - animal.x, p.z - animal.z) < 12) {
            animal.state = 'flee'; animal.fleeTimer = 7.5;
            animal.yaw = Math.atan2(animal.x - p.x, animal.z - p.z);
            break;
          }
        }
      }
      continue;
    }

    const isPredator = animal.species === 'bear' || animal.species === 'wolf' || animal.species === 'boar' || animal.species === 'cougar';
    const isDeerLike = animal.species === 'deer' || animal.species === 'moose' || animal.species === 'ram' || animal.species === 'bison' || animal.species === 'elk' || animal.species === 'goat';

    // Aggressive charge AI (Bears, Wolves, Boars)
    if (isPredator && animal.state === 'charge') {
      animal.stateTimer -= dt;
      const target = players.get(animal.aggroTargetId);
      if (!target || target.safeMode || animal.stateTimer <= 0 || Math.hypot(target.x - animal.x, target.z - animal.z) > 78) {
        animal.state = 'wander';
        animal.aggroTargetId = null;
        pickWanderTarget(animal);
      } else {
        const dx = target.x - animal.x;
        const dz = target.z - animal.z;
        const dist = Math.hypot(dx, dz);
        const desiredYaw = Math.atan2(dx, dz);
        animal.yaw = normalizeAngle(animal.yaw + normalizeAngle(desiredYaw - animal.yaw) * Math.min(1, dt * 7.5));
        const chargeSpd = animal.species === 'wolf' ? 11.2 : (animal.species === 'boar' ? 10.2 : 9.4);
        animal.speed = chargeSpd * animal.scale;

        if (dist > 1.9) {
          const nx = animal.x + Math.sin(animal.yaw) * animal.speed * dt;
          const nz = animal.z + Math.cos(animal.yaw) * animal.speed * dt;
          if (!terrain.isWater(nx, nz, 0.35) && Math.hypot(nx, nz) < terrain.PLAYABLE_RADIUS - 4) {
            animal.x = nx;
            animal.z = nz;
          }
        }

        const atkDist = animal.species === 'bear' ? 2.65 : 2.15;
        if (dist <= atkDist && Math.abs(target.y - animal.y) < 2.2 && now - animal.lastAttackAt > 1250) {
          animal.lastAttackAt = now;
          const dmg = animal.species === 'bear' ? 42 : (animal.species === 'wolf' ? 28 : 25);
          target.hp = Math.max(0, target.hp - dmg);
          target.lastDamagedAt = now;
          const knockX = dist > 0.01 ? dx / dist : 1;
          const knockZ = dist > 0.01 ? dz / dist : 0;
          const sourceLabel = animal.species === 'bear' ? 'Grizzly Bear' : (animal.species === 'wolf' ? 'Timber Wolf' : 'Wild Boar');

          const sock = io.sockets.sockets.get(target.id);
          if (sock) {
            sock.emit('playerDamaged', { hp: target.hp, damage: dmg, knockX, knockZ, source: sourceLabel, species: animal.species });
          }

          if (target.hp <= 0) {
            target.hp = 100;
            target.streak = 0;
            const sp = getPlayerSpawnPoint();
            target.x = sp.x; target.y = sp.y; target.z = sp.z;
            if (sock) sock.emit('playerRespawn', { x: sp.x, y: sp.y, z: sp.z, hp: 100 });
            broadcastChat({
              id: `maul_${now}`, system: true, name: 'Wildlands', color: '#f87171',
              text: `${target.name} was chased back to camp by a ${sourceLabel}!`, timestamp: now
            });
            animal.state = 'wander';
            animal.aggroTargetId = null;
            pickWanderTarget(animal);
          }
        }
      }
      animal.y = terrain.getHeight(animal.x, animal.z);
      continue;
    }

    // Proximity checks (fast AABB + squared-distance early exit for 1,000-player scale!)
    let closestThreat = null;
    let closestDistSq = Infinity;
    let panicThreat = false;

    for (const p of players.values()) {
      const dxp = animal.x - p.x;
      if (dxp > 35 || dxp < -35) continue;
      const dzp = animal.z - p.z;
      if (dzp > 35 || dzp < -35) continue;
      const distSq = dxp * dxp + dzp * dzp;
      const stealthMult = p.outfit === 'outfit_ghillie' ? 0.7 : 1.0;
      const detectRadius = (isPredator
        ? (p.state === 'run' ? 26 : 19)
        : p.state === 'run' ? (isDeerLike ? 34 : 26)
          : p.crouching ? (isDeerLike ? 11 : 9)
            : p.state === 'walk' ? (isDeerLike ? 21 : 16)
              : (isDeerLike ? 14 : 11)) * stealthMult;

      if (distSq < detectRadius * detectRadius && distSq < closestDistSq) {
        closestDistSq = distSq;
        closestThreat = p;
        const panicR = detectRadius * 0.62;
        if (distSq < panicR * panicR || p.state === 'run') panicThreat = true;
      }
    }
    const closestDist = closestThreat ? Math.sqrt(closestDistSq) : Infinity;

    if (closestThreat) {
      if (isPredator) {
        if (closestThreat.safeMode) {
          animal.speed = 0;
        } else {
          const aggroRange = animal.species === 'boar' ? 11 : 17;
          if (closestDist < aggroRange) {
            triggerPredatorCharge(animal, closestThreat.id, animal.species === 'boar' ? 5.5 : 9.5);
          } else {
            animal.state = 'alert';
            animal.stateTimer = 1.6;
            const lookYaw = Math.atan2(closestThreat.x - animal.x, closestThreat.z - animal.z);
            animal.yaw = normalizeAngle(animal.yaw + normalizeAngle(lookYaw - animal.yaw) * Math.min(1, dt * 6));
            animal.speed = 0;
          }
        }
      } else if (panicThreat) {
        triggerFlee(animal, closestThreat.x, closestThreat.z, 5.5 + Math.random() * 3.0);
      } else if (animal.state !== 'flee' && animal.state !== 'curious') {
        if (animal.state !== 'alert') {
          animal.state = 'alert';
          animal.stateTimer = 1.5 + Math.random() * 1.0;
        } else {
          animal.stateTimer -= dt;
          if (animal.stateTimer <= 0) triggerFlee(animal, closestThreat.x, closestThreat.z, 5.0 + Math.random() * 2.5);
        }
        const lookYaw = Math.atan2(closestThreat.x - animal.x, closestThreat.z - animal.z);
        animal.yaw = normalizeAngle(animal.yaw + normalizeAngle(lookYaw - animal.yaw) * Math.min(1, dt * 6));
        animal.speed = 0;
      }
    } else if (animal.state === 'alert') {
      animal.stateTimer -= dt;
      if (animal.stateTimer <= 0) {
        animal.state = 'wander';
        pickWanderTarget(animal);
        animal.stateTimer = 5 + Math.random() * 6;
      }
    }

    if (animal.state === 'curious') {
      animal.stateTimer -= dt;
      const dx = animal.targetX - animal.x;
      const dz = animal.targetZ - animal.z;
      if (Math.hypot(dx, dz) < 8 || animal.stateTimer <= 0) {
        animal.state = 'alert';
        animal.stateTimer = 2.5;
        animal.speed = 0;
      } else {
        const desiredYaw = Math.atan2(dx, dz);
        animal.yaw = normalizeAngle(animal.yaw + normalizeAngle(desiredYaw - animal.yaw) * Math.min(1, dt * 5));
        animal.speed = 3.2 * animal.scale;
        const nx = animal.x + Math.sin(animal.yaw) * animal.speed * dt;
        const nz = animal.z + Math.cos(animal.yaw) * animal.speed * dt;
        if (!terrain.isWater(nx, nz, 0.8)) { animal.x = nx; animal.z = nz; }
      }
    } else if (animal.state === 'flee') {
      animal.fleeTimer -= dt;
      const fleeSpeeds = { deer: animal.isGolden ? 13.8 : 12.2, moose: 10.6, fox: 11.8, rabbit: 8.8, boar: 9.8, wolf: 12.0, bear: 9.5 };
      animal.speed = (fleeSpeeds[animal.species] || 10) * animal.scale;

      if (Math.hypot(animal.x, animal.z) > terrain.PLAYABLE_RADIUS - 16) {
        const inward = Math.atan2(-animal.x, -animal.z);
        animal.fleeAngle = normalizeAngle(animal.fleeAngle + normalizeAngle(inward - animal.fleeAngle) * Math.min(1, dt * 4.5));
      }

      let desiredYaw = animal.fleeAngle;
      if (animal.species === 'rabbit' || animal.species === 'fox') {
        animal.zigzagPhase += dt * 5.2;
        desiredYaw += Math.sin(animal.zigzagPhase) * 0.42;
      }

      const probeX = animal.x + Math.sin(desiredYaw) * 5.5;
      const probeZ = animal.z + Math.cos(desiredYaw) * 5.5;
      if (terrain.isWater(probeX, probeZ, 1.0)) {
        animal.fleeAngle = normalizeAngle(animal.fleeAngle + 1.15);
        desiredYaw = animal.fleeAngle;
      }

      animal.yaw = normalizeAngle(animal.yaw + normalizeAngle(desiredYaw - animal.yaw) * Math.min(1, dt * 8));
      const nx = animal.x + Math.sin(animal.yaw) * animal.speed * dt;
      const nz = animal.z + Math.cos(animal.yaw) * animal.speed * dt;
      if (!terrain.isWater(nx, nz, 0.45) && Math.hypot(nx, nz) < terrain.PLAYABLE_RADIUS - 4) {
        animal.x = nx; animal.z = nz;
      } else {
        animal.fleeAngle = normalizeAngle(animal.fleeAngle + 1.5);
      }

      if (animal.fleeTimer <= 0) {
        animal.state = 'idle';
        animal.stateTimer = 2 + Math.random() * 3;
        animal.speed = 0;
      }
    } else if (animal.state === 'wander') {
      const dx = animal.targetX - animal.x;
      const dz = animal.targetZ - animal.z;
      animal.stateTimer -= dt;
      if (Math.hypot(dx, dz) < 2.2 || animal.stateTimer <= 0) {
        animal.state = 'idle';
        animal.stateTimer = 2.0 + Math.random() * 4.5;
        animal.speed = 0;
      } else {
        const desiredYaw = Math.atan2(dx, dz);
        animal.yaw = normalizeAngle(animal.yaw + normalizeAngle(desiredYaw - animal.yaw) * Math.min(1, dt * 4.5));
        const walkSpd = animal.species === 'wolf' ? 3.5 : (animal.species === 'fox' ? 3.2 : 2.5);
        animal.speed = walkSpd * animal.scale;
        const nx = animal.x + Math.sin(animal.yaw) * animal.speed * dt;
        const nz = animal.z + Math.cos(animal.yaw) * animal.speed * dt;
        if (!terrain.isWater(nx, nz, 0.8) && Math.hypot(nx, nz) < terrain.PLAYABLE_RADIUS - 6) {
          animal.x = nx; animal.z = nz;
        } else {
          pickWanderTarget(animal);
        }
      }
    } else if (animal.state === 'idle') {
      animal.speed = 0;
      animal.stateTimer -= dt;
      if (animal.stateTimer <= 0) {
        animal.state = 'wander';
        pickWanderTarget(animal);
        animal.stateTimer = 5 + Math.random() * 8;
      }
    }

    // Spatial hash tree collision (O(1) local cell lookup instead of scanning 800 trees!)
    const acx = Math.floor(animal.x / TREE_CELL);
    const acz = Math.floor(animal.z / TREE_CELL);
    const pad = (animal.species === 'bear' || animal.species === 'moose') ? 1.2 : 0.8;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const bucket = treeGrid.get(((acx + ox) << 16) ^ ((acz + oz) & 0xffff));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const t = bucket[i];
          const dx = animal.x - t.x;
          const dz = animal.z - t.z;
          const minD = t.radius + pad;
          const d2 = dx * dx + dz * dz;
          if (d2 < minD * minD && d2 > 0.0001) {
            const d = Math.sqrt(d2);
            animal.x = t.x + (dx / d) * minD;
            animal.z = t.z + (dz / d) * minD;
          }
        }
      }
    }

    animal.y = terrain.getHeight(animal.x, animal.z);
  }

  for (const p of players.values()) {
    if (p.hp < 100 && now - p.lastDamagedAt > 5000) p.hp = Math.min(100, p.hp + 12 * dt);
    if (p.hp < 100) {
      // Cozy warmth inside Timber Creek Log Cabin heals hunters by the fireplace!
      if (Math.hypot(p.x - worldObjects.cabin.x, p.z - worldObjects.cabin.z) < 5.8) {
        p.hp = Math.min(100, p.hp + 9 * dt);
      } else {
        // Built campfires provide cozy healing warmth!
        for (const b of buildings.values()) {
          if (b.type === 'campfire' && Math.hypot(p.x - b.x, p.z - b.z) < 7.5) {
            p.hp = Math.min(100, p.hp + 10 * dt);
            break;
          }
        }
      }
    }
    if (p.streak > 0 && now - p.lastKillAt > 28000) p.streak = 0;
  }

  // Replenish each species
  for (const [sp, cap] of Object.entries(CAPS)) {
    if (counts[sp] < cap && Math.random() < dt * 0.25) {
      roomEmit('animalSpawned', serializeAnimalFull(spawnAnimal(sp)));
    }
  }
  if (counts.golden < 1 && Math.random() < dt * 0.045) {
    const stag = spawnAnimal('deer', { isGolden: true });
    roomEmit('animalSpawned', serializeAnimalFull(stag));
    broadcastChat({
      id: `stag_${now}`, system: true, name: 'LEGENDARY', color: '#fde047',
      text: 'A Legendary Golden Stag appeared near Whispering Stone Ruins! (+500 pts)', timestamp: now
    });
  }
}

function serializeAnimalFull(a) {
  return {
    id: a.id, species: a.species, isBuck: a.isBuck, isGolden: !!a.isGolden,
    variant: a.variant, scale: +a.scale.toFixed(2),
    x: +a.x.toFixed(2), y: +a.y.toFixed(2), z: +a.z.toFixed(2),
    yaw: +a.yaw.toFixed(2), speed: +a.speed.toFixed(2),
    state: a.state, hp: a.hp, maxHp: a.maxHp
  };
}

const VIP_BOLT200_EMAILS = new Set(['kyleeerie588@gmail.com', 'kaiwery588@gmail.com']);
function hasBolt200Unlocked(p) {
  return !!p && (
    (p.score || 0) >= 5000 ||
    (Array.isArray(p.ownedItems) && p.ownedItems.includes('bolt200_unlocked')) ||
    VIP_BOLT200_EMAILS.has(String(p.email || '').trim().toLowerCase())
  );
}

function serializePlayer(p) {
  return {
    id: p.id, name: p.name, color: p.color,
    clanTag: p.clanTag || '', clanColor: p.clanColor || '',
    x: Math.round(p.x * 100) * 0.01, y: Math.round(p.y * 100) * 0.01, z: Math.round(p.z * 100) * 0.01,
    yaw: Math.round(p.yaw * 1000) * 0.001, pitch: Math.round(p.pitch * 1000) * 0.001,
    state: p.state, aiming: !!p.aiming, crouching: !!p.crouching,
    weapon: p.weapon || 'rifle', hp: Math.round(p.hp),
    medkits: p.medkits ?? 2,
    traps: p.traps ?? 3,
    safeMode: !!p.safeMode,
    bolt200Unlocked: hasBolt200Unlocked(p),
    outfit: p.outfit || 'default',
    coins: Math.round(p.coins || 0),
    wood: Math.round(p.wood || 0),
    score: p.score, streak: p.streak
  };
}

function applyAnimalDamage(player, socket, hitAnimal, weapon, isHeadshot, drawPower) {
  const sp = hitAnimal.species;
  const shotDistance = Math.round(Math.hypot(player.x - hitAnimal.x, player.z - hitAnimal.z));

  let damage = 65;
  if (weapon === 'rifle') damage = isHeadshot ? 115 : 65;
  else if (weapon === 'sniper') damage = isHeadshot ? 210 : 130;
  else if (weapon === 'repeater') damage = isHeadshot ? 95 : 50;
  else if (weapon === 'shotgun') {
    const falloff = clamp(1.15 - shotDistance / 46, 0.25, 1.0);
    damage = Math.round((isHeadshot ? 135 : 95) * falloff);
  } else if (weapon === 'bow') {
    const pwr = clamp(Number(drawPower) || 0.7, 0.35, 1.0);
    damage = Math.round((isHeadshot ? 145 : 88) * pwr);
  } else if (weapon === 'bolt200') {
    damage = isHeadshot ? 360 : 240;
  } else if (weapon === 'mg_turret') {
    damage = isHeadshot ? 95 : 58;
  }

  if (Array.isArray(player.ownedItems) && player.ownedItems.includes('hollow_point')) {
    damage = Math.round(damage * 1.35);
  }
  hitAnimal.hp -= damage;

  if (hitAnimal.hp <= 0) {
    hitAnimal.hp = 0;
    hitAnimal.state = 'dead';
    hitAnimal.deadTimer = 5.0;
    hitAnimal.speed = 0;

    const now = Date.now();
    player.streak = (now - player.lastKillAt <= 28000) ? Math.min(5, player.streak + 1) : 1;
    player.lastKillAt = now;

    const baseTable = {
      deer: hitAnimal.isGolden ? 500 : 150,
      rabbit: 75,
      fox: 140,
      boar: 175,
      wolf: 220,
      eagle: 250,
      bear: 300,
      moose: 340,
      duck: 95,
      ram: 220,
      cougar: 280,
      turkey: 115,
      bison: 360,
      elk: 275,
      raccoon: 110,
      otter: 125,
      goat: 210,
      owl: 230
    };
    let basePoints = baseTable[sp] || 100;
    const bonuses = [];

    if (isHeadshot && sp !== 'rabbit' && sp !== 'eagle') {
      basePoints += 50;
      bonuses.push('Headshot');
    }
    if (sp === 'eagle') bonuses.push('Sky Shot');
    if (weapon === 'bow') { basePoints += 40; bonuses.push('Silent Bow'); }
    if ((sp === 'deer' || sp === 'moose' || sp === 'bear') && shotDistance >= 65) {
      basePoints += 50; bonuses.push('Long Shot');
    } else if (sp !== 'eagle' && shotDistance >= 45 && (sp === 'rabbit' || sp === 'fox' || sp === 'wolf')) {
      basePoints += 45; bonuses.push('Long Shot');
    }

    if (activeEvent && (activeEvent.species === sp || (activeEvent.species === 'rabbit' && sp === 'fox'))) {
      basePoints = Math.round(basePoints * activeEvent.multiplier);
      bonuses.push('2x Bounty');
    }

    const streakMult = player.streak >= 2 ? 1 + (player.streak - 1) * 0.25 : 1;
    const points = Math.round(basePoints * streakMult);
    if (player.streak >= 2) bonuses.push(`${streakMult.toFixed(2).replace(/\.00$/, '')}x Streak`);

    addPlayerScore(player, points);
    player.wood = Math.min(2000, (player.wood || 0) + 30);
    awardCoins(player, socket, Math.max(25, Math.round(points * 0.45)));
    const trophyKey = hitAnimal.isGolden ? 'golden_stag' : (['bear', 'moose', 'wolf', 'deer'].includes(sp) ? sp : null);
    if (trophyKey && Array.isArray(player.trophies) && !player.trophies.includes(trophyKey)) {
      player.trophies.push(trophyKey);
      socket.emit('trophyUnlocked', { key: trophyKey, trophies: player.trophies });
    }
    persistPlayerProgress(player);
    socket.emit('woodUpdate', { wood: player.wood });

    roomEmit('animalKilled', {
      animalId: hitAnimal.id, species: sp, isBuck: hitAnimal.isBuck, isGolden: !!hitAnimal.isGolden,
      killerId: player.id, killerName: player.name, killerColor: player.color,
      weapon,
      points, streak: player.streak, distance: shotDistance, isHeadshot, bonuses,
      x: hitAnimal.x, y: hitAnimal.y, z: hitAnimal.z,
      dirX: (hitAnimal.x - player.x) / Math.max(1, shotDistance),
      dirZ: (hitAnimal.z - player.z) / Math.max(1, shotDistance)
    });
    roomEmit('leaderboard', getLeaderboard());

    if (hitAnimal.isGolden || sp === 'moose' || sp === 'bear' || sp === 'eagle' || shotDistance >= 75) {
      const labels = {
        deer: hitAnimal.isGolden ? 'LEGENDARY GOLDEN STAG' : (hitAnimal.isBuck ? 'Buck' : 'Deer'),
        moose: 'Giant Moose', bear: 'Grizzly Bear', wolf: 'Timber Wolf',
        boar: 'Wild Boar', fox: 'Red Fox', eagle: 'Soaring Eagle', rabbit: 'Rabbit'
      };
      broadcastChat({
        id: `kill_${now}_${Math.random().toString(36).slice(2, 6)}`,
        system: true,
        name: hitAnimal.isGolden ? 'LEGENDARY' : 'Trophy',
        color: hitAnimal.isGolden ? '#fde047' : '#fbbf24',
        text: `${player.name} hunted a ${labels[sp]} from ${shotDistance}m! (+${points} pts)`,
        timestamp: now
      });
    }
  } else {
    hitAnimal.bleeding = true;
    if (sp === 'bear' || sp === 'wolf' || sp === 'boar') {
      triggerPredatorCharge(hitAnimal, player.id, sp === 'boar' ? 7 : 12);
    } else {
      triggerFlee(hitAnimal, player.x, player.z, 9.0);
    }
    roomEmit('animalWounded', {
      animalId: hitAnimal.id, species: sp,
      x: hitAnimal.x, y: hitAnimal.y, z: hitAnimal.z,
      heavy: weapon === 'sniper' || weapon === 'shotgun' || isHeadshot
    });
    socket.emit('animalHit', {
      animalId: hitAnimal.id, species: sp, hp: hitAnimal.hp, maxHp: hitAnimal.maxHp, distance: shotDistance, isHeadshot
    });
  }
}


  function ensureInitialized() {
    if (initialized) return;
    initialized = true;
    if (realmMode === 'home' && ownerEmail && typeof loadHomeData === 'function') {
      const saved = loadHomeData(ownerEmail);
      if (saved) {
        if (saved.mapId && saved.mapId !== currentMap) {
          currentMap = terrain.setMap(saved.mapId);
          worldObjects = terrain.generateWorldObjects();
          rebuildTreeGrid();
        }
        if (Array.isArray(saved.buildings)) {
          let maxB = 0;
          for (const b of saved.buildings) {
            if (!b || !b.id) continue;
            buildings.set(b.id, b);
            const num = parseInt(String(b.id).replace(/\D+/g, ''), 10);
            if (Number.isFinite(num) && num > maxB) maxB = num;
          }
          nextBuildId = Math.max(nextBuildId, maxB + 1);
        }
        if (Array.isArray(saved.traps)) {
          let maxT = 0;
          for (const tr of saved.traps) {
            if (!tr || !tr.id) continue;
            traps.set(tr.id, tr);
            const num = parseInt(String(tr.id).replace(/\D+/g, ''), 10);
            if (Number.isFinite(num) && num > maxT) maxT = num;
          }
          nextTrapId = Math.max(nextTrapId, maxT + 1);
        }
      }
    }
    initWildlife();
  }

  function checkDailyReset(now = Date.now(), overrideDayKey = null) {
    if (realmMode !== 'public') return false;
    const today = overrideDayKey || getCurrentDayKey(new Date(now));
    if (today === competitionDayKey) return false;

    // Pick yesterday's Hunting Day Champion before resetting!
    let winner = null;
    for (const entry of dailyScores.values()) {
      if (!winner || entry.dailyScore > winner.dailyScore) winner = entry;
    }

    competitionDayKey = today;
    buildings.clear();
    traps.clear();
    dailyScores.clear();
    for (const p of players.values()) p.dailyScore = 0;

    const winText = winner && winner.dailyScore > 0
      ? ` Yesterday's Champion: ${winner.name} (${winner.dailyScore.toLocaleString()} pts)!`
      : '';
    roomEmit('publicDayReset', {
      dayKey: today,
      nextResetAt: getNextDayResetMs(new Date(now)),
      winner: winner ? { name: winner.name, score: winner.dailyScore } : null
    });
    roomEmit('leaderboard', getLeaderboard());
    broadcastChat({
      id: `dayreset_${now}`,
      system: true,
      name: 'HUNTING DAY',
      color: '#fde047',
      text: `🌅 New Public Hunting Day (${today})! All placed buildings & traps have been cleared for a fresh competition.${winText}`,
      timestamp: now
    });
    return true;
  }

  const handlers = {};

  handlers['playerMove'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data) return;
    const nowM = Date.now();
    if (nowM - (player.lastMoveAt || 0) < 28) return;
    player.lastMoveAt = nowM;

    const x = clamp(Number(data.x) || 0, -terrain.PLAYABLE_RADIUS, terrain.PLAYABLE_RADIUS);
    const z = clamp(Number(data.z) || 0, -terrain.PLAYABLE_RADIUS, terrain.PLAYABLE_RADIUS);
    const groundY = terrain.getHeight(x, z);
    player.x = x;
    player.z = z;
    player.y = clamp(Number(data.y) || groundY, groundY - 0.5, groundY + 24);
    player.yaw = Number(data.yaw) || 0;
    player.pitch = clamp(Number(data.pitch) || 0, -1.5, 1.5);
    player.state = ['idle', 'walk', 'run', 'jump'].includes(data.state) ? data.state : 'idle';
    player.aiming = !!data.aiming;
    player.crouching = !!data.crouching;
    if (['rifle', 'shotgun', 'bow', 'sniper', 'repeater', 'fishing_rod', 'hammer', 'camera'].includes(data.weapon)) {
      player.weapon = data.weapon;
    } else if (data.weapon === 'bolt200' && hasBolt200Unlocked(player)) {
      player.weapon = 'bolt200';
    }
  };

  handlers['deerCall'] = (socket) => {
    const player = players.get(socket.id);
    if (!player) return;
    const now = Date.now();
    if (now - player.lastCallAt < 4500) return;
    player.lastCallAt = now;

    let lured = 0;
    for (const animal of animals.values()) {
      if (animal.state === 'dead' || (animal.species !== 'deer' && animal.species !== 'moose')) continue;
      const dist = Math.hypot(animal.x - player.x, animal.z - player.z);
      if (dist <= 95 && dist > 12) {
        animal.state = 'curious';
        animal.targetX = player.x + (Math.random() - 0.5) * 14;
        animal.targetZ = player.z + (Math.random() - 0.5) * 14;
        animal.stateTimer = 8.5;
        animal.fleeTimer = 0;
        lured++;
      }
    }
    roomEmit('deerCallSound', { callerId: player.id, x: player.x, y: player.y, z: player.z, lured });
  };

  // Fishing Events
  handlers['fishCast'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data) return;
    const bx = Number(data.x);
    const bz = Number(data.z);
    if (!Number.isFinite(bx) || !Number.isFinite(bz)) return;
    if (!terrain.isWater(bx, bz, 0.35) || Math.hypot(player.x - bx, player.z - bz) > 25) {
      socket.emit('fishMissed', { reason: 'Cast into Emerald Pond water (stand near the shore or Fishing Dock)!' });
      return;
    }
    const now = Date.now();
    fishingSessions.set(socket.id, {
      bobberX: bx,
      bobberZ: bz,
      state: 'waiting',
      biteAt: now + 2600 + Math.random() * 4200,
      expireAt: 0
    });
    roomEmit('playerFishing', { playerId: socket.id, active: true, x: bx, z: bz, biting: false });
  };

  handlers['fishReel'] = (socket) => {
    const player = players.get(socket.id);
    const sess = fishingSessions.get(socket.id);
    if (!player || !sess) return;

    const now = Date.now();
    if (sess.state === 'bite' && now <= sess.expireAt) {
      fishingSessions.delete(socket.id);
      roomEmit('playerFishing', { playerId: socket.id, active: false });

      const fish = pickRandomFish(Array.isArray(player.ownedItems) && player.ownedItems.includes('lucky_lure'));
      let points = fish.points;
      const bonuses = [];
      if (activeEvent && activeEvent.species === 'fish') {
        points = Math.round(points * activeEvent.multiplier);
        bonuses.push('2x Frenzy');
      }
      addPlayerScore(player, points);
      player.wood = Math.min(2000, (player.wood || 0) + 20);
      awardCoins(player, socket, Math.max(20, Math.round(points * 0.45)));
      if (fish.rarity === 'legendary' && Array.isArray(player.trophies) && !player.trophies.includes('golden_koi')) {
        player.trophies.push('golden_koi');
        socket.emit('trophyUnlocked', { key: 'golden_koi', trophies: player.trophies });
        persistPlayerProgress(player);
      }
      socket.emit('woodUpdate', { wood: player.wood });

      roomEmit('fishCaught', {
        anglerId: player.id,
        anglerName: player.name,
        anglerColor: player.color,
        fishName: fish.name,
        lbs: fish.lbs,
        rarity: fish.rarity,
        color: fish.color,
        points,
        bonuses
      });
      roomEmit('leaderboard', getLeaderboard());

      if (fish.rarity === 'epic' || fish.rarity === 'legendary') {
        broadcastChat({
          id: `fish_${now}`, system: true,
          name: fish.rarity === 'legendary' ? 'LEGENDARY CATCH' : 'Angler',
          color: fish.color,
          text: `${player.name} reeled in a ${fish.lbs} lb ${fish.name}! (+${points} pts)`,
          timestamp: now
        });
      }
    } else {
      fishingSessions.delete(socket.id);
      roomEmit('playerFishing', { playerId: socket.id, active: false });
      socket.emit('fishMissed', { reason: 'Reeled in too early — wait for the bobber to plunge!' });
    }
  };

  handlers['fishCancel'] = (socket) => {
    if (fishingSessions.has(socket.id)) {
      fishingSessions.delete(socket.id);
      roomEmit('playerFishing', { playerId: socket.id, active: false });
    }
  };

  // Building System Events (Houses, Lodges, Modular Pieces & Wood Chopping)
  handlers['chopTree'] = (socket) => {
    const player = players.get(socket.id);
    if (!player) return;
    const now = Date.now();
    if (now - player.lastChopAt < 1100) return;

    let nearTree = false;
    for (let i = 0; i < worldObjects.trees.length; i++) {
      const tr = worldObjects.trees[i];
      if (Math.hypot(player.x - tr.x, player.z - tr.z) <= 5.5) {
        nearTree = true;
        break;
      }
    }
    if (!nearTree) {
      socket.emit('buildFeedback', { ok: false, message: 'Stand close to a pine tree and press E to chop timber!' });
      return;
    }
    player.lastChopAt = now;
    player.wood = Math.min(2000, (player.wood || 0) + 25);
    persistPlayerProgress(player);
    socket.emit('woodUpdate', { wood: player.wood, gained: 25 });
  };

  handlers['buildPlace'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data) return;

    const spec = BUILD_TYPES[data.type];
    if (!spec) return;

    if (buildings.size >= MAX_BUILDINGS) {
      socket.emit('buildFeedback', { ok: false, message: 'World building limit reached! Right-click old pieces to demolish.' });
      return;
    }
    if ((player.wood || 0) < spec.cost) {
      socket.emit('buildFeedback', { ok: false, message: `Need ${spec.cost} Wood! Press E near a pine tree to chop timber.` });
      return;
    }

    const x = clamp(Number(data.x) || 0, -terrain.PLAYABLE_RADIUS + 6, terrain.PLAYABLE_RADIUS - 6);
    const z = clamp(Number(data.z) || 0, -terrain.PLAYABLE_RADIUS + 6, terrain.PLAYABLE_RADIUS - 6);
    if (Math.hypot(player.x - x, player.z - z) > 28) return;

    const groundY = terrain.getHeight(x, z);
    if (groundY < terrain.WATER_LEVEL - 0.5 && data.type !== 'floor' && data.type !== 'lantern') {
      socket.emit('buildFeedback', { ok: false, message: 'Cannot build that in deep pond water (use Wood Floors for piers)!' });
      return;
    }

    const y = clamp(Number(data.y), groundY - 0.5, groundY + 26);
    const rotY = Number(data.rotY) || 0;

    player.wood -= spec.cost;
    const item = {
      id: `b${nextBuildId++}`,
      type: data.type,
      x: +x.toFixed(2),
      y: +y.toFixed(2),
      z: +z.toFixed(2),
      rotY: +rotY.toFixed(3),
      ownerId: player.id,
      ownerName: player.name,
      color: player.color
    };

    buildings.set(item.id, item);
    saveHomeEstate();
    persistPlayerProgress(player);
    roomEmit('buildPlaced', item);
    socket.emit('woodUpdate', { wood: player.wood });

    if (data.type === 'cabin_hut' || data.type === 'hunting_lodge' || data.type === 'treehouse' || data.type === 'hunting_tower' || data.type === 'mg_tower') {
      broadcastChat({
        id: `bld_${Date.now()}`,
        system: true,
        name: 'Builder',
        color: player.color,
        text: `${player.name} built a ${spec.name}!`,
        timestamp: Date.now()
      });
    }
  };

  handlers['buildRemove'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data || !data.id) return;
    const item = buildings.get(data.id);
    if (!item) return;
    if (Math.hypot(player.x - item.x, player.z - item.z) > 28) return;

    buildings.delete(item.id);
    saveHomeEstate();
    const spec = BUILD_TYPES[item.type];
    const refund = spec ? (item.ownerId === player.id ? spec.cost : Math.round(spec.cost * 0.5)) : 5;
    player.wood = Math.min(2000, (player.wood || 0) + refund);
    persistPlayerProgress(player);
    roomEmit('buildRemoved', { id: item.id });
    socket.emit('woodUpdate', { wood: player.wood });
  };

  // Field Medkit ([H] key) & Supply Drop Loot ([E] near crate)
  handlers['useMedkit'] = (socket) => {
    const player = players.get(socket.id);
    if (!player) return;
    if ((player.medkits || 0) <= 0) {
      socket.emit('buildFeedback', { ok: false, message: 'No Medkits left! Claim Supply Drops or win PvP duels for more.' });
      return;
    }
    if (player.hp >= 100) {
      socket.emit('buildFeedback', { ok: false, message: 'Already at full 100 HP!' });
      return;
    }
    player.medkits--;
    player.hp = Math.min(100, player.hp + 55);
    persistPlayerProgress(player);
    socket.emit('medkitUsed', { hp: player.hp, medkits: player.medkits });
  };

  handlers['lootCrate'] = (socket) => {
    const player = players.get(socket.id);
    if (!player || !activeCrate || !activeCrate.landed) return;
    if (Math.hypot(player.x - activeCrate.x, player.z - activeCrate.z) > 6.5) return;

    const crateId = activeCrate.id;
    activeCrate = null;
    nextCrateAt = Date.now() + 70000;
    addPlayerScore(player, 300);
    player.wood = Math.min(9999, (player.wood || 0) + 150);
    awardCoins(player, socket, 180);
    player.hp = 100;
    player.medkits = Math.min(99, (player.medkits || 0) + 2);
    player.traps = Math.min(999, (player.traps || 0) + 3);
    persistPlayerProgress(player);

    roomEmit('supplyDrop', null);
    roomEmit('crateLooted', { crateId, looterId: player.id, looterName: player.name, looterColor: player.color });
    socket.emit('woodUpdate', { wood: player.wood });
    socket.emit('medkitUsed', { hp: player.hp, medkits: player.medkits, traps: player.traps });
    roomEmit('leaderboard', getLeaderboard());
    broadcastChat({
      id: `loot_${Date.now()}`, system: true, name: 'AIRDROP', color: '#fde047',
      text: `${player.name} claimed the Supply Drop Crate! (+300 pts, +150 Wood, Full Medkits)`,
      timestamp: Date.now()
    });
  };

  handlers['playerShoot'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data) return;

    if (data.weapon === 'bolt200' && !hasBolt200Unlocked(player)) {
      socket.emit('buildFeedback', { ok: false, message: '🔒 APEX 200-BULLET MINIGUN requires 5,000+ Points to unlock!' });
      return;
    }
    const weapon = ['rifle', 'shotgun', 'bow', 'sniper', 'repeater', 'bolt200', 'mg_turret'].includes(data.weapon) ? data.weapon : 'rifle';
    const minCd = weapon === 'mg_turret' ? 60 : (weapon === 'repeater' ? 230 : (weapon === 'shotgun' ? 320 : (weapon === 'bow' ? 380 : (weapon === 'bolt200' ? 700 : (weapon === 'sniper' ? 950 : 500)))));
    const now = Date.now();
    if (now - player.lastShotAt < minCd) return;
    player.lastShotAt = now;

    const origin = data.origin || { x: player.x, y: player.y + 1.6, z: player.z };
    const endPoint = data.endPoint || {
      x: origin.x + (data.dir ? data.dir.x * 160 : 0),
      y: origin.y + (data.dir ? data.dir.y * 160 : 0),
      z: origin.z + (data.dir ? data.dir.z * 160 : -160)
    };

    const noiseMult = weapon === 'bow' ? 0.0 : (weapon === 'sniper' ? 1.45 : (weapon === 'bolt200' ? 1.35 : (weapon === 'shotgun' ? 1.15 : 1.0)));
    alertWildlifeFromGunshot(origin.x, origin.z, player.id, noiseMult);

    // 1. Check PvP Player Hit!
    let anyHit = false;
    if (data.hitPlayerId && players.has(data.hitPlayerId) && data.hitPlayerId !== player.id) {
      const victim = players.get(data.hitPlayerId);
      const dist = Math.round(Math.hypot(player.x - victim.x, player.z - victim.z));
      if (player.safeMode || victim.safeMode) {
        socket.emit('buildFeedback', { ok: false, message: victim.safeMode ? `${victim.name} is in Safe Mode (Protected)!` : 'Safe Mode ON — Press [P] to turn off Safe Mode for PvP!' });
      } else if (typeof areAllies === 'function' && areAllies(player.email, victim.email)) {
        socket.emit('buildFeedback', { ok: false, message: `🤝 Friendly Fire Protected — ${victim.name} is your Friend or Clanmate!` });
      } else if (isInSafeZone(player.x, player.z) || isInSafeZone(victim.x, victim.z) || now < (victim.spawnShieldUntil || 0)) {
        socket.emit('buildFeedback', { ok: false, message: 'Camp Safe Zone / Spawn Protection — Step outside camp for PvP!' });
      } else {
        const hitDist = Math.hypot((endPoint.x || victim.x) - victim.x, (endPoint.z || victim.z) - victim.z);
        if (hitDist <= 5.5) {
          anyHit = true;
          const isHeadshot = !!data.isHeadshot;
          const pvpDmg = weapon === 'bolt200' ? 100
            : weapon === 'mg_turret' ? (isHeadshot ? 48 : 28)
              : weapon === 'sniper' ? (isHeadshot ? 100 : 75)
              : weapon === 'rifle' ? (isHeadshot ? 100 : 48)
                : weapon === 'shotgun' ? Math.round(clamp(1.15 - dist / 42, 0.25, 1.0) * (isHeadshot ? 105 : 82))
                  : weapon === 'bow' ? (isHeadshot ? 95 : 55)
                    : (isHeadshot ? 78 : 35);

          victim.hp = Math.max(0, victim.hp - pvpDmg);
          victim.lastDamagedAt = now;
          const vSock = io.sockets.sockets.get(victim.id);
          if (vSock) {
            vSock.emit('playerDamaged', {
              hp: victim.hp, damage: pvpDmg,
              knockX: (victim.x - player.x) / Math.max(1, dist),
              knockZ: (victim.z - player.z) / Math.max(1, dist),
              source: player.name, species: 'bullet'
            });
          }
          roomEmit('animalWounded', { x: victim.x, y: victim.y, z: victim.z, heavy: isHeadshot || weapon === 'sniper' || weapon === 'shotgun' });

          if (victim.hp <= 0) {
            let pts = 250 + (isHeadshot ? 100 : 0) + (victim.streak >= 2 ? 100 : 0);
            addPlayerScore(player, pts);
            player.pvpKills = (player.pvpKills || 0) + 1;
            player.streak = Math.min(5, (player.streak || 0) + 1);
            player.lastKillAt = now;
            player.wood = Math.min(9999, (player.wood || 0) + 50);
            player.medkits = Math.min(99, (player.medkits || 0) + 1);
            persistPlayerProgress(player);
            socket.emit('woodUpdate', { wood: player.wood });
            socket.emit('medkitUsed', { hp: player.hp, medkits: player.medkits, silent: true });
            socket.emit('pvpKillConfirm', { victimName: victim.name, points: pts, distance: dist, isHeadshot, streak: player.streak });
            eliminatePlayer(victim, player, weapon, dist, isHeadshot);
          } else {
            socket.emit('animalHit', { animalId: victim.id, species: victim.name, hp: victim.hp, maxHp: 100, distance: dist, isHeadshot });
          }
        }
      }
    }

    // 2. Check AI Rival Outlaw Hit!
    if (!anyHit && data.hitOutlawId && outlaws.has(data.hitOutlawId)) {
      const o = outlaws.get(data.hitOutlawId);
      if (o && o.state !== 'dead') {
        const hitDist = Math.hypot((endPoint.x || o.x) - o.x, (endPoint.z || o.z) - o.z);
        if (hitDist <= 4.5) {
          anyHit = true;
          const dist = Math.round(Math.hypot(player.x - o.x, player.z - o.z));
          const isHeadshot = !!data.isHeadshot;
          const dmg = weapon === 'sniper' ? (isHeadshot ? 140 : 85)
            : weapon === 'rifle' ? (isHeadshot ? 100 : 55)
              : weapon === 'shotgun' ? Math.round(clamp(1.15 - dist / 42, 0.25, 1.0) * 95)
                : weapon === 'bow' ? (isHeadshot ? 100 : 60)
                  : (isHeadshot ? 80 : 40);
          o.hp -= dmg;
          roomEmit('animalWounded', { x: o.x, y: o.y, z: o.z, heavy: isHeadshot || weapon === 'sniper' });

          if (o.hp <= 0) {
            o.hp = 0; o.state = 'dead'; o.deadTimer = 5.5;
            const pts = 275 + (isHeadshot ? 100 : 0);
            addPlayerScore(player, pts);
            player.streak = Math.min(5, (player.streak || 0) + 1);
            player.lastKillAt = now;
            player.wood = Math.min(9999, (player.wood || 0) + 60);
            player.medkits = Math.min(99, (player.medkits || 0) + 1);
            persistPlayerProgress(player);
            socket.emit('woodUpdate', { wood: player.wood });
            socket.emit('medkitUsed', { hp: player.hp, medkits: player.medkits, silent: true });
            roomEmit('outlawKilled', {
              outlawId: o.id, outlawName: o.name,
              killerId: player.id, killerName: player.name, killerColor: player.color,
              points: pts, streak: player.streak, distance: dist, isHeadshot,
              x: o.x, y: o.y, z: o.z
            });
            roomEmit('leaderboard', getLeaderboard());
          } else {
            socket.emit('animalHit', { animalId: o.id, species: o.name, hp: o.hp, maxHp: o.maxHp, distance: dist, isHeadshot });
          }
        }
      }
    }

    // 3. Check Wildlife Hits
    const maxHits = weapon === 'bolt200' ? 12 : 6;
    const rawHits = Array.isArray(data.hits) && data.hits.length
      ? data.hits.slice(0, maxHits)
      : (data.hitAnimalId ? [{ animalId: data.hitAnimalId, isHeadshot: !!data.isHeadshot, point: endPoint }] : []);

    let anyAnimalHit = anyHit;
    const processed = new Set();

    for (const h of rawHits) {
      if (!h || !h.animalId || processed.has(h.animalId)) continue;
      const candidate = animals.get(h.animalId);
      if (!candidate || candidate.state === 'dead') continue;
      const pt = h.point || endPoint;
      const hitDist = Math.hypot((pt.x || candidate.x) - candidate.x, (pt.z || candidate.z) - candidate.z);
      const tolerance = (candidate.species === 'eagle' || candidate.species === 'owl') ? 8.5 : (candidate.species === 'bear' || candidate.species === 'moose' || candidate.species === 'elk' || candidate.species === 'bison' ? 6.2 : 5.0);
      if (hitDist <= tolerance) {
        processed.add(h.animalId);
        anyAnimalHit = true;
        applyAnimalDamage(player, socket, candidate, weapon, !!h.isHeadshot, data.drawPower);
      }
    }

    const hitKind = anyAnimalHit ? 'animal' : (data.hitTerrain ? 'world' : 'none');

    roomEmit('bulletFired', {
      shooterId: player.id,
      weapon,
      origin,
      endPoint,
      pellets: Array.isArray(data.pellets) ? data.pellets.slice(0, 8) : null,
      hitKind
    });
  };

  // === FUN WORLD INTERACTIONS: ATVs, Explosive Barrels, Shooting Range & Steel Bear Traps ===
  handlers['vehicleMount'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data || !data.id) return;
    const v = vehicles.get(data.id);
    if (!v) return;
    if (v.driverId && v.driverId !== socket.id) {
      socket.emit('buildFeedback', { ok: false, message: 'Another hunter is already driving this ATV!' });
      return;
    }
    if (Math.hypot(player.x - v.x, player.z - v.z) > 6.5) return;
    // Dismount any other vehicle this player was driving
    for (const ov of vehicles.values()) {
      if (ov.driverId === socket.id) { ov.driverId = null; ov.speed = 0; }
    }
    v.driverId = socket.id;
    roomEmit('vehicleUpdate', v);
  };

  handlers['vehicleDismount'] = (socket) => {
    for (const v of vehicles.values()) {
      if (v.driverId === socket.id) {
        v.driverId = null;
        v.speed = 0;
        v.steer = 0;
        roomEmit('vehicleUpdate', v);
      }
    }
  };

  handlers['vehicleSync'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data || !data.id) return;
    const v = vehicles.get(data.id);
    if (!v || v.driverId !== socket.id) return;
    const x = clamp(Number(data.x) || v.x, -terrain.PLAYABLE_RADIUS + 4, terrain.PLAYABLE_RADIUS - 4);
    const z = clamp(Number(data.z) || v.z, -terrain.PLAYABLE_RADIUS + 4, terrain.PLAYABLE_RADIUS - 4);
    if (terrain.getHeight(x, z) < terrain.WATER_LEVEL - 0.6) return;
    v.x = +x.toFixed(2);
    v.z = +z.toFixed(2);
    v.y = +(Number(data.y) || terrain.getHeight(x, z)).toFixed(2);
    v.yaw = +(Number(data.yaw) || 0).toFixed(3);
    v.speed = +clamp(Number(data.speed) || 0, -14, 28).toFixed(2);
    v.steer = +clamp(Number(data.steer) || 0, -0.7, 0.7).toFixed(3);
  };

  handlers['shootBarrel'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data || !data.id) return;
    const b = barrels.get(data.id);
    if (!b || !b.alive) return;
    const now = Date.now();
    b.alive = false;
    b.respawnAt = now + 25000;
    roomEmit('barrelExploded', { id: b.id, x: b.x, y: b.y, z: b.z, shooterId: player.id, shooterName: player.name });
    alertWildlifeFromGunshot(b.x, b.z, player.id, 1.8);

    // Blast damage to nearby wildlife (within 12m!)
    for (const a of animals.values()) {
      if (a.state === 'dead') continue;
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      if (d <= 12) {
        applyAnimalDamage(player, socket, a, 'sniper', d <= 6.5, 1.0);
      }
    }
    // Blast damage to nearby players outside Safe Zone & not in Safe Mode
    for (const p of players.values()) {
      if (p.hp <= 0 || p.safeMode || isInSafeZone(p.x, p.z)) continue;
      const d = Math.hypot(p.x - b.x, p.z - b.z);
      if (d <= 9.5) {
        const dmg = Math.round(clamp(1 - d / 10, 0.25, 1) * 95);
        p.hp = Math.max(0, p.hp - dmg);
        p.lastDamagedAt = now;
        const pSock = io.sockets.sockets.get(p.id);
        if (pSock) {
          pSock.emit('playerDamaged', {
            hp: p.hp, damage: dmg,
            knockX: (p.x - b.x) / Math.max(0.5, d),
            knockZ: (p.z - b.z) / Math.max(0.5, d),
            source: 'Fuel Barrel Explosion', species: 'explosion'
          });
        }
        if (p.hp <= 0) {
          eliminatePlayer(p, player, 'explosion', Math.round(d), false);
        }
      }
    }
  };

  handlers['shootTarget'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data) return;
    const now = Date.now();
    if (now - (player.lastTargetAt || 0) < 220) return;
    player.lastTargetAt = now;
    const dist = clamp(Math.round(Number(data.distance) || 20), 5, 220);
    const bullseye = !!data.bullseye;
    const pts = bullseye ? Math.round(25 + dist * 0.35) : Math.round(10 + dist * 0.15);
    addPlayerScore(player, pts);
    persistPlayerProgress(player);
    roomEmit('targetHit', {
      shooterId: player.id, shooterName: player.name,
      targetIdx: Number(data.targetIdx) || 0,
      distance: dist, bullseye, points: pts
    });
    roomEmit('leaderboard', getLeaderboard());
  };

  handlers['placeTrap'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data) return;
    if ((player.traps ?? 0) <= 0) {
      socket.emit('buildFeedback', { ok: false, message: 'No Steel Bear Traps left! Claim a Supply Drop to restock.' });
      return;
    }
    if (traps.size >= 1000) {
      socket.emit('buildFeedback', { ok: false, message: 'Max hunting traps active in the forest!' });
      return;
    }
    const x = clamp(Number(data.x) || player.x, -terrain.PLAYABLE_RADIUS + 4, terrain.PLAYABLE_RADIUS - 4);
    const z = clamp(Number(data.z) || player.z, -terrain.PLAYABLE_RADIUS + 4, terrain.PLAYABLE_RADIUS - 4);
    if (Math.hypot(x - player.x, z - player.z) > 6.5) return;
    if (terrain.isWater(x, z, 0.3)) {
      socket.emit('buildFeedback', { ok: false, message: 'Cannot set a bear trap underwater!' });
      return;
    }
    player.traps--;
    persistPlayerProgress(player);
    const trap = {
      id: `t${nextTrapId++}`,
      x: +x.toFixed(2), y: +terrain.getHeight(x, z).toFixed(2), z: +z.toFixed(2),
      ownerId: player.id, ownerName: player.name, armed: true
    };
    traps.set(trap.id, trap);
    saveHomeEstate();
    roomEmit('trapPlaced', trap);
    socket.emit('medkitUsed', { hp: player.hp, medkits: player.medkits, traps: player.traps, silent: true });
  };

  handlers['toggleSafeMode'] = (socket) => {
    const player = players.get(socket.id);
    if (!player) return;
    player.safeMode = !player.safeMode;
    if (player.safeMode) player.hp = 100;
    socket.emit('safeModeUpdated', { safeMode: player.safeMode, hp: player.hp });
  };

  handlers['launchFirework'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player) return;
    const now = Date.now();
    if (now - (player.lastFireworkAt || 0) < 1200) return;
    player.lastFireworkAt = now;
    const palettes = [
      [0xfef08a, 0xf97316, 0xef4444],
      [0x38bdf8, 0xa78bfa, 0xf472b6],
      [0x4ade80, 0xfde047, 0x22d3ee],
      [0xfb7185, 0xfbbf24, 0xffffff]
    ];
    const colors = palettes[Math.floor(Math.random() * palettes.length)];
    roomEmit('fireworkLaunched', {
      x: +(Number(data && data.x) || player.x).toFixed(2),
      y: +(Number(data && data.y) || (player.y + 1.8)).toFixed(2),
      z: +(Number(data && data.z) || player.z).toFixed(2),
      colors, launcherName: player.name
    });
  };

  handlers['stuntBonus'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data) return;
    const now = Date.now();
    if (now - (player.lastStuntAt || 0) < 2500) return;
    player.lastStuntAt = now;
    const dist = clamp(Math.round(Number(data.distance) || 12), 8, 120);
    const air = clamp(Number(data.airTime) || 0.8, 0.5, 6.0);
    const pts = Math.round(45 + dist * 2.5 + air * 25);
    addPlayerScore(player, pts);
    persistPlayerProgress(player);
    socket.emit('stuntConfirmed', { points: pts, distance: dist, airTime: +air.toFixed(1) });
    roomEmit('leaderboard', getLeaderboard());
  };

  handlers['campfireRoast'] = (socket) => {
    const player = players.get(socket.id);
    if (!player) return;
    const now = Date.now();
    if (now - (player.lastRoastAt || 0) < 3000) return;
    const nearCamp = Math.hypot(player.x - worldObjects.campfire.x, player.z - worldObjects.campfire.z) <= 5.5;
    const nearCabinFire = Math.hypot(player.x - worldObjects.cabin.x, player.z - worldObjects.cabin.z) <= 5.8;
    if (!nearCamp && !nearCabinFire) return;
    player.lastRoastAt = now;
    player.hp = Math.min(100, player.hp + 35);
    socket.emit('campfireRoasted', { hp: player.hp });
  };

  handlers['lootChest'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data || !data.id) return;
    const c = chests.get(data.id);
    if (!c || !c.alive) return;
    if (Math.hypot(player.x - c.x, player.z - c.z) > 6.0) return;
    c.alive = false;
    c.respawnAt = Date.now() + 45000;
    addPlayerScore(player, 200);
    player.wood = Math.min(9999, (player.wood || 0) + 100);
    awardCoins(player, socket, 150);
    player.medkits = Math.min(99, (player.medkits || 0) + 1);
    player.traps = Math.min(999, (player.traps || 0) + 1);
    persistPlayerProgress(player);
    roomEmit('chestLooted', { id: c.id, looterId: player.id, looterName: player.name, x: c.x, y: c.y, z: c.z });
    socket.emit('woodUpdate', { wood: player.wood });
    socket.emit('medkitUsed', { hp: player.hp, medkits: player.medkits, traps: player.traps, silent: true });
    roomEmit('leaderboard', getLeaderboard());
  };

  handlers['skeetHit'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data) return;
    const now = Date.now();
    if (now - (player.lastTargetAt || 0) < 160) return;
    player.lastTargetAt = now;
    const sweep = !!data.sweep;
    const pts = sweep ? 215 : 65;
    addPlayerScore(player, pts);
    awardCoins(player, socket, sweep ? 90 : 30);
    persistPlayerProgress(player);
    socket.emit('skeetConfirmed', { points: pts, sweep });
    roomEmit('leaderboard', getLeaderboard());
  };

  handlers['migrationHit'] = (socket) => {
    const player = players.get(socket.id);
    if (!player) return;
    const now = Date.now();
    if (now - (player.lastTargetAt || 0) < 200) return;
    player.lastTargetAt = now;
    addPlayerScore(player, 95);
    awardCoins(player, socket, 45);
    persistPlayerProgress(player);
    socket.emit('migrationConfirmed', { points: 95, coins: 45 });
    roomEmit('leaderboard', getLeaderboard());
  };

  // === ROCKY MOUNTAIN MAP SWITCH, PHOTO CAMERA, RACE TRACK & EMOTES ===
  handlers['switchMap'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player) return;
    const nextMap = (data && data.mapId === 'rocky') ? 'rocky' : ((data && data.mapId === 'pine') ? 'pine' : (currentMap === 'pine' ? 'rocky' : 'pine'));
    if (nextMap === currentMap) return;
    currentMap = terrain.setMap(nextMap);
    worldObjects = terrain.generateWorldObjects();
    rebuildTreeGrid();
    saveHomeEstate();
    // Snap all entities smoothly onto new terrain heights & move players to Basecamp
    for (const a of animals.values()) {
      if (a.species === 'duck' || a.species === 'otter') {
        a.y = terrain.WATER_LEVEL + (a.species === 'otter' ? 0.08 : 0.16);
      } else if (a.species !== 'eagle' && a.species !== 'owl') {
        a.y = terrain.getHeight(a.x, a.z);
      }
    }
    for (const v of vehicles.values()) {
      v.driverId = null; v.speed = 0; v.steer = 0;
      v.y = terrain.getHeight(v.x, v.z);
    }
    for (const b of barrels.values()) b.y = terrain.getHeight(b.x, b.z);
    for (const c of chests.values()) c.y = terrain.getHeight(c.x, c.z);
    for (const t of traps.values()) t.y = terrain.getHeight(t.x, t.z);
    for (const p of players.values()) {
      const sp = getPlayerSpawnPoint();
      p.x = sp.x; p.y = sp.y; p.z = sp.z;
    }
    roomEmit('mapChanged', {
      mapId: currentMap,
      vehicles: Array.from(vehicles.values()),
      barrels: Array.from(barrels.values()),
      chests: Array.from(chests.values()),
      players: Array.from(players.values()).map(serializePlayer)
    });
    broadcastChat({
      id: `map_${Date.now()}`, system: true, name: 'EXPEDITION', color: '#38bdf8',
      text: `${player.name} traveled to ${currentMap === 'rocky' ? '⛰ Rocky Mountain Peaks' : '🌲 Pine Valley'}!`,
      timestamp: Date.now()
    });
  };

  handlers['takePhoto'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data) return;
    const now = Date.now();
    if (now - (player.lastPhotoAt || 0) < 1800) return;
    player.lastPhotoAt = now;
    const subject = sanitizeText(data.subject || 'Wildlands Scenery', 28);
    const isGolden = !!data.isGolden;
    const dist = clamp(Math.round(Number(data.distance) || 25), 2, 180);
    const bonus = isGolden ? 350 : (data.isAnimal ? (dist < 25 ? 140 : 90) : 35);
    addPlayerScore(player, bonus);
    awardCoins(player, socket, Math.max(20, Math.round(bonus * 0.4)));
    persistPlayerProgress(player);
    socket.emit('photoScored', { subject, distance: dist, points: bonus, isGolden });
    roomEmit('leaderboard', getLeaderboard());
  };

  handlers['raceComplete'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data) return;
    const lapTime = Number(data.time);
    if (!Number.isFinite(lapTime) || lapTime < 10 || lapTime > 600) return;
    const isRecord = !fastestLap || lapTime < fastestLap.time;
    if (isRecord) fastestLap = { name: player.name, time: +lapTime.toFixed(2) };
    const pts = isRecord ? 450 : 300;
    addPlayerScore(player, pts);
    awardCoins(player, socket, isRecord ? 200 : 120);
    persistPlayerProgress(player);
    roomEmit('raceFinished', { racerId: player.id, racerName: player.name, time: +lapTime.toFixed(2), points: pts, isRecord, fastestLap });
    roomEmit('leaderboard', getLeaderboard());
  };

  handlers['raftRunComplete'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data || currentMap !== 'rocky') return;
    const now = Date.now();
    if (now - (player.lastRaftAt || 0) < 10000) return;
    const runSec = Number(data.timeSec);
    if (!Number.isFinite(runSec) || runSec < 5 || runSec > 600) return;
    player.lastRaftAt = now;
    const gates = clamp(Math.floor(Number(data.gatesCleared) || 0), 0, 6);
    const pts = 250 + gates * 35 + (gates === 6 ? 60 : 0);
    const coins = 120 + gates * 20;
    addPlayerScore(player, pts);
    awardCoins(player, socket, coins);
    persistPlayerProgress(player);
    roomEmit('raftRunFinished', {
      rafterId: player.id, rafterName: player.name,
      timeSec: +runSec.toFixed(1), gatesCleared: gates,
      points: pts, coins
    });
    roomEmit('leaderboard', getLeaderboard());
  };

  handlers['playerEmote'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player) return;
    const now = Date.now();
    if (now - (player.lastEmoteAt || 0) < 2200) return;
    player.lastEmoteAt = now;
    const kind = (data && data.kind === 'guitar') ? 'guitar' : 'wave';
    roomEmit('emotePlayed', { id: player.id, name: player.name, color: player.color, kind, x: player.x, y: player.y, z: player.z });
  };

  // === WILDERNESS OUTFITTER SHOP (Buy Supplies, Upgrades & Outfits) ===
  handlers['shopBuy'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data || !data.itemId) return;
    const item = SHOP_MAP.get(data.itemId);
    if (!item) return;

    const alreadyOwned = Array.isArray(player.ownedItems) && player.ownedItems.includes(item.id);
    if (item.cat === 'outfit' && alreadyOwned) {
      player.outfit = item.id;
      persistPlayerProgress(player);
      socket.emit('shopState', { coins: player.coins, ownedItems: player.ownedItems, outfit: player.outfit, message: `Equipped ${item.name}!` });
      roomEmit('playerOutfit', { id: player.id, outfit: player.outfit });
      return;
    }
    if (item.cat === 'upgrade' && alreadyOwned) {
      socket.emit('shopState', { coins: player.coins, ownedItems: player.ownedItems, outfit: player.outfit, message: `You already own ${item.name}!` });
      return;
    }
    if ((player.coins || 0) < item.cost) {
      socket.emit('shopState', { coins: player.coins, ownedItems: player.ownedItems, outfit: player.outfit, error: `Need ${item.cost} Coins! Hunt, fish, race, or find Treasure Chests to earn more.` });
      return;
    }

    player.coins -= item.cost;
    let purchaseMsg = `Purchased ${item.name}!`;
    if (item.cat === 'upgrade' || item.cat === 'outfit') {
      if (!Array.isArray(player.ownedItems)) player.ownedItems = [];
      player.ownedItems.push(item.id);
      if (item.cat === 'outfit') {
        player.outfit = item.id;
        roomEmit('playerOutfit', { id: player.id, outfit: player.outfit });
      }
    } else if (item.id === 'medkit_pack') {
      player.medkits = Math.min(99, (player.medkits || 0) + 3);
      player.hp = 100;
      purchaseMsg = `Purchased +3 Field Medkits! (Now holding ${player.medkits})`;
      socket.emit('medkitUsed', { hp: player.hp, medkits: player.medkits, traps: player.traps, silent: true });
    } else if (item.id === 'trap_pack') {
      player.traps = Math.min(999, (player.traps || 0) + 3);
      purchaseMsg = `Purchased +3 Steel Bear Traps! (Now holding ${player.traps})`;
      socket.emit('medkitUsed', { hp: player.hp, medkits: player.medkits, traps: player.traps, silent: true });
    } else if (item.id === 'wood_crate') {
      player.wood = Math.min(9999, (player.wood || 0) + 250);
      purchaseMsg = `Purchased +250 Wood! (Now holding ${player.wood})`;
      socket.emit('woodUpdate', { wood: player.wood });
    } else if (item.id === 'firework_show') {
      const palettes = [[0xfef08a, 0xf97316, 0xef4444], [0x38bdf8, 0xa78bfa, 0xf472b6], [0x4ade80, 0xfde047, 0x22d3ee]];
      for (let i = 0; i < 5; i++) {
        setTimeout(() => {
          roomEmit('fireworkLaunched', {
            x: +(player.x + (Math.random() - 0.5) * 10).toFixed(2),
            y: +(player.y + 2.0).toFixed(2),
            z: +(player.z + (Math.random() - 0.5) * 10).toFixed(2),
            colors: palettes[i % palettes.length], launcherName: player.name
          });
        }, i * 320);
      }
    }

    persistPlayerProgress(player);
    socket.emit('shopState', {
      coins: player.coins,
      ownedItems: player.ownedItems,
      outfit: player.outfit,
      message: purchaseMsg
    });
  };

  handlers['equipOutfit'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data) return;
    const target = data.outfit === 'default' ? 'default' : String(data.outfit || '');
    if (target !== 'default' && !(Array.isArray(player.ownedItems) && player.ownedItems.includes(target))) return;
    player.outfit = target;
    persistPlayerProgress(player);
    socket.emit('shopState', { coins: player.coins, ownedItems: player.ownedItems, outfit: player.outfit, message: target === 'default' ? 'Equipped Classic Hunter Outfit!' : 'Outfit Equipped!' });
    roomEmit('playerOutfit', { id: player.id, outfit: player.outfit });
  };

  handlers['chatMessage'] = (socket, data) => {
    const player = players.get(socket.id);
    if (!player || !data) return;
    const text = sanitizeText(data.text, 160);
    if (!text) return;

    // /c <msg> sends cross-server Clan Chat!
    if ((text.startsWith('/c ') || text.startsWith('/clan ')) && typeof broadcastClanChat === 'function') {
      if (!player.clanTag) {
        socket.emit('buildFeedback', { ok: false, message: 'Join or create a Clan first! Press [F] to open Social.' });
        return;
      }
      const clanMsg = text.replace(/^\/(clan|c)\s+/i, '').trim();
      if (clanMsg) broadcastClanChat(player.clanTag, player.name, player.clanColor || player.color, clanMsg);
      return;
    }

    const displayName = player.clanTag ? `[${player.clanTag}] ${player.name}` : player.name;
    broadcastChat({
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      system: false, senderId: player.id,
      name: displayName, color: player.clanColor || player.color,
      text, timestamp: Date.now()
    });
  };



  function joinSocket(socket, userRec) {
    ensureInitialized();
    checkDailyReset(Date.now());
    if (players.size >= capacity && !players.has(socket.id)) {
      socket.emit('serverFull', {
        serverId: realmId,
        serverName: realmName,
        message: realmName + ' is full (' + capacity + '/' + capacity + ')! Selecting another open server...'
      });
      return false;
    }
    socket.join(realmRoom);
    socket.data.realm = api;
    socket.data.userRec = userRec;

    if (players.size === 0) {
      worldTime = START_DAY_TIME;
    }

    const name = userRec.name;
    const spawn = getPlayerSpawnPoint();
    const color = PLAYER_COLORS[colorIdx++ % PLAYER_COLORS.length];

    const startingCoins = typeof userRec.coins === 'number'
      ? userRec.coins
      : Math.max(250, Math.round((userRec.score || 0) * 0.25));
    const cm = typeof getClanMeta === 'function' ? getClanMeta(userRec.email) : { clanTag: '', clanColor: '' };
    const player = {
      id: socket.id, email: userRec.email, name, color,
      clanTag: cm.clanTag || '', clanColor: cm.clanColor || '',
      x: spawn.x, y: spawn.y, z: spawn.z,
      yaw: Math.atan2(terrain.POND_CENTER.x - spawn.x, terrain.POND_CENTER.z - spawn.z),
      pitch: 0, state: 'idle', aiming: false, crouching: false,
      weapon: 'rifle', hp: 100,
      medkits: typeof userRec.medkits === 'number' ? userRec.medkits : 2,
      traps: typeof userRec.traps === 'number' ? userRec.traps : 3,
      safeMode: peaceful ? true : false,
      coins: startingCoins,
      outfit: userRec.outfit || 'default',
      ownedItems: Array.isArray(userRec.ownedItems) ? [...userRec.ownedItems] : [],
      trophies: Array.isArray(userRec.trophies) ? [...userRec.trophies] : [],
      wood: userRec.wood ?? 450,
      score: 0, // Points start fresh each session; all items, coins, wood, outfits, trophies & Home Land stay saved!
      dailyScore: realmMode === 'public' ? ((dailyScores.get(userRec.email) && dailyScores.get(userRec.email).dailyScore) || 0) : 0,
      streak: 0,
      pvpKills: 0, deaths: 0, spawnShieldUntil: Date.now() + 4000,
      lastMoveAt: 0, lastKillAt: 0, lastDamagedAt: 0, lastShotAt: 0, lastCallAt: 0, lastChopAt: 0, lastTargetAt: 0, lastFireworkAt: 0, lastStuntAt: 0, lastRoastAt: 0, lastPhotoAt: 0, lastEmoteAt: 0
    };
    players.set(socket.id, player);

    socket.emit('worldInit', {
      selfId: socket.id,
      server: getSummary(),
      fleet: getFleetSummary ? getFleetSummary() : null,
      mapId: currentMap,
      fastestLap,
      trophies: player.trophies,
      shopItems: SHOP_ITEMS,
      ownedItems: player.ownedItems,
      self: serializePlayer(player),
      players: Array.from(players.values()).map(serializePlayer),
      animals: Array.from(animals.values()).map(serializeAnimalFull),
      outlaws: Array.from(outlaws.values()).map(serializeOutlaw),
      buildings: Array.from(buildings.values()),
      vehicles: Array.from(vehicles.values()),
      barrels: Array.from(barrels.values()),
      traps: Array.from(traps.values()),
      chests: Array.from(chests.values()),
      supplyDrop: activeCrate,
      weather,
      leaderboard: getLeaderboard(),
      worldTime,
      activeEvent
    });

    socket.to(realmRoom).emit('playerJoined', serializePlayer(player));
    roomEmit('leaderboard', getLeaderboard());

    broadcastChat({
      id: 'sys_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      system: true, name: realmName, color: realmMode === 'home' ? '#34d399' : '#fde047',
      text: realmMode === 'home'
        ? `🏡 Welcome to ${player.name}'s Home Hunting Land! Everything you build & place here stays FOREVER unless you delete it.`
        : `🏆 ${player.name} entered ${realmName} — Public Hunting Day Competition! Build freely (resets tomorrow at midnight).`,
      timestamp: Date.now()
    });
    return true;
  }

  function leaveSocket(socket, reason) {
    if (!socket) return;
    socket.leave(realmRoom);
    if (socket.data && socket.data.realm === api) socket.data.realm = null;
    fishingSessions.delete(socket.id);
    for (const v of vehicles.values()) {
      if (v.driverId === socket.id) {
        v.driverId = null;
        v.speed = 0;
        v.steer = 0;
        roomEmit('vehicleUpdate', v);
      }
    }
    const player = players.get(socket.id);
    if (!player) return;
    persistPlayerProgress(player);
    players.delete(socket.id);
    roomEmit('playerLeft', { id: socket.id });
    roomEmit('leaderboard', getLeaderboard());
    broadcastChat({
      id: 'sys_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      system: true, name: realmName, color: '#94a3b8',
      text: player.name + (reason === 'switch' ? ' moved to another server.' : ' left the forest.'),
      timestamp: Date.now()
    });
  }

  function getSummary() {
    const online = players.size;
    return {
      id: realmId,
      name: realmName,
      region: realmRegion,
      mode: realmMode,
      dayKey: competitionDayKey,
      nextResetAt: realmMode === 'public' ? getNextDayResetMs() : null,
      mapId: currentMap,
      online,
      capacity,
      peaceful,
      status: online >= capacity ? 'full' : (online >= Math.round(capacity * 0.75) ? 'busy' : 'open')
    };
  }

  function step(tickCount, now) {
    // Check midnight next-day auto-clear for public competition realms even if empty (every ~10s)
    if (realmMode === 'public' && tickCount % 200 === 0) {
      checkDailyReset(now);
    }
    // Zero-CPU sleep when nobody is in this server!
    if (players.size === 0) return;

    worldTime = (worldTime + TICK_DT / DAY_DURATION_SECONDS) % 1;
    stepEvents(now);
    stepFishing(now);
    stepWildlife(TICK_DT);
    stepOutlawsAndDrops(TICK_DT, now);
    stepFunWorld(TICK_DT, now);

    // Compact 20Hz animal tuple snapshots: [id, x, y, z, yaw, speed, stateIdx, flags]
    // Sent EVERY tick (20Hz) for ultra-smooth client animations with zero string allocations!
    const animalTuples = [];
    for (const a of animals.values()) {
      animalTuples.push([
        a.id,
        Math.round(a.x * 100) * 0.01,
        Math.round(a.y * 100) * 0.01,
        Math.round(a.z * 100) * 0.01,
        Math.round(a.yaw * 100) * 0.01,
        Math.round(a.speed * 10) * 0.1,
        ANIMAL_STATE_IDX[a.state] ?? 0,
        a.bleeding ? 1 : 0
      ]);
    }

    const vehicleSnapshot = [];
    for (const v of vehicles.values()) {
      vehicleSnapshot.push({ id: v.id, x: v.x, y: v.y, z: v.z, yaw: v.yaw, speed: v.speed, steer: v.steer, driverId: v.driverId });
    }

    const crateSnap = activeCrate
      ? { id: activeCrate.id, x: activeCrate.x, y: Math.round(activeCrate.y * 100) * 0.01, z: activeCrate.z, landed: activeCrate.landed }
      : null;

    const wtRounded = Math.round(worldTime * 10000) * 0.0001;

    // Single shared roomEmit per realm lets Socket.io serialize & frame ONCE for all 50 players
    // (50x faster than per-socket serialization at 1,000 concurrent players!)
    const playerSnapshot = [];
    for (const p of players.values()) playerSnapshot.push(serializePlayer(p));
    roomEmit('worldTick', {
      t: wtRounded,
      w: weather,
      c: crateSnap,
      p: playerSnapshot,
      v: vehicleSnapshot,
      a: animalTuples
    });
  }

  function dispatch(eventName, socket, data) {
    const fn = handlers[eventName];
    if (fn) fn(socket, data);
  }

  function updatePlayerClan(socketId, clanTag, clanColor) {
    const p = players.get(socketId);
    if (!p) return;
    p.clanTag = clanTag || '';
    p.clanColor = clanColor || '';
    roomEmit('playerClanUpdated', { id: p.id, name: p.name, clanTag: p.clanTag, clanColor: p.clanColor });
    roomEmit('leaderboard', getLeaderboard());
  }

  function getOnlineHunters(excludeSocketId) {
    const res = [];
    for (const p of players.values()) {
      if (p.id === excludeSocketId) continue;
      res.push({ id: p.id, email: p.email, name: p.name, clanTag: p.clanTag || '', score: p.score || 0 });
    }
    return res;
  }

  const api = {
    id: realmId,
    name: realmName,
    region: realmRegion,
    capacity,
    peaceful,
    get online() { return players.size; },
    get mapId() { return currentMap; },
    get mode() { return realmMode; },
    get buildingCount() { return buildings.size; },
    get trapCount() { return traps.size; },
    getSummary,
    joinSocket,
    leaveSocket,
    dispatch,
    step,
    checkDailyReset,
    updatePlayerClan,
    getOnlineHunters
  };
  return api;
}

const REALM_EVENTS = [
  'playerMove', 'deerCall', 'fishCast', 'fishReel', 'fishCancel',
  'chopTree', 'buildPlace', 'buildRemove', 'useMedkit', 'lootCrate',
  'playerShoot', 'vehicleMount', 'vehicleDismount', 'vehicleSync',
  'shootBarrel', 'shootTarget', 'placeTrap', 'toggleSafeMode',
  'launchFirework', 'stuntBonus', 'campfireRoast', 'lootChest',
  'skeetHit', 'migrationHit', 'switchMap', 'takePhoto',
  'raceComplete', 'raftRunComplete', 'playerEmote', 'shopBuy', 'equipOutfit', 'chatMessage'
];

module.exports = { createRealm, REALM_EVENTS };
