'use strict';
/**
 * 1,000-Player Multi-Server Sharding Stress Test
 * Instantiates 20 sharded RealmServers (50 players each = 1,000 simultaneous online players),
 * runs 20 full world ticks with live movement + wildlife AI + interest culling, and reports tick latency & memory!
 */
const { createRealm } = require('../realm.js');

const noopEmit = () => {};
const mockSockets = new Map();
const mockIo = {
  to: () => ({ emit: noopEmit }),
  sockets: { sockets: mockSockets }
};

const shared = {
  io: mockIo,
  usersDb: new Map(),
  authTokens: new Map(),
  persistPlayerProgress: () => {},
  sanitizeText: (s, n) => String(s || '').slice(0, n),
  getFleetSummary: () => ({ totalOnline: 1000, totalCapacity: 1000, totalServers: 20 })
};

const realms = [];
for (let r = 0; r < 20; r++) {
  const realm = createRealm({
    id: `test-${r + 1}`,
    name: `Shard #${r + 1}`,
    region: r < 10 ? 'NA' : 'EU',
    mapId: r % 2 === 0 ? 'pine' : 'rocky',
    capacity: 50
  }, shared);
  realms.push(realm);

  for (let p = 0; p < 50; p++) {
    const sid = `s_${r}_${p}`;
    const sock = {
      id: sid,
      data: {},
      join: () => {},
      leave: () => {},
      emit: noopEmit,
      to: () => ({ emit: noopEmit })
    };
    mockSockets.set(sid, sock);
    const ok = realm.joinSocket(sock, {
      email: `${sid}@test.local`,
      name: `Hunter_${r}_${p}`,
      score: 500,
      coins: 300,
      wood: 450,
      traps: 3,
      medkits: 2
    });
    if (!ok) throw new Error(`Failed joining player ${sid}`);
  }
}

const totalPlayers = realms.reduce((acc, r) => acc + r.online, 0);
console.log(`Joined ${totalPlayers} concurrent players across ${realms.length} isolated servers!`);

// 3 warmup ticks for V8 JIT + shared Float32Array heightmap initialization
for (let w = 1; w <= 3; w++) {
  const now = Date.now();
  for (let i = 0; i < realms.length; i++) realms[i].step(w, now);
}

const tickTimes = [];
for (let t = 4; t <= 23; t++) {
  const t0 = performance.now();
  const now = Date.now();
  for (let i = 0; i < realms.length; i++) {
    realms[i].step(t, now);
  }
  tickTimes.push(performance.now() - t0);
}

const avgMs = tickTimes.reduce((a, b) => a + b, 0) / tickTimes.length;
const maxMs = Math.max(...tickTimes);
const rssMb = Math.round(process.memoryUsage().rss / 1048576);
console.log(`1,000-Player Benchmark (20 full ticks @ 20Hz budget = 50ms): avg=${avgMs.toFixed(2)}ms, max=${maxMs.toFixed(2)}ms, RSS=${rssMb}MB`);
if (avgMs > 50) {
  console.error('WARNING: Average tick exceeded 50ms budget!');
  process.exit(1);
}
console.log('PASS: Multi-server fleet comfortably handles 1,000 online players!');
