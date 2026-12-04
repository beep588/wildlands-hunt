(function (root, factory) {
  const sharedGrids = {};
  if (typeof module === 'object' && module.exports) {
    const inst = factory(sharedGrids);
    inst.createInstance = (mapId) => { const t = factory(sharedGrids); if (mapId) t.setMap(mapId); return t; };
    module.exports = inst;
  } else {
    root.WorldTerrain = factory(sharedGrids);
  }
}(typeof self !== 'undefined' ? self : this, function (SHARED_HEIGHT_GRIDS) {
  'use strict';

  const WORLD_SIZE = 880;
  const HALF_WORLD = WORLD_SIZE / 2;
  const PLAYABLE_RADIUS = 395;
  const WATER_LEVEL = -1.7;
  const POND_CENTER = { x: 64, z: -74 };
  const POND_RADIUS = 44;
  const CAMP_CENTER = { x: 0, z: 0 };

  let activeMap = 'pine'; // 'pine' | 'rocky'

  const MAP_LOCATIONS = {
    pine: [
      { id: 'camp', name: "Hunter's Camp", short: 'Camp', x: 0, z: 0, radius: 36, color: '#f59e0b' },
      { id: 'pond', name: 'Emerald Pond & Dock', short: 'Dock', x: 64, z: -74, radius: 58, color: '#38bdf8' },
      { id: 'cabin', name: 'Timber Creek Cabin', short: 'Cabin', x: -168, z: -148, radius: 42, color: '#fb923c' },
      { id: 'peak', name: 'Eagle Peak Lookout', short: 'Peak', x: 210, z: 175, radius: 48, color: '#a78bfa' },
      { id: 'ruins', name: 'Whispering Stone Ruins', short: 'Ruins', x: -195, z: 160, radius: 44, color: '#34d399' },
      { id: 'cave', name: 'Waterfall Crystal Cave', short: 'Cave', x: -118, z: 86, radius: 32, color: '#22d3ee' }
    ],
    rocky: [
      { id: 'camp', name: 'Rocky Basecamp', short: 'Base', x: 0, z: 0, radius: 36, color: '#f59e0b' },
      { id: 'pond', name: 'Glacial Alpine Lake', short: 'Lake', x: 64, z: -74, radius: 58, color: '#38bdf8' },
      { id: 'cabin', name: 'Timberline Lodge', short: 'Lodge', x: -168, z: -148, radius: 42, color: '#fb923c' },
      { id: 'peak', name: 'Granite Summit Crag', short: 'Summit', x: 210, z: 175, radius: 48, color: '#e2e8f0' },
      { id: 'ruins', name: 'Bighorn Stone Pass', short: 'Pass', x: -195, z: 160, radius: 44, color: '#34d399' },
      { id: 'cave', name: 'Crystal Falls Cavern', short: 'Cave', x: -118, z: 86, radius: 32, color: '#22d3ee' },
      { id: 'rapids', name: 'Whitewater Rapids Put-In', short: 'Rapids', x: 188, z: 132, radius: 36, color: '#06b6d4' }
    ]
  };
  const LOCATIONS = MAP_LOCATIONS.pine;

  function setMap(mapId) {
    activeMap = mapId === 'rocky' ? 'rocky' : 'pine';
    const src = MAP_LOCATIONS[activeMap];
    LOCATIONS.length = 0;
    for (let i = 0; i < src.length; i++) LOCATIONS.push(src[i]);
    return activeMap;
  }

  function getMap() {
    return activeMap;
  }

  // Deterministic PRNG (Mulberry32)
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hash2(ix, iz) {
    let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + 1442695041;
    n = (n ^ (n >>> 13)) >>> 0;
    n = Math.imul(n, 1274126177) >>> 0;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }

  function smoothstep(t) {
    return t * t * (3 - 2 * t);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function clamp(v, min, max) {
    return v < min ? min : (v > max ? max : v);
  }

  function valueNoise2D(x, z) {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = smoothstep(x - ix);
    const fz = smoothstep(z - iz);
    const a = hash2(ix, iz);
    const b = hash2(ix + 1, iz);
    const c = hash2(ix, iz + 1);
    const d = hash2(ix + 1, iz + 1);
    return lerp(lerp(a, b, fx), lerp(c, d, fx), fz) * 2 - 1;
  }

  function fbm(x, z) {
    let sum = 0;
    let amp = 1.0;
    let freq = 1.0;
    let norm = 0;
    for (let i = 0; i < 4; i++) {
      sum += valueNoise2D(x * freq, z * freq) * amp;
      norm += amp;
      amp *= 0.48;
      freq *= 2.08;
    }
    return sum / norm;
  }

  function getPondFactor(x, z) {
    const dx = x - POND_CENTER.x;
    const dz = z - POND_CENTER.z;
    const angle = Math.atan2(dz, dx);
    const wobble = Math.sin(angle * 3 + 0.5) * 3.8 + Math.cos(angle * 2 - 1.1) * 4.5;
    const dist = Math.hypot(dx, dz);
    const effRadius = POND_RADIUS + wobble;
    return { dist, effRadius, ratio: dist / effRadius };
  }

  // Rocky Mountain Whitewater River Spline (flows from alpine headwaters down into Glacial Alpine Lake!)
  const ROCKY_RIVER_CTRL = [
    { x: 188, z: 132, y: 19.2, w: 9.0 },
    { x: 176, z: 86,  y: 15.6, w: 8.2 },
    { x: 164, z: 40,  y: 11.8, w: 7.8 },
    { x: 186, z: -6,  y: 8.2,  w: 8.4 },
    { x: 166, z: -56, y: 4.4,  w: 8.0 },
    { x: 136, z: -92, y: 1.3,  w: 8.6 },
    { x: 96,  z: -88, y: -0.7, w: 9.8 },
    { x: 68,  z: -76, y: WATER_LEVEL, w: 12.2 }
  ];

  function catmullRom(p0, p1, p2, p3, t) {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * (
      (2 * p1) +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    );
  }

  const ROCKY_RIVER_SAMPLES = [];
  const RIVER_BOUNDS = { minX: 1e9, maxX: -1e9, minZ: 1e9, maxZ: -1e9 };
  (function buildRockyRiverSamples() {
    const segs = ROCKY_RIVER_CTRL.length - 1;
    const stepsPerSeg = 14;
    const total = segs * stepsPerSeg;
    for (let i = 0; i <= total; i++) {
      const u = (i / total) * segs;
      const idx = Math.min(segs - 1, Math.floor(u));
      const lt = u - idx;
      const p0 = ROCKY_RIVER_CTRL[Math.max(0, idx - 1)];
      const p1 = ROCKY_RIVER_CTRL[idx];
      const p2 = ROCKY_RIVER_CTRL[Math.min(segs, idx + 1)];
      const p3 = ROCKY_RIVER_CTRL[Math.min(segs, idx + 2)];
      const x = catmullRom(p0.x, p1.x, p2.x, p3.x, lt);
      const z = catmullRom(p0.z, p1.z, p2.z, p3.z, lt);
      const y = lerp(p1.y, p2.y, smoothstep(lt));
      const width = lerp(p1.w, p2.w, lt);
      if (x < RIVER_BOUNDS.minX) RIVER_BOUNDS.minX = x;
      if (x > RIVER_BOUNDS.maxX) RIVER_BOUNDS.maxX = x;
      if (z < RIVER_BOUNDS.minZ) RIVER_BOUNDS.minZ = z;
      if (z > RIVER_BOUNDS.maxZ) RIVER_BOUNDS.maxZ = z;
      ROCKY_RIVER_SAMPLES.push({ x, z, y, width, t: i / total, tx: 0, tz: -1, slope: 0.08 });
    }
    RIVER_BOUNDS.minX -= 32; RIVER_BOUNDS.maxX += 32;
    RIVER_BOUNDS.minZ -= 32; RIVER_BOUNDS.maxZ += 32;
    let cumDist = 0;
    for (let i = 0; i < ROCKY_RIVER_SAMPLES.length; i++) {
      const a = ROCKY_RIVER_SAMPLES[Math.max(0, i - 1)];
      const b = ROCKY_RIVER_SAMPLES[Math.min(ROCKY_RIVER_SAMPLES.length - 1, i + 1)];
      const dx = b.x - a.x, dz = b.z - a.z;
      const len = Math.hypot(dx, dz) || 1;
      ROCKY_RIVER_SAMPLES[i].tx = dx / len;
      ROCKY_RIVER_SAMPLES[i].tz = dz / len;
      ROCKY_RIVER_SAMPLES[i].slope = Math.max(0.01, (a.y - b.y) / len);
      if (i > 0) {
        const prev = ROCKY_RIVER_SAMPLES[i - 1];
        cumDist += Math.hypot(ROCKY_RIVER_SAMPLES[i].x - prev.x, ROCKY_RIVER_SAMPLES[i].z - prev.z);
      }
      ROCKY_RIVER_SAMPLES[i].cumDist = cumDist;
    }
  })();

  function getRockyRiverSamples() {
    return ROCKY_RIVER_SAMPLES;
  }

  function getRockyRiverInfo(x, z) {
    if (x < RIVER_BOUNDS.minX || x > RIVER_BOUNDS.maxX || z < RIVER_BOUNDS.minZ || z > RIVER_BOUNDS.maxZ) {
      return null;
    }
    let bestD2 = 1e12;
    let bestIdx = 0;
    const len = ROCKY_RIVER_SAMPLES.length;
    for (let i = 0; i < len; i += 4) {
      const s = ROCKY_RIVER_SAMPLES[i];
      const dx = x - s.x, dz = z - s.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
    }
    const rStart = Math.max(0, bestIdx - 4);
    const rEnd = Math.min(len - 1, bestIdx + 4);
    for (let i = rStart; i <= rEnd; i++) {
      const s = ROCKY_RIVER_SAMPLES[i];
      const dx = x - s.x, dz = z - s.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
    }
    // Refine along the adjacent segment for silky-smooth channel interpolation!
    let sA = ROCKY_RIVER_SAMPLES[bestIdx];
    let sB = ROCKY_RIVER_SAMPLES[Math.min(ROCKY_RIVER_SAMPLES.length - 1, bestIdx + 1)];
    let segT = 0;
    if (bestIdx > 0) {
      const prev = ROCKY_RIVER_SAMPLES[bestIdx - 1];
      const vx1 = sA.x - prev.x, vz1 = sA.z - prev.z;
      const len1 = vx1 * vx1 + vz1 * vz1 || 1;
      const proj1 = clamp(((x - prev.x) * vx1 + (z - prev.z) * vz1) / len1, 0, 1);
      const px1 = prev.x + vx1 * proj1, pz1 = prev.z + vz1 * proj1;
      const d1 = (x - px1) * (x - px1) + (z - pz1) * (z - pz1);
      const vx2 = sB.x - sA.x, vz2 = sB.z - sA.z;
      const len2 = vx2 * vx2 + vz2 * vz2 || 1;
      const proj2 = clamp(((x - sA.x) * vx2 + (z - sA.z) * vz2) / len2, 0, 1);
      const px2 = sA.x + vx2 * proj2, pz2 = sA.z + vz2 * proj2;
      const d2 = (x - px2) * (x - px2) + (z - pz2) * (z - pz2);
      if (d1 < d2) {
        sB = sA; sA = prev; segT = proj1; bestD2 = d1;
      } else {
        segT = proj2; bestD2 = d2;
      }
    } else {
      const vx2 = sB.x - sA.x, vz2 = sB.z - sA.z;
      const len2 = vx2 * vx2 + vz2 * vz2 || 1;
      segT = clamp(((x - sA.x) * vx2 + (z - sA.z) * vz2) / len2, 0, 1);
      const px2 = sA.x + vx2 * segT, pz2 = sA.z + vz2 * segT;
      bestD2 = (x - px2) * (x - px2) + (z - pz2) * (z - pz2);
    }
    const dist = Math.sqrt(bestD2);
    const cx = lerp(sA.x, sB.x, segT);
    const cz = lerp(sA.z, sB.z, segT);
    const waterY = lerp(sA.y, sB.y, segT);
    const width = lerp(sA.width, sB.width, segT);
    const tx = lerp(sA.tx, sB.tx, segT);
    const tz = lerp(sA.tz, sB.tz, segT);
    const tLen = Math.hypot(tx, tz) || 1;
    const t = lerp(sA.t, sB.t, segT);
    const slope = lerp(sA.slope, sB.slope, segT);
    // Signed lateral offset (+ = right of downstream flow, - = left)
    const rx = -tz / tLen, rz = tx / tLen;
    const lateral = (x - cx) * rx + (z - cz) * rz;
    return { dist, width, waterY, cx, cz, tx: tx / tLen, tz: tz / tLen, rx, rz, lateral, t, slope };
  }

  const GRID_N = 221;
  const GRID_STEP = WORLD_SIZE / (GRID_N - 1);

  function computeHeightExact(x, z) {
    let h;
    if (activeMap === 'rocky') {
      // Dramatic Rocky Mountain Peaks: sharp ridged granite peaks, wide alpine passes & towering snow crags!
      const ridge1 = (1 - Math.abs(fbm(x * 0.0052 + 5.2, z * 0.0052 - 12.4))) * 29.0;
      const ridge2 = (1 - Math.abs(fbm(x * 0.014 - 9.1, z * 0.014 + 7.7))) * 9.0;
      const crag = valueNoise2D(x * 0.048, z * 0.048) * 1.15;
      h = ridge1 + ridge2 + crag - 7.5;

      // Extra towering mountain spires around the wide outer alpine massif
      const distFromOrigin = Math.hypot(x, z);
      if (distFromOrigin > 270) {
        const rimT = clamp((distFromOrigin - 270) / 145, 0, 1);
        const spire = 0.8 + 0.55 * (1 - Math.abs(valueNoise2D(x * 0.022, z * 0.022)));
        h += rimT * rimT * 58.0 * spire;
      }
      // Massive Twin Rocky Summit Peaks (North-West & East-North-East)
      const nwPeak = Math.hypot(x - (-240), z - (-28));
      if (nwPeak < 95) h += smoothstep(1 - nwPeak / 95) * 26.0;
      const sePeak = Math.hypot(x - 230, z - (-92));
      if (sePeak < 90) h += smoothstep(1 - sePeak / 90) * 24.0;
    } else {
      const largeHills = fbm(x * 0.0052 + 11.3, z * 0.0052 - 7.1) * 17.5;
      const medBumps = fbm(x * 0.019 - 4.7, z * 0.019 + 19.2) * 3.4;
      const fineDetail = valueNoise2D(x * 0.06, z * 0.06) * 0.45;

      h = largeHills + medBumps + fineDetail + 1.8;

      // Outer mountain valley rim
      const distFromOrigin = Math.hypot(x, z);
      if (distFromOrigin > 305) {
        const rimT = clamp((distFromOrigin - 305) / 125, 0, 1);
        const ridgeNoise = 0.75 + 0.45 * valueNoise2D(x * 0.022, z * 0.022);
        h += rimT * rimT * 38.0 * ridgeNoise;
      }
    }

    // 1. Spawn Camp wide clearing
    const campDist = Math.hypot(x - CAMP_CENTER.x, z - CAMP_CENTER.z);
    if (campDist < 38) {
      const t = smoothstep(clamp((campDist - 12) / 26, 0, 1));
      h = lerp(2.2, h, t);
    }

    // 2. Timber Creek Cabin clearing (flat cozy plateau)
    const cabinDist = Math.hypot(x - (-168), z - (-148));
    if (cabinDist < 34) {
      const t = smoothstep(clamp((cabinDist - 12) / 22, 0, 1));
      h = lerp(activeMap === 'rocky' ? 11.2 : 5.6, h, t);
    }

    // 3. Eagle Peak / Granite Summit Crag (elevated dramatic hilltop plateau!)
    const peakDist = Math.hypot(x - 210, z - 175);
    if (peakDist < 52) {
      const t = smoothstep(clamp((peakDist - 16) / 36, 0, 1));
      h = lerp(activeMap === 'rocky' ? 35.0 : 23.0, h, t);
    }

    // 4. Whispering Stone Ruins clearing
    const ruinsDist = Math.hypot(x - (-195), z - 160);
    if (ruinsDist < 36) {
      const t = smoothstep(clamp((ruinsDist - 14) / 22, 0, 1));
      h = lerp(activeMap === 'rocky' ? 9.2 : 4.6, h, t);
    }

    // 4B. Hidden Waterfall Crystal Cave flat basin at (-118, 86)
    const caveDist = Math.hypot(x - (-118), z - 86);
    if (caveDist < 24) {
      const t = smoothstep(clamp((caveDist - 10) / 14, 0, 1));
      h = lerp(4.2, h, t);
    }

    // 5. Carve natural pond / glacial lake basin
    const pond = getPondFactor(x, z);
    if (pond.ratio < 1.55) {
      const basinT = smoothstep(clamp((pond.ratio - 0.55) / 1.0, 0, 1));
      const pondFloor = -4.6 + valueNoise2D(x * 0.07, z * 0.07) * 0.45;
      h = lerp(pondFloor, h, basinT);
    }

    // 6. Rocky Mountain Whitewater River Gorge & Put-In Clearing (activeMap === 'rocky' only!)
    if (activeMap === 'rocky') {
      const putInDist = Math.hypot(x - 180, z - 140);
      if (putInDist < 19) {
        const pt = smoothstep(clamp((putInDist - 7) / 12, 0, 1));
        h = lerp(20.1, h, pt);
      }
      const ri = getRockyRiverInfo(x, z);
      if (ri && ri.dist < ri.width * 2.45) {
        const bankOuter = ri.width * 2.45;
        const bedInner = ri.width * 0.78;
        const riverBedY = ri.waterY - 2.35 + valueNoise2D(x * 0.09, z * 0.09) * 0.25;
        // Gently blend into lake floor at the mouth so there is zero lip
        const mouthBlend = ri.t > 0.9 ? smoothstep(clamp((1 - ri.t) / 0.1, 0, 1)) : 1;
        const bankT = smoothstep(clamp((ri.dist - bedInner) / (bankOuter - bedInner), 0, 1));
        const targetH = lerp(riverBedY, h, bankT);
        h = lerp(h, targetH, mouthBlend);
      }
    }

    return h;
  }

  function ensureHeightGrid(mapKey) {
    let grid = SHARED_HEIGHT_GRIDS[mapKey];
    if (grid) return grid;
    grid = new Float32Array(GRID_N * GRID_N);
    const prev = activeMap;
    activeMap = mapKey;
    for (let iz = 0; iz < GRID_N; iz++) {
      const wz = -HALF_WORLD + iz * GRID_STEP;
      const row = iz * GRID_N;
      for (let ix = 0; ix < GRID_N; ix++) {
        const wx = -HALF_WORLD + ix * GRID_STEP;
        grid[row + ix] = computeHeightExact(wx, wz);
      }
    }
    activeMap = prev;
    SHARED_HEIGHT_GRIDS[mapKey] = grid;
    return grid;
  }

  function getHeight(x, z) {
    const grid = ensureHeightGrid(activeMap);
    const gx = clamp((x + HALF_WORLD) / GRID_STEP, 0, GRID_N - 1.0001);
    const gz = clamp((z + HALF_WORLD) / GRID_STEP, 0, GRID_N - 1.0001);
    const ix = gx | 0;
    const iz = gz | 0;
    const fx = gx - ix;
    const fz = gz - iz;
    const row0 = iz * GRID_N + ix;
    const row1 = row0 + GRID_N;
    const h0 = grid[row0] + (grid[row0 + 1] - grid[row0]) * fx;
    const h1 = grid[row1] + (grid[row1 + 1] - grid[row1]) * fx;
    return h0 + (h1 - h0) * fz;
  }

  function isWater(x, z, margin) {
    const m = margin || 0;
    if (getHeight(x, z) < WATER_LEVEL + m) return true;
    if (activeMap === 'rocky') {
      const ri = getRockyRiverInfo(x, z);
      if (ri && ri.dist < ri.width + m * 1.35) return true;
    }
    return false;
  }

  function getSlope(x, z) {
    const eps = 1.0;
    const hx = getHeight(x + eps, z) - getHeight(x - eps, z);
    const hz = getHeight(x, z + eps) - getHeight(x, z - eps);
    return Math.hypot(hx, hz) / (2 * eps);
  }

  function getLocationAt(x, z) {
    for (let i = 0; i < LOCATIONS.length; i++) {
      const loc = LOCATIONS[i];
      if (Math.hypot(x - loc.x, z - loc.z) <= loc.radius) {
        return loc;
      }
    }
    if (z < -40) return { id: 'north_woods', name: 'Northern Pine Woods', short: 'Woods', color: '#86efac' };
    if (x > 55) return { id: 'east_ridge', name: 'East Timber Ridge', short: 'Ridge', color: '#86efac' };
    if (x < -55) return { id: 'west_wilds', name: 'Western Wilds', short: 'Wilds', color: '#86efac' };
    return { id: 'wildlands', name: 'Deep Forest Valley', short: 'Forest', color: '#86efac' };
  }

  function generateWorldObjects() {
    const rand = mulberry32(20261202);
    const trees = [];
    const rocks = [];
    const bushes = [];
    const reeds = [];

    const huntingTowers = [
      { id: 'camp_tower', name: 'Camp Watchtower', x: -34, z: 24, y: getHeight(-34, 24), rotY: 0, deckH: 5.1, radius: 3.1 },
      { id: 'north_tower', name: 'Timber Creek Tower', x: -116, z: -98, y: getHeight(-116, -98), rotY: 0.7, deckH: 5.5, radius: 3.1 },
      { id: 'meadow_tower', name: 'Meadow Hunting Tower', x: 128, z: 72, y: getHeight(128, 72), rotY: -0.9, deckH: 5.8, radius: 3.1 },
      { id: 'west_tower', name: 'West Ridge Tower', x: -210, z: 18, y: getHeight(-210, 18), rotY: 1.5, deckH: 5.8, radius: 3.1 },
      { id: 'peak_tower', name: 'Eagle Peak Sniper Tower', x: 198, z: 166, y: getHeight(198, 166), rotY: -2.35, deckH: 6.2, radius: 3.1 }
    ];
    const tower = huntingTowers[0];

    const treehouses = [
      { id: 'camp_treehouse', name: 'Camp Canopy Treehouse', x: 52, z: 54, y: getHeight(52, 54), rotY: -2.4, deckH: 5.0, radius: 4.2 },
      { id: 'pond_treehouse', name: 'Pondside Treehouse', x: 132, z: -46, y: getHeight(132, -46), rotY: -1.8, deckH: 5.4, radius: 4.2 },
      { id: 'north_treehouse', name: 'Pine Canopy Treehouse', x: -58, z: -185, y: getHeight(-58, -185), rotY: 0.45, deckH: 5.6, radius: 4.2 },
      { id: 'ruins_treehouse', name: 'Southwoods Treehouse', x: -162, z: 146, y: getHeight(-162, 146), rotY: 2.3, deckH: 5.4, radius: 4.2 }
    ];

    const campfire = { x: 4, z: 5, y: getHeight(4, 5), radius: 1.5 };
    // Fishing dock on southwest shore of Emerald Pond / Glacial Lake extending northeast into water
    const dock = { x: 38, z: -48, y: WATER_LEVEL + 0.55, angle: Math.atan2(POND_CENTER.x - 38, POND_CENTER.z - (-48)) };
    const cabin = { x: -168, z: -148, y: getHeight(-168, -148), rotY: 0.55, radius: 6.5 };
    const peak = { x: 210, z: 175, y: getHeight(210, 175), radius: 5.5 };
    const ruins = { x: -195, z: 160, y: getHeight(-195, 160), radius: 11.5 };
    const cave = { x: -118, z: 86, y: getHeight(-118, 86), radius: 12.0 };

    const nearLandmark = (x, z, pad) => {
      if (Math.hypot(x - CAMP_CENTER.x, z - CAMP_CENTER.z) < 30 + pad) return true;
      for (let i = 0; i < huntingTowers.length; i++) {
        if (Math.hypot(x - huntingTowers[i].x, z - huntingTowers[i].z) < 12.5 + pad) return true;
      }
      for (let i = 0; i < treehouses.length; i++) {
        if (Math.hypot(x - treehouses[i].x, z - treehouses[i].z) < 13.5 + pad) return true;
      }
      if (Math.hypot(x - dock.x, z - dock.z) < 14 + pad) return true;
      if (Math.hypot(x - cabin.x, z - cabin.z) < 18 + pad) return true;
      if (Math.hypot(x - peak.x, z - peak.z) < 18 + pad) return true;
      if (Math.hypot(x - ruins.x, z - ruins.z) < 18 + pad) return true;
      if (Math.hypot(x - cave.x, z - cave.z) < 18 + pad) return true;
      if (activeMap === 'rocky') {
        if (Math.hypot(x - 180, z - 140) < 16 + pad) return true;
        const ri = getRockyRiverInfo(x, z);
        if (ri && ri.dist < ri.width + 6 + Math.max(0, pad)) return true;
      }
      return false;
    };

    // 1. Pine trees (~480 spread nicely across the huge 880x880 valley!)
    let attempts = 0;
    while (trees.length < 480 && attempts < 5500) {
      attempts++;
      const angle = rand() * Math.PI * 2;
      const dist = 30 + Math.pow(rand(), 0.65) * (PLAYABLE_RADIUS - 22);
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;

      if (nearLandmark(x, z, 0)) continue;
      if (isWater(x, z, 1.4)) continue;

      const h = getHeight(x, z);
      const slope = getSlope(x, z);
      if (slope > 0.72) continue;

      let tooClose = false;
      for (let i = 0; i < trees.length; i++) {
        const dx = trees[i].x - x;
        const dz = trees[i].z - z;
        if (dx * dx + dz * dz < 64) { tooClose = true; break; }
      }
      if (tooClose) continue;

      const scale = 0.85 + rand() * 1.0;
      trees.push({ x, y: h, z, scale, rotY: rand() * Math.PI * 2, radius: 0.55 * scale, tint: 0.82 + rand() * 0.34 });
    }

    // 2. Rocks (~160)
    attempts = 0;
    while (rocks.length < 160 && attempts < 2600) {
      attempts++;
      const angle = rand() * Math.PI * 2;
      const dist = 26 + rand() * (PLAYABLE_RADIUS - 24);
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;

      if (nearLandmark(x, z, -2)) continue;
      const h = getHeight(x, z);
      if (h < WATER_LEVEL - 0.6) continue;

      const scale = 0.75 + rand() * 2.1;
      rocks.push({
        x, y: h, z, scale, scaleY: 0.55 + rand() * 0.55,
        rotX: rand() * Math.PI, rotY: rand() * Math.PI * 2, rotZ: rand() * Math.PI,
        radius: 0.92 * scale
      });
    }

    // 3. Bushes (~220)
    attempts = 0;
    while (bushes.length < 220 && attempts < 2200) {
      attempts++;
      const angle = rand() * Math.PI * 2;
      const dist = 22 + rand() * (PLAYABLE_RADIUS - 24);
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;
      if (nearLandmark(x, z, -3)) continue;
      if (isWater(x, z, 0.4)) continue;
      bushes.push({ x, y: getHeight(x, z), z, scale: 0.65 + rand() * 0.95, rotY: rand() * Math.PI * 2, tint: 0.8 + rand() * 0.35 });
    }

    // 4. Pond reeds (~85)
    attempts = 0;
    while (reeds.length < 85 && attempts < 1400) {
      attempts++;
      const angle = rand() * Math.PI * 2;
      const r = POND_RADIUS * (0.85 + rand() * 0.38);
      const x = POND_CENTER.x + Math.cos(angle) * r;
      const z = POND_CENTER.z + Math.sin(angle) * r;
      if (Math.hypot(x - dock.x, z - dock.z) < 9) continue;
      const h = getHeight(x, z);
      if (h > WATER_LEVEL - 0.55 && h < WATER_LEVEL + 0.65) {
        reeds.push({ x, y: h, z, scale: 0.75 + rand() * 0.75, rotY: rand() * Math.PI * 2 });
      }
    }

    return { trees, rocks, bushes, reeds, tower, huntingTowers, treehouses, campfire, dock, cabin, peak, ruins, cave };
  }

  return {
    WORLD_SIZE,
    HALF_WORLD,
    PLAYABLE_RADIUS,
    WATER_LEVEL,
    POND_CENTER,
    POND_RADIUS,
    CAMP_CENTER,
    LOCATIONS,
    setMap,
    getMap,
    mulberry32,
    valueNoise2D,
    getHeight,
    getSlope,
    getPondFactor,
    getRockyRiverSamples,
    getRockyRiverInfo,
    isWater,
    getLocationAt,
    generateWorldObjects
  };
}));
