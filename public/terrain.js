(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WorldTerrain = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const WORLD_SIZE = 440;
  const HALF_WORLD = WORLD_SIZE / 2;
  const PLAYABLE_RADIUS = 198;
  const WATER_LEVEL = -1.7;
  const POND_CENTER = { x: 28, z: -32 };
  const POND_RADIUS = 30;
  const CAMP_CENTER = { x: 0, z: 0 };

  let activeMap = 'pine'; // 'pine' | 'rocky'

  const MAP_LOCATIONS = {
    pine: [
      { id: 'camp', name: "Hunter's Camp", short: 'Camp', x: 0, z: 0, radius: 26, color: '#f59e0b' },
      { id: 'pond', name: 'Emerald Pond & Dock', short: 'Dock', x: 28, z: -32, radius: 42, color: '#38bdf8' },
      { id: 'cabin', name: 'Timber Creek Cabin', short: 'Cabin', x: -78, z: -68, radius: 30, color: '#fb923c' },
      { id: 'peak', name: 'Eagle Peak Lookout', short: 'Peak', x: 96, z: 80, radius: 32, color: '#a78bfa' },
      { id: 'ruins', name: 'Whispering Stone Ruins', short: 'Ruins', x: -90, z: 74, radius: 30, color: '#34d399' },
      { id: 'cave', name: 'Waterfall Crystal Cave', short: 'Cave', x: -48, z: 38, radius: 22, color: '#22d3ee' }
    ],
    rocky: [
      { id: 'camp', name: 'Rocky Basecamp', short: 'Base', x: 0, z: 0, radius: 26, color: '#f59e0b' },
      { id: 'pond', name: 'Glacial Alpine Lake', short: 'Lake', x: 28, z: -32, radius: 42, color: '#38bdf8' },
      { id: 'cabin', name: 'Timberline Lodge', short: 'Lodge', x: -78, z: -68, radius: 30, color: '#fb923c' },
      { id: 'peak', name: 'Granite Summit Crag', short: 'Summit', x: 96, z: 80, radius: 34, color: '#e2e8f0' },
      { id: 'ruins', name: 'Bighorn Stone Pass', short: 'Pass', x: -90, z: 74, radius: 30, color: '#34d399' },
      { id: 'cave', name: 'Crystal Falls Cavern', short: 'Cave', x: -48, z: 38, radius: 22, color: '#22d3ee' }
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

  function getHeight(x, z) {
    let h;
    if (activeMap === 'rocky') {
      // Dramatic Rocky Mountain Peaks: sharp ridged granite peaks, alpine passes & towering snow crags!
      const ridge1 = (1 - Math.abs(fbm(x * 0.0095 + 5.2, z * 0.0095 - 12.4))) * 24.5;
      const ridge2 = (1 - Math.abs(fbm(x * 0.022 - 9.1, z * 0.022 + 7.7))) * 8.2;
      const crag = valueNoise2D(x * 0.068, z * 0.068) * 1.15;
      h = ridge1 + ridge2 + crag - 6.8;

      // Extra towering mountain spires around the outer alpine massif
      const distFromOrigin = Math.hypot(x, z);
      if (distFromOrigin > 130) {
        const rimT = clamp((distFromOrigin - 130) / 76, 0, 1);
        const spire = 0.8 + 0.55 * (1 - Math.abs(valueNoise2D(x * 0.032, z * 0.032)));
        h += rimT * rimT * 46.0 * spire;
      }
      // Twin Rocky Summit Peaks (North-West & South-East)
      const nwPeak = Math.hypot(x - (-115), z - (-12));
      if (nwPeak < 52) h += smoothstep(1 - nwPeak / 52) * 19.5;
      const sePeak = Math.hypot(x - 108, z - (-42));
      if (sePeak < 48) h += smoothstep(1 - sePeak / 48) * 18.0;
    } else {
      const largeHills = fbm(x * 0.0085 + 11.3, z * 0.0085 - 7.1) * 14.5;
      const medBumps = fbm(x * 0.028 - 4.7, z * 0.028 + 19.2) * 3.1;
      const fineDetail = valueNoise2D(x * 0.085, z * 0.085) * 0.42;

      h = largeHills + medBumps + fineDetail + 1.8;

      // Outer mountain valley rim
      const distFromOrigin = Math.hypot(x, z);
      if (distFromOrigin > 155) {
        const rimT = clamp((distFromOrigin - 155) / 62, 0, 1);
        const ridgeNoise = 0.75 + 0.45 * valueNoise2D(x * 0.035, z * 0.035);
        h += rimT * rimT * 28.0 * ridgeNoise;
      }
    }

    // 1. Spawn Camp clearing
    const campDist = Math.hypot(x - CAMP_CENTER.x, z - CAMP_CENTER.z);
    if (campDist < 26) {
      const t = smoothstep(clamp(campDist / 26, 0, 1));
      h = lerp(2.2, h, t);
    }

    // 2. Timber Creek Cabin clearing (flat cozy plateau)
    const cabinDist = Math.hypot(x - (-78), z - (-68));
    if (cabinDist < 22) {
      const t = smoothstep(clamp((cabinDist - 8) / 14, 0, 1));
      h = lerp(activeMap === 'rocky' ? 9.8 : 5.4, h, t);
    }

    // 3. Eagle Peak / Granite Summit Crag (elevated dramatic hilltop plateau!)
    const peakDist = Math.hypot(x - 96, z - 80);
    if (peakDist < 34) {
      const t = smoothstep(clamp((peakDist - 10) / 24, 0, 1));
      h = lerp(activeMap === 'rocky' ? 27.5 : 18.5, h, t);
    }

    // 4. Whispering Stone Ruins clearing
    const ruinsDist = Math.hypot(x - (-90), z - 74);
    if (ruinsDist < 24) {
      const t = smoothstep(clamp((ruinsDist - 11) / 13, 0, 1));
      h = lerp(activeMap === 'rocky' ? 8.2 : 4.2, h, t);
    }

    // 4B. Hidden Waterfall Crystal Cave flat basin at (-48, 38)
    const caveDist = Math.hypot(x - (-48), z - 38);
    if (caveDist < 17) {
      const t = smoothstep(clamp((caveDist - 7) / 10, 0, 1));
      h = lerp(4.0, h, t);
    }

    // 5. Carve natural pond / glacial lake basin
    const pond = getPondFactor(x, z);
    if (pond.ratio < 1.55) {
      const basinT = smoothstep(clamp((pond.ratio - 0.55) / 1.0, 0, 1));
      const pondFloor = -4.2 + valueNoise2D(x * 0.09, z * 0.09) * 0.45;
      h = lerp(pondFloor, h, basinT);
    }

    return h;
  }

  function isWater(x, z, margin) {
    const m = margin || 0;
    return getHeight(x, z) < WATER_LEVEL + m;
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
      { id: 'camp_tower', name: 'Camp Watchtower', x: -16, z: 12, y: getHeight(-16, 12), rotY: 0, deckH: 5.1, radius: 3.1 },
      { id: 'north_tower', name: 'Timber Creek Tower', x: -56, z: -48, y: getHeight(-56, -48), rotY: 0.7, deckH: 5.3, radius: 3.1 },
      { id: 'meadow_tower', name: 'Meadow Hunting Tower', x: 56, z: 32, y: getHeight(56, 32), rotY: -0.9, deckH: 5.5, radius: 3.1 },
      { id: 'west_tower', name: 'West Ridge Tower', x: -94, z: 6, y: getHeight(-94, 6), rotY: 1.5, deckH: 5.5, radius: 3.1 },
      { id: 'peak_tower', name: 'Eagle Peak Sniper Tower', x: 89, z: 76, y: getHeight(89, 76), rotY: -2.35, deckH: 5.8, radius: 3.1 }
    ];
    const tower = huntingTowers[0];

    const treehouses = [
      { id: 'camp_treehouse', name: 'Camp Canopy Treehouse', x: 22, z: 24, y: getHeight(22, 24), rotY: -2.4, deckH: 4.8, radius: 4.2 },
      { id: 'pond_treehouse', name: 'Pondside Treehouse', x: 68, z: -16, y: getHeight(68, -16), rotY: -1.8, deckH: 5.0, radius: 4.2 },
      { id: 'north_treehouse', name: 'Pine Canopy Treehouse', x: -26, z: -86, y: getHeight(-26, -86), rotY: 0.45, deckH: 5.2, radius: 4.2 },
      { id: 'ruins_treehouse', name: 'Southwoods Treehouse', x: -46, z: 78, y: getHeight(-46, 78), rotY: 2.3, deckH: 5.0, radius: 4.2 }
    ];

    const campfire = { x: 4, z: 5, y: getHeight(4, 5), radius: 1.5 };
    // Fishing dock on southwest shore of Emerald Pond extending northeast into water
    const dock = { x: 6.5, z: -15.5, y: WATER_LEVEL + 0.55, angle: Math.atan2(POND_CENTER.x - 6.5, POND_CENTER.z - (-15.5)) };
    const cabin = { x: -78, z: -68, y: getHeight(-78, -68), rotY: 0.55, radius: 6.5 };
    const peak = { x: 96, z: 80, y: getHeight(96, 80), radius: 5.5 };
    const ruins = { x: -90, z: 74, y: getHeight(-90, 74), radius: 11.5 };
    const cave = { x: -48, z: 38, y: getHeight(-48, 38), radius: 12.0 };

    const nearLandmark = (x, z, pad) => {
      if (Math.hypot(x - CAMP_CENTER.x, z - CAMP_CENTER.z) < 16 + pad) return true;
      for (let i = 0; i < huntingTowers.length; i++) {
        if (Math.hypot(x - huntingTowers[i].x, z - huntingTowers[i].z) < 9.5 + pad) return true;
      }
      for (let i = 0; i < treehouses.length; i++) {
        if (Math.hypot(x - treehouses[i].x, z - treehouses[i].z) < 11.0 + pad) return true;
      }
      if (Math.hypot(x - dock.x, z - dock.z) < 10 + pad) return true;
      if (Math.hypot(x - cabin.x, z - cabin.z) < 14 + pad) return true;
      if (Math.hypot(x - peak.x, z - peak.z) < 13 + pad) return true;
      if (Math.hypot(x - ruins.x, z - ruins.z) < 15 + pad) return true;
      if (Math.hypot(x - cave.x, z - cave.z) < 15 + pad) return true;
      return false;
    };

    // 1. Pine trees (~275)
    let attempts = 0;
    while (trees.length < 275 && attempts < 2600) {
      attempts++;
      const angle = rand() * Math.PI * 2;
      const dist = 16 + Math.pow(rand(), 0.68) * (PLAYABLE_RADIUS - 12);
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;

      if (nearLandmark(x, z, 0)) continue;
      if (isWater(x, z, 1.35)) continue;

      const h = getHeight(x, z);
      const slope = getSlope(x, z);
      if (slope > 0.72) continue;

      let tooClose = false;
      for (let i = 0; i < trees.length; i++) {
        const dx = trees[i].x - x;
        const dz = trees[i].z - z;
        if (dx * dx + dz * dz < 28) { tooClose = true; break; }
      }
      if (tooClose) continue;

      const scale = 0.8 + rand() * 0.95;
      trees.push({ x, y: h, z, scale, rotY: rand() * Math.PI * 2, radius: 0.55 * scale, tint: 0.82 + rand() * 0.34 });
    }

    // 2. Rocks (~90)
    attempts = 0;
    while (rocks.length < 90 && attempts < 1400) {
      attempts++;
      const angle = rand() * Math.PI * 2;
      const dist = 14 + rand() * (PLAYABLE_RADIUS - 16);
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;

      if (nearLandmark(x, z, -2)) continue;
      const h = getHeight(x, z);
      if (h < WATER_LEVEL - 0.6) continue;

      const scale = 0.65 + rand() * 1.9;
      rocks.push({
        x, y: h, z, scale, scaleY: 0.55 + rand() * 0.55,
        rotX: rand() * Math.PI, rotY: rand() * Math.PI * 2, rotZ: rand() * Math.PI,
        radius: 0.92 * scale
      });
    }

    // 3. Bushes (~140)
    attempts = 0;
    while (bushes.length < 140 && attempts < 1200) {
      attempts++;
      const angle = rand() * Math.PI * 2;
      const dist = 12 + rand() * (PLAYABLE_RADIUS - 18);
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;
      if (nearLandmark(x, z, -3)) continue;
      if (isWater(x, z, 0.4)) continue;
      bushes.push({ x, y: getHeight(x, z), z, scale: 0.6 + rand() * 0.9, rotY: rand() * Math.PI * 2, tint: 0.8 + rand() * 0.35 });
    }

    // 4. Pond reeds (~65)
    attempts = 0;
    while (reeds.length < 65 && attempts < 900) {
      attempts++;
      const angle = rand() * Math.PI * 2;
      const r = POND_RADIUS * (0.85 + rand() * 0.38);
      const x = POND_CENTER.x + Math.cos(angle) * r;
      const z = POND_CENTER.z + Math.sin(angle) * r;
      if (Math.hypot(x - dock.x, z - dock.z) < 7) continue;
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
    isWater,
    getLocationAt,
    generateWorldObjects
  };
}));
