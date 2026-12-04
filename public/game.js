import * as THREE from 'three';

const T = window.WorldTerrain;

// ============================================================================
// Realistic Physical Foley & Forest Acoustics Sound Engine
// ============================================================================
class SoundEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.reverb = null;
    this.reverbSend = null;
    this.whiteBuf = null;
    this.pinkBuf = null;
    this.brownBuf = null;
    this.softClipCurve = null;
    this.initialized = false;
  }

  init() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    this.ctx = new AudioCtx();
    this.initialized = true;

    // Master dynamics compressor for punchy, natural non-clipping acoustics
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 14;
    comp.ratio.value = 6;
    comp.attack.value = 0.002;
    comp.release.value = 0.18;
    comp.connect(this.ctx.destination);
    this.master = comp;

    const sr = this.ctx.sampleRate;
    const len = sr * 3;

    // White, Pink, and Brown noise buffers for realistic organic Foley
    this.whiteBuf = this.ctx.createBuffer(1, len, sr);
    this.pinkBuf = this.ctx.createBuffer(1, len, sr);
    this.brownBuf = this.ctx.createBuffer(1, len, sr);

    const wData = this.whiteBuf.getChannelData(0);
    const pData = this.pinkBuf.getChannelData(0);
    const bData = this.brownBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    let lastBrown = 0;

    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      wData[i] = w;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      pData[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;

      lastBrown = (lastBrown + 0.025 * w) / 1.025;
      bData[i] = lastBrown * 3.2;
    }

    // Soft analog saturation curve for realistic gunshot pressure punch
    this.softClipCurve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i / 128) - 1;
      this.softClipCurve[i] = Math.tanh(x * 2.8);
    }

    // Stereo Forest Valley Convolution Reverb Impulse Response
    const irLen = Math.floor(sr * 1.9);
    const irBuf = this.ctx.createBuffer(2, irLen, sr);
    for (let ch = 0; ch < 2; ch++) {
      const chData = irBuf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < irLen; i++) {
        const t = i / sr;
        // Natural pine-valley decay + subtle distant ridge reflection around 0.18s & 0.42s
        let env = Math.exp(-t * 2.7) * 0.55;
        if (t > 0.14 && t < 0.24) env += Math.exp(-Math.abs(t - 0.18) * 35) * 0.35;
        if (t > 0.36 && t < 0.52) env += Math.exp(-Math.abs(t - 0.43) * 24) * 0.22;
        const raw = (Math.random() * 2 - 1) * env;
        // High-frequency air absorption over distance
        const alpha = Math.max(0.06, 0.42 - t * 0.2);
        lp += alpha * (raw - lp);
        chData[i] = lp;
      }
    }
    this.reverb = this.ctx.createConvolver();
    this.reverb.buffer = irBuf;
    this.reverbSend = this.ctx.createGain();
    this.reverbSend.gain.value = 0.55;
    this.reverbSend.connect(this.reverb);
    this.reverb.connect(this.master);

    this.startForestAmbience();
  }

  // Helper: play a filtered noise burst with random buffer offset so no two sounds repeat
  playNoiseBurst({ buf = 'pink', startOffset = 0, duration = 0.15, filterType = 'bandpass', freqStart = 800, freqEnd = null, q = 1.0, gainPeak = 0.2, attack = 0.004, reverbAmt = 0 }) {
    if (!this.ctx || !this.pinkBuf) return;
    const now = this.ctx.currentTime + startOffset;
    const src = this.ctx.createBufferSource();
    src.buffer = buf === 'white' ? this.whiteBuf : (buf === 'brown' ? this.brownBuf : this.pinkBuf);
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(Math.max(25, freqStart), now);
    if (freqEnd !== null) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(25, freqEnd), now + duration);
    }
    filter.Q.value = q;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + Math.max(0.001, attack));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    if (reverbAmt > 0 && this.reverbSend) {
      const rSend = this.ctx.createGain();
      rSend.gain.value = reverbAmt;
      gain.connect(rSend);
      rSend.connect(this.reverbSend);
    }

    const offset = Math.random() * 1.8;
    src.start(now, offset);
    src.stop(now + duration + 0.03);
  }

  startForestAmbience() {
    if (!this.ctx || !this.pinkBuf) return;

    // Gentle pine-needle wind swelling naturally with slow LFO
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = this.pinkBuf;
    windSrc.loop = true;

    const windFilter = this.ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 460;
    windFilter.Q.value = 0.6;

    const windGain = this.ctx.createGain();
    windGain.gain.value = 0.055;

    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfo.frequency.value = 0.11;
    lfoGain.gain.value = 180;
    lfo.connect(lfoGain);
    lfoGain.connect(windFilter.frequency);
    lfo.start();

    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(this.master);
    windSrc.start();

    // Subtle distant woodland songbirds (quiet, natural multi-syllable trills)
    setInterval(() => {
      if (!this.ctx || this.ctx.state !== 'running') return;
      if (Math.random() < 0.34) this.playBirdChirp();
    }, 5200);
  }

  playBirdChirp() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const syllables = 2 + Math.floor(Math.random() * 2);
    const base = 2600 + Math.random() * 1100;
    for (let i = 0; i < syllables; i++) {
      const t = now + i * (0.095 + Math.random() * 0.035);
      const osc = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(base * (0.94 + Math.random() * 0.12), t);
      osc.frequency.exponentialRampToValueAtTime(base * (1.16 + Math.random() * 0.1), t + 0.035);
      osc.frequency.exponentialRampToValueAtTime(base * 0.88, t + 0.08);
      filter.type = 'bandpass';
      filter.frequency.value = base;
      filter.Q.value = 2.0;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.009, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.reverbSend);
      osc.start(t);
      osc.stop(t + 0.095);
    }
  }

  playGunshot(distance = 0, weapon = 'rifle') {
    if (!this.ctx || !this.whiteBuf) return;
    const now = this.ctx.currentTime;

    if (weapon === 'bow') {
      const atten = Math.max(0.03, 1 / (1 + distance * 0.08));
      // Wooden limb snap + damped string thump + feathered arrow air whoosh
      this.playNoiseBurst({ buf: 'brown', duration: 0.065, filterType: 'bandpass', freqStart: 320, freqEnd: 110, q: 2.2, gainPeak: 0.24 * atten, attack: 0.002 });
      this.playNoiseBurst({ buf: 'pink', startOffset: 0.01, duration: 0.16, filterType: 'bandpass', freqStart: 1900, freqEnd: 620, q: 1.4, gainPeak: 0.18 * atten, attack: 0.008 });
      return;
    }

    const isSniper = weapon === 'sniper';
    const isShotgun = weapon === 'shotgun';
    const isRepeater = weapon === 'repeater';
    const atten = Math.max(0.04, 1 / (1 + distance * (isSniper ? 0.018 : 0.028)));
    const distMuffle = Math.max(0.28, 1 - distance * 0.006);

    // 1. Supersonic muzzle crack transient (clipped white noise spike)
    const crackSrc = this.ctx.createBufferSource();
    crackSrc.buffer = this.whiteBuf;
    const crackHp = this.ctx.createBiquadFilter();
    crackHp.type = 'highpass';
    crackHp.frequency.value = isShotgun ? 550 : 1200;
    const crackLp = this.ctx.createBiquadFilter();
    crackLp.type = 'lowpass';
    crackLp.frequency.setValueAtTime((isSniper ? 5200 : 4400) * distMuffle, now);
    crackLp.frequency.exponentialRampToValueAtTime(420, now + (isSniper ? 0.14 : 0.08));

    const shaper = this.ctx.createWaveShaper();
    shaper.curve = this.softClipCurve;

    const crackGain = this.ctx.createGain();
    crackGain.gain.setValueAtTime((isSniper ? 1.0 : (isRepeater ? 0.62 : 0.82)) * atten, now);
    crackGain.gain.exponentialRampToValueAtTime(0.0008, now + (isSniper ? 0.16 : 0.09));

    crackSrc.connect(crackHp);
    crackHp.connect(crackLp);
    crackLp.connect(shaper);
    shaper.connect(crackGain);
    crackGain.connect(this.master);
    const rvSend = this.ctx.createGain();
    rvSend.gain.value = (isSniper ? 0.95 : 0.65) * atten;
    crackGain.connect(rvSend);
    rvSend.connect(this.reverbSend);
    crackSrc.start(now, Math.random() * 1.5);
    crackSrc.stop(now + 0.22);

    // 2. Propellant blast body (pink + brown noise punch sweeping down)
    this.playNoiseBurst({
      buf: 'pink',
      duration: isSniper ? 0.42 : (isShotgun ? 0.36 : (isRepeater ? 0.18 : 0.25)),
      filterType: 'lowpass',
      freqStart: (isShotgun ? 2400 : (isSniper ? 3000 : 2800)) * distMuffle,
      freqEnd: isSniper ? 110 : 165,
      q: 0.7,
      gainPeak: (isSniper ? 0.92 : (isShotgun ? 0.88 : (isRepeater ? 0.56 : 0.72))) * atten,
      attack: 0.001,
      reverbAmt: isSniper ? 1.1 : (isShotgun ? 0.85 : 0.7)
    });

    // 3. Chest-thump sub-bass pressure wave (heavily low-passed brown noise — zero synth buzz!)
    this.playNoiseBurst({
      buf: 'brown',
      duration: isSniper ? 0.34 : (isShotgun ? 0.28 : 0.18),
      filterType: 'lowpass',
      freqStart: isSniper ? 150 : (isShotgun ? 185 : 170),
      freqEnd: 42,
      q: 1.1,
      gainPeak: (isSniper ? 1.15 : (isShotgun ? 1.05 : 0.75)) * atten,
      attack: 0.002,
      reverbAmt: 0.45
    });
  }

  playBoltCycle() {
    if (!this.ctx || !this.whiteBuf) return;
    // Realistic oiled steel bolt-action mechanical Foley: lift -> pull back -> push forward -> lock
    this.playNoiseBurst({ buf: 'white', startOffset: 0.0, duration: 0.022, filterType: 'bandpass', freqStart: 3600, q: 4.5, gainPeak: 0.09, attack: 0.001 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.05, duration: 0.065, filterType: 'bandpass', freqStart: 2100, freqEnd: 1500, q: 3.2, gainPeak: 0.075, attack: 0.004 });
    this.playNoiseBurst({ buf: 'white', startOffset: 0.14, duration: 0.026, filterType: 'bandpass', freqStart: 4200, q: 5.0, gainPeak: 0.095, attack: 0.001 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.21, duration: 0.045, filterType: 'bandpass', freqStart: 2500, freqEnd: 1200, q: 3.5, gainPeak: 0.085, attack: 0.002 });
  }

  playBolt200Volley(distance = 0) {
    if (!this.ctx || !this.whiteBuf) return;
    const atten = Math.max(0.06, 1 / (1 + distance * 0.022));
    const distMuffle = Math.max(0.28, 1 / (1 + distance * 0.008));
    // Real heavy 200-bullet rotary Gatling roar: 16 rapid overlapping gunpowder cracks + propellant bass + brass casing clatter!
    this.playNoiseBurst({ buf: 'brown', duration: 0.52, filterType: 'lowpass', freqStart: 195, freqEnd: 48, q: 1.0, gainPeak: 1.05 * atten, attack: 0.004, reverbAmt: 0.75 });
    for (let i = 0; i < 16; i++) {
      const off = i * 0.022;
      this.playNoiseBurst({
        buf: 'white',
        startOffset: off,
        duration: 0.032,
        filterType: 'bandpass',
        freqStart: (2800 + (i % 4) * 320) * distMuffle,
        freqEnd: 900 * distMuffle,
        q: 1.4,
        gainPeak: 0.34 * atten,
        attack: 0.001,
        reverbAmt: 0.65
      });
      if (i % 2 === 0) {
        this.playNoiseBurst({
          buf: 'pink',
          startOffset: off + 0.006,
          duration: 0.065,
          filterType: 'lowpass',
          freqStart: 2200 * distMuffle,
          freqEnd: 240,
          q: 0.8,
          gainPeak: 0.28 * atten,
          attack: 0.001,
          reverbAmt: 0.5
        });
      }
    }
    // Metallic cascading brass shell casings hitting the dirt
    for (let c = 0; c < 6; c++) {
      this.playNoiseBurst({
        buf: 'white',
        startOffset: 0.14 + c * 0.055,
        duration: 0.022,
        filterType: 'bandpass',
        freqStart: 5600 + (c % 3) * 600,
        q: 6.5,
        gainPeak: 0.06 * atten,
        attack: 0.001
      });
    }
  }

  playMgShot(distance = 0) {
    if (!this.ctx || !this.whiteBuf) return;
    const atten = Math.max(0.05, 1 / (1 + distance * 0.024));
    const muf = Math.max(0.28, 1 / (1 + distance * 0.009));
    // Crisp heavy belt-fed machine gun crack + mechanical bolt slam (0ms reload full-auto!)
    this.playNoiseBurst({ buf: 'white', duration: 0.036, filterType: 'bandpass', freqStart: 2900 * muf, freqEnd: 820 * muf, q: 1.5, gainPeak: 0.44 * atten, attack: 0.001, reverbAmt: 0.65 });
    this.playNoiseBurst({ buf: 'brown', duration: 0.085, filterType: 'lowpass', freqStart: 190, freqEnd: 48, q: 1.0, gainPeak: 0.62 * atten, attack: 0.001, reverbAmt: 0.45 });
  }

  playSplash(big = false) {
    if (!this.ctx || !this.pinkBuf) return;
    const now = this.ctx.currentTime;
    // Realistic water plop resonance (short damped water cavity bubble)
    const plop = this.ctx.createOscillator();
    const pg = this.ctx.createGain();
    plop.type = 'sine';
    plop.frequency.setValueAtTime(big ? 280 : 420, now);
    plop.frequency.exponentialRampToValueAtTime(big ? 115 : 190, now + (big ? 0.11 : 0.075));
    pg.gain.setValueAtTime(0.001, now);
    pg.gain.linearRampToValueAtTime(big ? 0.15 : 0.11, now + 0.008);
    pg.gain.exponentialRampToValueAtTime(0.0008, now + (big ? 0.13 : 0.085));
    plop.connect(pg); pg.connect(this.master);
    plop.start(now); plop.stop(now + 0.15);

    // Water spray & splashing droplets
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.015, duration: big ? 0.42 : 0.24, filterType: 'bandpass', freqStart: big ? 1350 : 1850, freqEnd: 460, q: 0.85, gainPeak: big ? 0.28 : 0.16, attack: 0.01, reverbAmt: 0.25 });
    if (big) {
      this.playNoiseBurst({ buf: 'white', startOffset: 0.09, duration: 0.28, filterType: 'highpass', freqStart: 1600, q: 0.8, gainPeak: 0.09, attack: 0.02 });
    }
  }

  playFishBite() {
    if (!this.ctx) return;
    // Vigorous surface thrashing splash + realistic mechanical fishing reel drag ticks!
    this.playSplash(true);
    for (let i = 0; i < 6; i++) {
      this.playNoiseBurst({
        buf: 'white',
        startOffset: 0.04 + i * 0.048,
        duration: 0.014,
        filterType: 'bandpass',
        freqStart: 4200 + (i % 2) * 500,
        q: 6.5,
        gainPeak: 0.11,
        attack: 0.001
      });
    }
  }

  playDeerCall(distance = 0) {
    if (!this.ctx || !this.pinkBuf) return;
    const atten = Math.max(0.04, 1 / (1 + distance * 0.032));
    // Breath-driven wooden buck grunt tube (double short low nasal formant burst)
    [0, 0.34].forEach((off, idx) => {
      const freq = idx === 0 ? 195 : 175;
      this.playNoiseBurst({ buf: 'brown', startOffset: off, duration: 0.22, filterType: 'bandpass', freqStart: freq, freqEnd: freq * 0.72, q: 5.5, gainPeak: 0.34 * atten, attack: 0.025, reverbAmt: 0.65 });
      this.playNoiseBurst({ buf: 'pink', startOffset: off, duration: 0.2, filterType: 'bandpass', freqStart: 480, freqEnd: 340, q: 3.5, gainPeak: 0.14 * atten, attack: 0.02, reverbAmt: 0.55 });
    });
  }

  playPredatorSound(species, distance = 0) {
    if (!this.ctx || !this.brownBuf) return;
    const now = this.ctx.currentTime;
    const atten = Math.max(0.05, 1 / (1 + distance * 0.035));

    if (species === 'wolf') {
      // Distant breathy timber wolf howl (bandpass air + soft resonant vocal formant into valley reverb)
      const osc = this.ctx.createOscillator();
      const vib = this.ctx.createOscillator();
      const vibGain = this.ctx.createGain();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(510, now + 0.32);
      osc.frequency.exponentialRampToValueAtTime(390, now + 1.15);

      vib.frequency.value = 5.2;
      vibGain.gain.value = 9;
      vib.connect(vibGain);
      vibGain.connect(osc.frequency);
      vib.start(now); vib.stop(now + 1.25);

      filter.type = 'bandpass'; filter.frequency.value = 470; filter.Q.value = 1.6;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.11 * atten, now + 0.22);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 1.2);

      osc.connect(filter); filter.connect(gain);
      gain.connect(this.master);
      gain.connect(this.reverbSend);
      osc.start(now); osc.stop(now + 1.25);

      // Breathy wolf air layer
      this.playNoiseBurst({ buf: 'pink', duration: 1.05, filterType: 'bandpass', freqStart: 480, freqEnd: 360, q: 3.2, gainPeak: 0.09 * atten, attack: 0.18, reverbAmt: 0.85 });
      return;
    }

    // Bear roar / Boar grunt / Cougar snarl: turbulent breath noise modulated by guttural vocal-cord rasp
    const isBoar = species === 'boar';
    const isCougar = species === 'cougar';
    const dur = isBoar ? 0.34 : (isCougar ? 0.56 : 0.72);
    const src = this.ctx.createBufferSource();
    src.buffer = isCougar ? this.pinkBuf : this.brownBuf;
    src.loop = true;

    const f1 = this.ctx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.setValueAtTime(isCougar ? 480 : (isBoar ? 230 : 175), now);
    f1.frequency.exponentialRampToValueAtTime(isCougar ? 210 : (isBoar ? 130 : 95), now + dur);
    f1.Q.value = isCougar ? 3.1 : 2.4;

    // Guttural vocal rasp LFO modulating gain
    const rasp = this.ctx.createOscillator();
    rasp.frequency.setValueAtTime(isCougar ? 62 : (isBoar ? 48 : 34), now);
    const raspGain = this.ctx.createGain();
    raspGain.gain.value = 0.24 * atten;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.001, now);
    env.gain.linearRampToValueAtTime((isBoar ? 0.45 : 0.62) * atten, now + 0.06);
    env.gain.exponentialRampToValueAtTime(0.001, now + dur);

    rasp.connect(raspGain);
    raspGain.connect(env.gain);
    src.connect(f1);
    f1.connect(env);
    env.connect(this.master);
    env.connect(this.reverbSend);

    src.start(now, Math.random());
    rasp.start(now);
    src.stop(now + dur + 0.05);
    rasp.stop(now + dur + 0.05);

    // Snarl air hiss layer
    this.playNoiseBurst({ buf: 'pink', duration: dur * 0.85, filterType: 'bandpass', freqStart: isBoar ? 750 : 620, freqEnd: 260, q: 1.2, gainPeak: 0.18 * atten, attack: 0.04, reverbAmt: 0.6 });
  }

  playFootstep(inWater = false) {
    if (!this.ctx || !this.pinkBuf) return;
    if (inWater) {
      this.playNoiseBurst({ buf: 'pink', duration: 0.17, filterType: 'bandpass', freqStart: 1200 + Math.random() * 450, freqEnd: 480, q: 1.1, gainPeak: 0.085, attack: 0.012 });
      return;
    }
    // Realistic two-part heel-toe dry pine-needle / forest grass crunch
    this.playNoiseBurst({ buf: 'brown', duration: 0.075, filterType: 'lowpass', freqStart: 320 + Math.random() * 90, q: 0.8, gainPeak: 0.065, attack: 0.008 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.018, duration: 0.065, filterType: 'bandpass', freqStart: 1600 + Math.random() * 700, q: 1.5, gainPeak: 0.032, attack: 0.006 });
  }

  playHit(isKill = false, isLegendary = false) {
    if (!this.ctx || !this.brownBuf) return;
    // Subtle physical bullet-impact thud (no annoying arcade beeps!)
    this.playNoiseBurst({ buf: 'brown', duration: 0.095, filterType: 'lowpass', freqStart: isKill ? 240 : 320, freqEnd: 75, q: 1.0, gainPeak: isKill ? 0.34 : 0.22, attack: 0.003 });
    this.playNoiseBurst({ buf: 'pink', duration: 0.045, filterType: 'bandpass', freqStart: 950, q: 1.4, gainPeak: 0.09, attack: 0.002 });

    // Only for rare Legendary kills / catches, play a very soft natural acoustic harmonic chime
    if (isLegendary) {
      const now = this.ctx.currentTime;
      [440, 659.25].forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.1);
        g.gain.setValueAtTime(0.0001, now + i * 0.1);
        g.gain.linearRampToValueAtTime(0.055, now + i * 0.1 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.1 + 0.65);
        osc.connect(g); g.connect(this.reverbSend);
        osc.start(now + i * 0.1); osc.stop(now + i * 0.1 + 0.7);
      });
    }
  }

  playBuildPlace() {
    if (!this.ctx || !this.brownBuf) return;
    // Authentic heavy timber drop thud + hammer tap into wood
    this.playNoiseBurst({ buf: 'brown', duration: 0.14, filterType: 'lowpass', freqStart: 280, freqEnd: 85, q: 1.3, gainPeak: 0.38, attack: 0.002, reverbAmt: 0.2 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.015, duration: 0.07, filterType: 'bandpass', freqStart: 780, freqEnd: 420, q: 3.0, gainPeak: 0.16, attack: 0.002 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.095, duration: 0.04, filterType: 'bandpass', freqStart: 1450, q: 4.0, gainPeak: 0.11, attack: 0.001 });
  }

  playWoodChop() {
    if (!this.ctx || !this.brownBuf) return;
    // Crisp axe bite into solid pine trunk + wood chip crackle
    this.playNoiseBurst({ buf: 'brown', duration: 0.11, filterType: 'bandpass', freqStart: 260, freqEnd: 110, q: 2.5, gainPeak: 0.42, attack: 0.002, reverbAmt: 0.3 });
    this.playNoiseBurst({ buf: 'white', startOffset: 0.008, duration: 0.06, filterType: 'bandpass', freqStart: 1900, freqEnd: 900, q: 1.8, gainPeak: 0.14, attack: 0.002 });
  }

  playDemolish() {
    if (!this.ctx || !this.brownBuf) return;
    // Tumbling wooden planks & timber clatter
    this.playNoiseBurst({ buf: 'brown', duration: 0.24, filterType: 'lowpass', freqStart: 420, freqEnd: 110, q: 0.9, gainPeak: 0.34, attack: 0.005, reverbAmt: 0.3 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.07, duration: 0.18, filterType: 'bandpass', freqStart: 880, freqEnd: 320, q: 2.2, gainPeak: 0.18, attack: 0.004 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.15, duration: 0.13, filterType: 'bandpass', freqStart: 640, freqEnd: 280, q: 2.6, gainPeak: 0.14, attack: 0.004 });
  }

  playClawSlash() {
    if (!this.ctx || !this.pinkBuf) return;
    // Visceral claw rip + heavy flesh impact crunch
    this.playNoiseBurst({ buf: 'pink', duration: 0.14, filterType: 'bandpass', freqStart: 2200, freqEnd: 480, q: 1.4, gainPeak: 0.42, attack: 0.003 });
    this.playNoiseBurst({ buf: 'brown', startOffset: 0.02, duration: 0.18, filterType: 'lowpass', freqStart: 260, freqEnd: 60, q: 1.2, gainPeak: 0.55, attack: 0.004 });
  }

  playHeartbeat() {
    if (!this.ctx || !this.brownBuf) return;
    // Muffled low-HP lub-dub heartbeat
    this.playNoiseBurst({ buf: 'brown', startOffset: 0.0, duration: 0.14, filterType: 'lowpass', freqStart: 95, freqEnd: 42, q: 2.2, gainPeak: 0.38, attack: 0.015 });
    this.playNoiseBurst({ buf: 'brown', startOffset: 0.22, duration: 0.12, filterType: 'lowpass', freqStart: 85, freqEnd: 38, q: 2.2, gainPeak: 0.28, attack: 0.015 });
  }

  playBandage() {
    if (!this.ctx || !this.pinkBuf) return;
    // Soft cloth bandage wrap rustle
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.0, duration: 0.22, filterType: 'bandpass', freqStart: 1350, freqEnd: 780, q: 1.5, gainPeak: 0.14, attack: 0.03 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.25, duration: 0.24, filterType: 'bandpass', freqStart: 1150, freqEnd: 650, q: 1.5, gainPeak: 0.12, attack: 0.03 });
  }

  setRain(enabled) {
    if (!this.ctx || !this.pinkBuf) return;
    if (!this.rainGain) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.pinkBuf;
      src.loop = true;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 2100; bp.Q.value = 0.45;
      const gain = this.ctx.createGain();
      gain.gain.value = 0.0001;
      src.connect(bp); bp.connect(gain); gain.connect(this.master);
      src.start();
      this.rainGain = gain;
    }
    const now = this.ctx.currentTime;
    this.rainGain.gain.cancelScheduledValues(now);
    this.rainGain.gain.setTargetAtTime(enabled ? 0.085 : 0.0001, now, 1.2);
  }

  playExplosion(dist = 10) {
    if (!this.ctx || !this.brownBuf) return;
    const atten = Math.max(0.18, 1 - dist / 140);
    // Deep concussive fuel blast shockwave + fire roar + crackling debris
    this.playNoiseBurst({ buf: 'brown', duration: 0.95, filterType: 'lowpass', freqStart: 220, freqEnd: 34, q: 1.4, gainPeak: 0.95 * atten, attack: 0.004, reverbAmt: 0.72 });
    this.playNoiseBurst({ buf: 'pink', duration: 0.65, filterType: 'bandpass', freqStart: 780, freqEnd: 140, q: 0.8, gainPeak: 0.52 * atten, attack: 0.006, reverbAmt: 0.6 });
    this.playNoiseBurst({ buf: 'white', startOffset: 0.05, duration: 0.45, filterType: 'highpass', freqStart: 1800, freqEnd: 900, q: 0.7, gainPeak: 0.22 * atten, attack: 0.01 });
  }

  playTargetClang(bullseye = false) {
    if (!this.ctx || !this.pinkBuf) return;
    const now = this.ctx.currentTime;
    // Authentic heavy AR500 steel gong clang (inharmonic metallic overtones + short impact crack)
    this.playNoiseBurst({ buf: 'white', duration: 0.04, filterType: 'highpass', freqStart: 2400, freqEnd: 1400, q: 1.0, gainPeak: 0.24, attack: 0.002 });
    const freqs = bullseye ? [742, 1185, 1940, 2810] : [520, 845, 1420];
    freqs.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now);
      osc.frequency.exponentialRampToValueAtTime(f * 0.985, now + 0.55);
      const amp = (bullseye ? 0.14 : 0.095) / (idx + 1);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(amp, now + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, now + (bullseye ? 0.68 : 0.42));
      osc.connect(g); g.connect(this.master);
      if (this.reverb) g.connect(this.reverb);
      osc.start(now); osc.stop(now + 0.72);
    });
  }

  playTrapSnap() {
    if (!this.ctx || !this.pinkBuf) return;
    // Heavy forged-iron bear trap spring release & steel jaw slam!
    this.playNoiseBurst({ buf: 'white', duration: 0.06, filterType: 'bandpass', freqStart: 3200, freqEnd: 1100, q: 2.4, gainPeak: 0.42, attack: 0.002, reverbAmt: 0.25 });
    this.playNoiseBurst({ buf: 'brown', startOffset: 0.015, duration: 0.14, filterType: 'lowpass', freqStart: 380, freqEnd: 75, q: 1.5, gainPeak: 0.55, attack: 0.003 });
  }

  updateAtvEngine(active, speedRatio = 0) {
    if (!this.ctx || !this.brownBuf) return;
    if (!active && !this.atvGain) return;
    if (!this.atvGain) {
      // Filtered 4-stroke rumbling sawtooth + exhaust noise layer (warm low-pass, never harsh!)
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 34;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 135; lp.Q.value = 2.6;

      const nSrc = this.ctx.createBufferSource();
      nSrc.buffer = this.brownBuf; nSrc.loop = true;
      const nLp = this.ctx.createBiquadFilter();
      nLp.type = 'bandpass'; nLp.frequency.value = 110; nLp.Q.value = 1.2;

      const g = this.ctx.createGain();
      g.gain.value = 0.0001;
      osc.connect(lp); lp.connect(g);
      nSrc.connect(nLp); nLp.connect(g);
      g.connect(this.master);
      osc.start(); nSrc.start();
      this.atvOsc = osc; this.atvLp = lp; this.atvGain = g;
    }
    const now = this.ctx.currentTime;
    const s = Math.min(1, Math.max(0, speedRatio));
    this.atvOsc.frequency.setTargetAtTime(32 + s * 58, now, 0.08);
    this.atvLp.frequency.setTargetAtTime(125 + s * 220, now, 0.08);
    this.atvGain.gain.setTargetAtTime(active ? (0.085 + s * 0.095) : 0.0001, now, 0.1);
  }

  updateZiplineSound(active, speedRatio = 1) {
    if (!this.ctx || !this.pinkBuf) return;
    if (!active && !this.zipGain) return;
    if (!this.zipGain) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.pinkBuf; src.loop = true;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 1650; bp.Q.value = 1.8;
      const g = this.ctx.createGain();
      g.gain.value = 0.0001;
      src.connect(bp); bp.connect(g); g.connect(this.master);
      src.start();
      this.zipBp = bp; this.zipGain = g;
    }
    const now = this.ctx.currentTime;
    this.zipBp.frequency.setTargetAtTime(1100 + speedRatio * 1400, now, 0.08);
    this.zipGain.gain.setTargetAtTime(active ? 0.16 : 0.0001, now, 0.08);
  }

  playGeyserLaunch() {
    if (!this.ctx || !this.pinkBuf) return;
    // Pressurized alpine thermal water-steam jet blast!
    this.playNoiseBurst({ buf: 'brown', duration: 0.45, filterType: 'lowpass', freqStart: 320, freqEnd: 120, q: 1.1, gainPeak: 0.46, attack: 0.015, reverbAmt: 0.35 });
    this.playNoiseBurst({ buf: 'pink', duration: 0.72, filterType: 'bandpass', freqStart: 950, freqEnd: 2600, q: 0.9, gainPeak: 0.38, attack: 0.02, reverbAmt: 0.45 });
  }

  playFireworkLaunch() {
    if (!this.ctx || !this.pinkBuf) return;
    // Airy skyrocket ignition hiss + rising whoosh
    this.playNoiseBurst({ buf: 'pink', duration: 0.55, filterType: 'bandpass', freqStart: 1200, freqEnd: 3400, q: 2.2, gainPeak: 0.24, attack: 0.015, reverbAmt: 0.3 });
  }

  playFireworkBurst(dist = 30) {
    if (!this.ctx || !this.brownBuf) return;
    const atten = Math.max(0.22, 1 - dist / 180);
    // Aerial mortar pop + sparkling crackle shower
    this.playNoiseBurst({ buf: 'brown', duration: 0.48, filterType: 'lowpass', freqStart: 280, freqEnd: 48, q: 1.4, gainPeak: 0.65 * atten, attack: 0.004, reverbAmt: 0.65 });
    for (let i = 0; i < 4; i++) {
      this.playNoiseBurst({ buf: 'white', startOffset: 0.08 + i * 0.09, duration: 0.09, filterType: 'highpass', freqStart: 2600, freqEnd: 1400, q: 0.8, gainPeak: 0.14 * atten, attack: 0.003 });
    }
  }

  playCampfireSizzle() {
    if (!this.ctx || !this.whiteBuf) return;
    // Cozy campfire roast crackle & sizzle
    this.playNoiseBurst({ buf: 'white', duration: 0.45, filterType: 'bandpass', freqStart: 4200, freqEnd: 2600, q: 1.2, gainPeak: 0.12, attack: 0.04 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.12, duration: 0.32, filterType: 'bandpass', freqStart: 1800, freqEnd: 1100, q: 1.6, gainPeak: 0.1, attack: 0.03 });
  }

  playDogWhistle() {
    if (!this.ctx || !this.pinkBuf) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(2150, now);
    osc.frequency.exponentialRampToValueAtTime(2750, now + 0.14);
    osc.frequency.exponentialRampToValueAtTime(2400, now + 0.32);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.085, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);
    osc.connect(g); g.connect(this.master);
    osc.start(now); osc.stop(now + 0.38);
    this.playNoiseBurst({ buf: 'pink', duration: 0.28, filterType: 'bandpass', freqStart: 3200, freqEnd: 2400, q: 2.5, gainPeak: 0.05, attack: 0.02 });
  }

  playDogBark() {
    if (!this.ctx || !this.brownBuf) return;
    // Realistic throaty Golden Retriever bark (formant-filtered noise bursts!)
    [0, 0.21].forEach(off => {
      this.playNoiseBurst({ buf: 'brown', startOffset: off, duration: 0.14, filterType: 'bandpass', freqStart: 420, freqEnd: 190, q: 2.4, gainPeak: 0.42, attack: 0.008, reverbAmt: 0.3 });
      this.playNoiseBurst({ buf: 'pink', startOffset: off, duration: 0.11, filterType: 'bandpass', freqStart: 950, freqEnd: 380, q: 2.8, gainPeak: 0.22, attack: 0.006 });
    });
  }

  playClayLaunch() {
    if (!this.ctx || !this.pinkBuf) return;
    // Spring-arm skeet thrower mechanical clack + whoosh
    this.playNoiseBurst({ buf: 'white', duration: 0.07, filterType: 'bandpass', freqStart: 2200, freqEnd: 750, q: 2.0, gainPeak: 0.28, attack: 0.002 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.03, duration: 0.18, filterType: 'bandpass', freqStart: 900, freqEnd: 1850, q: 1.4, gainPeak: 0.16, attack: 0.01 });
  }

  playClayShatter() {
    if (!this.ctx || !this.whiteBuf) return;
    // Crisp terracotta clay disc shatter burst!
    this.playNoiseBurst({ buf: 'white', duration: 0.13, filterType: 'highpass', freqStart: 2800, freqEnd: 1600, q: 0.9, gainPeak: 0.34, attack: 0.002, reverbAmt: 0.28 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.03, duration: 0.15, filterType: 'bandpass', freqStart: 1900, freqEnd: 850, q: 1.8, gainPeak: 0.22, attack: 0.003 });
  }

  playChestOpen() {
    if (!this.ctx || !this.pinkBuf) return;
    // Rusty latch pop + wooden lid creak + metallic coin cascade
    this.playNoiseBurst({ buf: 'brown', duration: 0.22, filterType: 'bandpass', freqStart: 320, freqEnd: 540, q: 3.0, gainPeak: 0.25, attack: 0.01 });
    const now = this.ctx.currentTime;
    [1820, 2240, 2710, 3150].forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + 0.08 + idx * 0.055);
      g.gain.setValueAtTime(0.0001, now + 0.08 + idx * 0.055);
      g.gain.linearRampToValueAtTime(0.06, now + 0.085 + idx * 0.055);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.32 + idx * 0.055);
      osc.connect(g); g.connect(this.master);
      osc.start(now + 0.08 + idx * 0.055); osc.stop(now + 0.35 + idx * 0.055);
    });
  }

  playGliderDeploy() {
    if (!this.ctx || !this.pinkBuf) return;
    // Ripstop nylon delta wing snapping taut in alpine wind
    this.playNoiseBurst({ buf: 'pink', duration: 0.28, filterType: 'bandpass', freqStart: 520, freqEnd: 1450, q: 0.9, gainPeak: 0.34, attack: 0.015, reverbAmt: 0.3 });
  }

  playHorseHoof(gallop = false) {
    if (!this.ctx || !this.brownBuf) return;
    // Crisp turf hoofbeat double-clop
    this.playNoiseBurst({ buf: 'brown', duration: 0.06, filterType: 'bandpass', freqStart: 360, freqEnd: 140, q: 1.8, gainPeak: gallop ? 0.22 : 0.14, attack: 0.003 });
    this.playNoiseBurst({ buf: 'pink', startOffset: gallop ? 0.065 : 0.09, duration: 0.05, filterType: 'bandpass', freqStart: 620, freqEnd: 220, q: 2.0, gainPeak: gallop ? 0.14 : 0.09, attack: 0.003 });
  }

  playHorseWhinny() {
    if (!this.ctx || !this.pinkBuf) return;
    // Soft horse breathy snort / whinny
    this.playNoiseBurst({ buf: 'pink', duration: 0.34, filterType: 'bandpass', freqStart: 1250, freqEnd: 520, q: 3.4, gainPeak: 0.18, attack: 0.02, reverbAmt: 0.35 });
    this.playNoiseBurst({ buf: 'brown', startOffset: 0.12, duration: 0.28, filterType: 'bandpass', freqStart: 560, freqEnd: 280, q: 2.8, gainPeak: 0.16, attack: 0.02 });
  }

  playBurnerRoar() {
    if (!this.ctx || !this.brownBuf) return;
    // Roaring hot air balloon propane flame jet!
    this.playNoiseBurst({ buf: 'brown', duration: 0.38, filterType: 'lowpass', freqStart: 380, freqEnd: 190, q: 0.8, gainPeak: 0.32, attack: 0.03 });
    this.playNoiseBurst({ buf: 'pink', duration: 0.36, filterType: 'bandpass', freqStart: 950, freqEnd: 650, q: 0.7, gainPeak: 0.16, attack: 0.03 });
  }

  playGrappleFire() {
    if (!this.ctx || !this.whiteBuf) return;
    // Steel hook launch clink + rapid reeling wire zip!
    this.playNoiseBurst({ buf: 'white', duration: 0.06, filterType: 'bandpass', freqStart: 3400, freqEnd: 1600, q: 2.8, gainPeak: 0.3, attack: 0.002 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.04, duration: 0.45, filterType: 'bandpass', freqStart: 1200, freqEnd: 2800, q: 2.2, gainPeak: 0.16, attack: 0.01 });
  }

  playCameraShutter() {
    if (!this.ctx || !this.whiteBuf) return;
    // Authentic mechanical DSLR mirror snap (click-clack!)
    this.playNoiseBurst({ buf: 'white', duration: 0.028, filterType: 'bandpass', freqStart: 3600, freqEnd: 1800, q: 1.5, gainPeak: 0.28, attack: 0.001 });
    this.playNoiseBurst({ buf: 'pink', startOffset: 0.055, duration: 0.032, filterType: 'bandpass', freqStart: 2400, freqEnd: 950, q: 1.8, gainPeak: 0.22, attack: 0.001 });
  }

  playPaddleSplash() {
    if (!this.ctx || !this.pinkBuf) return;
    // Crisp oar-dip & rushing water pull
    this.playNoiseBurst({ buf: 'pink', duration: 0.22, filterType: 'bandpass', freqStart: 1350, freqEnd: 460, q: 1.4, gainPeak: 0.24, attack: 0.012, reverbAmt: 0.25 });
    this.playNoiseBurst({ buf: 'white', startOffset: 0.03, duration: 0.14, filterType: 'highpass', freqStart: 2200, freqEnd: 1400, q: 0.9, gainPeak: 0.09, attack: 0.01 });
  }

  playRapidSplash(intensity = 0.7) {
    if (!this.ctx || !this.brownBuf) return;
    const g = Math.min(0.45, 0.16 + intensity * 0.28);
    // Heavy frothy whitewater wave crash & spray!
    this.playNoiseBurst({ buf: 'brown', duration: 0.42, filterType: 'lowpass', freqStart: 780, freqEnd: 240, q: 0.8, gainPeak: g, attack: 0.02, reverbAmt: 0.35 });
    this.playNoiseBurst({ buf: 'white', startOffset: 0.02, duration: 0.36, filterType: 'bandpass', freqStart: 2600, freqEnd: 1150, q: 0.85, gainPeak: g * 0.65, attack: 0.015 });
  }

  playGuitarChord() {
    if (!this.ctx) return;
    // Warm acoustic campfire guitar strum (G-major / D-major / Em / C alternating!)
    const chords = [
      [196.0, 246.94, 293.66, 392.0, 493.88],
      [146.83, 220.0, 293.66, 369.99, 440.0],
      [164.81, 246.94, 329.63, 392.0, 493.88],
      [130.81, 196.0, 261.63, 329.63, 392.0]
    ];
    this._chordIdx = ((this._chordIdx || 0) + 1) % chords.length;
    const notes = chords[this._chordIdx];
    const now = this.ctx.currentTime;
    notes.forEach((freq, idx) => {
      const t = now + idx * 0.042;
      const osc = this.ctx.createOscillator();
      const lp = this.ctx.createBiquadFilter();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      lp.type = 'lowpass'; lp.frequency.setValueAtTime(1600, t); lp.frequency.exponentialRampToValueAtTime(420, t + 1.4);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.075, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.65);
      osc.connect(lp); lp.connect(g); g.connect(this.master);
      if (this.reverb) g.connect(this.reverb);
      osc.start(t); osc.stop(t + 1.7);
    });
  }

  playCheckpointChime(finalLap = false) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const tones = finalLap ? [587.3, 784.0, 1174.6] : [659.25, 880.0];
    tones.forEach((f, i) => {
      const t = now + i * 0.07;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle'; osc.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.08, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      osc.connect(g); g.connect(this.master);
      osc.start(t); osc.stop(t + 0.38);
    });
  }

  playGeeseMigration() {
    if (!this.ctx || !this.pinkBuf) return;
    // Soft distant honking chorus of migrating Canada geese overhead!
    for (let i = 0; i < 3; i++) {
      const off = i * 0.24 + Math.random() * 0.1;
      this.playNoiseBurst({ buf: 'pink', startOffset: off, duration: 0.16, filterType: 'bandpass', freqStart: 780 + i * 70, freqEnd: 540, q: 4.2, gainPeak: 0.085, attack: 0.02, reverbAmt: 0.6 });
    }
  }

  playDuckQuack() {
    if (!this.ctx || !this.pinkBuf) return;
    // Crisp nasal mallard quack-quack!
    [0, 0.15].forEach(off => {
      this.playNoiseBurst({ buf: 'pink', startOffset: off, duration: 0.1, filterType: 'bandpass', freqStart: 1320, freqEnd: 620, q: 3.6, gainPeak: 0.18, attack: 0.01, reverbAmt: 0.35 });
    });
  }
}

const sound = new SoundEngine();

// ============================================================================
// Realistic Procedural Surface Textures (Grass, Bark, Wood, Stone, Fur, Needles)
// ============================================================================
function createSurfaceTexture(kind) {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  const rand = T.mulberry32(kind.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7));

  if (kind === 'bark') {
    ctx.fillStyle = '#47301e';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 420; i++) {
      const x = rand() * size, y = rand() * size;
      ctx.fillStyle = rand() < 0.5 ? 'rgba(36,22,12,0.45)' : 'rgba(98,70,46,0.3)';
      ctx.fillRect(x, y, 2 + rand() * 5, 18 + rand() * 55);
    }
  } else if (kind === 'rock') {
    ctx.fillStyle = '#6c706e';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 650; i++) {
      const x = rand() * size, y = rand() * size, r = 2 + rand() * 14;
      const shades = ['rgba(85,90,86,0.35)', 'rgba(130,134,130,0.28)', 'rgba(65,84,54,0.22)', 'rgba(48,50,52,0.32)'];
      ctx.fillStyle = shades[Math.floor(rand() * shades.length)];
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
  } else if (kind === 'foliage') {
    ctx.fillStyle = '#2d522f';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 1800; i++) {
      const x = rand() * size, y = rand() * size, a = rand() * Math.PI * 2, len = 4 + rand() * 10;
      ctx.strokeStyle = rand() < 0.5 ? 'rgba(28,58,32,0.55)' : 'rgba(72,115,62,0.45)';
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); ctx.stroke();
    }
  } else if (kind === 'fur') {
    ctx.fillStyle = '#b8b0a4';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 2200; i++) {
      const x = rand() * size, y = rand() * size;
      ctx.strokeStyle = rand() < 0.5 ? 'rgba(65,55,45,0.24)' : 'rgba(240,234,225,0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (rand() - 0.5) * 3, y + 4 + rand() * 7); ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const barkTex = createSurfaceTexture('bark');
const rockTex = createSurfaceTexture('rock');
const foliageTex = createSurfaceTexture('foliage');
const furTex = createSurfaceTexture('fur');
function createGrassTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#5f7d46';
  ctx.fillRect(0, 0, size, size);

  const rand = T.mulberry32(991122);
  for (let i = 0; i < 420; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 6 + rand() * 26;
    const shades = ['rgba(72,102,48,0.22)', 'rgba(104,132,68,0.2)', 'rgba(84,74,52,0.16)'];
    ctx.fillStyle = shades[Math.floor(rand() * shades.length)];
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < 5500; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 3 + rand() * 8;
    const ang = -Math.PI / 2 + (rand() - 0.5) * 0.9;
    const g = Math.floor(110 + rand() * 58);
    const r = Math.floor(72 + rand() * 45);
    const b = Math.floor(46 + rand() * 28);
    ctx.strokeStyle = `rgba(${r},${g},${b},0.48)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(34, 34);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createNameTagSprite(name, accentColor) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgba(11, 18, 15, 0.72)';
  ctx.beginPath();
  ctx.roundRect(14, 12, 228, 40, 12);
  ctx.fill();
  ctx.strokeStyle = accentColor || '#fbbf24';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.font = 'bold 22px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(name.slice(0, 16), 128, 33);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true }));
  sprite.scale.set(2.3, 0.58, 1);
  return sprite;
}

// ============================================================================
// 6 3D Weapon & Tool Builders (Rifle, Shotgun, Bow, .50 Sniper, Carbine, Rod)
// ============================================================================
function buildHuntingRifleMesh() {
  const rifle = new THREE.Group();
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b3e23, roughness: 0.72 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x22272c, roughness: 0.35, metalness: 0.8 });
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xd4a44a, roughness: 0.3, metalness: 0.85 });
  const lensMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.1, metalness: 0.9, emissive: 0x0c4a6e, emissiveIntensity: 0.45 });

  const butt = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.115, 0.34), woodMat);
  butt.position.set(0, -0.045, 0.25); butt.rotation.x = 0.08; rifle.add(butt);
  const forend = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.068, 0.48), woodMat);
  forend.position.set(0, -0.02, -0.14); rifle.add(forend);
  const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.054, 0.062, 0.22), steelMat);
  receiver.position.set(0, 0.015, 0.02); rifle.add(receiver);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.018, 0.74, 10), steelMat);
  barrel.rotation.x = Math.PI / 2; barrel.position.set(0, 0.025, -0.45); rifle.add(barrel);

  const boltPivot = new THREE.Group();
  boltPivot.position.set(0.028, 0.02, 0.04);
  const boltStem = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.05, 8), brassMat);
  boltStem.rotation.z = Math.PI / 2; boltStem.position.x = 0.022; boltPivot.add(boltStem);
  const boltKnob = new THREE.Mesh(new THREE.SphereGeometry(0.013, 8, 8), brassMat);
  boltKnob.position.x = 0.05; boltPivot.add(boltKnob);
  rifle.add(boltPivot);

  const scopeTube = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 0.24, 12), steelMat);
  scopeTube.rotation.x = Math.PI / 2; scopeTube.position.set(0, 0.072, 0.0); rifle.add(scopeTube);
  const scopeFront = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.018, 0.075, 12), steelMat);
  scopeFront.rotation.x = Math.PI / 2; scopeFront.position.set(0, 0.072, -0.145); rifle.add(scopeFront);
  const lens = new THREE.Mesh(new THREE.CircleGeometry(0.02, 12), lensMat);
  lens.position.set(0, 0.072, 0.13); rifle.add(lens);

  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0.025, -0.83); rifle.add(muzzle);
  const flashMat = new THREE.MeshBasicMaterial({ color: 0xffe082, transparent: true, opacity: 0 });
  const flashMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.09, 0), flashMat);
  flashMesh.position.copy(muzzle.position); rifle.add(flashMesh);

  rifle.userData = { boltPivot, muzzle, flashMesh, flashMat };
  return rifle;
}

function buildShotgunMesh() {
  const sg = new THREE.Group();
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x5c331c, roughness: 0.72 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x262b30, roughness: 0.32, metalness: 0.85 });
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.35, metalness: 0.8 });

  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.12, 0.34), woodMat);
  stock.position.set(0, -0.05, 0.24); stock.rotation.x = 0.12; sg.add(stock);
  const forend = new THREE.Mesh(new THREE.BoxGeometry(0.078, 0.06, 0.32), woodMat);
  forend.position.set(0, -0.015, -0.18); sg.add(forend);
  const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.074, 0.07, 0.18), steelMat);
  receiver.position.set(0, 0.01, 0.03); sg.add(receiver);
  [-0.02, 0.02].forEach(bx => {
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.019, 0.66, 10), steelMat);
    barrel.rotation.x = Math.PI / 2; barrel.position.set(bx, 0.025, -0.36); sg.add(barrel);
  });
  const bead = new THREE.Mesh(new THREE.SphereGeometry(0.007, 8, 8), brassMat);
  bead.position.set(0, 0.044, -0.66); sg.add(bead);

  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0.025, -0.71); sg.add(muzzle);
  const flashMat = new THREE.MeshBasicMaterial({ color: 0xffb74d, transparent: true, opacity: 0 });
  const flashMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), flashMat);
  flashMesh.position.copy(muzzle.position); sg.add(flashMesh);

  sg.userData = { muzzle, flashMesh, flashMat };
  return sg;
}

function buildBowMesh() {
  const bow = new THREE.Group();
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x7c4a26, roughness: 0.78 });
  const gripMat = new THREE.MeshStandardMaterial({ color: 0x2b1d14, roughness: 0.9 });
  const stringMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });
  const shaftMat = new THREE.MeshStandardMaterial({ color: 0xa16207, roughness: 0.7 });
  const tipMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.85, roughness: 0.25 });
  const fletchMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });

  bow.add(new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.22, 0.042), gripMat));
  const upperLimb = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.34, 0.03), woodMat);
  upperLimb.position.set(0, 0.25, 0.045); upperLimb.rotation.x = 0.28; bow.add(upperLimb);
  const lowerLimb = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.34, 0.03), woodMat);
  lowerLimb.position.set(0, -0.25, 0.045); lowerLimb.rotation.x = -0.28; bow.add(lowerLimb);

  const stringUpper = new THREE.Mesh(new THREE.CylinderGeometry(0.0025, 0.0025, 0.42, 4), stringMat);
  stringUpper.position.set(0, 0.2, 0.095); bow.add(stringUpper);
  const stringLower = new THREE.Mesh(new THREE.CylinderGeometry(0.0025, 0.0025, 0.42, 4), stringMat);
  stringLower.position.set(0, -0.2, 0.095); bow.add(stringLower);

  const arrowGroup = new THREE.Group();
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.68, 6), shaftMat);
  shaft.rotation.x = Math.PI / 2; shaft.position.set(0.02, 0.01, -0.22); arrowGroup.add(shaft);
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.015, 0.06, 4), tipMat);
  tip.rotation.x = -Math.PI / 2; tip.position.set(0.02, 0.01, -0.58); arrowGroup.add(tip);
  const fletch = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.006, 0.08), fletchMat);
  fletch.position.set(0.02, 0.01, 0.08); arrowGroup.add(fletch);
  bow.add(arrowGroup);

  const muzzle = new THREE.Object3D();
  muzzle.position.set(0.02, 0.01, -0.56); bow.add(muzzle);
  bow.rotation.z = -0.18;
  bow.userData = { arrowGroup, stringUpper, stringLower, muzzle };
  return bow;
}

function buildSniperMesh() {
  const sn = new THREE.Group();
  const oliveMat = new THREE.MeshStandardMaterial({ color: 0x3b4a34, roughness: 0.78 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x181c20, roughness: 0.3, metalness: 0.85 });
  const lensMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.1, metalness: 0.9, emissive: 0x78350f, emissiveIntensity: 0.5 });

  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.13, 0.38), oliveMat);
  stock.position.set(0, -0.04, 0.27); sn.add(stock);
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.066, 0.08, 0.54), oliveMat);
  chassis.position.set(0, -0.01, -0.12); sn.add(chassis);
  const mag = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.11, 0.12), darkMat);
  mag.position.set(0, -0.09, -0.06); sn.add(mag);

  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.024, 0.96, 10), darkMat);
  barrel.rotation.x = Math.PI / 2; barrel.position.set(0, 0.028, -0.56); sn.add(barrel);
  // Heavy rectangular muzzle brake
  const brake = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.045, 0.095), darkMat);
  brake.position.set(0, 0.028, -1.04); sn.add(brake);

  // Oversized long-range optic
  const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.34, 12), darkMat);
  scope.rotation.x = Math.PI / 2; scope.position.set(0, 0.082, -0.04); sn.add(scope);
  const scopeObj = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.022, 0.09, 12), darkMat);
  scopeObj.rotation.x = Math.PI / 2; scopeObj.position.set(0, 0.082, -0.23); sn.add(scopeObj);
  const lens = new THREE.Mesh(new THREE.CircleGeometry(0.024, 12), lensMat);
  lens.position.set(0, 0.082, 0.132); sn.add(lens);

  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0.028, -1.1); sn.add(muzzle);
  const flashMat = new THREE.MeshBasicMaterial({ color: 0xffd54f, transparent: true, opacity: 0 });
  const flashMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), flashMat);
  flashMesh.position.copy(muzzle.position); sn.add(flashMesh);

  sn.userData = { muzzle, flashMesh, flashMat };
  return sn;
}

function buildRepeaterMesh() {
  const rep = new THREE.Group();
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x7c4322, roughness: 0.68 });
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xd4a44a, roughness: 0.28, metalness: 0.88 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x262b30, roughness: 0.35, metalness: 0.82 });

  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.105, 0.32), woodMat);
  stock.position.set(0, -0.045, 0.24); stock.rotation.x = 0.09; rep.add(stock);
  const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.054, 0.068, 0.19), brassMat);
  receiver.position.set(0, 0.01, 0.02); rep.add(receiver);
  const lever = new THREE.Mesh(new THREE.TorusGeometry(0.032, 0.006, 6, 12), brassMat);
  lever.rotation.y = Math.PI / 2; lever.position.set(0, -0.048, 0.05); rep.add(lever);
  const forend = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.055, 0.3), woodMat);
  forend.position.set(0, -0.015, -0.2); rep.add(forend);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.014, 0.62, 6), steelMat);
  barrel.rotation.x = Math.PI / 2; barrel.position.set(0, 0.025, -0.38); rep.add(barrel);
  const magTube = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.56, 8), steelMat);
  magTube.rotation.x = Math.PI / 2; magTube.position.set(0, 0.0, -0.35); rep.add(magTube);

  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0.025, -0.71); rep.add(muzzle);
  const flashMat = new THREE.MeshBasicMaterial({ color: 0xffe082, transparent: true, opacity: 0 });
  const flashMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.085, 0), flashMat);
  flashMesh.position.copy(muzzle.position); rep.add(flashMesh);

  rep.userData = { muzzle, flashMesh, flashMat };
  return rep;
}

function buildFishingRodMesh() {
  const rod = new THREE.Group();
  const corkMat = new THREE.MeshStandardMaterial({ color: 0xb68d5c, roughness: 0.85 });
  const blankMat = new THREE.MeshStandardMaterial({ color: 0x1e3a5f, roughness: 0.4, metalness: 0.35 });
  const reelMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.3, metalness: 0.85 });

  const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.02, 0.34, 8), corkMat);
  handle.rotation.x = Math.PI / 2 - 0.35; handle.position.set(0, -0.04, 0.14); rod.add(handle);

  const reel = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.04, 10), reelMat);
  reel.rotation.z = Math.PI / 2; reel.position.set(0, -0.06, -0.02); rod.add(reel);

  // Tapered flexible fiberglass rod extending forward & slightly up
  const pole1 = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.014, 0.85, 7), blankMat);
  pole1.rotation.x = Math.PI / 2 - 0.38; pole1.position.set(0, 0.15, -0.38); rod.add(pole1);

  const pole2 = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.009, 0.78, 7), blankMat);
  pole2.rotation.x = Math.PI / 2 - 0.22; pole2.position.set(0, 0.39, -1.1); rod.add(pole2);

  const tip = new THREE.Object3D();
  tip.position.set(0, 0.48, -1.48);
  rod.add(tip);

  rod.userData = { muzzle: tip, tip };
  return rod;
}

function buildHammerMesh() {
  const hm = new THREE.Group();
  const handleMat = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.78 });
  const headMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.35, metalness: 0.8 });

  const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.02, 0.44, 8), handleMat);
  handle.rotation.x = 0.22; handle.position.set(0, -0.02, -0.06); hm.add(handle);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.072, 0.18), headMat);
  head.position.set(0, 0.19, -0.11); hm.add(head);

  const claw = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.032, 0.08), headMat);
  claw.position.set(0, 0.18, 0.01); claw.rotation.x = -0.35; hm.add(claw);

  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0.19, -0.2); hm.add(muzzle);
  hm.userData = { muzzle };
  return hm;
}

function buildCameraMesh() {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x1e242b, roughness: 0.45, metalness: 0.5 });
  const lensMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.2, metalness: 0.85 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.08, metalness: 0.9 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.35 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.09), bodyMat);
  g.add(body);
  const prism = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.04, 0.07), bodyMat);
  prism.position.set(0, 0.075, 0); g.add(prism);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.052, 0.12, 14), lensMat);
  barrel.rotation.x = Math.PI / 2; barrel.position.set(0, 0, -0.09); g.add(barrel);
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.015, 14), glassMat);
  glass.rotation.x = Math.PI / 2; glass.position.set(0, 0, -0.15); g.add(glass);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.048, 0.004, 6, 16), accentMat);
  ring.position.set(0, 0, -0.12); g.add(ring);
  return g;
}

// ============================================================================
// Modular Building & Prefab House / Lodge 3D Mesh Builders
// ============================================================================
const BUILD_CATALOG = [
  { type: 'floor', label: 'Floor', cost: 5, gridSnap: true },
  { type: 'wall', label: 'Log Wall', cost: 6, gridSnap: true },
  { type: 'window_wall', label: 'Window', cost: 8, gridSnap: true },
  { type: 'door_wall', label: 'Doorway', cost: 8, gridSnap: true },
  { type: 'roof', label: 'Roof', cost: 10, gridSnap: true },
  { type: 'stairs', label: 'Stairs', cost: 10, gridSnap: true },
  { type: 'cabin_hut', label: 'Little Cabin', cost: 40, gridSnap: false },
  { type: 'hunting_lodge', label: 'Grand Lodge', cost: 75, gridSnap: false },
  { type: 'treehouse', label: 'Treehouse', cost: 55, gridSnap: false },
  { type: 'hunting_tower', label: 'Hunt Tower', cost: 50, gridSnap: false },
  { type: 'mg_tower', label: 'MG Turret', cost: 65, gridSnap: false },
  { type: 'campfire', label: 'Campfire', cost: 12, gridSnap: false },
  { type: 'lantern', label: 'Lantern', cost: 6, gridSnap: false }
];

// Shared realistic round-log Hunting Tower & Canopy Treehouse builders
// Used for both open-world landmarks AND player-buildable Hammer prefabs!
function populateHuntingTower(g, deckH, add, mats, isGhost = false) {
  const { logMat, plankMat, roofMat, glowMat } = mats;
  // 4 sturdy round timber pillars anchored deep below y=0 for hillsides
  const postH = deckH + 5.8;
  const postY = (deckH + 3.2 - 2.6) / 2;
  [[-1.95, -1.95], [1.95, -1.95], [-1.95, 1.95], [1.95, 1.95]].forEach(([ox, oz]) => {
    const post = add(new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.21, postH, 10), logMat));
    post.position.set(ox, postY, oz);
  });

  // Diagonal X-bracing logs on the 3 non-ramp sides below the deck
  const braceLen = Math.hypot(3.9, deckH * 0.85);
  const braceAng = Math.atan2(deckH * 0.85, 3.9);
  [
    { x: 0, z: -1.95, ry: 0 },
    { x: 0, z: 1.95, ry: 0 },
    { x: -1.95, z: 0, ry: Math.PI / 2 }
  ].forEach(({ x, z, ry }) => {
    [-1, 1].forEach(dir => {
      const br = add(new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, braceLen, 7), logMat));
      br.position.set(x, deckH * 0.46, z);
      br.rotation.y = ry;
      br.rotation.z = dir * (Math.PI / 2 - braceAng);
    });
  });

  // Elevated timber deck + under-joist log beams
  const deck = add(new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.28, 4.6), plankMat));
  deck.position.y = deckH;
  [-1.95, 0, 1.95].forEach(jz => {
    const beam = add(new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 4.7, 8), logMat));
    beam.rotation.z = Math.PI / 2;
    beam.position.set(0, deckH - 0.2, jz);
  });

  // Waist-high round-log sniper shooting rails (open on +X center for ramp!)
  const addRailBar = (x, y, z, len, alongZ) => {
    const bar = add(new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, len, 8), logMat));
    bar.position.set(x, y, z);
    if (alongZ) bar.rotation.x = Math.PI / 2;
    else bar.rotation.z = Math.PI / 2;
  };
  [deckH + 0.52, deckH + 1.02].forEach(ry => {
    addRailBar(0, ry, 2.12, 4.2, false);
    addRailBar(0, ry, -2.12, 4.2, false);
    addRailBar(-2.12, ry, 0, 4.2, true);
    // Partial +X rails framing the ramp entrance
    addRailBar(2.12, ry, -1.62, 1.0, true);
    addRailBar(2.12, ry, 1.62, 1.0, true);
  });
  // Mid-rail balusters
  [[-2.12, -0.95], [-2.12, 0.95], [-0.95, -2.12], [0.95, -2.12], [-0.95, 2.12], [0.95, 2.12], [2.12, -1.12], [2.12, 1.12]].forEach(([bx, bz]) => {
    const bal = add(new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.06, 1.04, 7), logMat));
    bal.position.set(bx, deckH + 0.54, bz);
  });

  // Walkable sloped timber ramp on +X side (lx: 2.2 -> 9.6, y: deckH -> -0.6)
  const rampRise = deckH + 0.6;
  const rampRun = 7.4;
  const rampLen = Math.hypot(rampRun, rampRise);
  const rampAng = Math.atan2(rampRise, rampRun);
  const rampCenterX = 2.2 + rampRun / 2;
  const rampCenterY = (deckH - 0.6) / 2;
  const ramp = add(new THREE.Mesh(new THREE.BoxGeometry(rampLen, 0.22, 1.95), plankMat));
  ramp.position.set(rampCenterX, rampCenterY, 0);
  ramp.rotation.z = -rampAng;

  // Ramp tread cleats & twin round-log handrails
  for (let i = 1; i < 12; i++) {
    const t = i / 12;
    const tx = 2.2 + t * rampRun;
    const ty = deckH - t * rampRise + 0.13;
    const cleat = add(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.88, 6), logMat));
    cleat.rotation.x = Math.PI / 2;
    cleat.position.set(tx, ty, 0);
  }
  [-0.95, 0.95].forEach(rz => {
    const hRail = add(new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, rampLen, 7), logMat));
    hRail.position.set(rampCenterX, rampCenterY + 0.88, rz);
    hRail.rotation.z = Math.PI / 2 - rampAng;
    for (let p = 0; p < 3; p++) {
      const t = 0.2 + p * 0.34;
      const px = 2.2 + t * rampRun;
      const py = deckH - t * rampRise;
      const st = add(new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 1.05, 6), logMat));
      st.position.set(px, py + 0.45, rz);
    }
  });
  // Ramp underside support legs
  [4.8, 7.4].forEach(sx => {
    const t = (sx - 2.2) / rampRun;
    const sy = deckH - t * rampRise;
    [-0.82, 0.82].forEach(sz => {
      const legH = Math.max(1.2, sy + 1.8);
      const leg = add(new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, legH, 7), logMat));
      leg.position.set(sx, sy - legH / 2, sz);
    });
  });

  // Pitched shingle roof + glowing hunting lantern
  const roof = add(new THREE.Mesh(new THREE.ConeGeometry(3.85, 2.15, 4), roofMat));
  roof.position.y = deckH + 4.05;
  roof.rotation.y = Math.PI / 4;
  const lant = add(new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), glowMat));
  lant.position.set(1.78, deckH + 2.55, 1.78);
}

function populateMgTower(g, deckH, add, mats, isGhost = false) {
  populateHuntingTower(g, deckH, add, mats, isGhost);

  const steelMat = new THREE.MeshStandardMaterial({ color: 0x1e242c, roughness: 0.36, metalness: 0.86 });
  const barrelMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.3, metalness: 0.9 });
  const oliveMat = new THREE.MeshStandardMaterial({ color: 0x3f4f36, roughness: 0.85 });
  const sandbagMat = new THREE.MeshStandardMaterial({ color: 0x9c8b6e, roughness: 0.96 });
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.28, metalness: 0.9 });

  // Fortified sandbag parapet on the 3 firing sides + olive ammo crates on deck
  const bagGeo = new THREE.CapsuleGeometry(0.22, 0.52, 5, 8);
  bagGeo.rotateZ(Math.PI / 2);
  for (let i = -1; i <= 1; i++) {
    const b1 = add(new THREE.Mesh(bagGeo, sandbagMat)); b1.position.set(i * 1.15, deckH + 0.36, -1.96);
    const b2 = add(new THREE.Mesh(bagGeo, sandbagMat)); b2.position.set(i * 1.15, deckH + 0.36, 1.96);
    const b3 = add(new THREE.Mesh(bagGeo, sandbagMat)); b3.position.set(-1.96, deckH + 0.36, i * 1.15); b3.rotation.y = Math.PI / 2;
  }
  const crate1 = add(new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.42, 0.44), oliveMat));
  crate1.position.set(-1.35, deckH + 0.35, 1.35);
  const crate2 = add(new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.36, 0.4), oliveMat));
  crate2.position.set(-1.32, deckH + 0.72, 1.32); crate2.rotation.y = 0.25;

  // Heavy steel tripod pedestal mounted at center of the watchtower deck
  const ped = add(new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.16, 1.38, 10), steelMat));
  ped.position.set(0, deckH + 0.82, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.4;
    const leg = add(new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 1.35, 7), steelMat));
    leg.position.set(Math.cos(a) * 0.42, deckH + 0.56, Math.sin(a) * 0.42);
    leg.rotation.z = Math.cos(a) * 0.52;
    leg.rotation.x = -Math.sin(a) * 0.52;
  }

  // 360-degree Swiveling Heavy Belt-Fed Machine Gun Turret!
  const yawPivot = new THREE.Group();
  yawPivot.position.set(0, deckH + 1.54, 0);
  g.add(yawPivot);

  const pitchPivot = new THREE.Group();
  yawPivot.add(pitchPivot);

  const cradle = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 0.78), steelMat);
  cradle.position.set(0, 0, -0.05);
  const topCover = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.08, 0.62), barrelMat);
  topCover.position.set(0, 0.14, -0.04);

  // Perforated heavy cooling jacket + extended precision barrel + muzzle brake
  const jacket = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.078, 0.92, 12), barrelMat);
  jacket.rotation.x = Math.PI / 2;
  jacket.position.set(0, 0.03, -0.78);
  const innerBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.035, 1.28, 10), steelMat);
  innerBarrel.rotation.x = Math.PI / 2;
  innerBarrel.position.set(0, 0.03, -0.98);
  const muzzleBrake = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.045, 0.16, 10), brassMat);
  muzzleBrake.rotation.x = Math.PI / 2;
  muzzleBrake.position.set(0, 0.03, -1.62);

  // Side-mounted olive ammo drum + visible golden brass bullet belt feeding into receiver!
  const ammoBox = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.32, 0.34), oliveMat);
  ammoBox.position.set(-0.26, -0.06, -0.1);
  for (let b = 0; b < 5; b++) {
    const link = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.12, 6), brassMat);
    link.rotation.x = Math.PI / 2;
    link.position.set(-0.18 + b * 0.025, 0.04 + Math.sin(b * 0.6) * 0.02, -0.12 + (b - 2) * 0.035);
    pitchPivot.add(link);
  }

  // Twin rear spade grips + long-range tactical 8x sniper scope mounted on top rail!
  [-0.1, 0.1].forEach(gx => {
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.24, 7), steelMat);
    grip.position.set(gx, -0.04, 0.42);
    pitchPivot.add(grip);
  });
  const scopeTube = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.032, 0.56, 12), steelMat);
  scopeTube.rotation.x = Math.PI / 2;
  scopeTube.position.set(0, 0.25, -0.14);
  const scopeBell = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.036, 0.14, 12), brassMat);
  scopeBell.rotation.x = Math.PI / 2;
  scopeBell.position.set(0, 0.25, -0.46);
  const scopeLens = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.02, 12), new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
  scopeLens.rotation.x = Math.PI / 2;
  scopeLens.position.set(0, 0.25, -0.53);
  [-0.26, 0.02].forEach(mz => {
    const mount = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.09, 0.045), brassMat);
    mount.position.set(0, 0.2, mz);
    pitchPivot.add(mount);
  });
  pitchPivot.add(scopeTube, scopeBell, scopeLens);

  const flashMat = new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0, depthWrite: false });
  const flashMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), flashMat);
  flashMesh.position.set(0, 0.03, -1.78);

  pitchPivot.add(cradle, topCover, jacket, innerBarrel, muzzleBrake, ammoBox, flashMesh);
  if (!isGhost) {
    pitchPivot.traverse(o => { if (o.isMesh && o !== flashMesh) { o.castShadow = true; o.receiveShadow = true; } });
  }
  g.userData.turret = { yawPivot, pitchPivot, flashMesh, flashMat, deckH };
}

function populateTreehouse(g, deckH, add, mats, isGhost = false) {
  const { logMat, plankMat, roofMat, glowMat, foliageMat } = mats;
  // 1. Massive ancient redwood trunk rising from -2.8m underground through deck & into canopy
  const trunkH = deckH + 10.6;
  const trunk = add(new THREE.Mesh(new THREE.CylinderGeometry(0.82, 1.38, trunkH, 14), logMat));
  trunk.position.y = (trunkH / 2) - 2.8;
  // Organic flared tree roots around base
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.25;
    const root = add(new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.42, 2.6, 8), logMat));
    root.position.set(Math.cos(a) * 1.15, 0.2, Math.sin(a) * 1.15);
    root.rotation.z = -Math.cos(a) * 0.55;
    root.rotation.x = Math.sin(a) * 0.55;
  }

  // 2. Wide octagonal timber treehouse platform encircling the giant trunk
  const deck = add(new THREE.Mesh(new THREE.CylinderGeometry(3.85, 3.72, 0.3, 8), plankMat));
  deck.position.y = deckH;
  deck.rotation.y = Math.PI / 8;

  // Heavy angled timber knee-braces anchoring deck to trunk
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const brace = add(new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 3.2, 8), logMat));
    brace.position.set(Math.cos(a) * 2.0, deckH - 1.1, Math.sin(a) * 2.0);
    brace.rotation.z = Math.cos(a) * 0.72;
    brace.rotation.x = -Math.sin(a) * 0.72;
  }

  // 3. Perimeter canopy posts, railings, and cozy half-walled lookout shelter on back sides
  const postRadius = 3.42;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const px = Math.cos(a) * postRadius;
    const pz = Math.sin(a) * postRadius;
    const p = add(new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 3.2, 8), logMat));
    p.position.set(px, deckH + 1.6, pz);

    // Connect each post to the next with wooden safety rails (skip +X ramp opening when i === 7!)
    if (i !== 7) {
      const na = ((i + 1) / 8) * Math.PI * 2 + Math.PI / 8;
      const nx = Math.cos(na) * postRadius;
      const nz = Math.sin(na) * postRadius;
      const mx = (px + nx) / 2, mz = (pz + nz) / 2;
      const segLen = Math.hypot(nx - px, nz - pz);
      const segAng = Math.atan2(nx - px, nz - pz);

      [deckH + 0.52, deckH + 1.02].forEach(ry => {
        const rail = add(new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, segLen, 7), logMat));
        rail.position.set(mx, ry, mz);
        rail.rotation.y = segAng;
        rail.rotation.x = Math.PI / 2;
      });
      // Cozy log back-shelter lower paneling on rear 3 facets (i = 2, 3, 4)
      if (i >= 2 && i <= 4) {
        const panel = add(new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.02, segLen * 0.96), plankMat));
        panel.position.set(mx, deckH + 0.55, mz);
        panel.rotation.y = segAng;
        // Upper window lintel beam
        const lintel = add(new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, segLen, 7), logMat));
        lintel.position.set(mx, deckH + 2.75, mz);
        lintel.rotation.y = segAng;
        lintel.rotation.x = Math.PI / 2;
      }
    }
  }
  // Rustic lookout bench inside treehouse
  const bench = add(new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.45, 2.2), plankMat));
  bench.position.set(-2.45, deckH + 0.36, 0);

  // 4. Shingled octagonal canopy roof + towering lush pine boughs overhead!
  const roof = add(new THREE.Mesh(new THREE.ConeGeometry(4.45, 2.15, 8), roofMat));
  roof.position.y = deckH + 4.15;
  roof.rotation.y = Math.PI / 8;

  const boughTiers = [
    { r: 5.4, h: 3.6, y: deckH + 6.1 },
    { r: 4.1, h: 3.4, y: deckH + 8.0 },
    { r: 2.5, h: 2.9, y: deckH + 9.7 }
  ];
  boughTiers.forEach((bt, idx) => {
    const bough = add(new THREE.Mesh(new THREE.ConeGeometry(bt.r, bt.h, 14), foliageMat));
    bough.position.y = bt.y;
    bough.rotation.y = idx * 0.7;
  });

  // 5. Walkable Wooden Ramp on +X side (lx: 3.35 -> 11.35, y: deckH -> -0.6)
  const rampRise = deckH + 0.6;
  const rampRun = 8.0;
  const rampLen = Math.hypot(rampRun, rampRise);
  const rampAng = Math.atan2(rampRise, rampRun);
  const rampCenterX = 3.35 + rampRun / 2;
  const rampCenterY = (deckH - 0.6) / 2;
  const ramp = add(new THREE.Mesh(new THREE.BoxGeometry(rampLen, 0.22, 2.0), plankMat));
  ramp.position.set(rampCenterX, rampCenterY, 0);
  ramp.rotation.z = -rampAng;

  for (let i = 1; i < 13; i++) {
    const t = i / 13;
    const tx = 3.35 + t * rampRun;
    const ty = deckH - t * rampRise + 0.13;
    const cleat = add(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.92, 6), logMat));
    cleat.rotation.x = Math.PI / 2;
    cleat.position.set(tx, ty, 0);
  }
  [-0.96, 0.96].forEach(rz => {
    const hRail = add(new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, rampLen, 7), logMat));
    hRail.position.set(rampCenterX, rampCenterY + 0.88, rz);
    hRail.rotation.z = Math.PI / 2 - rampAng;
    for (let p = 0; p < 3; p++) {
      const t = 0.2 + p * 0.34;
      const px = 3.35 + t * rampRun;
      const py = deckH - t * rampRise;
      const st = add(new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 1.05, 6), logMat));
      st.position.set(px, py + 0.45, rz);
    }
  });
  [6.0, 8.8].forEach(sx => {
    const t = (sx - 3.35) / rampRun;
    const sy = deckH - t * rampRise;
    [-0.84, 0.84].forEach(sz => {
      const legH = Math.max(1.2, sy + 1.8);
      const leg = add(new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, legH, 7), logMat));
      leg.position.set(sx, sy - legH / 2, sz);
    });
  });

  // Warm hanging entrance lantern
  const lant = add(new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), glowMat));
  lant.position.set(3.15, deckH + 2.45, 1.15);
}

function buildStructureMesh(type, isGhost = false, buildId = null) {
  const g = new THREE.Group();
  const logMat = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x7c5636, roughness: 0.92 });
  const plankMat = new THREE.MeshStandardMaterial({ color: 0x94673f, roughness: 0.86 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x334b3c, roughness: 0.85 });
  const stoneMat = new THREE.MeshStandardMaterial({ map: rockTex, color: 0x7b8187, roughness: 0.94 });
  const foliageMat = new THREE.MeshStandardMaterial({ map: foliageTex, color: 0x2e5932, roughness: 0.9 });
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xffd166 });
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xff8c00 });

  const add = (mesh) => {
    if (buildId) mesh.userData.buildId = buildId;
    if (!isGhost) { mesh.castShadow = true; mesh.receiveShadow = true; }
    g.add(mesh);
    return mesh;
  };

  if (type === 'floor') {
    const deck = add(new THREE.Mesh(new THREE.BoxGeometry(4.0, 0.28, 4.0), plankMat));
    deck.position.y = 0.14;
    // Corner support stilts so hillsides look grounded
    [[-1.8, -1.8], [1.8, -1.8], [-1.8, 1.8], [1.8, 1.8]].forEach(([sx, sz]) => {
      const stilt = add(new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 2.4, 6), logMat));
      stilt.position.set(sx, -1.1, sz);
    });
  } else if (type === 'wall') {
    const w = add(new THREE.Mesh(new THREE.BoxGeometry(4.0, 3.2, 0.34), logMat));
    w.position.y = 1.6;
    // Decorative horizontal log ribs
    for (let ly = 0.4; ly <= 2.8; ly += 0.8) {
      const rib = add(new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 4.12, 6), logMat));
      rib.rotation.z = Math.PI / 2; rib.position.y = ly;
    }
  } else if (type === 'window_wall') {
    const bot = add(new THREE.Mesh(new THREE.BoxGeometry(4.0, 1.15, 0.34), logMat)); bot.position.y = 0.575;
    const top = add(new THREE.Mesh(new THREE.BoxGeometry(4.0, 0.85, 0.34), logMat)); top.position.y = 2.775;
    const left = add(new THREE.Mesh(new THREE.BoxGeometry(1.15, 1.2, 0.34), logMat)); left.position.set(-1.425, 1.75, 0);
    const right = add(new THREE.Mesh(new THREE.BoxGeometry(1.15, 1.2, 0.34), logMat)); right.position.set(1.425, 1.75, 0);
    const glass = add(new THREE.Mesh(new THREE.BoxGeometry(1.68, 1.18, 0.1), glowMat)); glass.position.set(0, 1.75, 0);
    const mullionV = add(new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.2, 0.18), plankMat)); mullionV.position.set(0, 1.75, 0);
    const mullionH = add(new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.08, 0.18), plankMat)); mullionH.position.set(0, 1.75, 0);
  } else if (type === 'door_wall') {
    const left = add(new THREE.Mesh(new THREE.BoxGeometry(1.25, 3.2, 0.34), logMat)); left.position.set(-1.375, 1.6, 0);
    const right = add(new THREE.Mesh(new THREE.BoxGeometry(1.25, 3.2, 0.34), logMat)); right.position.set(1.375, 1.6, 0);
    const lintel = add(new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.85, 0.34), logMat)); lintel.position.set(0, 2.775, 0);
  } else if (type === 'roof') {
    const roof = add(new THREE.Mesh(new THREE.ConeGeometry(3.25, 1.9, 4), roofMat));
    roof.position.y = 0.95; roof.rotation.y = Math.PI / 4;
  } else if (type === 'stairs') {
    for (let i = 0; i < 8; i++) {
      const step = add(new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.38, 0.56), plankMat));
      step.position.set(0, 0.19 + i * 0.4, 1.72 - i * 0.5);
    }
    [-1.85, 1.85].forEach(sx => {
      const rail = add(new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.25, 5.2), logMat));
      rail.position.set(sx, 1.65, 0); rail.rotation.x = Math.atan2(3.2, 4.0);
    });
  } else if (type === 'campfire') {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const st = add(new THREE.Mesh(new THREE.DodecahedronGeometry(0.22, 0), stoneMat));
      st.position.set(Math.cos(a) * 0.85, 0.12, Math.sin(a) * 0.85);
    }
    for (let i = 0; i < 3; i++) {
      const l = add(new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 1.05, 6), logMat));
      l.position.y = 0.15; l.rotation.z = Math.PI / 2 - 0.15; l.rotation.y = (i * Math.PI) / 3;
    }
    const fl = add(new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.78, 5), flameMat)); fl.position.y = 0.42;
    const fl2 = add(new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.55, 5), glowMat)); fl2.position.set(0.07, 0.38, 0.04);
  } else if (type === 'lantern') {
    const post = add(new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 3.0, 6), logMat)); post.position.y = 1.5;
    const arm = add(new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.1, 0.1), logMat)); arm.position.set(0.32, 2.85, 0);
    const bulb = add(new THREE.Mesh(new THREE.OctahedronGeometry(0.26, 0), glowMat)); bulb.position.set(0.62, 2.6, 0);
  } else if (type === 'cabin_hut') {
    // Walk-in Cozy Little Cabin (5.4 x 5.4, open front door at +Z!)
    const floor = add(new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.34, 6.2), plankMat)); floor.position.set(0, 0.17, 0.3);
    // Support base skirt for slopes
    const base = add(new THREE.Mesh(new THREE.BoxGeometry(5.4, 1.4, 6.0), stoneMat)); base.position.set(0, -0.7, 0.3);
    // Back wall
    const back = add(new THREE.Mesh(new THREE.BoxGeometry(5.4, 3.1, 0.32), logMat)); back.position.set(0, 1.85, -2.55);
    // Left & right walls with glowing windows
    [-2.55, 2.55].forEach(wx => {
      const side = add(new THREE.Mesh(new THREE.BoxGeometry(0.32, 3.1, 5.2), logMat)); side.position.set(wx, 1.85, 0);
      const win = add(new THREE.Mesh(new THREE.BoxGeometry(0.38, 1.0, 1.3), glowMat)); win.position.set(wx, 1.95, 0);
    });
    // Front wall with open walk-in doorway!
    const fL = add(new THREE.Mesh(new THREE.BoxGeometry(1.8, 3.1, 0.32), logMat)); fL.position.set(-1.8, 1.85, 2.55);
    const fR = add(new THREE.Mesh(new THREE.BoxGeometry(1.8, 3.1, 0.32), logMat)); fR.position.set(1.8, 1.85, 2.55);
    const fTop = add(new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.75, 0.32), logMat)); fTop.position.set(0, 3.02, 2.55);
    // Roof & chimney
    const roof = add(new THREE.Mesh(new THREE.ConeGeometry(4.65, 2.5, 4), roofMat)); roof.position.set(0, 4.6, 0); roof.rotation.y = Math.PI / 4;
    const chim = add(new THREE.Mesh(new THREE.BoxGeometry(0.75, 2.4, 0.75), stoneMat)); chim.position.set(-1.5, 4.4, -1.4);
  } else if (type === 'hunting_lodge') {
    // Walk-in Grand Timber Hunting Lodge (8.8 x 7.0 + covered front porch!)
    const floor = add(new THREE.Mesh(new THREE.BoxGeometry(8.8, 0.38, 8.6), plankMat)); floor.position.set(0, 0.19, 0.7);
    const base = add(new THREE.Mesh(new THREE.BoxGeometry(8.6, 1.6, 8.4), stoneMat)); base.position.set(0, -0.8, 0.7);
    const back = add(new THREE.Mesh(new THREE.BoxGeometry(8.6, 3.6, 0.36), logMat)); back.position.set(0, 2.15, -3.3);
    [-4.2, 4.2].forEach(wx => {
      const side = add(new THREE.Mesh(new THREE.BoxGeometry(0.36, 3.6, 6.8), logMat)); side.position.set(wx, 2.15, 0);
      [-1.3, 1.3].forEach(wz => {
        const win = add(new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.2, 1.4), glowMat)); win.position.set(wx, 2.2, wz);
      });
    });
    // Front wall with grand double doorway
    const fL = add(new THREE.Mesh(new THREE.BoxGeometry(2.9, 3.6, 0.36), logMat)); fL.position.set(-2.85, 2.15, 3.3);
    const fR = add(new THREE.Mesh(new THREE.BoxGeometry(2.9, 3.6, 0.36), logMat)); fR.position.set(2.85, 2.15, 3.3);
    const fTop = add(new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.9, 0.36), logMat)); fTop.position.set(0, 3.5, 3.3);
    // Front porch pillars + lanterns
    [-3.9, 3.9].forEach(px => {
      const post = add(new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 3.6, 6), logMat)); post.position.set(px, 2.15, 4.75);
      const lant = add(new THREE.Mesh(new THREE.OctahedronGeometry(0.2, 0), glowMat)); lant.position.set(px, 3.1, 4.75);
    });
    // Grand pitched roof + fireplace chimney + indoor rustic table
    const roof = add(new THREE.Mesh(new THREE.ConeGeometry(7.2, 3.4, 4), roofMat)); roof.position.set(0, 5.55, 0.6); roof.rotation.y = Math.PI / 4;
    const chim = add(new THREE.Mesh(new THREE.BoxGeometry(1.2, 3.6, 1.2), stoneMat)); chim.position.set(-2.6, 5.3, -2.0);
    const table = add(new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.85, 1.2), plankMat)); table.position.set(0, 0.8, -0.8);
  } else if (type === 'treehouse') {
    populateTreehouse(g, 4.8, add, { logMat, plankMat, roofMat, glowMat, foliageMat }, isGhost);
  } else if (type === 'hunting_tower') {
    populateHuntingTower(g, 5.1, add, { logMat, plankMat, roofMat, glowMat }, isGhost);
  } else if (type === 'mg_tower') {
    populateMgTower(g, 5.1, add, { logMat, plankMat, roofMat, glowMat }, isGhost);
  }

  if (isGhost) {
    const ghostMat = new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.45, wireframe: false });
    g.traverse(obj => {
      if (obj.isMesh) {
        obj.material = ghostMat;
        obj.castShadow = false;
        obj.receiveShadow = false;
      }
    });
    g.userData.ghostMat = ghostMat;
  }

  return g;
}

// ============================================================================
// Realistic Smooth 3D Character & 8 Wildlife Models (Zero Blocky Boxes!)
// ============================================================================
function buildHunterAvatar(name, colorHex, showTag = true, outfit = 'default') {
  const root = new THREE.Group();
  const vestMat = new THREE.MeshStandardMaterial({ color: colorHex || '#f59e0b', roughness: 0.76 });
  const shirtMat = new THREE.MeshStandardMaterial({ color: 0x2f3f33, roughness: 0.85 });
  const pantsMat = new THREE.MeshStandardMaterial({ color: 0x3b332b, roughness: 0.88 });
  const bootMat = new THREE.MeshStandardMaterial({ color: 0x1f1916, roughness: 0.65 });
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xe6b89c, roughness: 0.66 });
  const hatMat = new THREE.MeshStandardMaterial({ color: 0x5c4028, roughness: 0.82 });
  const leatherMat = new THREE.MeshStandardMaterial({ color: 0x382214, roughness: 0.7 });
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.3, metalness: 0.85 });
  const hairMat = new THREE.MeshStandardMaterial({ color: 0x2d2016, roughness: 0.9 });
  const eyeWhiteMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
  const eyePupilMat = new THREE.MeshBasicMaterial({ color: 0x111827 });

  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const makeLeg = (sx) => {
    const leg = new THREE.Group(); leg.position.set(sx, 0.86, 0);
    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.112, 0.28, 6, 12), pantsMat);
    thigh.position.y = -0.18; thigh.castShadow = true; leg.add(thigh);
    const knee = new THREE.Mesh(new THREE.SphereGeometry(0.102, 8, 8), leatherMat);
    knee.position.set(0, -0.36, 0.03); leg.add(knee);
    const shin = new THREE.Mesh(new THREE.CapsuleGeometry(0.095, 0.28, 6, 10), pantsMat);
    shin.position.y = -0.52; leg.add(shin);
    const bootCuff = new THREE.Mesh(new THREE.CylinderGeometry(0.102, 0.105, 0.16, 10), bootMat);
    bootCuff.position.y = -0.68; leg.add(bootCuff);
    const boot = new THREE.Mesh(new THREE.CapsuleGeometry(0.095, 0.14, 6, 10), bootMat);
    boot.rotation.x = Math.PI / 2; boot.position.set(0, -0.77, 0.05); leg.add(boot);
    bodyGroup.add(leg);
    return leg;
  };
  const leftLeg = makeLeg(-0.15);
  const rightLeg = makeLeg(0.15);

  // Layered torso + utility belt + brass buckle + chest pockets + ranger badge + hiking pack with bedroll & canteen!
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.245, 0.36, 8, 14), vestMat);
  torso.scale.set(1.14, 1.0, 0.76); torso.position.y = 1.18; torso.castShadow = true; bodyGroup.add(torso);
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.036, 6, 14), shirtMat);
  collar.rotation.x = Math.PI / 2; collar.position.set(0, 1.48, 0.01); bodyGroup.add(collar);
  const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.245, 0.08, 14), leatherMat);
  belt.scale.set(1.12, 1.0, 0.78); belt.position.set(0, 0.92, 0); bodyGroup.add(belt);
  const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.075, 0.04), brassMat);
  buckle.position.set(0, 0.92, 0.195); bodyGroup.add(buckle);
  [-0.12, 0.12].forEach(px => {
    const pocket = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.11, 0.04), leatherMat);
    pocket.position.set(px, 1.18, 0.175); bodyGroup.add(pocket);
  });
  const badge = new THREE.Mesh(new THREE.OctahedronGeometry(0.04, 0), brassMat);
  badge.position.set(-0.14, 1.35, 0.185); bodyGroup.add(badge);

  const pack = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.26, 6, 12), hatMat);
  pack.scale.set(1.18, 1.0, 0.64); pack.position.set(0, 1.2, -0.23); pack.castShadow = true; bodyGroup.add(pack);
  const bedroll = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.38, 10), shirtMat);
  bedroll.rotation.z = Math.PI / 2; bedroll.position.set(0, 1.46, -0.24); bodyGroup.add(bedroll);
  const canteen = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.14, 8), brassMat);
  canteen.position.set(0.22, 0.98, -0.14); bodyGroup.add(canteen);

  // Detailed face (eyes, pupils, eyebrows, nose, jawline beard) + sculpted frontier hat with leather band!
  const headGroup = new THREE.Group(); headGroup.position.set(0, 1.56, 0);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.092, 0.14, 10), skinMat);
  neck.position.y = 0.02; headGroup.add(neck);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.165, 14, 12), skinMat);
  head.scale.set(0.92, 1.08, 0.98); head.position.y = 0.17; head.castShadow = true; headGroup.add(head);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.06, 6), skinMat);
  nose.rotation.x = Math.PI / 2; nose.position.set(0, 0.16, 0.165); headGroup.add(nose);
  const beard = new THREE.Mesh(new THREE.SphereGeometry(0.135, 10, 8, 0, Math.PI * 2, Math.PI * 0.45, Math.PI * 0.55), hairMat);
  beard.scale.set(0.94, 0.95, 0.96); beard.position.set(0, 0.13, 0.035); headGroup.add(beard);
  [-0.055, 0.055].forEach(ex => {
    const eyeW = new THREE.Mesh(new THREE.SphereGeometry(0.024, 8, 6), eyeWhiteMat);
    eyeW.position.set(ex, 0.2, 0.142); headGroup.add(eyeW);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.014, 6, 6), eyePupilMat);
    pupil.position.set(ex, 0.2, 0.16); headGroup.add(pupil);
    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.015, 0.02), hairMat);
    brow.position.set(ex, 0.235, 0.15); headGroup.add(brow);
  });
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.35, 0.025, 18), hatMat);
  brim.position.y = 0.295; headGroup.add(brim);
  const hatBand = new THREE.Mesh(new THREE.CylinderGeometry(0.172, 0.175, 0.04, 16), leatherMat);
  hatBand.position.y = 0.32; headGroup.add(hatBand);
  const crown = new THREE.Mesh(new THREE.SphereGeometry(0.17, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), hatMat);
  crown.position.y = 0.3; headGroup.add(crown);
  bodyGroup.add(headGroup);

  const leftArm = new THREE.Group(); leftArm.position.set(-0.34, 1.44, 0);
  const lShoulder = new THREE.Mesh(new THREE.SphereGeometry(0.095, 8, 8), vestMat); leftArm.add(lShoulder);
  const lSleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.42, 6, 10), shirtMat);
  lSleeve.position.y = -0.24; lSleeve.castShadow = true; leftArm.add(lSleeve);
  const lGlove = new THREE.Mesh(new THREE.SphereGeometry(0.068, 8, 8), leatherMat);
  lGlove.position.y = -0.5; leftArm.add(lGlove);
  bodyGroup.add(leftArm);

  const rightArm = new THREE.Group(); rightArm.position.set(0.34, 1.44, 0);
  const rShoulder = new THREE.Mesh(new THREE.SphereGeometry(0.095, 8, 8), vestMat); rightArm.add(rShoulder);
  const rSleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.42, 6, 10), shirtMat);
  rSleeve.position.y = -0.24; rSleeve.castShadow = true; rightArm.add(rSleeve);
  const rGlove = new THREE.Mesh(new THREE.SphereGeometry(0.068, 8, 8), leatherMat);
  rGlove.position.y = -0.5; rightArm.add(rGlove);
  const heldRifle = buildHuntingRifleMesh(); heldRifle.rotation.y = Math.PI; heldRifle.position.set(-0.08, -0.35, 0.24); heldRifle.scale.setScalar(1.05);
  rightArm.add(heldRifle);
  bodyGroup.add(rightArm);

  let nameTag = null;
  if (showTag) { nameTag = createNameTagSprite(name, colorHex); nameTag.position.set(0, 2.38, 0); root.add(nameTag); }

  root.userData = {
    bodyGroup, headGroup, leftLeg, rightLeg, leftArm, rightArm, heldRifle, nameTag,
    vestMat, shirtMat, hatMat, pantsMat, baseColor: colorHex || '#f59e0b',
    animPhase: Math.random() * Math.PI * 2
  };
  applyHunterOutfit(root, outfit);
  return root;
}

function applyHunterOutfit(avatarMesh, outfitId) {
  if (!avatarMesh || !avatarMesh.userData || !avatarMesh.userData.vestMat) return;
  const u = avatarMesh.userData;
  if (outfitId === 'outfit_ranger') {
    u.vestMat.color.setHex(0x1f5c3a); u.vestMat.metalness = 0.08;
    u.shirtMat.color.setHex(0xc2a878); u.hatMat.color.setHex(0x7c5a32); u.pantsMat.color.setHex(0x2f4135);
  } else if (outfitId === 'outfit_ghillie') {
    u.vestMat.color.setHex(0x284b26); u.vestMat.metalness = 0.02;
    u.shirtMat.color.setHex(0x3a5a32); u.hatMat.color.setHex(0x233d22); u.pantsMat.color.setHex(0x263822);
  } else if (outfitId === 'outfit_gold') {
    u.vestMat.color.setHex(0xeab308); u.vestMat.metalness = 0.55;
    u.shirtMat.color.setHex(0x1e293b); u.hatMat.color.setHex(0x18181b); u.pantsMat.color.setHex(0x1f242c);
  } else {
    u.vestMat.color.set(u.baseColor || '#f59e0b'); u.vestMat.metalness = 0.05;
    u.shirtMat.color.setHex(0x2f3f33); u.hatMat.color.setHex(0x5c4028); u.pantsMat.color.setHex(0x3b332b);
  }
}

function tagHunterHitboxes(avatarRoot, ids) {
  const headGroup = avatarRoot.userData && avatarRoot.userData.headGroup;
  avatarRoot.traverse(obj => {
    if (!obj.isMesh) return;
    if (ids.playerId) obj.userData.playerId = ids.playerId;
    if (ids.outlawId) obj.userData.outlawId = ids.outlawId;
    let isHead = false;
    let p = obj;
    while (p) { if (p === headGroup) { isHead = true; break; } p = p.parent; }
    obj.userData.part = isHead ? 'head' : 'body';
  });
}

function buildDeerMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);

  const isGolden = !!animalData.isGolden;
  const isMoose = animalData.species === 'moose';
  const coats = isMoose ? [0x3b2a1e, 0x2e2118, 0x453224] : [0x8b5a34, 0x7c4f2d, 0x9b683e];
  const coatMat = isGolden
    ? new THREE.MeshStandardMaterial({ map: furTex, color: 0xf5d061, roughness: 0.45, metalness: 0.28, emissive: 0x6b4700, emissiveIntensity: 0.32 })
    : new THREE.MeshStandardMaterial({ map: furTex, color: coats[(animalData.variant || 0) % coats.length], roughness: 0.86 });
  const bellyMat = new THREE.MeshStandardMaterial({ map: furTex, color: isGolden ? 0xfff8dc : (isMoose ? 0x4f3b2b : 0xe6d6bc), roughness: 0.9 });
  const hoofMat = new THREE.MeshStandardMaterial({ color: 0x1a1816, roughness: 0.55 });
  const antlerMat = isGolden
    ? new THREE.MeshStandardMaterial({ color: 0xffe566, roughness: 0.25, metalness: 0.75, emissive: 0xb45309, emissiveIntensity: 0.5 })
    : new THREE.MeshStandardMaterial({ color: 0xd9cbb0, roughness: 0.65 });

  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

  // Smooth organic barrel torso + chest + haunches
  const rT = isMoose ? 0.44 : 0.3;
  const torso = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(rT, isMoose ? 0.96 : 0.78, 8, 16), coatMat), 'body');
  torso.rotation.x = Math.PI / 2; torso.scale.set(0.92, 1.0, 1.02);
  torso.position.set(0, isMoose ? 1.56 : 1.15, 0); bodyRoot.add(torso);
  if (isMoose) {
    const hump = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.42, 12, 10), coatMat), 'body');
    hump.scale.set(0.88, 0.85, 1.15); hump.position.set(0, 1.9, 0.44); bodyRoot.add(hump);
  }
  const belly = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(rT * 0.72, isMoose ? 0.72 : 0.62, 6, 12), bellyMat), 'body');
  belly.rotation.x = Math.PI / 2; belly.position.set(0, isMoose ? 1.24 : 0.94, 0); bodyRoot.add(belly);

  // Tapered organic white tail
  const tailPivot = new THREE.Group(); tailPivot.position.set(0, isMoose ? 1.62 : 1.24, isMoose ? -0.84 : -0.64);
  const tail = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.065, 0.18, 6, 8), bellyMat), 'body');
  tail.position.set(0, -0.1, -0.05); tailPivot.add(tail); bodyRoot.add(tailPivot);

  // Curved tapered neck & sculpted oval head/muzzle
  const neckGroup = new THREE.Group(); neckGroup.position.set(0, isMoose ? 1.72 : 1.32, isMoose ? 0.68 : 0.52);
  const neck = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(isMoose ? 0.16 : 0.11, isMoose ? 0.24 : 0.16, 0.62, 12), coatMat), 'body');
  neck.position.set(0, 0.24, 0.14); neck.rotation.x = 0.42; neckGroup.add(neck);

  const head = tagPart(new THREE.Mesh(new THREE.SphereGeometry(isMoose ? 0.22 : 0.155, 12, 10), coatMat), 'head');
  head.scale.set(0.88, 0.92, 1.28); head.position.set(0, 0.54, 0.3); neckGroup.add(head);
  const snout = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(isMoose ? 0.12 : 0.075, isMoose ? 0.22 : 0.16, 6, 10), coatMat), 'head');
  snout.rotation.x = Math.PI / 2 + 0.18; snout.position.set(0, 0.47, isMoose ? 0.58 : 0.48); neckGroup.add(snout);
  const nose = tagPart(new THREE.Mesh(new THREE.SphereGeometry(isMoose ? 0.08 : 0.052, 8, 8), hoofMat), 'head');
  nose.position.set(0, 0.45, isMoose ? 0.74 : 0.6); neckGroup.add(nose);
  const eyeGloss = new THREE.MeshStandardMaterial({ color: 0x0b0b0c, roughness: 0.12, metalness: 0.25 });
  const innerEarMat = new THREE.MeshStandardMaterial({ color: isMoose ? 0x614938 : 0xd6b89c, roughness: 0.9 });
  if (isMoose) {
    // Authentic moose throat bell / dewlap!
    const bell = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.22, 5, 8), coatMat), 'body');
    bell.position.set(0, 0.16, 0.28); neckGroup.add(bell);
  }
  [-1, 1].forEach(side => {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(isMoose ? 0.036 : 0.026, 8, 6), eyeGloss);
    eye.position.set(side * (isMoose ? 0.15 : 0.105), 0.58, isMoose ? 0.4 : 0.36); neckGroup.add(eye);
    const ear = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.044, 0.15, 5, 8), coatMat), 'head');
    ear.scale.set(0.6, 1.0, 1.0);
    ear.position.set(side * (isMoose ? 0.22 : 0.14), 0.7, 0.22); ear.rotation.z = -side * 0.52; neckGroup.add(ear);
    const inEar = new THREE.Mesh(new THREE.CapsuleGeometry(0.025, 0.1, 4, 6), innerEarMat);
    inEar.position.set(side * (isMoose ? 0.22 : 0.14), 0.7, 0.245); inEar.rotation.z = -side * 0.52; neckGroup.add(inEar);
  });

  if (isMoose) {
    [-1, 1].forEach(side => {
      const paddle = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.38, 12, 8), antlerMat), 'head');
      paddle.scale.set(1.25, 0.22, 0.85);
      paddle.position.set(side * 0.58, 0.9, 0.25); paddle.rotation.z = side * 0.35; paddle.rotation.y = -side * 0.22;
      neckGroup.add(paddle);
      for (let t = -1; t <= 1; t++) {
        const pt = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.036, 0.28, 8), antlerMat), 'head');
        pt.position.set(side * (0.72 + Math.abs(t) * 0.1), 1.06, 0.25 + t * 0.18);
        neckGroup.add(pt);
      }
    });
  } else if (animalData.isBuck || isGolden) {
    const as = isGolden ? 1.38 : 1.0;
    [-1, 1].forEach(side => {
      const mainBeam = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.018 * as, 0.03 * as, 0.58 * as, 8), antlerMat), 'head');
      mainBeam.position.set(side * 0.15, 0.86, 0.24); mainBeam.rotation.z = -side * 0.48; mainBeam.rotation.x = -0.2; neckGroup.add(mainBeam);
      const tine1 = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.018 * as, 0.3 * as, 7), antlerMat), 'head');
      tine1.position.set(side * 0.27, 0.99, 0.31); tine1.rotation.z = -side * 0.12; tine1.rotation.x = 0.45; neckGroup.add(tine1);
      const tine2 = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.016 * as, 0.28 * as, 7), antlerMat), 'head');
      tine2.position.set(side * 0.35, 1.12, 0.18); tine2.rotation.z = -side * 0.25; neckGroup.add(tine2);
    });
  }
  bodyRoot.add(neckGroup);

  if (isGolden) {
    const aura = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), new THREE.MeshBasicMaterial({ color: 0xfde047, transparent: true, opacity: 0.42 }));
    aura.position.set(0, 1.5, 0.15); bodyRoot.add(aura);
  }

  const legs = [];
  const legLen = isMoose ? 1.24 : 0.86;
  const legY = isMoose ? 1.28 : 0.92;
  const lxOff = isMoose ? 0.26 : 0.18;
  const lzOff = isMoose ? 0.58 : 0.44;
  [[-lxOff, legY, lzOff], [lxOff, legY, lzOff], [-lxOff, legY, -lzOff], [lxOff, legY, -lzOff]].forEach(([lx, ly, lz]) => {
    const legPivot = new THREE.Group(); legPivot.position.set(lx, ly, lz);
    const legMesh = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(isMoose ? 0.085 : 0.06, isMoose ? 0.055 : 0.04, legLen, 10), coatMat), 'body');
    legMesh.position.y = -legLen / 2; legPivot.add(legMesh);
    const hoof = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.065, 0.11, 10), hoofMat), 'body');
    hoof.position.y = -legLen; legPivot.add(hoof);
    bodyRoot.add(legPivot); legs.push(legPivot);
  });

  root.scale.setScalar(animalData.scale || 1);
  root.userData = { animalId: animalData.id, species: animalData.species, isGolden, bodyRoot, neckGroup, tailPivot, legs, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildBearMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const furs = [0x4a3121, 0x3b2618, 0x262220];
  const furMat = new THREE.MeshStandardMaterial({ map: furTex, color: furs[(animalData.variant || 0) % furs.length], roughness: 0.92 });
  const snoutMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0x70533e, roughness: 0.85 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x141210, roughness: 0.5 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

  const torso = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.54, 0.94, 8, 16), furMat), 'body');
  torso.rotation.x = Math.PI / 2; torso.scale.set(0.98, 1.0, 0.92); torso.position.set(0, 1.15, 0); bodyRoot.add(torso);
  const hump = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.48, 12, 10), furMat), 'body');
  hump.scale.set(0.95, 0.72, 1.08); hump.position.set(0, 1.56, 0.42); bodyRoot.add(hump);
  const tail = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), furMat), 'body');
  tail.position.set(0, 1.18, -0.96); bodyRoot.add(tail);

  const headGroup = new THREE.Group(); headGroup.position.set(0, 1.36, 0.96);
  const skull = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.34, 14, 12), furMat), 'head');
  skull.scale.set(1.0, 0.94, 1.08); headGroup.add(skull);
  const snout = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.18, 6, 10), snoutMat), 'head');
  snout.rotation.x = Math.PI / 2; snout.position.set(0, -0.07, 0.34); headGroup.add(snout);
  const nose = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 8), darkMat), 'head');
  nose.position.set(0, -0.03, 0.5); headGroup.add(nose);
  const bearEyeMat = new THREE.MeshStandardMaterial({ color: 0x0a0a0c, roughness: 0.1, metalness: 0.2 });
  const clawMat = new THREE.MeshStandardMaterial({ color: 0xe5d8bc, roughness: 0.45 });
  [-1, 1].forEach(side => {
    const ear = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), furMat), 'head');
    ear.position.set(side * 0.25, 0.27, -0.06); headGroup.add(ear);
    const inEar = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 6), snoutMat);
    inEar.position.set(side * 0.25, 0.27, -0.01); headGroup.add(inEar);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.036, 8, 6), bearEyeMat);
    eye.position.set(side * 0.16, 0.09, 0.27); headGroup.add(eye);
  });
  bodyRoot.add(headGroup);

  const legs = [];
  [[-0.36, 0.84, 0.58], [0.36, 0.84, 0.58], [-0.36, 0.84, -0.58], [0.36, 0.84, -0.58]].forEach(([lx, ly, lz]) => {
    const pivot = new THREE.Group(); pivot.position.set(lx, ly, lz);
    const leg = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.15, 0.58, 6, 10), furMat), 'body');
    leg.position.y = -0.4; pivot.add(leg);
    const paw = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), darkMat), 'body');
    paw.scale.set(1.0, 0.55, 1.25); paw.position.set(0, -0.78, 0.04); pivot.add(paw);
    // Curved ivory grizzly claws!
    [-0.06, 0, 0.06].forEach(cx => {
      const claw = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.11, 5), clawMat);
      claw.rotation.x = Math.PI / 2 + 0.35; claw.position.set(cx, -0.8, 0.2); pivot.add(claw);
    });
    bodyRoot.add(pivot); legs.push(pivot);
  });

  root.scale.setScalar(animalData.scale || 1.08);
  root.userData = { animalId: animalData.id, species: 'bear', bodyRoot, headGroup, legs, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildCanineMesh(animalData) {
  const isFox = animalData.species === 'fox';
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);

  const wolfFurs = [0x646b73, 0x4b5159, 0x878e96];
  const coatColor = isFox ? 0xd9611e : wolfFurs[(animalData.variant || 0) % wolfFurs.length];
  const furMat = new THREE.MeshStandardMaterial({ map: furTex, color: coatColor, roughness: 0.86 });
  const lightMat = new THREE.MeshStandardMaterial({ map: furTex, color: isFox ? 0xf8fafc : 0xcbd5e1, roughness: 0.88 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1c, roughness: 0.6 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: isFox ? 0x111111 : 0xfacc15 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

  const s = isFox ? 0.7 : 1.0;
  const torso = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.24 * s, 0.68 * s, 8, 14), furMat), 'body');
  torso.rotation.x = Math.PI / 2; torso.position.set(0, 0.74 * s, 0); bodyRoot.add(torso);
  const chest = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.21 * s, 10, 8), lightMat), 'body');
  chest.position.set(0, 0.68 * s, 0.36 * s); bodyRoot.add(chest);

  const tailPivot = new THREE.Group(); tailPivot.position.set(0, 0.78 * s, -0.52 * s);
  const tail = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.095 * s, 0.45 * s, 6, 10), furMat), 'body');
  tail.rotation.x = Math.PI / 2 - 0.42; tail.position.set(0, -0.06 * s, -0.26 * s); tailPivot.add(tail);
  const tailTip = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.09 * s, 8, 8), lightMat), 'body');
  tailTip.position.set(0, -0.18 * s, -0.52 * s); tailPivot.add(tailTip);
  bodyRoot.add(tailPivot);

  const headGroup = new THREE.Group(); headGroup.position.set(0, 0.95 * s, 0.52 * s);
  const skull = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.18 * s, 12, 10), furMat), 'head');
  skull.scale.set(0.95, 0.92, 1.15); headGroup.add(skull);
  const snout = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.1 * s, 0.3 * s, 10), isFox ? lightMat : furMat), 'head');
  snout.rotation.x = Math.PI / 2; snout.position.set(0, -0.04 * s, 0.24 * s); headGroup.add(snout);
  const nose = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.04 * s, 8, 8), darkMat), 'head');
  nose.position.set(0, -0.03 * s, 0.39 * s); headGroup.add(nose);
  [-1, 1].forEach(side => {
    const ear = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.065 * s, 0.22 * s, 8), isFox ? darkMat : furMat), 'head');
    ear.position.set(side * 0.11 * s, 0.21 * s, -0.02 * s); headGroup.add(ear);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.024 * s, 6, 6), eyeMat);
    eye.position.set(side * 0.09 * s, 0.04 * s, 0.15 * s); headGroup.add(eye);
  });
  bodyRoot.add(headGroup);

  const legs = [];
  [[-0.14 * s, 0.58 * s, 0.36 * s], [0.14 * s, 0.58 * s, 0.36 * s], [-0.14 * s, 0.58 * s, -0.36 * s], [0.14 * s, 0.58 * s, -0.36 * s]].forEach(([lx, ly, lz]) => {
    const pivot = new THREE.Group(); pivot.position.set(lx, ly, lz);
    const leg = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.052 * s, 0.46 * s, 5, 8), isFox ? darkMat : furMat), 'body');
    leg.position.y = -0.28 * s; pivot.add(leg);
    bodyRoot.add(pivot); legs.push(pivot);
  });

  root.scale.setScalar(animalData.scale || 1);
  root.userData = { animalId: animalData.id, species: animalData.species, bodyRoot, headGroup, tailPivot, legs, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildBoarMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const furMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0x3d2e24, roughness: 0.92 });
  const maneMat = new THREE.MeshStandardMaterial({ color: 0x221a15, roughness: 0.95 });
  const tuskMat = new THREE.MeshStandardMaterial({ color: 0xf1e8d2, roughness: 0.4 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

  const torso = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 0.56, 8, 14), furMat), 'body');
  torso.rotation.x = Math.PI / 2; torso.position.set(0, 0.62, 0); bodyRoot.add(torso);
  const crest = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 0.66, 5, 8), maneMat), 'body');
  crest.rotation.x = Math.PI / 2; crest.position.set(0, 0.94, 0.08); bodyRoot.add(crest);

  const headGroup = new THREE.Group(); headGroup.position.set(0, 0.68, 0.58);
  headGroup.add(tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), furMat), 'head'));
  const snout = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.15, 0.24, 12), maneMat), 'head');
  snout.rotation.x = Math.PI / 2; snout.position.set(0, -0.05, 0.24); headGroup.add(snout);
  const boarEyeMat = new THREE.MeshBasicMaterial({ color: 0x111111 });
  [-1, 1].forEach(side => {
    const tusk = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.22, 8), tuskMat), 'head');
    tusk.position.set(side * 0.14, -0.04, 0.25); tusk.rotation.z = -side * 0.58; tusk.rotation.x = 0.45; headGroup.add(tusk);
    const ear = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.16, 6), furMat), 'head');
    ear.position.set(side * 0.16, 0.2, -0.04); ear.rotation.z = -side * 0.35; headGroup.add(ear);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.025, 6, 6), boarEyeMat);
    eye.position.set(side * 0.14, 0.06, 0.18); headGroup.add(eye);
  });
  const bTail = new THREE.Mesh(new THREE.CapsuleGeometry(0.028, 0.18, 4, 6), maneMat);
  bTail.position.set(0, 0.65, -0.58); bTail.rotation.x = -0.5; bodyRoot.add(bTail);
  bodyRoot.add(headGroup);

  const legs = [];
  [[-0.2, 0.42, 0.34], [0.2, 0.42, 0.34], [-0.2, 0.42, -0.34], [0.2, 0.42, -0.34]].forEach(([lx, ly, lz]) => {
    const pivot = new THREE.Group(); pivot.position.set(lx, ly, lz);
    const leg = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.28, 5, 8), maneMat), 'body');
    leg.position.y = -0.2; pivot.add(leg);
    bodyRoot.add(pivot); legs.push(pivot);
  });

  root.scale.setScalar(animalData.scale || 1);
  root.userData = { animalId: animalData.id, species: 'boar', bodyRoot, headGroup, legs, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildEagleMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x3b2819, roughness: 0.8 });
  const headMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.8 });
  const beakMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.5 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; return mesh; };

  const torso = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.72, 6, 10), bodyMat), 'body'); torso.rotation.x = Math.PI / 2; bodyRoot.add(torso);
  const head = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.19, 10, 8), headMat), 'head'); head.position.set(0, 0.05, 0.52); bodyRoot.add(head);
  const beak = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.24, 8), beakMat), 'head'); beak.rotation.x = Math.PI / 2 + 0.15; beak.position.set(0, 0.02, 0.74); bodyRoot.add(beak);
  const eagleEyeMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
  [-0.1, 0.1].forEach(ex => {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.028, 6, 6), eagleEyeMat);
    eye.position.set(ex, 0.09, 0.62); bodyRoot.add(eye);
    const talon = new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.14, 5), beakMat);
    talon.position.set(ex * 1.1, -0.18, -0.14); talon.rotation.x = -0.6; bodyRoot.add(talon);
  });
  const tail = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.08, 0.48, 8), headMat), 'body'); tail.rotation.x = Math.PI / 2; tail.scale.set(1.25, 1.0, 0.18); tail.position.set(0, 0.02, -0.68); bodyRoot.add(tail);

  const leftWing = new THREE.Group(); leftWing.position.set(-0.18, 0.05, 0.08);
  const lwMesh = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.84, 10, 8), bodyMat), 'body'); lwMesh.scale.set(1.08, 0.06, 0.34); lwMesh.position.x = -0.78; leftWing.add(lwMesh);
  for (let f = 0; f < 3; f++) {
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.38, 5), bodyMat);
    tip.rotation.z = Math.PI / 2 + (f - 1) * 0.18; tip.position.set(-1.62, 0, -0.1 + f * 0.1); leftWing.add(tip);
  }
  bodyRoot.add(leftWing);
  const rightWing = new THREE.Group(); rightWing.position.set(0.18, 0.05, 0.08);
  const rwMesh = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.84, 10, 8), bodyMat), 'body'); rwMesh.scale.set(1.08, 0.06, 0.34); rwMesh.position.x = 0.78; rightWing.add(rwMesh);
  for (let f = 0; f < 3; f++) {
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.38, 5), bodyMat);
    tip.rotation.z = -Math.PI / 2 - (f - 1) * 0.18; tip.position.set(1.62, 0, -0.1 + f * 0.1); rightWing.add(tip);
  }
  bodyRoot.add(rightWing);

  const hitPad = new THREE.Mesh(new THREE.SphereGeometry(1.35, 6, 6), new THREE.MeshBasicMaterial({ visible: false }));
  hitPad.userData.animalId = animalData.id; hitPad.userData.part = 'body'; bodyRoot.add(hitPad);

  root.scale.setScalar((animalData.scale || 1) * 1.15);
  root.userData = { animalId: animalData.id, species: 'eagle', bodyRoot, leftWing, rightWing, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildRabbitMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const furs = [0x8c7258, 0xb89f82, 0x7e807d];
  const furMat = new THREE.MeshStandardMaterial({ map: furTex, color: furs[(animalData.variant || 0) % furs.length], roughness: 0.9 });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.95 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

  const body = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 10), furMat), 'body'); body.scale.set(0.92, 0.84, 1.32); body.position.set(0, 0.26, 0); bodyRoot.add(body);
  const tail = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), tailMat), 'body'); tail.position.set(0, 0.25, -0.34); bodyRoot.add(tail);

  const headGroup = new THREE.Group(); headGroup.position.set(0, 0.4, 0.26);
  headGroup.add(tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 10), furMat), 'head'));
  const pinkMat = new THREE.MeshStandardMaterial({ color: 0xf4a5ae, roughness: 0.7 });
  const rEyeMat = new THREE.MeshBasicMaterial({ color: 0x0a0a0a });
  const rNose = new THREE.Mesh(new THREE.SphereGeometry(0.032, 6, 6), pinkMat);
  rNose.position.set(0, -0.02, 0.175); headGroup.add(rNose);
  const ears = [];
  [-1, 1].forEach(side => {
    const ear = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.038, 0.25, 5, 8), furMat), 'head');
    ear.scale.set(0.75, 1.0, 0.65);
    ear.position.set(side * 0.075, 0.24, -0.02); ear.rotation.z = -side * 0.14; ear.rotation.x = -0.15;
    headGroup.add(ear); ears.push(ear);
    const inEar = new THREE.Mesh(new THREE.CapsuleGeometry(0.02, 0.18, 4, 6), pinkMat);
    inEar.position.set(side * 0.075, 0.24, 0.005); inEar.rotation.z = -side * 0.14; inEar.rotation.x = -0.15;
    headGroup.add(inEar);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.024, 6, 6), rEyeMat);
    eye.position.set(side * 0.11, 0.04, 0.12); headGroup.add(eye);
  });
  bodyRoot.add(headGroup);

  const hitPad = new THREE.Mesh(new THREE.SphereGeometry(0.5, 6, 6), new THREE.MeshBasicMaterial({ visible: false }));
  hitPad.position.set(0, 0.32, 0.04); hitPad.userData.animalId = animalData.id; hitPad.userData.part = 'body'; bodyRoot.add(hitPad);

  root.scale.setScalar((animalData.scale || 1) * 1.12);
  root.userData = { animalId: animalData.id, species: 'rabbit', bodyRoot, headGroup, ears, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildDuckMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const isDrake = !!animalData.isBuck;
  const bodyMat = new THREE.MeshStandardMaterial({ color: isDrake ? 0x6b5b4d : 0x7a6248, roughness: 0.85 });
  const chestMat = new THREE.MeshStandardMaterial({ color: isDrake ? 0x5c2c1a : 0x8f775b, roughness: 0.85 });
  const headMat = new THREE.MeshStandardMaterial({ color: isDrake ? 0x0f7644 : 0x6c533c, roughness: 0.42, metalness: isDrake ? 0.35 : 0.05 });
  const ringMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.85 });
  const billMat = new THREE.MeshStandardMaterial({ color: isDrake ? 0xfacc15 : 0xd97706, roughness: 0.5 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0x0a0a0a });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; return mesh; };

  const torso = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), bodyMat), 'body');
  torso.scale.set(0.88, 0.72, 1.48); torso.position.set(0, 0.16, 0); bodyRoot.add(torso);
  const chest = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), chestMat), 'body');
  chest.position.set(0, 0.18, 0.24); bodyRoot.add(chest);
  const tail = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.28, 7), ringMat), 'body');
  tail.rotation.x = -Math.PI / 2 - 0.22; tail.position.set(0, 0.22, -0.38); bodyRoot.add(tail);

  const neck = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.095, 0.24, 10), headMat), 'head');
  neck.position.set(0, 0.34, 0.26); neck.rotation.x = 0.22; bodyRoot.add(neck);
  if (isDrake) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.082, 0.018, 6, 12), ringMat);
    ring.rotation.x = Math.PI / 2; ring.position.set(0, 0.28, 0.25); bodyRoot.add(ring);
  }
  const head = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.115, 10, 8), headMat), 'head');
  head.scale.set(0.92, 0.9, 1.15); head.position.set(0, 0.46, 0.31); bodyRoot.add(head);
  const bill = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.038, 0.13, 5, 8), billMat), 'head');
  bill.rotation.x = Math.PI / 2; bill.scale.set(1.2, 1.0, 0.52); bill.position.set(0, 0.44, 0.46); bodyRoot.add(bill);
  [-0.075, 0.075].forEach(ex => {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.02, 6, 6), eyeMat);
    eye.position.set(ex, 0.49, 0.37); bodyRoot.add(eye);
  });

  const leftWing = new THREE.Group(); leftWing.position.set(-0.18, 0.22, 0.02);
  const lw = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.36, 10, 8), bodyMat), 'body');
  lw.scale.set(1.2, 0.1, 0.42); lw.position.x = -0.26; leftWing.add(lw); bodyRoot.add(leftWing);
  const rightWing = new THREE.Group(); rightWing.position.set(0.18, 0.22, 0.02);
  const rw = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.36, 10, 8), bodyMat), 'body');
  rw.scale.set(1.2, 0.1, 0.42); rw.position.x = 0.26; rightWing.add(rw); bodyRoot.add(rightWing);

  const hitPad = new THREE.Mesh(new THREE.SphereGeometry(0.62, 6, 6), new THREE.MeshBasicMaterial({ visible: false }));
  hitPad.position.set(0, 0.25, 0.05); hitPad.userData.animalId = animalData.id; hitPad.userData.part = 'body'; bodyRoot.add(hitPad);

  root.scale.setScalar((animalData.scale || 1) * 1.15);
  root.userData = { animalId: animalData.id, species: 'duck', bodyRoot, leftWing, rightWing, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildRamMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const coatMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0x8a7967, roughness: 0.9 });
  const rumpMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0xf1ece2, roughness: 0.92 });
  const hornMat = new THREE.MeshStandardMaterial({ color: 0xc2ab88, roughness: 0.58 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1a1816, roughness: 0.5 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

  const torso = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 0.72, 8, 14), coatMat), 'body');
  torso.rotation.x = Math.PI / 2; torso.position.set(0, 0.96, 0); bodyRoot.add(torso);
  const rump = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), rumpMat), 'body');
  rump.position.set(0, 0.96, -0.45); bodyRoot.add(rump);

  const headGroup = new THREE.Group(); headGroup.position.set(0, 1.24, 0.62);
  const neck = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.22, 0.42, 10), coatMat), 'body');
  neck.position.set(0, -0.1, -0.08); neck.rotation.x = 0.5; headGroup.add(neck);
  const skull = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.19, 12, 10), coatMat), 'head');
  skull.scale.set(0.88, 0.92, 1.32); headGroup.add(skull);
  const muzzle = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 0.16, 6, 8), rumpMat), 'head');
  muzzle.rotation.x = Math.PI / 2; muzzle.position.set(0, -0.05, 0.22); headGroup.add(muzzle);
  // Iconic huge curled Bighorn spiral horns!
  [-1, 1].forEach(side => {
    const horn = tagPart(new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.068, 8, 16, Math.PI * 1.48), hornMat), 'head');
    horn.position.set(side * 0.19, 0.08, -0.02);
    horn.rotation.y = side * (Math.PI / 2 - 0.28);
    horn.rotation.z = side * 0.4;
    headGroup.add(horn);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.028, 6, 6), darkMat);
    eye.position.set(side * 0.14, 0.05, 0.12); headGroup.add(eye);
  });
  bodyRoot.add(headGroup);

  const legs = [];
  [[-0.2, 0.78, 0.4], [0.2, 0.78, 0.4], [-0.2, 0.78, -0.4], [0.2, 0.78, -0.4]].forEach(([lx, ly, lz]) => {
    const p = new THREE.Group(); p.position.set(lx, ly, lz);
    const l = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.05, 0.74, 8), coatMat), 'body');
    l.position.y = -0.37; p.add(l);
    const h = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.1, 8), darkMat), 'body');
    h.position.y = -0.75; p.add(h);
    bodyRoot.add(p); legs.push(p);
  });

  root.scale.setScalar(animalData.scale || 1.05);
  root.userData = { animalId: animalData.id, species: 'ram', bodyRoot, headGroup, legs, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildCougarMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const furMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0xc2955d, roughness: 0.82 });
  const bellyMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0xebd9be, roughness: 0.88 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1c1714, roughness: 0.55 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

  const torso = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.25, 0.92, 8, 14), furMat), 'body');
  torso.rotation.x = Math.PI / 2; torso.position.set(0, 0.78, 0); bodyRoot.add(torso);
  const belly = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 0.68, 6, 10), bellyMat), 'body');
  belly.rotation.x = Math.PI / 2; belly.position.set(0, 0.66, 0.04); bodyRoot.add(belly);

  const tailPivot = new THREE.Group(); tailPivot.position.set(0, 0.8, -0.64);
  const tail = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.052, 0.86, 6, 8), furMat), 'body');
  tail.rotation.x = Math.PI / 2 - 0.35; tail.position.set(0, -0.15, -0.42); tailPivot.add(tail);
  const tailTip = new THREE.Mesh(new THREE.SphereGeometry(0.055, 6, 6), darkMat);
  tailTip.position.set(0, -0.32, -0.84); tailPivot.add(tailTip);
  bodyRoot.add(tailPivot);

  const headGroup = new THREE.Group(); headGroup.position.set(0, 0.94, 0.68);
  const skull = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.19, 12, 10), furMat), 'head');
  skull.scale.set(1.06, 0.92, 1.05); headGroup.add(skull);
  const snout = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), bellyMat), 'head');
  snout.scale.set(1.05, 0.78, 1.1); snout.position.set(0, -0.05, 0.17); headGroup.add(snout);
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.036, 6, 6), darkMat);
  nose.position.set(0, -0.03, 0.27); headGroup.add(nose);
  [-1, 1].forEach(side => {
    const ear = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 6), darkMat), 'head');
    ear.scale.set(0.8, 1.1, 0.5); ear.position.set(side * 0.13, 0.17, -0.02); headGroup.add(ear);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.026, 6, 6), eyeMat);
    eye.position.set(side * 0.085, 0.04, 0.16); headGroup.add(eye);
  });
  bodyRoot.add(headGroup);

  const legs = [];
  [[-0.16, 0.64, 0.44], [0.16, 0.64, 0.44], [-0.16, 0.64, -0.44], [0.16, 0.64, -0.44]].forEach(([lx, ly, lz]) => {
    const p = new THREE.Group(); p.position.set(lx, ly, lz);
    const l = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.062, 0.52, 6, 8), furMat), 'body');
    l.position.y = -0.32; p.add(l);
    bodyRoot.add(p); legs.push(p);
  });

  root.scale.setScalar(animalData.scale || 1.05);
  root.userData = { animalId: animalData.id, species: 'cougar', bodyRoot, headGroup, tailPivot, legs, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildTurkeyMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const plumMat = new THREE.MeshStandardMaterial({ color: 0x3b2618, roughness: 0.72, metalness: 0.22 });
  const fanTipMat = new THREE.MeshStandardMaterial({ color: 0xc89d6c, roughness: 0.8 });
  const wattleMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.55 });
  const beakMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.5 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; return mesh; };

  const body = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), plumMat), 'body');
  body.scale.set(0.95, 0.9, 1.2); body.position.set(0, 0.5, 0); bodyRoot.add(body);

  // Iconic dramatic fanned Wild Turkey tail feathers!
  const tailPivot = new THREE.Group(); tailPivot.position.set(0, 0.56, -0.32);
  for (let i = -3; i <= 3; i++) {
    const f = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.5, 5, 8), i % 2 === 0 ? plumMat : fanTipMat), 'body');
    f.scale.set(1.0, 1.0, 0.22);
    f.rotation.z = i * 0.28; f.rotation.x = -0.25;
    f.position.set(Math.sin(i * 0.28) * 0.34, Math.cos(i * 0.28) * 0.34, -0.05);
    tailPivot.add(f);
  }
  bodyRoot.add(tailPivot);

  const headGroup = new THREE.Group(); headGroup.position.set(0, 0.76, 0.3);
  const neck = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.085, 0.34, 8), wattleMat), 'head');
  neck.position.y = 0.1; headGroup.add(neck);
  const head = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), new THREE.MeshStandardMaterial({ color: 0x60a5fa, roughness: 0.6 })), 'head');
  head.position.set(0, 0.3, 0.03); headGroup.add(head);
  const snood = new THREE.Mesh(new THREE.CapsuleGeometry(0.025, 0.12, 4, 6), wattleMat);
  snood.position.set(0, 0.22, 0.11); headGroup.add(snood);
  const beak = new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.1, 6), beakMat);
  beak.rotation.x = Math.PI / 2; beak.position.set(0, 0.29, 0.14); headGroup.add(beak);
  bodyRoot.add(headGroup);

  const legs = [];
  [-0.12, 0.12].forEach(lx => {
    const p = new THREE.Group(); p.position.set(lx, 0.32, 0);
    const l = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.32, 6), beakMat);
    l.position.y = -0.16; p.add(l);
    bodyRoot.add(p); legs.push(p);
  });

  root.scale.setScalar((animalData.scale || 1) * 1.12);
  root.userData = { animalId: animalData.id, species: 'turkey', bodyRoot, headGroup, tailPivot, legs, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildBisonMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const coatMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0x3b2618, roughness: 0.94 });
  const maneMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0x22160e, roughness: 0.96 });
  const hornMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1c, roughness: 0.45 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

  const torso = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.56, 1.15, 8, 16), coatMat), 'body');
  torso.rotation.x = Math.PI / 2; torso.scale.set(0.96, 1.0, 1.05); torso.position.set(0, 1.42, -0.08); bodyRoot.add(torso);
  // Towering shaggy American Bison shoulder hump & wool mane!
  const hump = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.68, 14, 12), maneMat), 'body');
  hump.scale.set(0.96, 1.05, 1.12); hump.position.set(0, 1.72, 0.48); bodyRoot.add(hump);

  const headGroup = new THREE.Group(); headGroup.position.set(0, 1.38, 1.14);
  const skull = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.4, 12, 10), maneMat), 'head');
  skull.scale.set(1.02, 1.08, 1.05); headGroup.add(skull);
  const beard = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.48, 8), maneMat), 'head');
  beard.rotation.x = Math.PI; beard.position.set(0, -0.42, 0.14); headGroup.add(beard);
  [-1, 1].forEach(side => {
    const horn = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.36, 8), hornMat), 'head');
    horn.position.set(side * 0.36, 0.24, 0.08); horn.rotation.z = -side * 0.65; headGroup.add(horn);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.036, 6, 6), hornMat);
    eye.position.set(side * 0.28, 0.06, 0.28); headGroup.add(eye);
  });
  bodyRoot.add(headGroup);

  const legs = [];
  [[-0.38, 1.05, 0.66], [0.38, 1.05, 0.66], [-0.34, 1.05, -0.68], [0.34, 1.05, -0.68]].forEach(([lx, ly, lz]) => {
    const p = new THREE.Group(); p.position.set(lx, ly, lz);
    const l = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.09, 1.02, 10), lz > 0 ? maneMat : coatMat), 'body');
    l.position.y = -0.51; p.add(l);
    bodyRoot.add(p); legs.push(p);
  });

  root.scale.setScalar(animalData.scale || 1.12);
  root.userData = { animalId: animalData.id, species: 'bison', bodyRoot, headGroup, legs, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildElkMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const coatMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0xc9a06c, roughness: 0.88 });
  const maneMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0x3d2415, roughness: 0.94 });
  const rumpMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0xf1e4c9, roughness: 0.9 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x181512, roughness: 0.42 });
  const antMat = new THREE.MeshStandardMaterial({ color: 0xe6dac4, roughness: 0.56 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

  const torso = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.44, 1.25, 8, 16), coatMat), 'body');
  torso.rotation.x = Math.PI / 2; torso.scale.set(0.92, 1.0, 1.08); torso.position.set(0, 1.46, 0); bodyRoot.add(torso);
  const rump = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.38, 12, 10), rumpMat), 'body');
  rump.scale.set(0.94, 0.95, 0.85); rump.position.set(0, 1.44, -0.78); bodyRoot.add(rump);
  const tail = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.22, 6), rumpMat), 'body');
  tail.position.set(0, 1.4, -1.04); tail.rotation.x = -2.6; bodyRoot.add(tail);

  // Shaggy dark chestnut bull-elk neck mane
  const mane = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.72, 8, 14), maneMat), 'body');
  mane.position.set(0, 1.88, 0.78); mane.rotation.x = 0.52; bodyRoot.add(mane);
  const chestTuft = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.52, 10), maneMat), 'body');
  chestTuft.rotation.x = Math.PI; chestTuft.position.set(0, 1.32, 0.82); bodyRoot.add(chestTuft);

  const headGroup = new THREE.Group(); headGroup.position.set(0, 2.38, 1.08);
  const skull = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.23, 12, 10), maneMat), 'head');
  skull.scale.set(0.86, 0.92, 1.25); headGroup.add(skull);
  const muzzle = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.145, 0.42, 10), coatMat), 'head');
  muzzle.rotation.x = Math.PI / 2 + 0.18; muzzle.position.set(0, -0.07, 0.34); headGroup.add(muzzle);
  const nose = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8), darkMat), 'head');
  nose.position.set(0, -0.1, 0.54); headGroup.add(nose);
  [-1, 1].forEach(side => {
    const ear = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.065, 0.28, 8), coatMat), 'head');
    ear.position.set(side * 0.2, 0.16, -0.06); ear.rotation.z = -side * 0.65; ear.rotation.x = -0.25; headGroup.add(ear);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), darkMat);
    eye.position.set(side * 0.16, 0.04, 0.14); headGroup.add(eye);
    // Sweeping royal bull elk antlers with multiple ivory-tipped tines
    const mainBeam = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.042, 1.28, 8), antMat), 'head');
    mainBeam.position.set(side * 0.34, 0.48, -0.34); mainBeam.rotation.x = -0.78; mainBeam.rotation.z = -side * 0.46; headGroup.add(mainBeam);
    [0.12, 0.42, 0.72, 0.98].forEach((t, idx) => {
      const tine = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.024, 0.36 + (idx === 2 ? 0.14 : 0), 6), antMat), 'head');
      tine.position.set(side * (0.2 + t * 0.42), 0.24 + t * 0.65, -0.06 - t * 0.62);
      tine.rotation.x = 0.22 - idx * 0.1; tine.rotation.z = -side * (0.12 + idx * 0.08); headGroup.add(tine);
    });
  });
  bodyRoot.add(headGroup);

  const legs = [];
  [[-0.27, 1.18, 0.64], [0.27, 1.18, 0.64], [-0.26, 1.18, -0.64], [0.26, 1.18, -0.64]].forEach(([lx, ly, lz]) => {
    const p = new THREE.Group(); p.position.set(lx, ly, lz);
    const upper = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.075, 0.62, 10), lz > 0 ? maneMat : coatMat), 'body');
    upper.position.y = -0.31; p.add(upper);
    const lower = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.055, 0.56, 8), maneMat), 'body');
    lower.position.y = -0.84; p.add(lower);
    const hoof = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.072, 0.12, 8), darkMat), 'body');
    hoof.position.y = -1.14; p.add(hoof);
    bodyRoot.add(p); legs.push(p);
  });

  root.scale.setScalar(animalData.scale || 1.06);
  root.userData = { animalId: animalData.id, species: 'elk', bodyRoot, headGroup, legs, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildRaccoonMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const greyMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0x7b8088, roughness: 0.92 });
  const darkMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0x26282e, roughness: 0.94 });
  const maskMat = new THREE.MeshStandardMaterial({ color: 0x111215, roughness: 0.5 });
  const whiteMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0xeef2f6, roughness: 0.9 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

  const torso = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.44, 8, 14), greyMat), 'body');
  torso.rotation.x = Math.PI / 2; torso.scale.set(1.06, 1.0, 1.08); torso.position.set(0, 0.36, -0.02); bodyRoot.add(torso);
  const saddle = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), darkMat), 'body');
  saddle.scale.set(0.95, 0.72, 1.38); saddle.position.set(0, 0.48, -0.04); bodyRoot.add(saddle);

  const headGroup = new THREE.Group(); headGroup.position.set(0, 0.42, 0.4);
  const skull = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 10), whiteMat), 'head');
  skull.scale.set(1.08, 0.88, 1.02); headGroup.add(skull);
  // Iconic black bandit eye mask
  const mask = tagPart(new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.095, 0.16), maskMat), 'head');
  mask.position.set(0, 0.02, 0.08); headGroup.add(mask);
  const snout = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.22, 8), whiteMat), 'head');
  snout.rotation.x = Math.PI / 2; snout.position.set(0, -0.04, 0.2); headGroup.add(snout);
  const nose = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.036, 8, 8), maskMat), 'head');
  nose.position.set(0, -0.04, 0.31); headGroup.add(nose);
  [-1, 1].forEach(side => {
    const ear = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.13, 6), whiteMat), 'head');
    ear.position.set(side * 0.12, 0.15, -0.02); ear.rotation.z = -side * 0.25; headGroup.add(ear);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.024, 8, 8), new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.15, metalness: 0.2 }));
    eye.position.set(side * 0.085, 0.025, 0.16); headGroup.add(eye);
  });
  bodyRoot.add(headGroup);

  // Iconic bushy black-and-silver ringed tail!
  const tailPivot = new THREE.Group(); tailPivot.position.set(0, 0.36, -0.36);
  for (let i = 0; i < 6; i++) {
    const r = 0.085 - i * 0.007;
    const band = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(r * 0.94, r, 0.11, 10), i % 2 === 0 ? greyMat : maskMat), 'body');
    band.rotation.x = Math.PI / 2 - 0.18;
    band.position.set(0, -0.02 - i * 0.015, -0.06 - i * 0.095);
    tailPivot.add(band);
  }
  bodyRoot.add(tailPivot);

  const legs = [];
  [[-0.14, 0.26, 0.22], [0.14, 0.26, 0.22], [-0.15, 0.28, -0.22], [0.15, 0.28, -0.22]].forEach(([lx, ly, lz]) => {
    const p = new THREE.Group(); p.position.set(lx, ly, lz);
    const l = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.04, 0.26, 8), darkMat), 'body');
    l.position.y = -0.13; p.add(l);
    bodyRoot.add(p); legs.push(p);
  });

  root.scale.setScalar(animalData.scale || 1.0);
  root.userData = { animalId: animalData.id, species: 'raccoon', bodyRoot, headGroup, tailPivot, legs, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildOtterMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const wetFurMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0x4b3120, roughness: 0.38, metalness: 0.12 });
  const creamMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0xdccbb0, roughness: 0.55 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x141110, roughness: 0.22 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

  const torso = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 0.68, 8, 14), wetFurMat), 'body');
  torso.rotation.x = Math.PI / 2; torso.scale.set(1.04, 1.0, 0.86); torso.position.set(0, 0.16, 0); bodyRoot.add(torso);
  const chest = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), creamMat), 'body');
  chest.scale.set(0.88, 0.65, 1.25); chest.position.set(0, 0.12, 0.26); bodyRoot.add(chest);

  const headGroup = new THREE.Group(); headGroup.position.set(0, 0.22, 0.5);
  const skull = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.145, 12, 10), wetFurMat), 'head');
  skull.scale.set(1.06, 0.78, 1.15); headGroup.add(skull);
  const chin = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 8), creamMat), 'head');
  chin.position.set(0, -0.04, 0.08); headGroup.add(chin);
  const nose = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.036, 8, 8), darkMat), 'head');
  nose.position.set(0, 0.0, 0.16); headGroup.add(nose);
  [-1, 1].forEach(side => {
    const ear = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.038, 6, 6), wetFurMat), 'head');
    ear.position.set(side * 0.12, 0.07, -0.02); headGroup.add(ear);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.022, 6, 6), darkMat);
    eye.position.set(side * 0.075, 0.035, 0.11); headGroup.add(eye);
  });
  bodyRoot.add(headGroup);

  // Muscular tapered otter rudder tail
  const tailPivot = new THREE.Group(); tailPivot.position.set(0, 0.14, -0.44);
  const tail = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.68, 10), wetFurMat), 'body');
  tail.rotation.x = -Math.PI / 2; tail.scale.set(1.1, 1, 0.62); tail.position.set(0, -0.01, -0.32);
  tailPivot.add(tail);
  bodyRoot.add(tailPivot);

  const legs = [];
  [[-0.14, 0.12, 0.26], [0.14, 0.12, 0.26], [-0.14, 0.12, -0.26], [0.14, 0.12, -0.26]].forEach(([lx, ly, lz]) => {
    const p = new THREE.Group(); p.position.set(lx, ly, lz);
    const paw = tagPart(new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.05, 0.14), wetFurMat), 'body');
    paw.position.set(0, -0.06, 0.02); p.add(paw);
    bodyRoot.add(p); legs.push(p);
  });

  root.scale.setScalar(animalData.scale || 1.0);
  root.userData = { animalId: animalData.id, species: 'otter', bodyRoot, headGroup, tailPivot, legs, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildGoatMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const woolMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0xf4f7fb, roughness: 0.94 });
  const shadeMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0xdfe6ee, roughness: 0.96 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x16171a, roughness: 0.35 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; mesh.receiveShadow = true; return mesh; };

  const torso = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.36, 0.82, 8, 14), woolMat), 'body');
  torso.rotation.x = Math.PI / 2; torso.scale.set(0.92, 1.0, 1.08); torso.position.set(0, 1.0, 0); bodyRoot.add(torso);
  // Shaggy alpine shoulder hump
  const hump = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.36, 12, 10), shadeMat), 'body');
  hump.scale.set(0.95, 1.02, 1.08); hump.position.set(0, 1.18, 0.28); bodyRoot.add(hump);
  const tail = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.065, 0.2, 6), woolMat), 'body');
  tail.position.set(0, 1.06, -0.62); tail.rotation.x = 0.55; bodyRoot.add(tail);

  const headGroup = new THREE.Group(); headGroup.position.set(0, 1.48, 0.72);
  const neck = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.26, 0.44, 10), woolMat), 'body');
  neck.position.set(0, -0.22, -0.14); neck.rotation.x = 0.48; headGroup.add(neck);
  const skull = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 10), woolMat), 'head');
  skull.scale.set(0.84, 0.96, 1.32); headGroup.add(skull);
  // Shaggy white mountain-goat chin beard
  const beard = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.3, 8), shadeMat), 'head');
  beard.rotation.x = Math.PI; beard.position.set(0, -0.24, 0.14); headGroup.add(beard);
  const nose = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), darkMat), 'head');
  nose.position.set(0, -0.05, 0.27); headGroup.add(nose);
  [-1, 1].forEach(side => {
    // Sharp jet-black curved alpine dagger horns
    const horn = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.036, 0.34, 8), darkMat), 'head');
    horn.position.set(side * 0.085, 0.26, -0.04); horn.rotation.x = -0.45; horn.rotation.z = -side * 0.14; headGroup.add(horn);
    const ear = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.18, 6), woolMat), 'head');
    ear.position.set(side * 0.17, 0.08, -0.06); ear.rotation.z = -side * 0.85; headGroup.add(ear);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 8), darkMat);
    eye.position.set(side * 0.13, 0.03, 0.11); headGroup.add(eye);
  });
  bodyRoot.add(headGroup);

  const legs = [];
  [[-0.22, 0.82, 0.4], [0.22, 0.82, 0.4], [-0.22, 0.82, -0.42], [0.22, 0.82, -0.42]].forEach(([lx, ly, lz]) => {
    const p = new THREE.Group(); p.position.set(lx, ly, lz);
    const l = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.06, 0.72, 10), woolMat), 'body');
    l.position.y = -0.36; p.add(l);
    const hoof = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.068, 0.11, 8), darkMat), 'body');
    hoof.position.y = -0.76; p.add(hoof);
    bodyRoot.add(p); legs.push(p);
  });

  root.scale.setScalar(animalData.scale || 1.0);
  root.userData = { animalId: animalData.id, species: 'goat', bodyRoot, headGroup, legs, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

function buildOwlMesh(animalData) {
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);
  const featherMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0x735238, roughness: 0.9 });
  const darkFeatherMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0x3f2b1c, roughness: 0.92 });
  const discMat = new THREE.MeshStandardMaterial({ map: furTex, color: 0xe6d7be, roughness: 0.88 });
  const beakMat = new THREE.MeshStandardMaterial({ color: 0x1f1e1c, roughness: 0.4 });
  const amberEyeMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xb45309, emissiveIntensity: 0.55, roughness: 0.18 });
  const tagPart = (mesh, part) => { mesh.userData.animalId = animalData.id; mesh.userData.part = part; mesh.castShadow = true; return mesh; };

  const body = tagPart(new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.56, 8, 14), featherMat), 'body');
  body.rotation.x = Math.PI / 2; bodyRoot.add(body);
  const chest = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.21, 10, 8), discMat), 'body');
  chest.scale.set(0.95, 0.72, 1.25); chest.position.set(0, -0.06, 0.12); bodyRoot.add(chest);
  const tailFan = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.42, 6), darkFeatherMat), 'body');
  tailFan.rotation.x = Math.PI / 2; tailFan.scale.set(1.25, 1, 0.22); tailFan.position.set(0, 0.02, -0.58); bodyRoot.add(tailFan);

  const head = tagPart(new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), featherMat), 'head');
  head.scale.set(1.06, 0.95, 0.94); head.position.set(0, 0.09, 0.44); bodyRoot.add(head);
  const faceDisc = tagPart(new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.05, 12), discMat), 'head');
  faceDisc.rotation.x = Math.PI / 2; faceDisc.position.set(0, 0.09, 0.61); bodyRoot.add(faceDisc);
  const beak = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.042, 0.12, 6), beakMat), 'head');
  beak.rotation.x = Math.PI / 2 + 0.35; beak.position.set(0, 0.06, 0.68); bodyRoot.add(beak);
  [-1, 1].forEach(side => {
    // Iconic Great Horned Owl ear tufts & glowing amber eyes
    const tuft = tagPart(new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.2, 6), darkFeatherMat), 'head');
    tuft.position.set(side * 0.14, 0.26, 0.42); tuft.rotation.z = -side * 0.42; tuft.rotation.x = -0.3; bodyRoot.add(tuft);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.042, 8, 8), amberEyeMat);
    eye.position.set(side * 0.075, 0.11, 0.63); bodyRoot.add(eye);
  });

  const leftWing = new THREE.Group(); leftWing.position.set(-0.2, 0.06, 0.06);
  const lwInner = tagPart(new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.05, 0.56), featherMat), 'body');
  lwInner.position.set(-0.47, 0, -0.02); leftWing.add(lwInner);
  const lwTip = tagPart(new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.04, 0.4), darkFeatherMat), 'body');
  lwTip.position.set(-1.18, -0.01, -0.08); leftWing.add(lwTip);
  bodyRoot.add(leftWing);

  const rightWing = new THREE.Group(); rightWing.position.set(0.2, 0.06, 0.06);
  const rwInner = tagPart(new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.05, 0.56), featherMat), 'body');
  rwInner.position.set(0.47, 0, -0.02); rightWing.add(rwInner);
  const rwTip = tagPart(new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.04, 0.4), darkFeatherMat), 'body');
  rwTip.position.set(1.18, -0.01, -0.08); rightWing.add(rwTip);
  bodyRoot.add(rightWing);

  root.scale.setScalar(animalData.scale || 1.0);
  root.userData = { animalId: animalData.id, species: 'owl', bodyRoot, leftWing, rightWing, animPhase: Math.random() * Math.PI * 2, deathProgress: 0 };
  return root;
}

// ============================================================================
// Scene, Skybox, Terrain, Pond, Swimming Fish & 5 Forest Landmarks
// ============================================================================
const container = document.getElementById('game-container');
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.0));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const fog = new THREE.FogExp2(0x9ec0b5, 0.0028);
scene.fog = fog;
const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.08, 1600);
scene.add(camera);
// Single permanent reusable FX PointLight (explosions / ATV headlights) — zero dynamic shader recompiles!
const dynamicFxLight = new THREE.PointLight(0xff9933, 0, 36, 1.5);
scene.add(dynamicFxLight);

const skyUniforms = {
  topColor: { value: new THREE.Color(0x2d6aa6) },
  horizonColor: { value: new THREE.Color(0xaed0c7) },
  sunColor: { value: new THREE.Color(0xfff1c1) },
  sunDir: { value: new THREE.Vector3(0.4, 0.65, -0.5).normalize() },
  starIntensity: { value: 0.0 }
};

const skyDome = new THREE.Mesh(
  new THREE.SphereGeometry(820, 32, 20),
  new THREE.ShaderMaterial({
    uniforms: skyUniforms, side: THREE.BackSide, depthWrite: false,
    vertexShader: `varying vec3 vWorldDir; void main(){ vec4 wp = modelMatrix * vec4(position,1.0); vWorldDir = normalize(position); gl_Position = projectionMatrix * viewMatrix * wp; }`,
    fragmentShader: `
      uniform vec3 topColor, horizonColor, sunColor, sunDir; uniform float starIntensity; varying vec3 vWorldDir;
      float hash(vec3 p){ p = fract(p*0.3183099+0.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
      void main(){
        vec3 dir = normalize(vWorldDir);
        vec3 col = mix(horizonColor, topColor, pow(clamp(dir.y,0.0,1.0), 0.55));
        float sunAmt = max(dot(dir, normalize(sunDir)), 0.0);
        col += sunColor * pow(sunAmt, 10.0) * 0.38;
        col += sunColor * smoothstep(0.9965, 0.9992, sunAmt) * 1.4;
        if(starIntensity > 0.01 && dir.y > 0.05){
          float s = step(0.996, hash(floor(dir*260.0)));
          col += vec3(0.9,0.95,1.0)*s*starIntensity*smoothstep(0.05,0.35,dir.y);
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `
  })
);
scene.add(skyDome);

const hemiLight = new THREE.HemisphereLight(0xbbe0ff, 0x3b4d2b, 0.72);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight(0xfff4d6, 1.85);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(512, 512);
sunLight.shadow.camera.near = 10;
sunLight.shadow.camera.far = 210;
const shadowExtent = 46;
sunLight.shadow.camera.left = -shadowExtent;
sunLight.shadow.camera.right = shadowExtent;
sunLight.shadow.camera.top = shadowExtent;
sunLight.shadow.camera.bottom = -shadowExtent;
sunLight.shadow.bias = -0.0008;
scene.add(sunLight);
scene.add(sunLight.target);

// Terrain Mesh (smooth 96x96 grid supporting live Pine Valley <-> Rocky Mountain Peaks switching!)
let worldObjects = T.generateWorldObjects();
const grassTex = createGrassTexture();
const terrainGeo = new THREE.PlaneGeometry(T.WORLD_SIZE, T.WORLD_SIZE, 96, 96);
terrainGeo.rotateX(-Math.PI / 2);

const posAttr = terrainGeo.attributes.position;
const colors = new Float32Array(posAttr.count * 3);
const cSand = new THREE.Color(0x9b8967);
const cMud = new THREE.Color(0x524636);
const cGrass = new THREE.Color(0x6d8e4b);
const cDeepForest = new THREE.Color(0x466335);
const cRock = new THREE.Color(0x6d6a64);
const cPeak = new THREE.Color(0x94989a);
const cRockyGrass = new THREE.Color(0x556b47);
const cGranite = new THREE.Color(0x646b73);
const cSnow = new THREE.Color(0xf1f5f9);
const tmpCol = new THREE.Color();

terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

function populateTerrainGeometry(isRocky = false) {
  const colAttr = terrainGeo.attributes.color;
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    const vy = T.getHeight(vx, vz);
    posAttr.setY(i, vy);
    const slope = T.getSlope(vx, vz);
    const patch = T.valueNoise2D(vx * 0.04 + 3.1, vz * 0.04 - 5.2) * 0.5 + 0.5;
    if (vy < T.WATER_LEVEL - 0.4) {
      tmpCol.copy(cMud);
    } else if (vy < T.WATER_LEVEL + 0.85) {
      tmpCol.copy(cMud).lerp(isRocky ? cGranite : cSand, Math.max(0, (vy - (T.WATER_LEVEL - 0.4)) / 1.25));
    } else if (isRocky) {
      tmpCol.copy(cRockyGrass).lerp(cGranite, Math.min(1, patch * 0.55 + Math.max(0, (vy - 4) / 14) * 0.65));
      if (slope > 0.28) tmpCol.lerp(cGranite, Math.min(1, (slope - 0.28) * 2.6));
      if (vy > 13.5) tmpCol.lerp(cSnow, Math.min(1, (vy - 13.5) / 8.5));
    } else {
      tmpCol.copy(cGrass).lerp(cDeepForest, patch * 0.65);
      if (slope > 0.38) tmpCol.lerp(cRock, Math.min(1, (slope - 0.38) * 2.5));
      if (vy > 15.5) tmpCol.lerp(cPeak, Math.min(1, (vy - 15.5) / 10) * 0.7);
    }
    colAttr.setXYZ(i, tmpCol.r, tmpCol.g, tmpCol.b);
  }
  posAttr.needsUpdate = true;
  colAttr.needsUpdate = true;
  terrainGeo.computeVertexNormals();
}
populateTerrainGeometry(false);
const terrainMesh = new THREE.Mesh(terrainGeo, new THREE.MeshStandardMaterial({ map: grassTex, vertexColors: true, roughness: 0.94, metalness: 0.02 }));
terrainMesh.receiveShadow = true;
scene.add(terrainMesh);

// Pond Water Surface (Smooth reflective realistic water!) + Swimming Ambient Fish
const waterGeo = new THREE.CircleGeometry(T.POND_RADIUS * 1.48, 64);
waterGeo.rotateX(-Math.PI / 2);
const waterMesh = new THREE.Mesh(
  waterGeo,
  new THREE.MeshStandardMaterial({ color: 0x22687a, roughness: 0.08, metalness: 0.55, transparent: true, opacity: 0.84 })
);
waterMesh.position.set(T.POND_CENTER.x, T.WATER_LEVEL, T.POND_CENTER.z);
waterMesh.receiveShadow = true;
scene.add(waterMesh);

const pondFish = [];
{
  const fishGeo = new THREE.CapsuleGeometry(0.08, 0.45, 5, 10);
  fishGeo.rotateX(Math.PI / 2);
  const rand = T.mulberry32(55112);
  for (let i = 0; i < 12; i++) {
    const isGold = i === 0;
    const fMesh = new THREE.Mesh(
      fishGeo,
      new THREE.MeshStandardMaterial({ color: isGold ? 0xfacc15 : 0x1e3a4c, emissive: isGold ? 0x854d0e : 0x000000, roughness: 0.35 })
    );
    const orbitR = 5 + rand() * 16;
    const ang = rand() * Math.PI * 2;
    fMesh.position.set(T.POND_CENTER.x + Math.cos(ang) * orbitR, T.WATER_LEVEL - 0.42, T.POND_CENTER.z + Math.sin(ang) * orbitR);
    scene.add(fMesh);
    pondFish.push({ mesh: fMesh, orbitR, angle: ang, speed: (0.18 + rand() * 0.22) * (i % 2 ? 1 : -1) });
  }
}

// Lily pads
{
  const rand = T.mulberry32(77331);
  const padGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.03, 16);
  const padMat = new THREE.MeshStandardMaterial({ color: 0x3b7a3e, roughness: 0.65 });
  for (let i = 0; i < 24; i++) {
    const a = rand() * Math.PI * 2;
    const r = 4 + rand() * (T.POND_RADIUS * 0.72);
    const px = T.POND_CENTER.x + Math.cos(a) * r;
    const pz = T.POND_CENTER.z + Math.sin(a) * r;
    if (T.getHeight(px, pz) < T.WATER_LEVEL - 0.3) {
      const pad = new THREE.Mesh(padGeo, padMat);
      pad.position.set(px, T.WATER_LEVEL + 0.04, pz);
      pad.scale.setScalar(0.65 + rand() * 0.8);
      pad.rotation.y = rand() * Math.PI * 2;
      scene.add(pad);
    }
  }
}

// Realistic Smooth Pine Trees, River-Worn Granite Rocks, Bushes, Reeds & Grass
const dummy = new THREE.Object3D();
const instanceCol = new THREE.Color();
const mapFoliageRefs = { trunkInst: null, tierMeshes: [], rockInst: null, bushInst: null, grassInst: null, grassCoords: [] };
const mapLandmarkSnaps = []; // { obj, x, z, yOff, dataObj }
{
  const trees = worldObjects.trees;
  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.42, 4.4, 12); trunkGeo.translate(0, 2.2, 0);
  const trunkInst = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ map: barkTex, color: 0x7c5b3e, roughness: 0.94 }), trees.length);
  trunkInst.castShadow = true; trunkInst.receiveShadow = true;

  // Sculpted organic pine bough tiers (smooth high-segment displaced cones with pine needle texture!)
  const makeOrganicBough = (r, h, yOff, seed) => {
    const geo = new THREE.ConeGeometry(r, h, 14, 3);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
      const ang = Math.atan2(vz, vx);
      const wave = 1 + Math.sin(ang * 5 + seed) * 0.14 + Math.cos(ang * 3 - seed) * 0.08;
      pos.setX(i, vx * wave);
      pos.setZ(i, vz * wave);
      if (vy < 0) pos.setY(i, vy - Math.abs(Math.sin(ang * 4 + seed)) * 0.32);
    }
    geo.computeVertexNormals();
    geo.translate(0, yOff, 0);
    return geo;
  };

  const tiers = [
    { geo: makeOrganicBough(2.85, 4.1, 4.2, 1.1), baseColor: 0x26482b },
    { geo: makeOrganicBough(2.35, 3.8, 6.2, 2.7), baseColor: 0x2c5431 },
    { geo: makeOrganicBough(1.75, 3.4, 8.1, 4.3), baseColor: 0x336038 },
    { geo: makeOrganicBough(1.08, 2.7, 9.8, 5.9), baseColor: 0x3a6c3e }
  ];
  const tierMeshes = tiers.map(t => {
    const inst = new THREE.InstancedMesh(t.geo, new THREE.MeshStandardMaterial({ map: foliageTex, color: 0xffffff, roughness: 0.9 }), trees.length);
    inst.castShadow = true; inst.receiveShadow = true;
    return { inst, baseColor: new THREE.Color(t.baseColor) };
  });
  for (let i = 0; i < trees.length; i++) {
    const tr = trees[i];
    dummy.position.set(tr.x, tr.y - 0.18, tr.z); dummy.rotation.set(0, tr.rotY, 0); dummy.scale.setScalar(tr.scale); dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);
    tierMeshes.forEach((tm, idx) => {
      dummy.rotation.set(0, tr.rotY + idx * 0.65, 0); dummy.updateMatrix();
      tm.inst.setMatrixAt(i, dummy.matrix);
      instanceCol.copy(tm.baseColor).multiplyScalar(tr.tint);
      tm.inst.setColorAt(i, instanceCol);
    });
  }
  scene.add(trunkInst);
  tierMeshes.forEach(tm => { tm.inst.instanceColor.needsUpdate = true; scene.add(tm.inst); });
  mapFoliageRefs.trunkInst = trunkInst;
  mapFoliageRefs.tierMeshes = tierMeshes;

  // Smooth natural river-worn boulders (low-poly sculpted, zero blocky facets!)
  const rocks = worldObjects.rocks;
  const rockGeo = new THREE.IcosahedronGeometry(1.0, 1);
  const rPos = rockGeo.attributes.position;
  for (let i = 0; i < rPos.count; i++) {
    const vx = rPos.getX(i), vy = rPos.getY(i), vz = rPos.getZ(i);
    const n = 1 + T.valueNoise2D(vx * 2.1 + 4.3, vz * 2.1 - vy * 1.7) * 0.22;
    rPos.setXYZ(i, vx * n, vy * n, vz * n);
  }
  rockGeo.computeVertexNormals();
  const rockInst = new THREE.InstancedMesh(rockGeo, new THREE.MeshStandardMaterial({ map: rockTex, color: 0x9ea3a0, roughness: 0.9 }), rocks.length);
  rockInst.castShadow = false; rockInst.receiveShadow = true;
  for (let i = 0; i < rocks.length; i++) {
    const rk = rocks[i];
    dummy.position.set(rk.x, rk.y + rk.scale * rk.scaleY * 0.35, rk.z); dummy.rotation.set(rk.rotX, rk.rotY, rk.rotZ); dummy.scale.set(rk.scale, rk.scale * rk.scaleY, rk.scale); dummy.updateMatrix();
    rockInst.setMatrixAt(i, dummy.matrix);
    const shade = 0.78 + (i % 7) * 0.05;
    instanceCol.setRGB(shade * 0.94, shade * 0.96, shade * 0.92);
    rockInst.setColorAt(i, instanceCol);
  }
  rockInst.instanceColor.needsUpdate = true;
  scene.add(rockInst);
  mapFoliageRefs.rockInst = rockInst;

  // Smooth rounded forest shrubs
  const bushes = worldObjects.bushes;
  const bushGeo = new THREE.IcosahedronGeometry(0.85, 1);
  const bPos = bushGeo.attributes.position;
  for (let i = 0; i < bPos.count; i++) {
    const vx = bPos.getX(i), vy = bPos.getY(i), vz = bPos.getZ(i);
    const n = 1 + T.valueNoise2D(vx * 3.1, vz * 3.1 + vy * 2.2) * 0.24;
    bPos.setXYZ(i, vx * n, vy * n, vz * n);
  }
  bushGeo.computeVertexNormals();
  const bushInst = new THREE.InstancedMesh(bushGeo, new THREE.MeshStandardMaterial({ map: foliageTex, color: 0xffffff, roughness: 0.92 }), bushes.length);
  bushInst.castShadow = false; bushInst.receiveShadow = true;
  const baseBushCol = new THREE.Color(0x4b7740);
  for (let i = 0; i < bushes.length; i++) {
    const b = bushes[i];
    dummy.position.set(b.x, b.y + 0.35 * b.scale, b.z); dummy.rotation.set(0, b.rotY, 0); dummy.scale.set(b.scale * 1.2, b.scale * 0.78, b.scale * 1.15); dummy.updateMatrix();
    bushInst.setMatrixAt(i, dummy.matrix);
    instanceCol.copy(baseBushCol).multiplyScalar(b.tint);
    bushInst.setColorAt(i, instanceCol);
  }
  bushInst.instanceColor.needsUpdate = true;
  scene.add(bushInst);
  mapFoliageRefs.bushInst = bushInst;

  const reeds = worldObjects.reeds;
  const reedGeo = new THREE.CylinderGeometry(0.025, 0.05, 1.85, 7); reedGeo.translate(0, 0.9, 0);
  const reedInst = new THREE.InstancedMesh(reedGeo, new THREE.MeshStandardMaterial({ color: 0x5c7a38, roughness: 0.85 }), reeds.length * 3);
  let idx = 0;
  for (let i = 0; i < reeds.length; i++) {
    const rd = reeds[i];
    for (let k = 0; k < 3; k++) {
      dummy.position.set(rd.x + Math.cos(rd.rotY + k * 2.1) * 0.28, rd.y - 0.1, rd.z + Math.sin(rd.rotY + k * 2.1) * 0.28);
      dummy.rotation.set((k - 1) * 0.1, rd.rotY + k, (k - 1) * 0.08);
      dummy.scale.setScalar(rd.scale * (0.8 + k * 0.15)); dummy.updateMatrix();
      reedInst.setMatrixAt(idx++, dummy.matrix);
    }
  }
  scene.add(reedInst);

  const randG = T.mulberry32(88421);
  const tuftCount = 1350;
  const bladeGeo = new THREE.ConeGeometry(0.14, 0.78, 6); bladeGeo.translate(0, 0.35, 0);
  const grassInst = new THREE.InstancedMesh(bladeGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 }), tuftCount);
  const baseG = new THREE.Color(0x63893f);
  let placed = 0;
  for (let tries = 0; tries < 5500 && placed < tuftCount; tries++) {
    const a = randG() * Math.PI * 2; const r = 12 + Math.sqrt(randG()) * 320;
    const x = Math.cos(a) * r; const z = Math.sin(a) * r;
    if (T.isWater(x, z, 0.75)) continue;
    const y = T.getHeight(x, z); if (y > 14) continue;
    dummy.position.set(x, y - 0.05, z); dummy.rotation.set((randG() - 0.5) * 0.25, randG() * Math.PI * 2, (randG() - 0.5) * 0.25);
    const s = 0.65 + randG() * 0.95; dummy.scale.set(s, s, s); dummy.updateMatrix();
    grassInst.setMatrixAt(placed, dummy.matrix);
    mapFoliageRefs.grassCoords.push({ x, z, s });
    instanceCol.copy(baseG).multiplyScalar(0.82 + randG() * 0.38);
    grassInst.setColorAt(placed, instanceCol);
    placed++;
  }
  grassInst.count = placed; grassInst.instanceColor.needsUpdate = true;
  scene.add(grassInst);
  mapFoliageRefs.grassInst = grassInst;
}

// ============================================================================
// 5 Distinct 3D Landmarks (Camp+Watchtower, Fishing Dock, Cabin, Eagle Peak, Ruins)
// ============================================================================
let campfireLight = null;
const campfireFlames = [];
const smokeParticles = [];
let peakFlagMesh = null;
const ruinFireflies = [];

const towerInfo = worldObjects.tower;
const huntingTowersList = worldObjects.huntingTowers || [towerInfo];
const treehousesList = worldObjects.treehouses || [];
const dockInfo = worldObjects.dock;
const cabinInfo = worldObjects.cabin;
const peakInfo = worldObjects.peak;
const ruinsInfo = worldObjects.ruins;
const TOWER_DECK_H = 5.1;

{
  const logMat = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x7b5333, roughness: 0.92 });
  const darkLogMat = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x5c3c24, roughness: 0.94 });
  const plankMat = new THREE.MeshStandardMaterial({ color: 0x8f623c, roughness: 0.86 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x35463b, roughness: 0.86 });
  const stoneMat = new THREE.MeshStandardMaterial({ map: rockTex, color: 0x757b79, roughness: 0.94 });
  const foliageMat = new THREE.MeshStandardMaterial({ map: foliageTex, color: 0x2d5832, roughness: 0.9 });
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xffd166 });

  const landmarkAdd = (parent) => (mesh) => {
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };

  // 1A. All 5 Climbable Hunting Towers across the Wildlands!
  huntingTowersList.forEach(tw => {
    const tg = new THREE.Group();
    tg.position.set(tw.x, tw.y, tw.z);
    tg.rotation.y = tw.rotY || 0;
    populateHuntingTower(tg, tw.deckH || TOWER_DECK_H, landmarkAdd(tg), { logMat, plankMat, roofMat, glowMat }, false);
    scene.add(tg);
    mapLandmarkSnaps.push({ obj: tg, x: tw.x, z: tw.z, yOff: 0, dataObj: tw });
  });

  // 1B. All 4 Walkable Canopy Treehouses nestled in giant forest redwoods!
  treehousesList.forEach(th => {
    const thg = new THREE.Group();
    thg.position.set(th.x, th.y, th.z);
    thg.rotation.y = th.rotY || 0;
    populateTreehouse(thg, th.deckH || 5.0, landmarkAdd(thg), { logMat, plankMat, roofMat, glowMat, foliageMat }, false);
    scene.add(thg);
    mapLandmarkSnaps.push({ obj: thg, x: th.x, z: th.z, yOff: 0, dataObj: th });
  });

  const cf = worldObjects.campfire;
  const campGroup = new THREE.Group(); campGroup.position.set(cf.x, cf.y, cf.z);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const st = new THREE.Mesh(new THREE.DodecahedronGeometry(0.24, 0), stoneMat);
    st.position.set(Math.cos(a) * 0.95, 0.14, Math.sin(a) * 0.95); st.scale.set(1.2, 0.75, 1.0); campGroup.add(st);
  }
  for (let i = 0; i < 3; i++) {
    const log = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 1.15, 6), logMat);
    log.position.set(0, 0.16, 0); log.rotation.z = Math.PI / 2 - 0.15; log.rotation.y = (i * Math.PI) / 3; campGroup.add(log);
  }
  [0xff6b00, 0xffaa00, 0xffe066].forEach((col, i) => {
    const f = new THREE.Mesh(new THREE.ConeGeometry(0.26 - i * 0.05, 0.78 - i * 0.1, 5), new THREE.MeshBasicMaterial({ color: col }));
    f.position.set((i - 1) * 0.11, 0.42, (i % 2) * 0.08 - 0.04); campGroup.add(f); campfireFlames.push(f);
  });
  campfireLight = new THREE.PointLight(0xff8c2b, 3.2, 22, 1.8); campfireLight.position.set(0, 1.1, 0); campGroup.add(campfireLight);
  // Handcrafted Camp Details: Cast-iron cooking tripod & kettle over the fire, log benches, firewood stack & chopping stump!
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x1e2024, roughness: 0.45, metalness: 0.78 });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.35;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.04, 1.95, 6), darkLogMat);
    pole.position.set(Math.cos(a) * 0.56, 0.88, Math.sin(a) * 0.56);
    pole.rotation.z = Math.cos(a) * 0.32;
    pole.rotation.x = -Math.sin(a) * 0.32;
    campGroup.add(pole);
  }
  const potChain = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.72, 6), ironMat);
  potChain.position.set(0, 1.32, 0); campGroup.add(potChain);
  const ironPot = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), ironMat);
  ironPot.scale.set(1.05, 0.85, 1.05); ironPot.position.set(0, 0.9, 0); campGroup.add(ironPot);
  const potRim = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.025, 6, 14), ironMat);
  potRim.rotation.x = Math.PI / 2; potRim.position.set(0, 1.07, 0); campGroup.add(potRim);
  // Two split-log benches around the fire + firewood stack & chopping block with hatchet
  [0.6, 2.55].forEach(ba => {
    const bench = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.22, 1.9, 8), logMat);
    bench.rotation.z = Math.PI / 2; bench.rotation.y = ba;
    bench.position.set(Math.cos(ba + Math.PI / 2) * 2.35, 0.22, Math.sin(ba + Math.PI / 2) * 2.35);
    bench.receiveShadow = true; campGroup.add(bench);
  });
  const chopStump = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, 0.58, 10), logMat);
  chopStump.position.set(-2.35, 0.29, -1.55); campGroup.add(chopStump);
  const axeHandle = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.028, 0.56, 6), plankMat);
  axeHandle.position.set(-2.3, 0.78, -1.52); axeHandle.rotation.z = -0.52; campGroup.add(axeHandle);
  const axeBlade = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.03), ironMat);
  axeBlade.position.set(-2.36, 0.62, -1.52); axeBlade.rotation.z = -0.35; campGroup.add(axeBlade);
  for (let i = 0; i < 6; i++) {
    const fw = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.085, 0.85, 6), i % 2 ? logMat : darkLogMat);
    fw.rotation.x = Math.PI / 2;
    fw.position.set(-1.55 + (i % 3) * 0.18, 0.09 + Math.floor(i / 3) * 0.15, -2.15);
    campGroup.add(fw);
  }
  scene.add(campGroup);

  const smokeGeo = new THREE.DodecahedronGeometry(0.24, 0);
  for (let i = 0; i < 10; i++) {
    const sm = new THREE.Mesh(smokeGeo, new THREE.MeshBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.22 }));
    scene.add(sm);
    smokeParticles.push({ mesh: sm, phase: i * 0.65, baseX: cf.x, baseY: cf.y + 0.7, baseZ: cf.z });
  }

  // 2. Emerald Pond Wooden Fishing Dock + Moored Rowboat + Lantern
  const dockGroup = new THREE.Group();
  dockGroup.position.set(dockInfo.x, dockInfo.y, dockInfo.z);
  dockGroup.rotation.y = dockInfo.angle;
  const pierDeck = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.26, 12.5), plankMat);
  pierDeck.position.set(0, 0, 4.8); pierDeck.castShadow = true; pierDeck.receiveShadow = true; dockGroup.add(pierDeck);
  for (let pz = 0; pz <= 10.5; pz += 3.5) {
    [-1.4, 1.4].forEach(px => {
      const pile = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 3.8, 6), logMat);
      pile.position.set(px, -1.2, pz); dockGroup.add(pile);
    });
  }
  // Glowing lantern post at tip of dock
  const lPost = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 2.3, 6), logMat);
  lPost.position.set(1.35, 1.1, 10.6); dockGroup.add(lPost);
  const lantern = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), new THREE.MeshBasicMaterial({ color: 0xfde047 }));
  lantern.position.set(1.35, 2.3, 10.6); dockGroup.add(lantern);
  // Handcrafted Fishing Dock Props: Mooring rope bollards, tackle box, wooden cooler crate & leaning bamboo fishing rod!
  const ropeMat = new THREE.MeshStandardMaterial({ color: 0xc9b086, roughness: 0.95 });
  const tackleMat = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.48, metalness: 0.25 });
  [2.2, 6.2, 9.8].forEach(bz => {
    [-1.42, 1.42].forEach(bx => {
      const bollard = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.56, 8), darkLogMat);
      bollard.position.set(bx, 0.34, bz); dockGroup.add(bollard);
      const coil = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.03, 6, 12), ropeMat);
      coil.rotation.x = Math.PI / 2; coil.position.set(bx, 0.32, bz); dockGroup.add(coil);
    });
  });
  const tackleBox = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.28, 0.34), tackleMat);
  tackleBox.position.set(-0.98, 0.26, 8.8); tackleBox.rotation.y = 0.28; dockGroup.add(tackleBox);
  const cooler = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.44, 0.48), new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.45 }));
  cooler.position.set(-0.92, 0.35, 7.6); cooler.rotation.y = -0.15; dockGroup.add(cooler);
  const spareRod = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.028, 2.45, 6), ropeMat);
  spareRod.position.set(1.12, 1.24, 10.35); spareRod.rotation.z = -0.18; spareRod.rotation.x = -0.14; dockGroup.add(spareRod);

  scene.add(dockGroup);

  // 3. Walk-In Furnished Timber Creek Log Cabin (-78, -68) — Full Round-Log Interior!
  const cabinGroup = new THREE.Group();
  cabinGroup.position.set(cabinInfo.x, cabinInfo.y, cabinInfo.z);
  cabinGroup.rotation.y = cabinInfo.rotY ?? 0.55;
  const addCab = landmarkAdd(cabinGroup);

  // Raised timber floor + covered front porch + stone foundation + front entry step
  const cabFloor = addCab(new THREE.Mesh(new THREE.BoxGeometry(8.0, 0.34, 8.6), plankMat));
  cabFloor.position.set(0, 0.17, 1.15);
  const cabBase = addCab(new THREE.Mesh(new THREE.BoxGeometry(7.8, 1.4, 8.4), stoneMat));
  cabBase.position.set(0, -0.7, 1.15);
  const entryStep = addCab(new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.2, 0.9), plankMat));
  entryStep.position.set(0, 0.1, 5.85);

  // Helper to build authentic stacked horizontal round log wall segments (zero blocky walls!)
  const addLogSegment = (x, z, len, yStart, yEnd, alongZ = false) => {
    const step = 0.36;
    for (let ly = yStart; ly <= yEnd + 0.01; ly += step) {
      const log = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, len, 10), logMat));
      log.position.set(x, ly, z);
      if (alongZ) log.rotation.x = Math.PI / 2;
      else log.rotation.z = Math.PI / 2;
    }
  };

  // Back wall (Z = -3.0, solid stacked round logs)
  addLogSegment(0, -3.0, 8.2, 0.52, 3.4, false);

  // Left (X = -3.8) & Right (X = +3.8) walls with open shooting/viewing windows (Z in [-1.05, +1.05], Y in [1.35, 2.45])
  [-3.8, 3.8].forEach(wx => {
    addLogSegment(wx, 0, 6.5, 0.52, 1.24, true); // lower sill logs
    addLogSegment(wx, 0, 6.5, 2.68, 3.4, true);  // upper header logs
    addLogSegment(wx, -2.05, 2.25, 1.6, 2.32, true); // rear pier
    addLogSegment(wx, 2.05, 2.25, 1.6, 2.32, true);  // front pier
    // Smooth wooden window trim & sill
    const sill = addCab(new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.1, 2.0), darkLogMat));
    sill.position.set(wx, 1.4, 0);
  });

  // Front wall (Z = +3.0) with WIDE open walk-in doorway (X in [-1.25, +1.25]) & two open front windows!
  addLogSegment(0, 3.0, 8.2, 2.68, 3.4, false); // top header logs over doorway & windows
  // Front-left section (X in [-3.8, -1.25]) & front-right section (X in [+1.25, +3.8])
  [-1, 1].forEach(side => {
    addLogSegment(side * 2.55, 3.0, 2.75, 0.52, 1.24, false); // below front window
    addLogSegment(side * 3.42, 3.0, 0.95, 1.6, 2.32, false);  // outer corner post logs
    addLogSegment(side * 1.56, 3.0, 0.65, 1.6, 2.32, false);  // doorway jamb logs
    const fsill = addCab(new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.1, 0.46), darkLogMat));
    fsill.position.set(side * 2.45, 1.4, 3.0);
  });
  // Doorframe jambs + propped-open rustic wooden cabin door swinging inside!
  [-1.24, 1.24].forEach(jx => {
    const jamb = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 2.35, 8), darkLogMat));
    jamb.position.set(jx, 1.5, 3.0);
  });
  const openDoor = addCab(new THREE.Mesh(new THREE.BoxGeometry(1.18, 2.18, 0.1), plankMat));
  openDoor.position.set(-1.55, 1.44, 2.32);
  openDoor.rotation.y = 1.22; // swung welcomingly open inward!

  // Covered front porch round pillars, rustic porch railings & warm porch lantern
  [-3.7, 3.7].forEach(px => {
    const pPost = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 3.45, 10), darkLogMat));
    pPost.position.set(px, 2.02, 5.15);
  });
  [-2.55, 2.55].forEach(rx => {
    const pRail = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.3, 8), logMat));
    pRail.rotation.z = Math.PI / 2;
    pRail.position.set(rx, 1.22, 5.15);
  });
  const porchLantern = addCab(new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), glowMat));
  porchLantern.position.set(1.65, 2.75, 4.95);
  // Handcrafted Cabin Exterior Details: Forest-green wooden shutters, birch porch firewood & rustic antler arch!
  const shutterMat = new THREE.MeshStandardMaterial({ color: 0x244731, roughness: 0.82 });
  const birchMat = new THREE.MeshStandardMaterial({ color: 0xe7dfd1, roughness: 0.88 });
  const porchAntMat = new THREE.MeshStandardMaterial({ color: 0xdfd1b8, roughness: 0.62 });
  [-1, 1].forEach(side => {
    // Front window shutters
    [-0.74, 0.74].forEach(shOff => {
      const sh = addCab(new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.16, 0.07), shutterMat));
      sh.position.set(side * 2.45 + shOff, 1.98, 3.22);
    });
    // Side window shutters
    [-1.18, 1.18].forEach(szOff => {
      const sh = addCab(new THREE.Mesh(new THREE.BoxGeometry(0.07, 1.16, 0.36), shutterMat));
      sh.position.set(side * 4.02, 1.98, szOff);
    });
    // Rustic crossed-antler lodge arch over the front porch entry
    const archBeam = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.052, 1.35, 7), porchAntMat));
    archBeam.position.set(side * 0.56, 3.16, 5.18);
    archBeam.rotation.z = -side * 1.05;
    const archTine = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.03, 0.44, 6), porchAntMat));
    archTine.position.set(side * 0.92, 3.44, 5.18);
    archTine.rotation.z = -side * 0.25;
  });
  for (let i = 0; i < 6; i++) {
    const bLog = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.085, 0.78, 7), birchMat));
    bLog.rotation.x = Math.PI / 2;
    bLog.position.set(-2.95 + (i % 3) * 0.19, 0.42 + Math.floor(i / 3) * 0.16, 4.15);
  }

  // Pitched A-frame timber shingle roof extending smoothly over cabin & front porch!
  const roofSlopeAngle = 0.48;
  [-1, 1].forEach(side => {
    const panel = addCab(new THREE.Mesh(new THREE.BoxGeometry(4.85, 0.22, 9.6), roofMat));
    panel.position.set(side * 2.15, 4.48, 1.2);
    panel.rotation.z = -side * roofSlopeAngle;
  });
  const ridgeBeam = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 9.8, 10), darkLogMat));
  ridgeBeam.rotation.x = Math.PI / 2;
  ridgeBeam.position.set(0, 5.55, 1.2);
  // Gable end triangles (front & back) + exposed interior ceiling rafters
  [-3.0, 3.0].forEach(gz => {
    for (let gy = 0; gy < 4; gy++) {
      const gw = 7.4 - gy * 1.75;
      const glog = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, gw, 8), logMat));
      glog.rotation.z = Math.PI / 2;
      glog.position.set(0, 3.76 + gy * 0.36, gz);
    }
  });
  [-1.2, 0.6, 2.4, 4.2].forEach(rz => {
    const rafter = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 7.6, 8), darkLogMat));
    rafter.rotation.z = Math.PI / 2;
    rafter.position.set(0, 3.45, rz);
  });

  // === Cozy Furnished Interior ===
  // 1. Stone Fireplace & Chimneystack on back wall with live flickering fire!
  const hearthBase = addCab(new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.26, 1.05), stoneMat));
  hearthBase.position.set(0, 0.44, -2.42);
  const hearthBack = addCab(new THREE.Mesh(new THREE.BoxGeometry(1.9, 2.3, 0.42), stoneMat));
  hearthBack.position.set(0, 1.55, -2.72);
  [-0.78, 0.78].forEach(sx => {
    const sideSt = addCab(new THREE.Mesh(new THREE.BoxGeometry(0.38, 1.65, 0.85), stoneMat));
    sideSt.position.set(sx, 1.25, -2.48);
  });
  const mantle = addCab(new THREE.Mesh(new THREE.BoxGeometry(2.25, 0.22, 0.96), darkLogMat));
  mantle.position.set(0, 2.15, -2.46);
  const chimney = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.65, 4.8, 8), stoneMat));
  chimney.position.set(0, 4.5, -2.55);
  // Fireplace logs + animated flames + warm healing interior glow!
  for (let i = 0; i < 3; i++) {
    const fLog = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.85, 7), darkLogMat));
    fLog.position.set(0, 0.65, -2.42);
    fLog.rotation.z = Math.PI / 2 - 0.16;
    fLog.rotation.y = (i - 1) * 0.42;
  }
  [0xff6b00, 0xffaa00, 0xffe066].forEach((col, i) => {
    const fl = new THREE.Mesh(new THREE.ConeGeometry(0.24 - i * 0.05, 0.72 - i * 0.1, 7), new THREE.MeshBasicMaterial({ color: col }));
    fl.position.set((i - 1) * 0.1, 0.9, -2.42);
    cabinGroup.add(fl);
    campfireFlames.push(fl);
  });
  const cabinFireLight = new THREE.PointLight(0xff9b42, 3.6, 22, 1.6);
  cabinFireLight.position.set(0, 1.5, -1.65);
  cabinGroup.add(cabinFireLight);

  // Trophy antlers mounted above the fireplace mantle
  const plaque = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.08, 10), darkLogMat));
  plaque.rotation.x = Math.PI / 2;
  plaque.position.set(0, 2.75, -2.48);
  const antMat = new THREE.MeshStandardMaterial({ color: 0xdfd1b8, roughness: 0.62 });
  [-1, 1].forEach(side => {
    const aMain = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.04, 0.72, 7), antMat));
    aMain.position.set(side * 0.28, 2.95, -2.36);
    aMain.rotation.z = -side * 0.75;
    const aTine = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.028, 0.36, 6), antMat));
    aTine.position.set(side * 0.45, 3.16, -2.32);
    aTine.rotation.z = -side * 0.15;
  });

  // 2. Woven Bearskin / Hearth Rug in front of the fire
  const rugMat = new THREE.MeshStandardMaterial({ color: 0x7c2d12, roughness: 0.95 });
  const rug = addCab(new THREE.Mesh(new THREE.CylinderGeometry(1.18, 1.22, 0.04, 16), rugMat));
  rug.scale.set(1.25, 1, 0.82);
  rug.position.set(0, 0.36, -0.75);

  // 3. Rustic Timber Table, Log Stools & Glowing Oil Lantern (left side of interior)
  const tableTop = addCab(new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.12, 1.15), plankMat));
  tableTop.position.set(-2.1, 1.16, 0.15);
  [[-0.78, -0.45], [0.78, -0.45], [-0.78, 0.45], [0.78, 0.45]].forEach(([lx, lz]) => {
    const leg = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.82, 7), darkLogMat));
    leg.position.set(-2.1 + lx, 0.75, 0.15 + lz);
  });
  const tableLamp = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 0.26, 10), glowMat));
  tableLamp.position.set(-1.95, 1.35, 0.08);
  [[-2.1, 1.12], [-2.1, -0.82]].forEach(([sx, sz]) => {
    const stool = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.27, 0.56, 10), logMat));
    stool.position.set(sx, 0.62, sz);
  });

  // 4. Cozy Hunter's Cot / Bunk Bed with Blanket & Pillow (right-back corner)
  const bedFrame = addCab(new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.36, 2.3), darkLogMat));
  bedFrame.position.set(2.65, 0.62, -1.45);
  const mattress = addCab(new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.2, 2.15), new THREE.MeshStandardMaterial({ color: 0xe7e0d2, roughness: 0.92 })));
  mattress.position.set(2.65, 0.88, -1.45);
  const blanket = addCab(new THREE.Mesh(new THREE.BoxGeometry(1.28, 0.22, 1.48), new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.9 })));
  blanket.position.set(2.65, 0.9, -1.12);
  const pillow = addCab(new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.48, 6, 10), new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.88 })));
  pillow.rotation.z = Math.PI / 2;
  pillow.position.set(2.65, 1.04, -2.22);

  // 5. Stacked Firewood Pile & Wall Rifle Display Rack
  for (let i = 0; i < 5; i++) {
    const fw = addCab(new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.09, 0.72, 7), logMat));
    fw.rotation.x = Math.PI / 2;
    fw.position.set(-1.85 + (i % 3) * 0.19, 0.44 + Math.floor(i / 3) * 0.16, -2.42);
  }
  const rackRifle = buildHuntingRifleMesh();
  rackRifle.position.set(3.46, 1.72, 1.55);
  rackRifle.rotation.y = Math.PI / 2;
  rackRifle.scale.setScalar(1.2);
  cabinGroup.add(rackRifle);

  // 6. Trophy Lodge Wall inside Timber Creek Cabin (unlocks 3D mounts as you harvest big game!)
  window.__cabinTrophies = {};
  const trophyDefs = [
    { key: 'golden_stag', x: -2.4, y: 2.35, z: -2.74, ry: 0, col: 0xfde047 },
    { key: 'bear', x: 2.4, y: 2.35, z: -2.74, ry: 0, col: 0x5c3c24 },
    { key: 'moose', x: -3.52, y: 2.35, z: -1.65, ry: Math.PI / 2, col: 0x3b2a1e },
    { key: 'deer', x: -3.52, y: 2.35, z: 1.65, ry: Math.PI / 2, col: 0x9b683e },
    { key: 'golden_koi', x: 3.52, y: 2.35, z: -1.65, ry: -Math.PI / 2, col: 0xfacc15 }
  ];
  trophyDefs.forEach(td => {
    const tg = new THREE.Group();
    tg.position.set(td.x, td.y, td.z);
    tg.rotation.y = td.ry;
    const shield = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.24, 0.08, 8), darkLogMat);
    shield.rotation.x = Math.PI / 2; tg.add(shield);
    const mount = new THREE.Group();
    if (td.key === 'golden_koi') {
      const fish = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.42, 6, 10), new THREE.MeshStandardMaterial({ color: 0xfacc15, metalness: 0.65, roughness: 0.25 }));
      fish.rotation.z = Math.PI / 2; fish.position.z = 0.14; mount.add(fish);
    } else {
      const bust = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), new THREE.MeshStandardMaterial({ color: td.col, roughness: 0.6, metalness: td.key === 'golden_stag' ? 0.55 : 0.1 }));
      bust.scale.set(0.85, 0.95, 1.3); bust.position.z = 0.18; mount.add(bust);
      if (td.key === 'golden_stag' || td.key === 'moose' || td.key === 'deer') {
        const aCol = td.key === 'golden_stag' ? 0xfef08a : 0xdfd1b8;
        const aM = new THREE.MeshStandardMaterial({ color: aCol, roughness: 0.45, metalness: td.key === 'golden_stag' ? 0.7 : 0.1 });
        [-1, 1].forEach(s => {
          const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.032, 0.56, 6), aM);
          beam.position.set(s * 0.22, 0.22, 0.16); beam.rotation.z = -s * 0.65; mount.add(beam);
        });
      }
    }
    mount.visible = false;
    tg.add(mount);
    cabinGroup.add(tg);
    window.__cabinTrophies[td.key] = mount;
  });

  scene.add(cabinGroup);
  mapLandmarkSnaps.push({ obj: cabinGroup, x: cabinInfo.x, z: cabinInfo.z, yOff: 0, dataObj: cabinInfo });

  // 4. Eagle Peak Lookout (96, 80) — High alpine sniper platform & fluttering flag
  const peakGroup = new THREE.Group();
  peakGroup.position.set(peakInfo.x, peakInfo.y, peakInfo.z);
  const peakDeck = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.45, 6.2), plankMat);
  peakDeck.position.y = 0.22; peakDeck.receiveShadow = true; peakGroup.add(peakDeck);
  const flagPole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 6.2, 6), logMat);
  flagPole.position.set(-2.6, 3.1, -2.6); peakGroup.add(flagPole);
  peakFlagMesh = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.1, 0.06), new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.7 }));
  peakFlagMesh.position.set(-1.55, 5.5, -2.6); peakGroup.add(peakFlagMesh);
  const beaconFire = new THREE.Mesh(new THREE.ConeGeometry(0.45, 1.15, 5), new THREE.MeshBasicMaterial({ color: 0xffaa00 }));
  beaconFire.position.set(2.2, 0.85, 2.2); peakGroup.add(beaconFire);
  scene.add(peakGroup);
  mapLandmarkSnaps.push({ obj: peakGroup, x: peakInfo.x, z: peakInfo.z, yOff: 0, dataObj: peakInfo });

  // 5. Whispering Stone Ruins (-90, 74) — Ancient mossy stone circle & glowing fireflies
  const ruinsGroup = new THREE.Group();
  ruinsGroup.position.set(ruinsInfo.x, ruinsInfo.y, ruinsInfo.z);
  const runeStoneMat = new THREE.MeshStandardMaterial({ color: 0x5f6b64, roughness: 0.94, flatShading: true });
  const runeGlowMat = new THREE.MeshBasicMaterial({ color: 0x34d399 });
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const h = 3.2 + (i % 3) * 1.1;
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(1.15, h, 0.95), runeStoneMat);
    pillar.position.set(Math.cos(a) * 9.5, h / 2 - 0.2, Math.sin(a) * 9.5);
    pillar.rotation.y = -a; pillar.rotation.z = (i % 2 === 0 ? 0.07 : -0.05);
    pillar.castShadow = true; pillar.receiveShadow = true;
    ruinsGroup.add(pillar);
    if (i % 2 === 0) {
      const rune = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.75, 0.12), runeGlowMat);
      rune.position.set(Math.cos(a) * 8.95, h * 0.55, Math.sin(a) * 8.95);
      rune.rotation.y = -a;
      ruinsGroup.add(rune);
    }
  }
  const altar = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2.1, 0.9, 7), runeStoneMat);
  altar.position.y = 0.45; ruinsGroup.add(altar);
  scene.add(ruinsGroup);
  mapLandmarkSnaps.push({ obj: ruinsGroup, x: ruinsInfo.x, z: ruinsInfo.z, yOff: 0, dataObj: ruinsInfo });

  const ffGeo = new THREE.SphereGeometry(0.08, 5, 5);
  const ffMat = new THREE.MeshBasicMaterial({ color: 0x6ee7b7 });
  for (let i = 0; i < 14; i++) {
    const ff = new THREE.Mesh(ffGeo, ffMat);
    scene.add(ff);
    ruinFireflies.push({ mesh: ff, phase: i * 1.1, radius: 2 + (i % 7) * 1.4, height: 1.2 + (i % 4) * 0.9 });
  }
}

// ============================================================================
// FUN WORLD ATTRACTIONS: 4 Rideable Canopy Ziplines + Target Shooting Range!
// ============================================================================
const ZIPLINES = [];
const shootingTargets = [];
{
  const cableMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.85, roughness: 0.35 });
  const zipPostMat = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x6b472a, roughness: 0.9 });
  const pulleyMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.7, metalness: 0.6, roughness: 0.25 });

  const campTw = huntingTowersList[0] || towerInfo;
  const northTw = huntingTowersList[1] || { x: -56, y: T.getHeight(-56, -48), z: -48, deckH: 5.3 };
  const campTh = treehousesList[0] || { x: 22, y: T.getHeight(22, 24), z: 24, deckH: 4.8 };
  const pondTh = treehousesList[1] || { x: 68, y: T.getHeight(68, -16), z: -16, deckH: 5.0 };

  const zipDefs = [
    {
      name: 'Eagle Peak Mega-Zipline',
      start: new THREE.Vector3(peakInfo.x - 1.5, peakInfo.y + 3.4, peakInfo.z - 1.5),
      end: new THREE.Vector3(24, T.getHeight(24, 24) + 2.6, 24)
    },
    {
      name: 'Camp Tower Meadow Zip',
      start: new THREE.Vector3(campTw.x + 1.4, campTw.y + (campTw.deckH || 5.1) + 2.5, campTw.z - 1.4),
      end: new THREE.Vector3(26, T.getHeight(26, -10) + 2.6, -10)
    },
    {
      name: 'Pondside Canopy Zipline',
      start: new THREE.Vector3(pondTh.x - 2.0, pondTh.y + (pondTh.deckH || 5.4) + 2.6, pondTh.z + 1.0),
      end: new THREE.Vector3(campTh.x + 1.5, campTh.y + (campTh.deckH || 5.0) + 2.2, campTh.z - 1.0)
    },
    {
      name: 'Timber Creek Express Zip',
      start: new THREE.Vector3(northTw.x + 1.2, northTw.y + (northTw.deckH || 5.5) + 2.6, northTw.z + 1.2),
      end: new THREE.Vector3(-24, T.getHeight(-24, -16) + 2.6, -16)
    }
  ];

  zipDefs.forEach(zd => {
    const dir = new THREE.Vector3().subVectors(zd.end, zd.start);
    const len = dir.length();
    const mid = new THREE.Vector3().addVectors(zd.start, zd.end).multiplyScalar(0.5);
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, len, 6), cableMat);
    cable.position.copy(mid);
    cable.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    scene.add(cable);

    // Timber launch & landing anchor posts + glowing sky-blue trolley ring
    [zd.start, zd.end].forEach((pt, idx) => {
      const groundY = T.getHeight(pt.x, pt.z);
      const postH = Math.max(2.6, pt.y - groundY + 0.8);
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.17, postH, 8), zipPostMat);
      post.position.set(pt.x, pt.y - postH / 2 + 0.3, pt.z);
      post.castShadow = true;
      scene.add(post);
      if (idx === 0) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.07, 8, 16), pulleyMat);
        ring.position.copy(pt).add(new THREE.Vector3(0, -0.25, 0));
        ring.lookAt(zd.end);
        scene.add(ring);
      }
    });
    ZIPLINES.push({ ...zd, length: len });
  });

  // Camp Target Shooting Range (5 swinging AR500 steel bullseye gongs east of Hunter's Camp!)
  const bullCanvas = document.createElement('canvas');
  bullCanvas.width = 256; bullCanvas.height = 256;
  const bctx = bullCanvas.getContext('2d');
  const rings = [
    { r: 126, c: '#f8fafc' }, { r: 102, c: '#1e293b' },
    { r: 78, c: '#f8fafc' }, { r: 52, c: '#dc2626' }, { r: 26, c: '#fde047' }
  ];
  rings.forEach(rg => {
    bctx.fillStyle = rg.c;
    bctx.beginPath(); bctx.arc(128, 128, rg.r, 0, Math.PI * 2); bctx.fill();
  });
  const bullTex = new THREE.CanvasTexture(bullCanvas);
  const plateMat = new THREE.MeshStandardMaterial({ map: bullTex, roughness: 0.45, metalness: 0.4 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.4 });

  const rangeSpots = [
    { x: 36, z: 10, rotY: -1.45 },
    { x: 56, z: 14, rotY: -1.42 },
    { x: 82, z: 20, rotY: -1.38 },
    { x: 112, z: 28, rotY: -1.36 },
    { x: 150, z: 36, rotY: -1.34 }
  ];
  rangeSpots.forEach((sp, idx) => {
    const gy = T.getHeight(sp.x, sp.z);
    const g = new THREE.Group();
    g.position.set(sp.x, gy, sp.z);
    g.rotation.y = sp.rotY;

    // Rustic timber A-frame stand
    [-0.95, 0.95].forEach(lx => {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.08, 2.3, 8), zipPostMat);
      leg.position.set(lx, 1.05, 0);
      leg.castShadow = true;
      g.add(leg);
    });
    const crossbar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.1, 8), zipPostMat);
    crossbar.rotation.z = Math.PI / 2;
    crossbar.position.y = 2.08;
    g.add(crossbar);

    // Hinged swinging steel bullseye disc
    const pivot = new THREE.Group();
    pivot.position.set(0, 2.05, 0);
    [-0.28, 0.28].forEach(cx => {
      const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.5, 5), rimMat);
      chain.position.set(cx, -0.25, 0);
      pivot.add(chain);
    });
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.68, 0.07, 22), [rimMat, plateMat, plateMat]);
    disc.rotation.x = Math.PI / 2;
    disc.position.y = -0.82;
    disc.castShadow = true;
    disc.userData.targetIdx = idx;
    pivot.add(disc);
    g.add(pivot);
    scene.add(g);

    shootingTargets.push({
      idx, group: g, pivot, disc,
      swingAngle: 0, swingVel: 0,
      worldCenter: new THREE.Vector3(sp.x, gy + 1.23, sp.z)
    });
  });
}

// ============================================================================
// MORE FUN: Driveable Pond Rowboat + 3 ATV Stunt Ramps + 3 Thermal Geysers!
// ============================================================================
const STUNT_RAMPS = [];
const GEYSERS = [];
const fireworks = [];
const pondBoat = {
  mesh: new THREE.Group(),
  speed: 0, yaw: 0.72,
  x: 45.0, z: -55.0
};
{
  // 1. Realistic Smooth Carved Wooden Rowboat moored by Emerald Pond Dock!
  const hullMat = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x7c4b28, roughness: 0.85 });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0xa47148, roughness: 0.82 });
  const oarMat = new THREE.MeshStandardMaterial({ color: 0xc49a6c, roughness: 0.75 });
  const hull = new THREE.Mesh(new THREE.CapsuleGeometry(0.88, 2.3, 8, 16), hullMat);
  hull.rotation.x = Math.PI / 2;
  hull.scale.set(1.0, 1.0, 0.48);
  hull.position.y = 0.08;
  pondBoat.mesh.add(hull);
  [-0.5, 0.55].forEach(sz => {
    const bench = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.09, 0.38), seatMat);
    bench.position.set(0, 0.34, sz);
    pondBoat.mesh.add(bench);
  });
  [-0.86, 0.86].forEach(ox => {
    const oar = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.032, 2.1, 7), oarMat);
    oar.position.set(ox, 0.38, 0.15);
    oar.rotation.z = ox > 0 ? -1.15 : 1.15;
    oar.rotation.y = ox > 0 ? 0.25 : -0.25;
    pondBoat.mesh.add(oar);
  });
  pondBoat.mesh.position.set(pondBoat.x, T.WATER_LEVEL + 0.05, pondBoat.z);
  pondBoat.mesh.rotation.y = pondBoat.yaw;
  scene.add(pondBoat.mesh);

  // 2. Three Wooden ATV Stunt Jump Ramps (drive fast up them for BIG AIR!)
  const rampLogMat = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x6b472a, roughness: 0.92 });
  const rampDeckMat = new THREE.MeshStandardMaterial({ color: 0x9c6e44, roughness: 0.84 });
  const stripeMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
  const rampDefs = [
    { name: 'Meadow Mega-Ramp', x: 38, z: 36, rotY: -0.68, len: 9.2, width: 4.6, height: 2.9 },
    { name: 'Pond Cove Jump', x: 18, z: -50, rotY: 2.55, len: 8.4, width: 4.4, height: 2.6 },
    { name: 'Timber Ridge Ramp', x: -92, z: -68, rotY: 0.85, len: 9.0, width: 4.6, height: 2.85 }
  ];
  rampDefs.forEach(rd => {
    const gy = T.getHeight(rd.x, rd.z);
    const rg = new THREE.Group();
    rg.position.set(rd.x, gy, rd.z);
    rg.rotation.y = rd.rotY;
    const slopeLen = Math.hypot(rd.len, rd.height + 0.5);
    const slopeAng = Math.atan2(rd.height + 0.5, rd.len);
    const deck = new THREE.Mesh(new THREE.BoxGeometry(rd.width, 0.24, slopeLen), rampDeckMat);
    deck.position.set(0, (rd.height - 0.5) / 2, 0);
    deck.rotation.x = slopeAng;
    deck.receiveShadow = true;
    rg.add(deck);
    // Yellow stunt lip stripe at high takeoff edge (-Z in local space!)
    const lip = new THREE.Mesh(new THREE.BoxGeometry(rd.width + 0.04, 0.14, 0.42), stripeMat);
    lip.position.set(0, rd.height + 0.06, -rd.len / 2 + 0.2);
    rg.add(lip);
    // Sturdy log support posts under the high end & middle
    [-rd.width / 2 + 0.25, rd.width / 2 - 0.25].forEach(sx => {
      const hiPost = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, rd.height + 1.8, 8), rampLogMat);
      hiPost.position.set(sx, (rd.height - 1.8) / 2, -rd.len / 2 + 0.35);
      rg.add(hiPost);
      const midPost = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.17, rd.height * 0.5 + 1.6, 8), rampLogMat);
      midPost.position.set(sx, (rd.height * 0.5 - 1.6) / 2, 0);
      rg.add(midPost);
    });
    scene.add(rg);
    STUNT_RAMPS.push({ ...rd, y: gy });
  });

  // 3. Three Steaming Alpine Thermal Geysers (step on to launch 18m into the sky!)
  const geyserRockMat = new THREE.MeshStandardMaterial({ map: rockTex, color: 0x8e9390, roughness: 0.92 });
  const geyserPoolMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.82 });
  const geyserSpots = [
    { name: 'Camp Thermal Geyser', x: 0, z: 42 },
    { name: 'Emerald Hot Spring', x: 96, z: -116 },
    { name: 'Ruins Sky Geyser', x: -158, z: 126 }
  ];
  geyserSpots.forEach(gs => {
    const gy = T.getHeight(gs.x, gs.z);
    const gg = new THREE.Group();
    gg.position.set(gs.x, gy, gs.z);
    const mound = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 2.5, 0.85, 14), geyserRockMat);
    mound.position.y = 0.25; gg.add(mound);
    const pool = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.25, 0.15, 14), geyserPoolMat);
    pool.position.y = 0.66; gg.add(pool);
    scene.add(gg);
    GEYSERS.push({ ...gs, y: gy, mistTimer: 0 });
  });
}

// ============================================================================
// EVEN MORE FUN: Hang Glider + Hunting Dog (U) + Treasure Chests + Clay Skeet!
// ============================================================================
const chestsMap = new Map();
const clayDiscs = [];
let skeetWaveHits = 0;
let skeetWaveTotal = 0;
const SKEET_MACHINE = { x: 24.5, z: 10.0, y: T.getHeight(24.5, 10.0) };

// Build Clay Skeet Launcher Machine right at Hunter's Camp Shooting Range!
{
  const sg = new THREE.Group();
  sg.position.set(SKEET_MACHINE.x, SKEET_MACHINE.y, SKEET_MACHINE.z);
  const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 0.95, 10), new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.7, roughness: 0.4 }));
  stand.position.y = 0.48; sg.add(stand);
  const hopper = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 0.45, 12), new THREE.MeshStandardMaterial({ color: 0xea580c, roughness: 0.45 }));
  hopper.position.y = 1.12; sg.add(hopper);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.08, 0.95), new THREE.MeshStandardMaterial({ color: 0xfacc15, metalness: 0.5, roughness: 0.4 }));
  arm.position.set(0, 1.32, -0.35); arm.rotation.x = 0.35; sg.add(arm);
  scene.add(sg);
}

// 3D Swept-Wing Alpine Hang Glider (press Space in mid-air to deploy!)
const gliderMesh = new THREE.Group();
{
  const wingMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.55, side: THREE.DoubleSide });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.5, side: THREE.DoubleSide });
  const barMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.85, roughness: 0.25 });
  const wingGeo = new THREE.ConeGeometry(2.6, 2.3, 3);
  const wing = new THREE.Mesh(wingGeo, wingMat);
  wing.rotation.x = -Math.PI / 2;
  wing.scale.set(1.45, 1.0, 0.14);
  wing.position.set(0, 1.15, -0.15);
  gliderMesh.add(wing);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.05, 0.38), accentMat);
  stripe.position.set(0, 1.06, 0.28);
  gliderMesh.add(stripe);
  const keel = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.4, 8), barMat);
  keel.rotation.x = Math.PI / 2; keel.position.set(0, 1.02, -0.1);
  gliderMesh.add(keel);
  const ctrlBar = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.3, 8), barMat);
  ctrlBar.rotation.z = Math.PI / 2; ctrlBar.position.set(0, 0.12, -0.45);
  gliderMesh.add(ctrlBar);
  [-0.58, 0.58].forEach(sx => {
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.98, 6), barMat);
    strut.position.set(sx * 0.55, 0.58, -0.35);
    strut.rotation.z = sx > 0 ? 0.52 : -0.52;
    gliderMesh.add(strut);
  });
  gliderMesh.visible = false;
  scene.add(gliderMesh);
}

// Loyal Realistic 3D Hunting Dog Companion (Press U to call/whistle!)
const huntingDog = {
  active: false,
  mesh: new THREE.Group(),
  pos: new THREE.Vector3(2, T.getHeight(2, 3), 3),
  yaw: 0, speed: 0, animPhase: 0, barkTimer: 2.5, legs: [], tail: null
};
{
  const dogCoat = new THREE.MeshStandardMaterial({ map: furTex, color: 0xc88a45, roughness: 0.85 });
  const dogBelly = new THREE.MeshStandardMaterial({ map: furTex, color: 0xe6c38d, roughness: 0.9 });
  const noseMat = new THREE.MeshStandardMaterial({ color: 0x1c1917, roughness: 0.4 });
  const collarMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.5 });

  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.52, 8, 12), dogCoat);
  body.rotation.x = Math.PI / 2; body.position.set(0, 0.52, 0); body.castShadow = true;
  huntingDog.mesh.add(body);
  const chest = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), dogBelly);
  chest.position.set(0, 0.52, 0.24); huntingDog.mesh.add(chest);
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.032, 6, 12), collarMat);
  collar.rotation.x = Math.PI / 2 - 0.3; collar.position.set(0, 0.64, 0.34); huntingDog.mesh.add(collar);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 10), dogCoat);
  head.position.set(0, 0.74, 0.44); huntingDog.mesh.add(head);
  const snout = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.14, 6, 8), dogBelly);
  snout.rotation.x = Math.PI / 2; snout.position.set(0, 0.7, 0.58); huntingDog.mesh.add(snout);
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.038, 8, 6), noseMat);
  nose.position.set(0, 0.72, 0.68); huntingDog.mesh.add(nose);
  [-0.14, 0.14].forEach(ex => {
    const ear = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.14, 5, 8), dogCoat);
    ear.position.set(ex, 0.72, 0.4); ear.rotation.z = ex > 0 ? -0.35 : 0.35;
    huntingDog.mesh.add(ear);
  });
  const tailPivot = new THREE.Group();
  tailPivot.position.set(0, 0.58, -0.34);
  const tailMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.34, 6, 8), dogCoat);
  tailMesh.rotation.x = -0.8; tailMesh.position.set(0, 0.14, -0.14);
  tailPivot.add(tailMesh);
  huntingDog.mesh.add(tailPivot);
  huntingDog.tail = tailPivot;

  [[-0.12, 0.42, 0.24], [0.12, 0.42, 0.24], [-0.12, 0.42, -0.24], [0.12, 0.42, -0.24]].forEach(([lx, ly, lz]) => {
    const lp = new THREE.Group(); lp.position.set(lx, ly, lz);
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.32, 6, 8), dogCoat);
    leg.position.y = -0.2; lp.add(leg);
    huntingDog.mesh.add(lp);
    huntingDog.legs.push(lp);
  });
  huntingDog.mesh.visible = false;
  scene.add(huntingDog.mesh);
}

function buildChestMesh() {
  const g = new THREE.Group();
  const woodMat = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x6b3e1e, roughness: 0.85 });
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, metalness: 0.85, roughness: 0.25 });
  const base = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.55, 0.72), woodMat);
  base.position.y = 0.28; g.add(base);
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 1.05, 10, 1, false, 0, Math.PI), woodMat);
  lid.rotation.z = Math.PI / 2; lid.position.y = 0.55; g.add(lid);
  [-0.36, 0.36].forEach(bx => {
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.62, 0.76), goldMat);
    band.position.set(bx, 0.34, 0); g.add(band);
  });
  const lock = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.22, 0.08), goldMat);
  lock.position.set(0, 0.48, 0.37); g.add(lock);
  const shimmer = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), new THREE.MeshBasicMaterial({ color: 0xfef08a }));
  shimmer.position.y = 1.18; g.add(shimmer);
  g.userData.shimmer = shimmer;
  return g;
}

function upsertChestClient(cData) {
  let entry = chestsMap.get(cData.id);
  if (!entry) {
    const mesh = buildChestMesh();
    mesh.position.set(cData.x, cData.y, cData.z);
    mesh.visible = !!cData.alive;
    scene.add(mesh);
    entry = { data: { ...cData }, mesh };
    chestsMap.set(cData.id, entry);
  } else {
    entry.data = { ...cData };
    entry.mesh.position.set(cData.x, cData.y, cData.z);
    entry.mesh.visible = !!cData.alive;
  }
}

function launchClaySkeetBurst() {
  skeetWaveHits = 0;
  skeetWaveTotal = 3;
  showScorePopup('🟠 PULL! 3 CLAY SKEETS LAUNCHING — BLAST THEM OUT OF THE SKY!');
  for (let i = 0; i < 3; i++) {
    setTimeout(() => {
      if (!state.joined) return;
      sound.playClayLaunch();
      const id = `clay_${Date.now()}_${i}`;
      const disc = new THREE.Mesh(
        new THREE.CylinderGeometry(0.36, 0.36, 0.09, 14),
        new THREE.MeshBasicMaterial({ color: 0xf97316 })
      );
      disc.position.set(SKEET_MACHINE.x, SKEET_MACHINE.y + 1.5, SKEET_MACHINE.z);
      disc.userData.clayId = id;
      scene.add(disc);
      const angle = 0.08 + (i - 1) * 0.28 + (Math.random() - 0.5) * 0.14;
      const spd = 16.5 + Math.random() * 4.0;
      clayDiscs.push({
        id, mesh: disc, alive: true, life: 4.5,
        vel: new THREE.Vector3(Math.cos(angle) * spd, 12.5 + Math.random() * 2.5, Math.sin(angle) * spd)
      });
    }, i * 1100);
  }
}

// ============================================================================
// ULTIMATE EXPANSION: Waterfall Crystal Cave, Wild Horses, Hot Air Balloon,
// Off-Road Race Track, Grappling Hook, Thermal Vision & Rocky Mountain Map!
// ============================================================================
const wildHorses = [];
const RACE_CHECKPOINTS = [];
let waterfallMesh = null;
const hotAirBalloon = {
  mesh: new THREE.Group(),
  flame: null,
  x: -26, y: T.getHeight(-26, -22), z: -22,
  velY: 0, homeX: -26, homeZ: -22
};

// 1. Hidden Walk-In Mountain Cave & Rushing Waterfall (-48, 38)
{
  const caveInfo = worldObjects.cave || { x: -48, z: 38, y: T.getHeight(-48, 38) };
  const cg = new THREE.Group();
  cg.position.set(caveInfo.x, caveInfo.y, caveInfo.z);
  const cliffMat = new THREE.MeshStandardMaterial({ map: rockTex, color: 0x5c6368, roughness: 0.94 });
  const darkRockMat = new THREE.MeshStandardMaterial({ map: rockTex, color: 0x3f454a, roughness: 0.96 });
  const boulderGeo = new THREE.IcosahedronGeometry(1.0, 2);

  // Sculpted natural granite cavern walls, arched roof & cliff overhang (wide open walk-in mouth at -Z!)
  const archRocks = [
    [-5.2, 2.2, 0.5, 3.2, 3.6, 5.2], [5.2, 2.2, 0.5, 3.2, 3.6, 5.2],
    [-4.8, 3.4, 5.2, 3.4, 4.2, 3.6], [4.8, 3.4, 5.2, 3.4, 4.2, 3.6],
    [0, 3.2, 7.6, 5.8, 4.4, 2.8],     // deep rear cave wall
    [0, 6.4, 2.8, 6.2, 2.6, 5.8],     // towering cavern roof arch
    [-2.8, 5.6, -1.8, 2.8, 2.2, 2.4], [2.8, 5.6, -1.8, 2.8, 2.2, 2.4],
    [0, 7.8, -1.6, 4.6, 2.0, 2.5]     // waterfall cliff lip!
  ];
  archRocks.forEach(([rx, ry, rz, sx, sy, sz], i) => {
    const b = new THREE.Mesh(boulderGeo, i % 2 === 0 ? cliffMat : darkRockMat);
    b.position.set(rx, ry, rz); b.scale.set(sx, sy, sz); b.rotation.set(i * 0.4, i * 0.9, i * 0.2);
    b.receiveShadow = true; cg.add(b);
  });

  // Shimmering Translucent Waterfall Curtain cascading over the cave entrance!
  const wfCanvas = document.createElement('canvas');
  wfCanvas.width = 128; wfCanvas.height = 256;
  const wctx = wfCanvas.getContext('2d');
  const grad = wctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, 'rgba(224, 242, 254, 0.85)');
  grad.addColorStop(0.5, 'rgba(56, 189, 248, 0.55)');
  grad.addColorStop(1, 'rgba(240, 249, 255, 0.9)');
  wctx.fillStyle = grad; wctx.fillRect(0, 0, 128, 256);
  for (let i = 0; i < 40; i++) {
    wctx.fillStyle = 'rgba(255,255,255,0.45)';
    wctx.fillRect((i * 19) % 124, (i * 37) % 240, 3, 28 + (i % 5) * 10);
  }
  const wfTex = new THREE.CanvasTexture(wfCanvas);
  wfTex.wrapS = wfTex.wrapT = THREE.RepeatWrapping;
  waterfallMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(5.6, 7.2),
    new THREE.MeshBasicMaterial({ map: wfTex, transparent: true, opacity: 0.72, side: THREE.DoubleSide })
  );
  waterfallMesh.position.set(0, 3.6, -2.85);
  cg.add(waterfallMesh);

  // Shallow misty turquoise plunge pool in front of the waterfall
  const wfPool = new THREE.Mesh(
    new THREE.CircleGeometry(4.4, 20),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.52 })
  );
  wfPool.rotation.x = -Math.PI / 2; wfPool.position.set(0, 0.08, -3.5);
  cg.add(wfPool);

  // 7 Glowing Amethyst & Cyan Cave Crystals inside the secret chamber (zero PointLights!)
  const cryCols = [0x38bdf8, 0xc084fc, 0x22d3ee, 0xe879f9, 0x34d399];
  [[-2.8, 0.7, 2.4], [2.7, 0.8, 2.8], [-2.2, 0.9, 5.0], [2.4, 0.7, 5.2], [0, 1.0, 5.8], [-3.1, 2.2, 3.6], [3.0, 2.1, 4.1]].forEach(([cx, cy, cz], idx) => {
    const cry = new THREE.Mesh(new THREE.OctahedronGeometry(0.45 + (idx % 3) * 0.14, 0), new THREE.MeshBasicMaterial({ color: cryCols[idx % cryCols.length] }));
    cry.scale.set(0.55, 1.7, 0.55);
    cry.position.set(cx, cy, cz);
    cry.rotation.set((idx % 2 ? 0.25 : -0.2), idx * 0.8, (idx % 3 - 1) * 0.25);
    cg.add(cry);
  });

  scene.add(cg);
  mapLandmarkSnaps.push({ obj: cg, x: caveInfo.x, z: caveInfo.z, yOff: 0, dataObj: caveInfo });
}

// 2. Three Rideable Wild Horses (Smooth Organic 3D Models — Press E to Mount & Gallop!)
function buildHorseMesh(coatHex, maneHex) {
  const root = new THREE.Group();
  const coatMat = new THREE.MeshStandardMaterial({ map: furTex, color: coatHex, roughness: 0.8 });
  const maneMat = new THREE.MeshStandardMaterial({ color: maneHex, roughness: 0.9 });
  const hoofMat = new THREE.MeshStandardMaterial({ color: 0x1c1917, roughness: 0.55 });
  const saddleMat = new THREE.MeshStandardMaterial({ color: 0x4a2c18, roughness: 0.75 });

  // Horse faces -Z in local space!
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.42, 1.15, 8, 14), coatMat);
  torso.rotation.x = Math.PI / 2; torso.position.set(0, 1.32, 0); torso.castShadow = true; root.add(torso);
  const saddle = new THREE.Mesh(new THREE.CapsuleGeometry(0.44, 0.44, 6, 10), saddleMat);
  saddle.rotation.x = Math.PI / 2; saddle.scale.set(1.02, 1.0, 0.55); saddle.position.set(0, 1.56, 0.04); root.add(saddle);

  const neck = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.65, 6, 10), coatMat);
  neck.position.set(0, 1.78, -0.78); neck.rotation.x = 0.55; root.add(neck);
  const mane = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.68, 5, 8), maneMat);
  mane.position.set(0, 1.9, -0.64); mane.rotation.x = 0.55; root.add(mane);
  const head = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.42, 6, 10), coatMat);
  head.position.set(0, 2.08, -1.16); head.rotation.x = -0.95; root.add(head);
  [-0.1, 0.1].forEach(ex => {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.16, 6), coatMat);
    ear.position.set(ex, 2.28, -0.98); root.add(ear);
  });

  const tail = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.68, 5, 8), maneMat);
  tail.position.set(0, 1.18, 0.94); tail.rotation.x = 0.32; root.add(tail);

  const legs = [];
  [[-0.24, 1.05, -0.58], [0.24, 1.05, -0.58], [-0.24, 1.05, 0.58], [0.24, 1.05, 0.58]].forEach(([lx, ly, lz]) => {
    const lp = new THREE.Group(); lp.position.set(lx, ly, lz);
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.065, 0.98, 8), coatMat);
    leg.position.y = -0.49; lp.add(leg);
    const hoof = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.12, 8), hoofMat);
    hoof.position.y = -1.0; lp.add(hoof);
    root.add(lp); legs.push(lp);
  });
  return { root, legs, tail };
}
{
  const horseDefs = [
    { name: 'Chestnut Stallion', coat: 0x7c3f1d, mane: 0x26150c, x: 26, z: -18 },
    { name: 'Palomino Mustang', coat: 0xd4a359, mane: 0xf8f1dc, x: -88, z: -52 },
    { name: 'Alpine Dapple Grey', coat: 0x9ca3af, mane: 0x374151, x: 108, z: 42 }
  ];
  horseDefs.forEach(hd => {
    const built = buildHorseMesh(hd.coat, hd.mane);
    const gy = T.getHeight(hd.x, hd.z);
    built.root.position.set(hd.x, gy, hd.z);
    scene.add(built.root);
    wildHorses.push({
      ...hd, y: gy, yaw: Math.random() * Math.PI * 2, speed: 0, velY: 0,
      mesh: built.root, legs: built.legs, tail: built.tail,
      targetX: hd.x, targetZ: hd.z, wanderTimer: 2 + Math.random() * 4, animPhase: 0, stepAccum: 0
    });
  });
}

// 3. Flyable Hot Air Balloon moored near Hunter's Camp (-14, -10)!
{
  const bg = hotAirBalloon.mesh;
  const basketMat = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x9a6b3e, roughness: 0.9 });
  const ropeMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.7, roughness: 0.4 });

  // Woven wicker basket (open top so you stand right inside!)
  const bFloor = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.18, 2.1), basketMat);
  bFloor.position.y = 0.09; bg.add(bFloor);
  [[0, 0.62, 1.0, 2.1, 1.05, 0.12], [0, 0.62, -1.0, 2.1, 1.05, 0.12], [1.0, 0.62, 0, 0.12, 1.05, 2.1], [-1.0, 0.62, 0, 0.12, 1.05, 2.1]].forEach(([wx, wy, wz, sx, sy, sz]) => {
    const w = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), basketMat);
    w.position.set(wx, wy, wz); bg.add(w);
  });
  [[-0.95, -0.95], [0.95, -0.95], [-0.95, 0.95], [0.95, 0.95]].forEach(([rx, rz]) => {
    const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 3.6, 5), ropeMat);
    rope.position.set(rx, 2.6, rz); bg.add(rope);
  });
  // Propane burner frame + roaring orange flame
  const burner = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, 0.25, 10), ropeMat);
  burner.position.y = 3.2; bg.add(burner);
  const flame = new THREE.Mesh(new THREE.ConeGeometry(0.32, 1.35, 8), new THREE.MeshBasicMaterial({ color: 0xff8c1a }));
  flame.position.y = 3.95; flame.scale.setScalar(0.35); bg.add(flame);
  hotAirBalloon.flame = flame;

  // Colorful striped teardrop balloon envelope
  const envCanvas = document.createElement('canvas');
  envCanvas.width = 256; envCanvas.height = 128;
  const ectx = envCanvas.getContext('2d');
  const stripeCols = ['#dc2626', '#facc15', '#0284c7', '#f8fafc', '#ea580c', '#16a34a'];
  for (let i = 0; i < 12; i++) {
    ectx.fillStyle = stripeCols[i % stripeCols.length];
    ectx.fillRect(i * (256 / 12), 0, 256 / 12 + 1, 128);
  }
  const envTex = new THREE.CanvasTexture(envCanvas);
  const envMat = new THREE.MeshStandardMaterial({ map: envTex, roughness: 0.65 });
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(4.6, 20, 14), envMat);
  bulb.scale.set(1.0, 1.15, 1.0); bulb.position.y = 8.9; bg.add(bulb);
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(3.45, 1.4, 3.2, 18, 1, true), envMat);
  skirt.position.y = 5.1; bg.add(skirt);

  bg.position.set(hotAirBalloon.x, hotAirBalloon.y, hotAirBalloon.z);
  scene.add(bg);
}

// 4. Six-Gate Off-Road ATV / Horse Race Track with Live Lap Timer!
{
  const postMat = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x6b472a, roughness: 0.9 });
  const bannerMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
  const startMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
  const cpDefs = [
    { x: 26, z: 30, rotY: -0.55 },
    { x: 98, z: 34, rotY: -1.45 },
    { x: 148, z: -18, rotY: -2.4 },
    { x: 84, z: -124, rotY: 2.1 },
    { x: -56, z: -94, rotY: 0.8 },
    { x: -56, z: 28, rotY: -0.25 }
  ];
  cpDefs.forEach((cp, idx) => {
    const gy = T.getHeight(cp.x, cp.z);
    const ag = new THREE.Group();
    ag.position.set(cp.x, gy, cp.z);
    ag.rotation.y = cp.rotY;
    [-3.6, 3.6].forEach(px => {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 5.8, 8), postMat);
      post.position.set(px, 2.7, 0); ag.add(post);
    });
    const topBar = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.72, 0.28), idx === 0 ? startMat : bannerMat);
    topBar.position.set(0, 5.2, 0); ag.add(topBar);
    scene.add(ag);
    const entry = { idx, x: cp.x, y: gy, z: cp.z, rotY: cp.rotY, mesh: ag, bar: topBar };
    RACE_CHECKPOINTS.push(entry);
    mapLandmarkSnaps.push({ obj: ag, x: cp.x, z: cp.z, yOff: 0, dataObj: entry });
  });
}

  // 5. Grappling Hook Steel Cable Visual (`K` key!)
const grappleGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
const grappleLine = new THREE.Line(grappleGeo, new THREE.LineBasicMaterial({ color: 0xe2e8f0 }));
grappleLine.visible = false;
grappleLine.frustumCulled = false;
scene.add(grappleLine);

// ============================================================================
// LEVEL DETAIL POLISH: Camp Trading Post, Trail Signpost, Wildflower Meadows,
// Fallen Mossy Logs & Rocky Mountain Snow-Capped Granite Spires!
// ============================================================================
const TRADING_POST = { x: -11.5, z: -9.5, y: T.getHeight(-11.5, -9.5) };
const rockySpiresGroup = new THREE.Group();
const extraDetailRefs = {
  flowerInst: null, flowerCoords: [],
  logInst: null, logCoords: [],
  fernInst: null, fernCoords: [],
  mushStemInst: null, mushCapInst: null, mushCoords: [],
  reedStemInst: null, reedHeadInst: null, reedCoords: []
};
{
  // 1. 3D Outfitter Trading Post Booth right at Hunter's Camp!
  const tp = new THREE.Group();
  tp.position.set(TRADING_POST.x, TRADING_POST.y, TRADING_POST.z);
  tp.rotation.y = 0.62;
  const tpWood = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x7a4e2c, roughness: 0.9 });
  const tpPlank = new THREE.MeshStandardMaterial({ color: 0x9b6e45, roughness: 0.84 });
  const awnCanvas = document.createElement('canvas');
  awnCanvas.width = 128; awnCanvas.height = 64;
  const actx = awnCanvas.getContext('2d');
  for (let i = 0; i < 8; i++) {
    actx.fillStyle = i % 2 === 0 ? '#b91c1c' : '#fef3c7';
    actx.fillRect(i * 16, 0, 16, 64);
  }
  const awnMat = new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(awnCanvas), roughness: 0.72, side: THREE.DoubleSide });
  const counter = new THREE.Mesh(new THREE.BoxGeometry(3.8, 1.05, 1.15), tpPlank);
  counter.position.set(0, 0.52, 0.45); counter.receiveShadow = true; tp.add(counter);
  [[-1.8, -0.5], [1.8, -0.5], [-1.8, 0.95], [1.8, 0.95]].forEach(([px, pz]) => {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 2.9, 8), tpWood);
    post.position.set(px, 1.45, pz); tp.add(post);
  });
  const awning = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.12, 2.3), awnMat);
  awning.position.set(0, 2.95, 0.3); awning.rotation.x = 0.24; tp.add(awning);
  const crate = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.65, 0.75), tpPlank);
  crate.position.set(1.25, 1.38, 0.3); crate.rotation.y = 0.35; tp.add(crate);
  const signOrb = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), new THREE.MeshBasicMaterial({ color: 0xfde047 }));
  signOrb.position.set(0, 2.55, 1.05); tp.add(signOrb);
  scene.add(tp);
  mapLandmarkSnaps.push({ obj: tp, x: TRADING_POST.x, z: TRADING_POST.z, yOff: 0, dataObj: TRADING_POST });

  // 2. Rustic Wooden Crossroads Trail Signpost at Hunter's Camp (9, -5)
  const spg = new THREE.Group();
  spg.position.set(9.5, T.getHeight(9.5, -5.0), -5.0);
  const sPost = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 3.2, 8), tpWood);
  sPost.position.y = 1.6; spg.add(sPost);
  [0.5, -0.9, 2.2, -2.4].forEach((ang, idx) => {
    const plank = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.22, 0.06), tpPlank);
    plank.position.set(Math.cos(ang) * 0.45, 2.85 - idx * 0.28, Math.sin(ang) * 0.45);
    plank.rotation.y = -ang; spg.add(plank);
  });
  scene.add(spg);
  mapLandmarkSnaps.push({ obj: spg, x: 9.5, z: -5.0, yOff: 0 });

  // 3. Instanced Wildflower Meadows (420 sunlit blossoms — 1 draw call, zero lag!)
  const randF = T.mulberry32(99123);
  const flowerCount = 420;
  const fGeo = new THREE.DodecahedronGeometry(0.18, 0);
  const flowerInst = new THREE.InstancedMesh(fGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }), flowerCount);
  const fCols = [new THREE.Color(0xfacc15), new THREE.Color(0xc084fc), new THREE.Color(0xfb7185), new THREE.Color(0xf8fafc), new THREE.Color(0x38bdf8)];
  let fPlaced = 0;
  for (let tries = 0; tries < 2400 && fPlaced < flowerCount; tries++) {
    const a = randF() * Math.PI * 2;
    const r = 14 + Math.sqrt(randF()) * 270;
    const fx = Math.cos(a) * r, fz = Math.sin(a) * r;
    if (T.isWater(fx, fz, 1.2)) continue;
    const fy = T.getHeight(fx, fz);
    if (fy > 14) continue;
    const sc = 0.7 + randF() * 0.85;
    dummy.position.set(fx, fy + 0.14, fz); dummy.rotation.set(randF(), randF() * 6, randF()); dummy.scale.set(sc, sc * 0.75, sc); dummy.updateMatrix();
    flowerInst.setMatrixAt(fPlaced, dummy.matrix);
    flowerInst.setColorAt(fPlaced, fCols[fPlaced % fCols.length]);
    extraDetailRefs.flowerCoords.push({ x: fx, z: fz, sc });
    fPlaced++;
  }
  flowerInst.count = fPlaced; flowerInst.instanceColor.needsUpdate = true;
  scene.add(flowerInst);
  extraDetailRefs.flowerInst = flowerInst;

  // 4. Instanced Fallen Mossy Timber Logs (65 natural fallen logs across the forest floor!)
  const logCount = 65;
  const fLogGeo = new THREE.CylinderGeometry(0.24, 0.32, 4.6, 8);
  fLogGeo.rotateZ(Math.PI / 2);
  const logInst = new THREE.InstancedMesh(fLogGeo, new THREE.MeshStandardMaterial({ map: barkTex, color: 0x5c422c, roughness: 0.95 }), logCount);
  logInst.receiveShadow = true;
  let lPlaced = 0;
  for (let tries = 0; tries < 900 && lPlaced < logCount; tries++) {
    const a = randF() * Math.PI * 2;
    const r = 34 + randF() * 310;
    const lx = Math.cos(a) * r, lz = Math.sin(a) * r;
    if (T.isWater(lx, lz, 2.0)) continue;
    const ly = T.getHeight(lx, lz);
    const ry = randF() * Math.PI * 2;
    const sc = 0.75 + randF() * 0.65;
    dummy.position.set(lx, ly + 0.18, lz); dummy.rotation.set(0, ry, 0); dummy.scale.set(sc, sc, sc); dummy.updateMatrix();
    logInst.setMatrixAt(lPlaced, dummy.matrix);
    extraDetailRefs.logCoords.push({ x: lx, z: lz, ry, sc });
    lPlaced++;
  }
  logInst.count = lPlaced;
  scene.add(logInst);
  extraDetailRefs.logInst = logInst;

  // 4B. Instanced Mossy Forest Ferns (160 arched emerald frond clusters — 1 draw call, zero lag!)
  const fernCount = 160;
  const fernGeo = new THREE.ConeGeometry(0.72, 0.56, 7);
  fernGeo.scale(1.15, 0.72, 1.15);
  fernGeo.translate(0, 0.24, 0);
  const fernInst = new THREE.InstancedMesh(fernGeo, new THREE.MeshStandardMaterial({ map: foliageTex, color: 0xffffff, roughness: 0.88 }), fernCount);
  fernInst.receiveShadow = true;
  const fernBaseCol = new THREE.Color(0x2f6b36);
  let fnPlaced = 0;
  for (let tries = 0; tries < 1400 && fnPlaced < fernCount; tries++) {
    const a = randF() * Math.PI * 2;
    const r = 16 + Math.sqrt(randF()) * 275;
    const fx = Math.cos(a) * r, fz = Math.sin(a) * r;
    if (T.isWater(fx, fz, 1.4)) continue;
    const fy = T.getHeight(fx, fz);
    if (fy > 13.5) continue;
    const sc = 0.65 + randF() * 0.9;
    const ry = randF() * Math.PI * 2;
    dummy.position.set(fx, fy - 0.04, fz); dummy.rotation.set((randF() - 0.5) * 0.16, ry, (randF() - 0.5) * 0.16);
    dummy.scale.set(sc, sc * (0.75 + randF() * 0.45), sc); dummy.updateMatrix();
    fernInst.setMatrixAt(fnPlaced, dummy.matrix);
    instanceCol.copy(fernBaseCol).multiplyScalar(0.8 + randF() * 0.42);
    fernInst.setColorAt(fnPlaced, instanceCol);
    extraDetailRefs.fernCoords.push({ x: fx, z: fz, ry, sc });
    fnPlaced++;
  }
  fernInst.count = fnPlaced; fernInst.instanceColor.needsUpdate = true;
  scene.add(fernInst);
  extraDetailRefs.fernInst = fernInst;

  // 4C. Instanced Woodland Mushrooms (80 colorful forest toadstools — 2 draw calls!)
  const mushCount = 80;
  const mStemGeo = new THREE.CylinderGeometry(0.045, 0.065, 0.24, 7);
  mStemGeo.translate(0, 0.12, 0);
  const mCapGeo = new THREE.SphereGeometry(0.18, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.58);
  mCapGeo.translate(0, 0.22, 0);
  const mushStemInst = new THREE.InstancedMesh(mStemGeo, new THREE.MeshStandardMaterial({ color: 0xf1e7d2, roughness: 0.86 }), mushCount);
  const mushCapInst = new THREE.InstancedMesh(mCapGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72 }), mushCount);
  const mushCols = [new THREE.Color(0xc8372d), new THREE.Color(0xd97706), new THREE.Color(0x9a5b32), new THREE.Color(0xeab308)];
  let mPlaced = 0;
  for (let tries = 0; tries < 900 && mPlaced < mushCount; tries++) {
    const a = randF() * Math.PI * 2;
    const r = 18 + Math.sqrt(randF()) * 260;
    const mx = Math.cos(a) * r, mz = Math.sin(a) * r;
    if (T.isWater(mx, mz, 1.5)) continue;
    const my = T.getHeight(mx, mz);
    if (my > 12) continue;
    const sc = 0.7 + randF() * 1.05;
    const ry = randF() * Math.PI * 2;
    dummy.position.set(mx, my - 0.02, mz); dummy.rotation.set(0, ry, 0); dummy.scale.setScalar(sc); dummy.updateMatrix();
    mushStemInst.setMatrixAt(mPlaced, dummy.matrix);
    mushCapInst.setMatrixAt(mPlaced, dummy.matrix);
    mushCapInst.setColorAt(mPlaced, mushCols[mPlaced % mushCols.length]);
    extraDetailRefs.mushCoords.push({ x: mx, z: mz, ry, sc });
    mPlaced++;
  }
  mushStemInst.count = mPlaced; mushCapInst.count = mPlaced; mushCapInst.instanceColor.needsUpdate = true;
  scene.add(mushStemInst, mushCapInst);
  extraDetailRefs.mushStemInst = mushStemInst;
  extraDetailRefs.mushCapInst = mushCapInst;

  // 4D. Instanced Shoreline Cattails & Tall Pond Reeds (160 reeds ringing Emerald Pond & creeks — 2 draw calls!)
  const reedCount = 160;
  const rStemGeo = new THREE.CylinderGeometry(0.02, 0.032, 1.45, 5);
  rStemGeo.translate(0, 0.72, 0);
  const rHeadGeo = new THREE.CapsuleGeometry(0.048, 0.24, 4, 7);
  rHeadGeo.translate(0, 1.24, 0);
  const reedStemInst = new THREE.InstancedMesh(rStemGeo, new THREE.MeshStandardMaterial({ color: 0x4f7835, roughness: 0.88 }), reedCount);
  const reedHeadInst = new THREE.InstancedMesh(rHeadGeo, new THREE.MeshStandardMaterial({ color: 0x5c361c, roughness: 0.92 }), reedCount);
  let rdPlaced = 0;
  for (let tries = 0; tries < 1000 && rdPlaced < reedCount; tries++) {
    const a = randF() * Math.PI * 2;
    const rad = T.POND_RADIUS * (0.86 + randF() * 0.42);
    const rx = T.POND_CENTER.x + Math.cos(a) * rad;
    const rz = T.POND_CENTER.z + Math.sin(a) * rad;
    const ryH = T.getHeight(rx, rz);
    if (ryH < T.WATER_LEVEL - 0.55 || ryH > T.WATER_LEVEL + 1.15) continue;
    const sc = 0.72 + randF() * 0.65;
    const leanX = (randF() - 0.5) * 0.24;
    const leanZ = (randF() - 0.5) * 0.24;
    dummy.position.set(rx, ryH - 0.08, rz); dummy.rotation.set(leanX, randF() * Math.PI * 2, leanZ);
    dummy.scale.set(sc, sc, sc); dummy.updateMatrix();
    reedStemInst.setMatrixAt(rdPlaced, dummy.matrix);
    reedHeadInst.setMatrixAt(rdPlaced, dummy.matrix);
    extraDetailRefs.reedCoords.push({ x: rx, z: rz, sc, leanX, leanZ });
    rdPlaced++;
  }
  reedStemInst.count = rdPlaced; reedHeadInst.count = rdPlaced;
  scene.add(reedStemInst, reedHeadInst);
  extraDetailRefs.reedStemInst = reedStemInst;
  extraDetailRefs.reedHeadInst = reedHeadInst;

  // 5. Rocky Mountain Towering Snow-Capped Granite Spires & Glacial Ice Flakes (visible on Rocky map!)
  const spireMat = new THREE.MeshStandardMaterial({ map: rockTex, color: 0x626b75, roughness: 0.92 });
  const snowCapMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.78 });
  const iceMat = new THREE.MeshStandardMaterial({ color: 0xbae6fd, roughness: 0.15, metalness: 0.3, transparent: true, opacity: 0.85 });
  const spireCoords = [
    [-240, -28, 22], [230, -92, 20], [160, 240, 24], [-185, -240, 21],
    [265, 65, 25], [-265, 95, 23], [45, -255, 22], [-55, 260, 24],
    [155, -185, 19], [-210, -110, 18], [185, 115, 17], [-145, 215, 20]
  ];
  spireCoords.forEach(([sx, sz, sh], idx) => {
    const sg = new THREE.Group();
    const spire = new THREE.Mesh(new THREE.ConeGeometry(sh * 0.45, sh, 7), spireMat);
    spire.position.y = sh * 0.42; sg.add(spire);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(sh * 0.24, sh * 0.48, 7), snowCapMat);
    cap.position.y = sh * 0.72; sg.add(cap);
    sg.position.set(sx, T.getHeight(sx, sz) - 2, sz);
    sg.rotation.y = idx * 0.9;
    rockySpiresGroup.add(sg);
    mapLandmarkSnaps.push({ obj: sg, x: sx, z: sz, yOff: -2 });
  });
  // Floating glacial ice floes on the Glacial Alpine Lake!
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + 0.4;
    const rad = 14 + (i % 3) * 8;
    const floe = new THREE.Mesh(new THREE.CylinderGeometry(2.2 + (i % 3) * 0.9, 2.5 + (i % 3) * 0.9, 0.35, 7), iceMat);
    floe.position.set(T.POND_CENTER.x + Math.cos(a) * rad, T.WATER_LEVEL + 0.08, T.POND_CENTER.z + Math.sin(a) * rad);
    rockySpiresGroup.add(floe);
  }
  rockySpiresGroup.visible = false;
  scene.add(rockySpiresGroup);
}

// ============================================================================
// ROCKY MOUNTAIN WHITEWATER RIVER RAFTING (Rushing River, Rapids, Gates & Raft!)
// ============================================================================
const rockyRiverGroup = new THREE.Group();
const RAFT_PUTIN_POS = { x: 181.5, z: 136.5, y: 20.1 };
const RAFT_SHUTTLE_POS = { x: 14.5, z: -8.5, y: T.getHeight(14.5, -8.5) };
const RIVER_BOULDERS = [];
const RIVER_GATES = [];
let riverWaterTex = null;
let riverFoamInst = null;
const riverFoamItems = [];
const whitewaterRaft = {
  mesh: new THREE.Group(),
  paddlePivot: null,
  x: 187.5, y: 19.3, z: 129.0,
  vx: 0, vz: 0,
  yaw: Math.PI,
  pitch: 0, roll: 0,
  paddlePhase: 0, paddleSide: 1,
  boostCooldown: 0, splashTimer: 0,
  runActive: false, runStartMs: 0, gatesCleared: 0, bestTimeSec: null,
  inLake: false
};
{
  const samples = T.getRockyRiverSamples ? T.getRockyRiverSamples() : [];
  if (samples.length > 2) {
    // 1. Procedural Scrolling Whitewater Rapids Texture (turbulent glacial cyan + foamy white streaks!)
    const rc = document.createElement('canvas');
    rc.width = 256; rc.height = 512;
    const rctx = rc.getContext('2d');
    const grad = rctx.createLinearGradient(0, 0, 256, 0);
    grad.addColorStop(0, '#c7f4ff');
    grad.addColorStop(0.14, '#229ec2');
    grad.addColorStop(0.5, '#13789c');
    grad.addColorStop(0.86, '#229ec2');
    grad.addColorStop(1, '#c7f4ff');
    rctx.fillStyle = grad;
    rctx.fillRect(0, 0, 256, 512);
    const rr = T.mulberry32(80421);
    for (let i = 0; i < 220; i++) {
      const fx = rr() * 256;
      const fy = rr() * 512;
      const fw = 5 + rr() * 18;
      const fh = 24 + rr() * 72;
      rctx.fillStyle = i % 3 === 0 ? 'rgba(240, 253, 255, 0.52)' : 'rgba(186, 230, 253, 0.34)';
      rctx.fillRect(fx - fw / 2, fy, fw, fh);
      if (fy + fh > 512) rctx.fillRect(fx - fw / 2, fy - 512, fw, fh);
    }
    riverWaterTex = new THREE.CanvasTexture(rc);
    riverWaterTex.wrapS = THREE.RepeatWrapping;
    riverWaterTex.wrapT = THREE.RepeatWrapping;
    riverWaterTex.repeat.set(1, 14);

    // 2. Continuous Smooth Curved River Ribbon Mesh following the Rocky Mountain Gorge
    const positions = [];
    const uvs = [];
    const indices = [];
    const totalLen = samples[samples.length - 1].cumDist || 260;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const rx = -s.tz, rz = s.tx;
      const halfW = s.width * 1.16;
      positions.push(s.x - rx * halfW, s.y, s.z - rz * halfW);
      positions.push(s.x + rx * halfW, s.y, s.z + rz * halfW);
      const vCoord = s.cumDist / 22.0;
      uvs.push(0, vCoord, 1, vCoord);
      if (i < samples.length - 1) {
        const base = i * 2;
        indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      }
    }
    const rGeo = new THREE.BufferGeometry();
    rGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    rGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    rGeo.setIndex(indices);
    rGeo.computeVertexNormals();
    const rMat = new THREE.MeshStandardMaterial({
      map: riverWaterTex, color: 0xddf7ff,
      roughness: 0.14, metalness: 0.32,
      transparent: true, opacity: 0.9, side: THREE.DoubleSide
    });
    const riverMesh = new THREE.Mesh(rGeo, rMat);
    riverMesh.receiveShadow = true;
    rockyRiverGroup.add(riverMesh);

    // 3. GPU-Instanced Whitewater Foam Crests tumbling down the rapids (1 draw call!)
    const foamCount = 120;
    const foamGeo = new THREE.SphereGeometry(0.45, 7, 5);
    foamGeo.scale(1.4, 0.34, 1.9);
    riverFoamInst = new THREE.InstancedMesh(
      foamGeo,
      new THREE.MeshBasicMaterial({ color: 0xf0fdff, transparent: true, opacity: 0.72 }),
      foamCount
    );
    riverFoamInst.frustumCulled = false;
    for (let i = 0; i < foamCount; i++) {
      riverFoamItems.push({
        t: rr(),
        latFrac: (rr() - 0.5) * 1.5,
        speed: 0.045 + rr() * 0.032,
        scale: 0.65 + rr() * 1.15,
        phase: rr() * Math.PI * 2
      });
    }
    rockyRiverGroup.add(riverFoamInst);

    // 4. 14 Wet Mossy Granite Slalom Boulders inside the rapids!
    const boulderMat = new THREE.MeshStandardMaterial({ map: rockTex, color: 0x4b5563, roughness: 0.48, metalness: 0.15 });
    const foamRingMat = new THREE.MeshBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.68 });
    const boulderTList = [0.12, 0.19, 0.25, 0.31, 0.38, 0.44, 0.51, 0.57, 0.63, 0.69, 0.74, 0.80, 0.85, 0.90];
    boulderTList.forEach((bt, idx) => {
      const sIdx = Math.min(samples.length - 1, Math.floor(bt * (samples.length - 1)));
      const s = samples[sIdx];
      const rx = -s.tz, rz = s.tx;
      const side = (idx % 2 === 0 ? 1 : -1) * (0.34 + (idx % 3) * 0.12);
      const bx = s.x + rx * s.width * side;
      const bz = s.z + rz * s.width * side;
      const rad = 1.25 + (idx % 3) * 0.35;
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(rad, 1), boulderMat);
      rock.scale.set(1.15, 0.72, 1.05);
      rock.position.set(bx, s.y - 0.15, bz);
      rock.rotation.set(idx * 0.7, idx * 1.3, 0);
      rock.castShadow = true; rock.receiveShadow = true;
      rockyRiverGroup.add(rock);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(rad * 1.08, 0.14, 5, 12), foamRingMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(bx, s.y + 0.06, bz);
      rockyRiverGroup.add(ring);
      RIVER_BOULDERS.push({ x: bx, y: s.y, z: bz, radius: rad + 0.45 });
    });

    // 5. 6 Glowing Whitewater Slalom Gates (shoot through for +35 bonus points each!)
    const poleMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.45 });
    const gateTList = [0.16, 0.29, 0.46, 0.60, 0.76, 0.91];
    gateTList.forEach((gt, idx) => {
      const sIdx = Math.min(samples.length - 1, Math.floor(gt * (samples.length - 1)));
      const s = samples[sIdx];
      const rx = -s.tz, rz = s.tx;
      const offsetLat = ((idx % 2 === 0 ? -1 : 1) * 0.16) * s.width;
      const gx = s.x + rx * offsetLat, gz = s.z + rz * offsetLat;
      const gateHalfW = 3.6;
      const beaconMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
      const beacons = [];
      [-1, 1].forEach(side => {
        const px = gx + rx * side * gateHalfW, pz = gz + rz * side * gateHalfW;
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 3.8, 8), poleMat);
        pole.position.set(px, s.y + 1.6, pz);
        rockyRiverGroup.add(pole);
        const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.32, 0), beaconMat);
        orb.position.set(px, s.y + 3.65, pz);
        rockyRiverGroup.add(orb);
        beacons.push(orb);
      });
      // Overhead suspended slalom ribbon
      const wire = new THREE.Mesh(new THREE.BoxGeometry(gateHalfW * 2, 0.12, 0.12), beaconMat);
      wire.position.set(gx, s.y + 3.5, gz);
      wire.rotation.y = Math.atan2(rz, rx);
      rockyRiverGroup.add(wire);
      RIVER_GATES.push({ idx, x: gx, z: gz, radius: gateHalfW + 0.9, cleared: false, mat: beaconMat, beacons });
    });

    // 6. Timber Rafting Put-In Launch Ramp at Headwaters (181.5, 136.5)
    const launchGroup = new THREE.Group();
    const s0 = samples[0];
    launchGroup.position.set(RAFT_PUTIN_POS.x, s0.y + 0.65, RAFT_PUTIN_POS.z);
    launchGroup.rotation.y = Math.atan2(s0.x - RAFT_PUTIN_POS.x, s0.z - RAFT_PUTIN_POS.z);
    const dockPlankMat = new THREE.MeshStandardMaterial({ color: 0x8f623c, roughness: 0.85 });
    const dockLogMat = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x614025, roughness: 0.92 });
    const lDeck = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.28, 7.2), dockPlankMat);
    lDeck.position.set(0, 0.12, 1.4); lDeck.receiveShadow = true; launchGroup.add(lDeck);
    [-1.9, 1.9].forEach(px => {
      [-1.4, 4.2].forEach(pz => {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 3.2, 7), dockLogMat);
        post.position.set(px, -1.1, pz); launchGroup.add(post);
      });
    });
    // Glowing cyan Raft Launch Archway Sign!
    [-1.9, 1.9].forEach(px => {
      const archP = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 3.2, 8), dockLogMat);
      archP.position.set(px, 1.75, -1.4); launchGroup.add(archP);
    });
    const signBoard = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.65, 0.16), new THREE.MeshStandardMaterial({ color: 0x0e7490, roughness: 0.55 }));
    signBoard.position.set(0, 3.15, -1.4); launchGroup.add(signBoard);
    const launchBeacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.32, 0), new THREE.MeshBasicMaterial({ color: 0x22d3ee }));
    launchBeacon.position.set(0, 3.85, -1.4); launchGroup.add(launchBeacon);
    rockyRiverGroup.add(launchGroup);

    // 7. Basecamp Rapids Shuttle Signpost at (14.5, -8.5) — press [E] at Rocky Basecamp to jump straight to Rapids Launch!
    const shuttleGroup = new THREE.Group();
    shuttleGroup.position.set(RAFT_SHUTTLE_POS.x, RAFT_SHUTTLE_POS.y, RAFT_SHUTTLE_POS.z);
    shuttleGroup.rotation.y = -0.7;
    const shPost = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 3.2, 8), dockLogMat);
    shPost.position.y = 1.6; shuttleGroup.add(shPost);
    const shBoard = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.72, 0.14), new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.55 }));
    shBoard.position.set(0, 2.75, 0); shuttleGroup.add(shBoard);
    const miniRaft = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.12, 8, 16), new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.4 }));
    miniRaft.scale.set(0.85, 1.45, 1); miniRaft.position.set(0, 1.45, 0.16); shuttleGroup.add(miniRaft);
    const shBeacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
    shBeacon.position.set(0, 3.55, 0); shuttleGroup.add(shBeacon);
    rockyRiverGroup.add(shuttleGroup);
    mapLandmarkSnaps.push({ obj: shuttleGroup, x: RAFT_SHUTTLE_POS.x, z: RAFT_SHUTTLE_POS.z, yOff: 0, dataObj: RAFT_SHUTTLE_POS });

    // 8. Detailed 3D Inflatable Whitewater Raft (Expedition Yellow & Orange Hypalon Pontoons + Animated Paddle!)
    const raftYellow = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.42, metalness: 0.08 });
    const raftOrange = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.45, metalness: 0.08 });
    const raftFloorMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.85 });
    const ropeGrabMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.9 });
    // Elongated oval inflatable outer tube ring
    const outerTube = new THREE.Mesh(new THREE.TorusGeometry(1.18, 0.34, 12, 24), raftYellow);
    outerTube.rotation.x = Math.PI / 2;
    outerTube.scale.set(0.86, 1.52, 1.0);
    outerTube.position.y = 0.28;
    outerTube.castShadow = true;
    whitewaterRaft.mesh.add(outerTube);
    // Orange wear-patch stripes on bow, stern & flanks
    [-1.78, 1.78].forEach(pz => {
      const bumper = new THREE.Mesh(new THREE.CapsuleGeometry(0.35, 0.55, 6, 10), raftOrange);
      bumper.rotation.z = Math.PI / 2;
      bumper.position.set(0, 0.34, pz);
      whitewaterRaft.mesh.add(bumper);
    });
    // Ribbed dark Hypalon floor + twin inflatable thwart seats
    const rFloor = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 0.14, 16), raftFloorMat);
    rFloor.scale.set(1.0, 1.0, 1.65); rFloor.position.y = 0.12;
    whitewaterRaft.mesh.add(rFloor);
    [-0.58, 0.58].forEach(tz => {
      const thwart = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 1.52, 10), raftOrange);
      thwart.rotation.z = Math.PI / 2;
      thwart.position.set(0, 0.34, tz);
      whitewaterRaft.mesh.add(thwart);
    });
    // White perimeter grab-rope
    const grabRope = new THREE.Mesh(new THREE.TorusGeometry(1.42, 0.028, 6, 24), ropeGrabMat);
    grabRope.rotation.x = Math.PI / 2;
    grabRope.scale.set(0.86, 1.5, 1.0);
    grabRope.position.y = 0.42;
    whitewaterRaft.mesh.add(grabRope);
    // Animated Guide Paddle (pivots smoothly left/right as you stroke!)
    const paddlePivot = new THREE.Group();
    paddlePivot.position.set(0.78, 0.62, 0.25);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.05, 8), new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4, metalness: 0.5 }));
    shaft.position.y = -0.35; shaft.rotation.z = 0.38;
    paddlePivot.add(shaft);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.54, 0.04), new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.35 }));
    blade.position.set(0.46, -1.22, 0); blade.rotation.z = 0.38;
    paddlePivot.add(blade);
    const tGrip = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.18, 6), raftOrange);
    tGrip.rotation.z = Math.PI / 2; tGrip.position.set(-0.38, 0.62, 0);
    paddlePivot.add(tGrip);
    whitewaterRaft.mesh.add(paddlePivot);
    whitewaterRaft.paddlePivot = paddlePivot;

    whitewaterRaft.x = s0.x; whitewaterRaft.y = s0.y + 0.08; whitewaterRaft.z = s0.z;
    whitewaterRaft.yaw = Math.atan2(-s0.tx, -s0.tz);
    whitewaterRaft.mesh.position.set(whitewaterRaft.x, whitewaterRaft.y, whitewaterRaft.z);
    whitewaterRaft.mesh.rotation.y = whitewaterRaft.yaw;
    rockyRiverGroup.add(whitewaterRaft.mesh);
  }
  rockyRiverGroup.visible = false;
  scene.add(rockyRiverGroup);
}

function resetWhitewaterRaftToPutIn(boardNow = false) {
  const samples = T.getRockyRiverSamples ? T.getRockyRiverSamples() : [];
  if (!samples.length) return;
  const s0 = samples[0];
  whitewaterRaft.x = s0.x;
  whitewaterRaft.y = s0.y + 0.08;
  whitewaterRaft.z = s0.z;
  whitewaterRaft.vx = 0;
  whitewaterRaft.vz = 0;
  whitewaterRaft.yaw = Math.atan2(-s0.tx, -s0.tz);
  whitewaterRaft.pitch = 0;
  whitewaterRaft.roll = 0;
  whitewaterRaft.inLake = false;
  whitewaterRaft.runActive = boardNow;
  whitewaterRaft.runStartMs = performance.now();
  whitewaterRaft.gatesCleared = 0;
  RIVER_GATES.forEach(g => { g.cleared = false; g.mat.color.setHex(0x22d3ee); });
  whitewaterRaft.mesh.position.set(whitewaterRaft.x, whitewaterRaft.y, whitewaterRaft.z);
  whitewaterRaft.mesh.rotation.set(0, whitewaterRaft.yaw, 0);
  if (boardNow) {
    state.inRaft = true;
    state.yaw = whitewaterRaft.yaw;
    state.pos.set(whitewaterRaft.x, whitewaterRaft.y + 0.55, whitewaterRaft.z);
    state.vel.set(0, 0, 0);
    sound.playRapidSplash(0.8);
    showScorePopup('🛶 WHITEWATER RAFTING LAUNCHED! [WASD] Paddle & Steer • [Space] Surge • [R] Shuttle to Top • [E] Exit');
  }
}

// ============================================================================
// 200-BIRD SKY MIGRATION FLOCKS (5 V-Formations — ONLY 3 Draw Calls!) + Butterflies!
// ============================================================================
const MIGRATION_COUNT = 200;
const migrationFlocks = [];
const migrationBirds = [];
let migBodyInst = null, migLeftWingInst = null, migRightWingInst = null;
let migHonkTimer = 5.0;
const butterflies = [];
let butterflyInst = null;
{
  const bodyGeo = new THREE.CapsuleGeometry(0.14, 0.62, 4, 7);
  bodyGeo.rotateX(Math.PI / 2);
  const lWingGeo = new THREE.BoxGeometry(0.88, 0.04, 0.34);
  lWingGeo.translate(-0.44, 0, 0);
  const rWingGeo = new THREE.BoxGeometry(0.88, 0.04, 0.34);
  rWingGeo.translate(0.44, 0, 0);

  const gooseBodyMat = new THREE.MeshStandardMaterial({ color: 0x3f3730, roughness: 0.85 });
  const gooseWingMat = new THREE.MeshStandardMaterial({ color: 0x6b6054, roughness: 0.85 });
  migBodyInst = new THREE.InstancedMesh(bodyGeo, gooseBodyMat, MIGRATION_COUNT);
  migLeftWingInst = new THREE.InstancedMesh(lWingGeo, gooseWingMat, MIGRATION_COUNT);
  migRightWingInst = new THREE.InstancedMesh(rWingGeo, gooseWingMat, MIGRATION_COUNT);
  migBodyInst.frustumCulled = false;
  migLeftWingInst.frustumCulled = false;
  migRightWingInst.frustumCulled = false;
  scene.add(migBodyInst, migLeftWingInst, migRightWingInst);

  // Organize 200 birds into 5 majestic V-formation migration skeins (40 birds per V!)
  const flockDefs = [
    { x: -160, z: -260, alt: 42, speed: 15.5, yaw: 0.38 },
    { x: 90, z: -340, alt: 52, speed: 17.0, yaw: 0.22 },
    { x: -240, z: -40, alt: 48, speed: 16.0, yaw: 0.95 },
    { x: 180, z: 120, alt: 58, speed: 14.8, yaw: -2.5 },
    { x: -40, z: 240, alt: 38, speed: 16.5, yaw: -0.45 }
  ];
  flockDefs.forEach((fd, fIdx) => {
    migrationFlocks.push({ ...fd });
    for (let b = 0; b < 40; b++) {
      const side = b === 0 ? 0 : (b % 2 === 1 ? -1 : 1);
      const rank = Math.ceil(b / 2);
      migrationBirds.push({
        flockIdx: fIdx,
        localX: side * (rank * 2.15 + (b % 3) * 0.3),
        localZ: -rank * 2.45 + ((b * 7) % 5 - 2) * 0.3,
        localY: ((b * 13) % 7 - 3) * 0.45,
        phase: b * 0.55 + fIdx * 1.3,
        flapSpd: 6.2 + (b % 5) * 0.35,
        alive: true, fallY: 0, respawnTimer: 0,
        wx: 0, wy: 45, wz: 0
      });
    }
  });

  // 30 Sunlit Meadow Butterflies fluttering lazily around wildflowers & camp!
  const bfGeo = new THREE.PlaneGeometry(0.32, 0.22);
  butterflyInst = new THREE.InstancedMesh(bfGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }), 30);
  const bfCols = [new THREE.Color(0xfacc15), new THREE.Color(0xfb923c), new THREE.Color(0x38bdf8), new THREE.Color(0xf472b6)];
  for (let i = 0; i < 30; i++) {
    const a = (i / 30) * Math.PI * 2;
    const r = 8 + (i % 7) * 14;
    butterflies.push({ baseX: Math.cos(a) * r, baseZ: Math.sin(a) * r, phase: i * 1.4, rad: 3.5 + (i % 4) * 1.6 });
    butterflyInst.setColorAt(i, bfCols[i % bfCols.length]);
  }
  butterflyInst.instanceColor.needsUpdate = true;
  scene.add(butterflyInst);
}

function checkMigrationRayHit(origin, dir, maxRange = 220) {
  let bestIdx = -1, bestDist = maxRange;
  const toB = new THREE.Vector3();
  for (let i = 0; i < migrationBirds.length; i++) {
    const mb = migrationBirds[i];
    if (!mb.alive) continue;
    toB.set(mb.wx - origin.x, mb.wy - origin.y, mb.wz - origin.z);
    const proj = toB.dot(dir);
    if (proj <= 5 || proj >= bestDist) continue;
    const perpSq = toB.lengthSq() - proj * proj;
    if (perpSq <= 2.4 * 2.4) {
      bestDist = proj;
      bestIdx = i;
    }
  }
  return bestIdx !== -1 ? { idx: bestIdx, distance: bestDist, point: new THREE.Vector3(migrationBirds[bestIdx].wx, migrationBirds[bestIdx].wy, migrationBirds[bestIdx].wz) } : null;
}

function syncCabinTrophies(trophiesList) {
  state.trophies = Array.isArray(trophiesList) ? trophiesList : [];
  if (!window.__cabinTrophies) return;
  Object.entries(window.__cabinTrophies).forEach(([k, m]) => {
    m.visible = state.trophies.includes(k);
  });
}

function setThermalMode(enabled) {
  state.thermal = !!enabled;
  const ov = document.getElementById('thermal-overlay');
  if (ov) ov.classList.toggle('hidden', !state.thermal);
  const applyGlow = (root, on) => {
    root.traverse(o => {
      if (!o.isMesh || !o.material || !o.material.emissive) return;
      if (on) {
        if (!o.userData._origEmissive) {
          o.userData._origEmissive = o.material.emissive.getHex();
          o.userData._origEmInt = o.material.emissiveIntensity || 0;
        }
        o.material.emissive.setHex(0xff7b00);
        o.material.emissiveIntensity = 1.45;
      } else if (o.userData._origEmissive !== undefined) {
        o.material.emissive.setHex(o.userData._origEmissive);
        o.material.emissiveIntensity = o.userData._origEmInt;
      }
    });
  };
  for (const a of animalsMap.values()) applyGlow(a.mesh, state.thermal);
  for (const rp of remotePlayers.values()) applyGlow(rp.mesh, state.thermal);
  for (let i = 0; i < wildHorses.length; i++) applyGlow(wildHorses[i].mesh, state.thermal);
}

function applyClientMap(mapId) {
  const isRocky = T.setMap(mapId) === 'rocky';
  state.mapId = isRocky ? 'rocky' : 'pine';
  worldObjects = T.generateWorldObjects();
  populateTerrainGeometry(isRocky);
  waterMesh.material.color.setHex(isRocky ? 0x1b7496 : 0x22687a);

  // Snap all instanced trees, rocks, bushes & grass cleanly onto the new mountain terrain!
  const trees = worldObjects.trees;
  if (mapFoliageRefs.trunkInst) {
    for (let i = 0; i < trees.length; i++) {
      const tr = trees[i];
      dummy.position.set(tr.x, tr.y - 0.18, tr.z); dummy.rotation.set(0, tr.rotY, 0); dummy.scale.setScalar(tr.scale); dummy.updateMatrix();
      mapFoliageRefs.trunkInst.setMatrixAt(i, dummy.matrix);
      mapFoliageRefs.tierMeshes.forEach((tm, idx) => {
        dummy.rotation.set(0, tr.rotY + idx * 0.65, 0); dummy.updateMatrix();
        tm.inst.setMatrixAt(i, dummy.matrix);
      });
    }
    mapFoliageRefs.trunkInst.instanceMatrix.needsUpdate = true;
    mapFoliageRefs.tierMeshes.forEach(tm => { tm.inst.instanceMatrix.needsUpdate = true; });
  }
  if (mapFoliageRefs.rockInst) {
    const rocks = worldObjects.rocks;
    for (let i = 0; i < rocks.length; i++) {
      const rk = rocks[i];
      dummy.position.set(rk.x, rk.y + rk.scale * rk.scaleY * 0.35, rk.z); dummy.rotation.set(rk.rotX, rk.rotY, rk.rotZ);
      dummy.scale.set(rk.scale * (isRocky ? 1.35 : 1), rk.scale * rk.scaleY * (isRocky ? 1.45 : 1), rk.scale * (isRocky ? 1.35 : 1));
      dummy.updateMatrix();
      mapFoliageRefs.rockInst.setMatrixAt(i, dummy.matrix);
    }
    mapFoliageRefs.rockInst.instanceMatrix.needsUpdate = true;
  }
  if (mapFoliageRefs.bushInst) {
    const bushes = worldObjects.bushes;
    for (let i = 0; i < bushes.length; i++) {
      const b = bushes[i];
      dummy.position.set(b.x, b.y + 0.35 * b.scale, b.z); dummy.rotation.set(0, b.rotY, 0); dummy.scale.set(b.scale * 1.2, b.scale * 0.78, b.scale * 1.15); dummy.updateMatrix();
      mapFoliageRefs.bushInst.setMatrixAt(i, dummy.matrix);
    }
    mapFoliageRefs.bushInst.instanceMatrix.needsUpdate = true;
  }
  if (mapFoliageRefs.grassInst) {
    for (let i = 0; i < mapFoliageRefs.grassCoords.length; i++) {
      const g = mapFoliageRefs.grassCoords[i];
      const gy = T.getHeight(g.x, g.z);
      dummy.position.set(g.x, gy - 0.05, g.z); dummy.rotation.set(0, i, 0); dummy.scale.setScalar(isRocky && gy > 13 ? 0.01 : g.s); dummy.updateMatrix();
      mapFoliageRefs.grassInst.setMatrixAt(i, dummy.matrix);
    }
    mapFoliageRefs.grassInst.instanceMatrix.needsUpdate = true;
  }

  // Snap every landmark, tower, treehouse, cave, race gate, horse & hot air balloon to new height!
  mapLandmarkSnaps.forEach(s => {
    const ny = T.getHeight(s.x, s.z);
    s.obj.position.y = ny + (s.yOff || 0);
    if (s.dataObj) s.dataObj.y = ny;
  });
  STUNT_RAMPS.forEach(rm => { rm.y = T.getHeight(rm.x, rm.z); });
  GEYSERS.forEach(gs => { gs.y = T.getHeight(gs.x, gs.z); });
  SKEET_MACHINE.y = T.getHeight(SKEET_MACHINE.x, SKEET_MACHINE.z);
  wildHorses.forEach(h => { h.y = T.getHeight(h.x, h.z); h.mesh.position.y = h.y; });
  if (landmarkMgTower) {
    landmarkMgTower.y = T.getHeight(landmarkMgTower.x, landmarkMgTower.z);
    landmarkMgTower.mesh.position.y = landmarkMgTower.y;
  }
  hotAirBalloon.x = hotAirBalloon.homeX; hotAirBalloon.z = hotAirBalloon.homeZ;
  hotAirBalloon.y = T.getHeight(hotAirBalloon.homeX, hotAirBalloon.homeZ);
  hotAirBalloon.mesh.position.set(hotAirBalloon.x, hotAirBalloon.y, hotAirBalloon.z);

  const pill = document.getElementById('map-switch-pill');
  if (pill) {
    pill.textContent = isRocky ? '⛰ Rocky Mountains [M]' : '🌲 Pine Valley [M]';
    pill.classList.toggle('rocky', isRocky);
  }
  rockySpiresGroup.visible = isRocky;
  rockyRiverGroup.visible = isRocky;
  if (!isRocky && state.inRaft) {
    state.inRaft = false;
  } else if (isRocky) {
    resetWhitewaterRaftToPutIn(false);
  }
  if (extraDetailRefs.flowerInst) {
    for (let i = 0; i < extraDetailRefs.flowerCoords.length; i++) {
      const f = extraDetailRefs.flowerCoords[i];
      const fy = T.getHeight(f.x, f.z);
      const s = (isRocky && fy > 11) ? 0.001 : f.sc;
      dummy.position.set(f.x, fy + 0.14, f.z); dummy.rotation.set(0, i, 0); dummy.scale.set(s, s * 0.75, s); dummy.updateMatrix();
      extraDetailRefs.flowerInst.setMatrixAt(i, dummy.matrix);
    }
    extraDetailRefs.flowerInst.instanceMatrix.needsUpdate = true;
  }
  if (extraDetailRefs.logInst) {
    for (let i = 0; i < extraDetailRefs.logCoords.length; i++) {
      const l = extraDetailRefs.logCoords[i];
      const ly = T.getHeight(l.x, l.z);
      dummy.position.set(l.x, ly + 0.18, l.z); dummy.rotation.set(0, l.ry, 0); dummy.scale.setScalar(l.sc); dummy.updateMatrix();
      extraDetailRefs.logInst.setMatrixAt(i, dummy.matrix);
    }
    extraDetailRefs.logInst.instanceMatrix.needsUpdate = true;
  }
  if (extraDetailRefs.fernInst) {
    for (let i = 0; i < extraDetailRefs.fernCoords.length; i++) {
      const fn = extraDetailRefs.fernCoords[i];
      const fy = T.getHeight(fn.x, fn.z);
      const s = (isRocky && fy > 11.5) ? 0.001 : fn.sc;
      dummy.position.set(fn.x, fy - 0.04, fn.z); dummy.rotation.set(0, fn.ry, 0); dummy.scale.set(s, s * 0.9, s); dummy.updateMatrix();
      extraDetailRefs.fernInst.setMatrixAt(i, dummy.matrix);
    }
    extraDetailRefs.fernInst.instanceMatrix.needsUpdate = true;
  }
  if (extraDetailRefs.mushStemInst && extraDetailRefs.mushCapInst) {
    for (let i = 0; i < extraDetailRefs.mushCoords.length; i++) {
      const m = extraDetailRefs.mushCoords[i];
      const my = T.getHeight(m.x, m.z);
      const s = (isRocky && my > 10.5) ? 0.001 : m.sc;
      dummy.position.set(m.x, my - 0.02, m.z); dummy.rotation.set(0, m.ry, 0); dummy.scale.setScalar(s); dummy.updateMatrix();
      extraDetailRefs.mushStemInst.setMatrixAt(i, dummy.matrix);
      extraDetailRefs.mushCapInst.setMatrixAt(i, dummy.matrix);
    }
    extraDetailRefs.mushStemInst.instanceMatrix.needsUpdate = true;
    extraDetailRefs.mushCapInst.instanceMatrix.needsUpdate = true;
  }
  if (extraDetailRefs.reedStemInst && extraDetailRefs.reedHeadInst) {
    for (let i = 0; i < extraDetailRefs.reedCoords.length; i++) {
      const rd = extraDetailRefs.reedCoords[i];
      const ryH = T.getHeight(rd.x, rd.z);
      const s = (ryH < T.WATER_LEVEL - 0.65 || ryH > T.WATER_LEVEL + 1.35) ? 0.001 : rd.sc;
      dummy.position.set(rd.x, ryH - 0.08, rd.z); dummy.rotation.set(rd.leanX, i, rd.leanZ); dummy.scale.setScalar(s); dummy.updateMatrix();
      extraDetailRefs.reedStemInst.setMatrixAt(i, dummy.matrix);
      extraDetailRefs.reedHeadInst.setMatrixAt(i, dummy.matrix);
    }
    extraDetailRefs.reedStemInst.instanceMatrix.needsUpdate = true;
    extraDetailRefs.reedHeadInst.instanceMatrix.needsUpdate = true;
  }
  showScorePopup(isRocky ? '⛰ ARRIVED AT ROCKY MOUNTAIN PEAKS! (Whitewater Rafting Shuttle right at Basecamp!)' : '🌲 RETURNED TO PINE VALLEY!');
}

// Smooth Organic Clouds
const clouds = [];
{
  const rand = T.mulberry32(314159);
  const cloudMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 1.0 });
  const puffGeo = new THREE.SphereGeometry(1, 12, 10);
  for (let i = 0; i < 24; i++) {
    const cg = new THREE.Group();
    const puffs = 3 + Math.floor(rand() * 3);
    for (let j = 0; j < puffs; j++) {
      const m = new THREE.Mesh(puffGeo, cloudMat);
      m.position.set((j - puffs / 2) * 5.2, (rand() - 0.5) * 1.8, (rand() - 0.5) * 3.8);
      m.scale.set(4.5 + rand() * 3.5, 2.0 + rand() * 1.3, 3.5 + rand() * 2.5);
      cg.add(m);
    }
    cg.position.set((rand() - 0.5) * 440, 66 + rand() * 28, (rand() - 0.5) * 440);
    scene.add(cg);
    clouds.push({ group: cg, speed: 0.7 + rand() * 1.1 });
  }
}

// ============================================================================
// APEX 200-BOLT VOLLEY (5,000+ Points Legendary Rotary Bolt Launcher!)
// ============================================================================
function buildBolt200Mesh() {
  const g = new THREE.Group();
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x1e242c, roughness: 0.34, metalness: 0.85 });
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.24, metalness: 0.9, emissive: 0x78350f, emissiveIntensity: 0.25 });
  const walnutMat = new THREE.MeshStandardMaterial({ color: 0x5c361d, roughness: 0.72 });
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });

  // Heavy engraved stock & receiver
  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.095, 0.32), walnutMat);
  stock.position.set(0, -0.025, 0.18);
  const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.095, 0.36), darkMetal);
  receiver.position.set(0, 0.01, -0.06);
  const goldRail = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.016, 0.34), goldMat);
  goldRail.position.set(0, 0.062, -0.07);

  // Twin side rotary bolt drums (holding 200 steel bolts!)
  const drumGeo = new THREE.CylinderGeometry(0.068, 0.068, 0.075, 16);
  drumGeo.rotateZ(Math.PI / 2);
  const leftDrum = new THREE.Mesh(drumGeo, darkMetal);
  leftDrum.position.set(-0.082, -0.025, -0.1);
  const rightDrum = new THREE.Mesh(drumGeo, darkMetal);
  rightDrum.position.set(0.082, -0.025, -0.1);
  const capGeo = new THREE.CylinderGeometry(0.048, 0.048, 0.082, 14);
  capGeo.rotateZ(Math.PI / 2);
  const leftCap = new THREE.Mesh(capGeo, goldMat);
  leftCap.position.set(-0.082, -0.025, -0.1);
  const rightCap = new THREE.Mesh(capGeo, goldMat);
  rightCap.position.set(0.082, -0.025, -0.1);

  // Rotating 6-barrel golden-steel cluster!
  const barrelSpinGroup = new THREE.Group();
  barrelSpinGroup.position.set(0, 0.012, -0.44);
  const tubeGeo = new THREE.CylinderGeometry(0.011, 0.011, 0.46, 8);
  tubeGeo.rotateX(Math.PI / 2);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const tube = new THREE.Mesh(tubeGeo, i % 2 === 0 ? goldMat : darkMetal);
    tube.position.set(Math.cos(a) * 0.032, Math.sin(a) * 0.032, 0);
    barrelSpinGroup.add(tube);
  }
  const clampRingGeo = new THREE.CylinderGeometry(0.048, 0.048, 0.022, 16);
  clampRingGeo.rotateX(Math.PI / 2);
  const ring1 = new THREE.Mesh(clampRingGeo, goldMat); ring1.position.z = -0.14;
  const ring2 = new THREE.Mesh(clampRingGeo, darkMetal); ring2.position.z = 0.1;
  barrelSpinGroup.add(ring1, ring2);

  // Reflex holo sight ring
  const sightFrame = new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.004, 8, 18), goldMat);
  sightFrame.position.set(0, 0.095, -0.06);
  const sightDot = new THREE.Mesh(new THREE.SphereGeometry(0.0032, 6, 6), glowMat);
  sightDot.position.set(0, 0.095, -0.06);

  // Muzzle flash star
  const flashMat = new THREE.MeshBasicMaterial({ color: 0xfde047, transparent: true, opacity: 0, depthWrite: false });
  const flashMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), flashMat);
  flashMesh.position.set(0, 0.012, -0.7);

  g.add(stock, receiver, goldRail, leftDrum, rightDrum, leftCap, rightCap, barrelSpinGroup, sightFrame, sightDot, flashMesh);
  g.userData = { muzzleZ: -0.7, barrelSpinGroup, flashMat, flashMesh };
  return g;
}

// GPU-Instanced 400-Bullet Tracer Pool + 160 Brass Shell Casing Pool (2 Draw Calls = Zero Lag!)
const BOLT_POOL_MAX = 400;
const boltPool = [];
let boltPoolCursor = 0;
const _boltGeo = new THREE.CylinderGeometry(0.009, 0.024, 2.35, 5);
_boltGeo.rotateX(Math.PI / 2);
const _boltMat = new THREE.MeshBasicMaterial({ color: 0xffb32b });
const boltVolleyInst = new THREE.InstancedMesh(_boltGeo, _boltMat, BOLT_POOL_MAX);
boltVolleyInst.frustumCulled = false;
boltVolleyInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
const _boltDummy = new THREE.Object3D();
const _boltHideMat = new THREE.Matrix4().makeScale(0, 0, 0);
for (let i = 0; i < BOLT_POOL_MAX; i++) {
  boltPool.push({ active: false, delay: 0, startOrigin: new THREE.Vector3(), pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, followLocal: false });
  boltVolleyInst.setMatrixAt(i, _boltHideMat);
}
boltVolleyInst.instanceMatrix.needsUpdate = true;
scene.add(boltVolleyInst);

// Spinning brass shell casings ejected during 200-bullet Gatling bursts!
const BRASS_POOL_MAX = 160;
const brassPool = [];
let brassPoolCursor = 0;
const _brassGeo = new THREE.CylinderGeometry(0.011, 0.011, 0.068, 6);
const _brassMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.25, metalness: 0.92 });
const brassBurstInst = new THREE.InstancedMesh(_brassGeo, _brassMat, BRASS_POOL_MAX);
brassBurstInst.frustumCulled = false;
brassBurstInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
for (let i = 0; i < BRASS_POOL_MAX; i++) {
  brassPool.push({ active: false, delay: 0, pos: new THREE.Vector3(), vel: new THREE.Vector3(), rot: new THREE.Vector3(), life: 0 });
  brassBurstInst.setMatrixAt(i, _boltHideMat);
}
brassBurstInst.instanceMatrix.needsUpdate = true;
scene.add(brassBurstInst);

const _boltUp = new THREE.Vector3(0, 1, 0);
const _boltRight = new THREE.Vector3();
const _boltRealUp = new THREE.Vector3();
const _boltDir = new THREE.Vector3();
const _boltLook = new THREE.Vector3();

function spawnBolt200Volley(origin, baseDir, spreadRad = 0.085, isLocal = false) {
  _boltDir.copy(baseDir).normalize();
  _boltRight.crossVectors(_boltDir, _boltUp);
  if (_boltRight.lengthSq() < 0.001) _boltRight.set(1, 0, 0);
  else _boltRight.normalize();
  _boltRealUp.crossVectors(_boltRight, _boltDir).normalize();

  // Launch 200 real supersonic fiery tracer bullets pouring out in a rapid 0.34s rotary stream!
  for (let i = 0; i < 200; i++) {
    const b = boltPool[boltPoolCursor];
    boltPoolCursor = (boltPoolCursor + 1) % BOLT_POOL_MAX;
    const ang = Math.random() * Math.PI * 2;
    const rad = Math.sqrt(Math.random()) * spreadRad;
    const sx = Math.cos(ang) * rad;
    const sy = Math.sin(ang) * rad;
    const spd = 185 + Math.random() * 65;
    b.startOrigin.copy(origin)
      .addScaledVector(_boltRight, (Math.random() - 0.5) * 0.1)
      .addScaledVector(_boltRealUp, (Math.random() - 0.5) * 0.1);
    b.pos.copy(b.startOrigin);
    b.vel.copy(_boltDir)
      .addScaledVector(_boltRight, sx)
      .addScaledVector(_boltRealUp, sy)
      .normalize()
      .multiplyScalar(spd);
    b.delay = (i / 200) * 0.34;
    b.life = 1.15 + Math.random() * 0.35;
    b.noDrop = false;
    b.followLocal = isLocal;
    b.active = true;
  }

  // Eject a fountain of 72 spinning golden brass shell casings out the side of the Gatling gun!
  for (let i = 0; i < 72; i++) {
    const c = brassPool[brassPoolCursor];
    brassPoolCursor = (brassPoolCursor + 1) % BRASS_POOL_MAX;
    c.delay = (i / 72) * 0.34;
    c.pos.copy(origin).addScaledVector(_boltRight, 0.16).addScaledVector(_boltRealUp, -0.05);
    c.vel.copy(_boltRight).multiplyScalar(2.4 + Math.random() * 2.2)
      .addScaledVector(_boltRealUp, 1.4 + Math.random() * 1.8)
      .addScaledVector(_boltDir, (Math.random() - 0.5) * 1.4);
    c.rot.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    c.life = 0.85 + Math.random() * 0.35;
    c.active = true;
  }
}

function spawnMgTracerBullet(origin, baseDir, ejectBrass = true) {
  _boltDir.copy(baseDir).normalize();
  _boltRight.crossVectors(_boltDir, _boltUp);
  if (_boltRight.lengthSq() < 0.001) _boltRight.set(1, 0, 0);
  else _boltRight.normalize();
  _boltRealUp.crossVectors(_boltRight, _boltDir).normalize();

  const b = boltPool[boltPoolCursor];
  boltPoolCursor = (boltPoolCursor + 1) % BOLT_POOL_MAX;
  b.startOrigin.copy(origin);
  b.pos.copy(origin);
  b.vel.copy(_boltDir).multiplyScalar(380);
  b.delay = 0;
  b.life = 4.2;
  b.noDrop = true;
  b.followLocal = false;
  b.active = true;

  if (ejectBrass) {
    const c = brassPool[brassPoolCursor];
    brassPoolCursor = (brassPoolCursor + 1) % BRASS_POOL_MAX;
    c.delay = 0;
    c.pos.copy(origin).addScaledVector(_boltDir, -1.15).addScaledVector(_boltRight, 0.22);
    c.vel.copy(_boltRight).multiplyScalar(2.6 + Math.random() * 1.6)
      .addScaledVector(_boltRealUp, 1.4 + Math.random() * 1.2)
      .addScaledVector(_boltDir, (Math.random() - 0.5) * 0.9);
    c.rot.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    c.life = 0.85;
    c.active = true;
  }
}

// Permanent Climbable Heavy Machine-Gun Fort Watchtower right next to Hunter's Camp!
const landmarkMgTower = (() => {
  const x = -24, z = -26, rotY = 0.72, deckH = 5.1;
  const y = T.getHeight(x, z);
  const mesh = buildStructureMesh('mg_tower', false, null);
  mesh.position.set(x, y, z);
  mesh.rotation.y = rotY;
  scene.add(mesh);
  return { id: 'landmark_mg_tower', name: 'Camp Heavy MG Tower', x, y, z, rotY, deckH, mesh, turret: mesh.userData.turret };
})();

function findNearbyMgTurret() {
  const check = (item) => {
    if (!item || !item.turret) return null;
    const gunY = item.y + (item.deckH || 5.1) + 0.25;
    const horizD = Math.hypot(state.pos.x - item.x, state.pos.z - item.z);
    if (horizD <= 3.1 && Math.abs(state.pos.y - gunY) <= 2.3) return item;
    return null;
  };
  const lm = check(landmarkMgTower);
  if (lm) return lm;
  for (const { data: b, mesh } of buildingsMap.values()) {
    if (b.type !== 'mg_tower' || !mesh.userData.turret) continue;
    const found = check({ id: b.id, name: 'Built MG Turret Tower', x: b.x, y: b.y, z: b.z, rotY: b.rotY || 0, deckH: 5.1, mesh, turret: mesh.userData.turret });
    if (found) return found;
  }
  return null;
}

// ============================================================================
// First-Person Viewmodels (9 Items!) & 3D Fishing Bobber + Line
// ============================================================================
const fpWeaponHolder = new THREE.Group();
const fpModels = {
  rifle: buildHuntingRifleMesh(),
  shotgun: buildShotgunMesh(),
  bow: buildBowMesh(),
  sniper: buildSniperMesh(),
  repeater: buildRepeaterMesh(),
  fishing_rod: buildFishingRodMesh(),
  hammer: buildHammerMesh(),
  camera: buildCameraMesh(),
  bolt200: buildBolt200Mesh()
};
Object.entries(fpModels).forEach(([k, m]) => {
  m.visible = k === 'rifle';
  fpWeaponHolder.add(m);
});
camera.add(fpWeaponHolder);

const muzzlePointLight = new THREE.PointLight(0xffcc66, 0, 12);
muzzlePointLight.position.set(0.18, -0.1, -1.1);
camera.add(muzzlePointLight);

// Local Fishing Bobber & 3D Line
function buildBobberMesh() {
  const g = new THREE.Group();
  const top = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.3 }));
  const bot = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 }));
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.24, 5), new THREE.MeshBasicMaterial({ color: 0xfef08a }));
  stem.position.y = 0.14;
  g.add(top, bot, stem);
  return g;
}

const localBobber = buildBobberMesh();
localBobber.visible = false;
scene.add(localBobber);

const fishingLineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
const fishingLine = new THREE.Line(fishingLineGeo, new THREE.LineBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.78 }));
fishingLine.visible = false;
fishingLine.frustumCulled = false;
scene.add(fishingLine);

const remoteBobbers = new Map();
const waterRipples = [];

function spawnWaterRipple(x, z, colorHex = 0xe0f2fe) {
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.15, 0.28, 24),
    new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(x, T.WATER_LEVEL + 0.06, z);
  scene.add(ring);
  waterRipples.push({ mesh: ring, life: 0.9, maxLife: 0.9 });
}

let localAvatar = null;

// ============================================================================
// Game State & Weapon Configs
// ============================================================================
const WEAPONS = {
  rifle: { name: 'MODEL 70 BOLT RIFLE', maxAmmo: 5, reloadTime: 1.85, cooldown: 0.65, pipClass: '', scopeFov: 21, zoomLabel: 'ZOOM 3.5x • HOLD L-SHIFT' },
  shotgun: { name: 'COACH DOUBLE-BARREL', maxAmmo: 2, reloadTime: 1.45, cooldown: 0.38, pipClass: 'shell', scopeFov: 56 },
  bow: { name: 'SILENT HUNTING BOW', maxAmmo: 99, reloadTime: 0.5, cooldown: 0.45, pipClass: 'arrow', scopeFov: 50 },
  sniper: { name: 'HEAVY .50 CAL SNIPER', maxAmmo: 3, reloadTime: 2.35, cooldown: 1.05, pipClass: 'sniper', scopeFov: 12, zoomLabel: 'ZOOM 6.0x • .50 CAL' },
  repeater: { name: 'LEVER-ACTION CARBINE', maxAmmo: 8, reloadTime: 1.7, cooldown: 0.28, pipClass: '', scopeFov: 44 },
  fishing_rod: { name: 'EMERALD FISHING ROD', maxAmmo: 1, reloadTime: 0.5, cooldown: 0.4, pipClass: 'rod', scopeFov: 64 },
  hammer: { name: 'CABIN BUILDER HAMMER', maxAmmo: 1, reloadTime: 0.3, cooldown: 0.28, pipClass: 'rod', scopeFov: 70 },
  camera: { name: 'WILDLIFE DSLR CAMERA', maxAmmo: 1, reloadTime: 0.3, cooldown: 0.5, pipClass: 'rod', scopeFov: 26 },
  bolt200: { name: 'APEX 200-BULLET MINIGUN', maxAmmo: 3, reloadTime: 2.3, cooldown: 0.8, pipClass: 'sniper', scopeFov: 42, unlockScore: 5000 }
};

const isEmbedded = window.self !== window.top;

const state = {
  joined: false, selfId: null, playerName: '', playerColor: '#f59e0b',
  pointerLocked: false, embedFallback: isEmbedded,
  draggingLook: false, lastDragX: 0, lastDragY: 0,
  isTypingChat: false, cameraMode: 'fp', sensitivity: 1.0,

  pos: new THREE.Vector3(0, T.getHeight(0, 0), 0),
  vel: new THREE.Vector3(0, 0, 0),
  yaw: 0, pitch: 0, onGround: true, crouching: false,
  hp: 100, wood: 450, stamina: 100, streak: 0, moveState: 'idle', cameraShake: 0,

  weapon: 'rifle',
  lastCombatWeapon: 'rifle',
  ammoByWeapon: { rifle: 5, shotgun: 2, bow: 99, sniper: 3, repeater: 8, fishing_rod: 1, hammer: 1, camera: 1, bolt200: 3 },
  score: 0, bolt200Unlocked: false, bolt200Spin: 0,
  inTurret: null, lmbHeld: false, mgCooldown: 0, mgFlashTimer: 0,
  aiming: false, aimFactor: 0,
  reloading: false, reloadTimer: 0,
  shotCooldown: 0, callCooldown: 0,
  bowDrawing: false, bowCharge: 0,

  fishingState: 'idle', // 'idle' | 'waiting' | 'bite'
  bobberPos: new THREE.Vector3(),

  buildPieceIdx: 0,
  buildRotY: 0,
  buildSnap: true,
  buildPreviewValid: false,
  buildPreviewPos: new THREE.Vector3(),

  recoilPitch: 0, recoilZ: 0, boltAnim: 0, muzzleFlashTimer: 0,
  bobPhase: 0, stepAccum: 0, swayX: 0, swayY: 0,
  traps: 3, coins: 250, outfit: 'default', ownedItems: [], shopItems: [], shopOpen: false, safeMode: false, gliding: false, inBoat: false, inRaft: false, inBalloon: false, ridingHorseIdx: -1, thermal: false, grappleTarget: null, mapId: 'pine', trophies: [], raceActive: false, raceStartMs: 0, raceNextCp: 0, drivingAtvId: null, atvSpeed: 0, atvSteer: 0, atvVelY: 0, atvAirTime: 0, atvJumpStart: null, lastAtvSend: 0, zipline: null, geyserCooldown: 0,
  worldTime: 0.44, activeEvent: null, lastNetSend: 0
};

const keys = {};
const remotePlayers = new Map();
const outlawsMap = new Map();
const animalsMap = new Map();
const buildingsMap = new Map(); // id -> { data, mesh }
const vehiclesMap = new Map();  // id -> { data, mesh, targetPos, targetYaw, wheels, frontSteerPivots, headlights }
const barrelsMap = new Map();   // id -> { data, mesh }
const trapsMap = new Map();     // id -> { data, mesh }
const explosions = [];
let buildGhost = null;
let buildGhostType = null;
const tracers = [];
const shellCasings = [];
const gunSmokePuffs = [];
let supplyCrateMesh = null;
let supplyCrateData = null;
const crateFlareSmoke = [];

// 3D Rain Weather Streaks
const RAIN_COUNT = 750;
const rainPositions = new Float32Array(RAIN_COUNT * 6);
for (let i = 0; i < RAIN_COUNT; i++) {
  const rx = (Math.random() - 0.5) * 60;
  const ry = Math.random() * 28;
  const rz = (Math.random() - 0.5) * 60;
  rainPositions[i * 6] = rx; rainPositions[i * 6 + 1] = ry; rainPositions[i * 6 + 2] = rz;
  rainPositions[i * 6 + 3] = rx - 0.08; rainPositions[i * 6 + 4] = ry - 0.85; rainPositions[i * 6 + 5] = rz;
}
const rainGeo = new THREE.BufferGeometry();
rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
const rainLines = new THREE.LineSegments(rainGeo, new THREE.LineBasicMaterial({ color: 0xcbe4f2, transparent: true, opacity: 0.42 }));
rainLines.visible = false;
rainLines.frustumCulled = false;
scene.add(rainLines);

function buildSupplyCrateMesh() {
  const g = new THREE.Group();
  const boxMat = new THREE.MeshStandardMaterial({ color: 0x5c4028, roughness: 0.8 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.35, metalness: 0.6 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.15, 1.4), boxMat);
  body.position.y = 0.58; body.castShadow = true; body.receiveShadow = true; g.add(body);
  const band = new THREE.Mesh(new THREE.BoxGeometry(1.46, 0.16, 1.46), trimMat);
  band.position.y = 0.58; g.add(band);
  const beaconOrb = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), new THREE.MeshBasicMaterial({ color: 0xfb923c }));
  beaconOrb.position.y = 1.3; g.add(beaconOrb);

  // Parachute canopy (hidden once landed)
  const chute = new THREE.Group();
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(2.4, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xf97316, side: THREE.DoubleSide, roughness: 0.7 }));
  canopy.position.y = 4.2; chute.add(canopy);
  [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]].forEach(([cx, cz]) => {
    const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 3.6, 4), new THREE.MeshBasicMaterial({ color: 0xf8fafc }));
    cord.position.set(cx * 0.65, 2.6, cz * 0.65); cord.rotation.z = -cx * 0.2; cord.rotation.x = cz * 0.2; chute.add(cord);
  });
  g.add(chute);
  g.userData.chute = chute;
  return g;
}
const flyingArrows = [];
const impactParticles = [];
const radarPings = [];

const raycaster = new THREE.Raycaster();
const tmpVec = new THREE.Vector3();
const tmpDir = new THREE.Vector3();

// ============================================================================
// DOM Elements
// ============================================================================
const menuOverlay = document.getElementById('menu-overlay');
const authSection = document.getElementById('auth-section');
const tabSignup = document.getElementById('tab-signup');
const tabLogin = document.getElementById('tab-login');
const authForm = document.getElementById('auth-form');
const signupNameGroup = document.getElementById('signup-name-group');
const nameInput = document.getElementById('player-name-input');
const authEmailInput = document.getElementById('auth-email-input');
const authPassInput = document.getElementById('auth-pass-input');
const authErrorEl = document.getElementById('auth-error');
const authSubmitBtn = document.getElementById('auth-submit-btn');
const signedInBar = document.getElementById('signed-in-bar');
const signedInNameEl = document.getElementById('signed-in-name');
const signedInEmailEl = document.getElementById('signed-in-email');
const signoutBtn = document.getElementById('signout-btn');
const playBtn = document.getElementById('play-btn');
const connStatus = document.getElementById('connection-status');
const camFpBtn = document.getElementById('cam-fp-btn');
const camTpBtn = document.getElementById('cam-tp-btn');
const sensSlider = document.getElementById('sens-slider');
const sensVal = document.getElementById('sens-val');

const hudEl = document.getElementById('hud');
const damageVignette = document.getElementById('damage-vignette');
const clawOverlay = document.getElementById('claw-overlay');
const scopeOverlay = document.getElementById('scope-overlay');
const scopeRangeEl = document.getElementById('scope-range');
const crosshairEl = document.getElementById('crosshair');
const bowChargeWrap = document.getElementById('bow-charge-wrap');
const bowChargeFill = document.getElementById('bow-charge-fill');
const fishingPromptEl = document.getElementById('fishing-prompt');
const cratePromptEl = document.getElementById('crate-prompt');
const deathBannerEl = document.getElementById('death-banner');
const pvpZonePillEl = document.getElementById('pvp-zone-pill');
const coinsCountEl = document.getElementById('coins-count');
const shopBtnEl = document.getElementById('shop-btn');
const shopModalEl = document.getElementById('shop-modal');
const shopCoinsValEl = document.getElementById('shop-coins-val');
const shopCloseBtnEl = document.getElementById('shop-close-btn');
const shopGridEl = document.getElementById('shop-grid');
const shopMsgEl = document.getElementById('shop-msg');

function updateCoinsUI() {
  const c = Math.round(state.coins || 0);
  if (coinsCountEl) coinsCountEl.textContent = String(c);
  if (shopCoinsValEl) shopCoinsValEl.textContent = String(c);
}

function renderShopModal() {
  if (!shopGridEl) return;
  updateCoinsUI();
  shopGridEl.innerHTML = '';
  const items = state.shopItems || [];
  // Add Classic Hunter outfit reset card if player owns any outfit
  const hasAnyOutfit = state.ownedItems.some(id => id.startsWith('outfit_'));
  if (hasAnyOutfit) {
    const eq = state.outfit === 'default';
    const card = document.createElement('div');
    card.className = `shop-item owned ${eq ? 'equipped' : ''}`;
    card.innerHTML = `
      <div>
        <div class="shop-item-top"><span class="shop-ico">🧥</span><div><div class="shop-name">Classic Hunter</div><div class="shop-cat">Outfit</div></div></div>
        <div class="shop-desc">Your original signature frontier hunting vest & hat.</div>
      </div>
      <button class="shop-buy-btn ${eq ? 'equipped-btn' : 'owned-btn'}">${eq ? '✓ Equipped' : 'Equip'}</button>
    `;
    card.querySelector('button').addEventListener('click', () => { if (!eq) socket.emit('equipOutfit', { outfit: 'default' }); });
    shopGridEl.appendChild(card);
  }
  items.forEach(item => {
    const owned = state.ownedItems.includes(item.id);
    const equipped = item.cat === 'outfit' && state.outfit === item.id;
    const card = document.createElement('div');
    card.className = `shop-item ${owned ? 'owned' : ''} ${equipped ? 'equipped' : ''}`;
    let btnClass = '', btnLabel = `Buy • 🪙 ${item.cost}`;
    if (equipped) { btnClass = 'equipped-btn'; btnLabel = '✓ Equipped'; }
    else if (owned && item.cat === 'outfit') { btnClass = 'owned-btn'; btnLabel = 'Equip Outfit'; }
    else if (owned && item.cat === 'upgrade') { btnClass = 'equipped-btn'; btnLabel = '✓ Active Upgrade'; }
    let stockTag = '';
    if (item.id === 'trap_pack') stockTag = ` • Holding: ${state.traps ?? 0}`;
    else if (item.id === 'medkit_pack') stockTag = ` • Holding: ${state.medkits ?? 0}`;
    else if (item.id === 'wood_crate') stockTag = ` • Holding: ${state.wood ?? 0}`;
    card.innerHTML = `
      <div>
        <div class="shop-item-top"><span class="shop-ico">${item.icon}</span><div><div class="shop-name">${item.name}</div><div class="shop-cat">${item.cat}${stockTag}</div></div></div>
        <div class="shop-desc">${item.desc}</div>
      </div>
      <button class="shop-buy-btn ${btnClass}">${btnLabel}</button>
    `;
    card.querySelector('button').addEventListener('click', () => {
      if (equipped || (owned && item.cat === 'upgrade')) return;
      socket.emit('shopBuy', { itemId: item.id });
    });
    shopGridEl.appendChild(card);
  });
}

function toggleShopModal(forceOpen) {
  if (!state.joined) return;
  const open = typeof forceOpen === 'boolean' ? forceOpen : !state.shopOpen;
  state.shopOpen = open;
  if (shopModalEl) shopModalEl.classList.toggle('hidden', !open);
  if (open) {
    state.aiming = false; state.rmbAiming = false; state.bowDrawing = false;
    Object.keys(keys).forEach(k => (keys[k] = false));
    if (document.pointerLockElement) document.exitPointerLock();
    if (shopMsgEl) shopMsgEl.classList.add('hidden');
    renderShopModal();
  } else {
    tryLockPointer();
  }
}

if (shopBtnEl) shopBtnEl.addEventListener('click', () => toggleShopModal(true));
if (shopCloseBtnEl) shopCloseBtnEl.addEventListener('click', () => toggleShopModal(false));

// === MULTI-SERVER FLEET BROWSER (20+ Sharded Servers • 1,000+ Capacity) ===
const serverModalEl = document.getElementById('server-modal');
const serverGridEl = document.getElementById('server-grid');
const serverFleetBadgeEl = document.getElementById('server-fleet-badge');
const serverRefreshBtn = document.getElementById('server-refresh-btn');
const serverCloseBtn = document.getElementById('server-close-btn');
const serverRegionsEl = document.getElementById('server-regions');
const lobbyServerLabelEl = document.getElementById('lobby-server-label');
const lobbyServersBtn = document.getElementById('lobby-servers-btn');
const playersOnlineBoxEl = document.getElementById('players-online-box');
const modeChooserEl = document.getElementById('mode-chooser');
const enterPublicBtn = document.getElementById('enter-public-btn');
const enterHomeBtn = document.getElementById('enter-home-btn');
const modalHomeBtn = document.getElementById('modal-home-btn');
const lbTitleEl = document.getElementById('lb-title');
const lbSubEl = document.getElementById('lb-sub');
const lbResetNoteEl = document.getElementById('lb-reset-note');

let serverListCache = [];
let serverRegionFilter = 'All';

function formatCountdownMs(ms) {
  const rem = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(rem / 3600);
  const m = Math.floor((rem % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function updateServerPillUI() {
  if (!onlineCountEl) return;
  const srv = state.currentServer;
  const fl = state.fleetInfo;
  if (srv) {
    const isHome = srv.mode === 'home';
    if (isHome) {
      onlineCountEl.textContent = `🏡 Home Land • Saved Forever [L]`;
      if (playersOnlineBoxEl) playersOnlineBoxEl.title = `${srv.name} — Private permanent estate! Everything you build stays forever unless deleted. Click or press [L] to switch.`;
      if (lbTitleEl) lbTitleEl.textContent = '🏡 HOME LAND';
      if (lbSubEl) lbSubEl.textContent = 'LIFETIME';
      if (lbResetNoteEl) {
        lbResetNoteEl.textContent = '✓ Permanent Estate • Builds Saved Forever';
        lbResetNoteEl.className = 'lb-reset-note home';
      }
    } else {
      const shortName = srv.name.split('•')[0].trim();
      onlineCountEl.textContent = `🏆 ${shortName} • ${srv.online}/${srv.capacity} [L]`;
      if (playersOnlineBoxEl && fl) {
        playersOnlineBoxEl.title = `${srv.name} (${srv.online}/${srv.capacity}) • Public Hunting Day Competition • Global: ${fl.totalOnline}/${fl.totalCapacity} online • Click or press [L] to switch!`;
      }
      if (lbTitleEl) lbTitleEl.textContent = '🏆 HUNTING DAY';
      if (lbSubEl) lbSubEl.textContent = "TODAY'S PTS";
      if (lbResetNoteEl) {
        const left = srv.nextResetAt ? formatCountdownMs(srv.nextResetAt - Date.now()) : 'Midnight';
        lbResetNoteEl.textContent = `Builds reset next day (${left})`;
        lbResetNoteEl.className = 'lb-reset-note';
      }
    }
  }
  if (modalHomeBtn) {
    const inHome = !!(state.joined && state.currentServer && state.currentServer.mode === 'home');
    modalHomeBtn.textContent = inHome ? '✓ In Home Land' : (state.joined ? '🏡 Switch to Home Land' : '🏡 Enter Home Land');
    modalHomeBtn.classList.toggle('current', inHome);
  }
}

function renderServerGrid() {
  if (!serverGridEl) return;
  serverGridEl.innerHTML = '';
  const curId = state.currentServer ? state.currentServer.id : '';
  const list = serverListCache.filter(s => serverRegionFilter === 'All' || s.region === serverRegionFilter);
  list.forEach(srv => {
    const isCurrent = state.joined && srv.id === curId;
    const isSelectedLobby = !state.joined && state.selectedServerId === srv.id;
    const pct = Math.min(100, Math.round((srv.online / Math.max(1, srv.capacity)) * 100));
    const fillCls = srv.status === 'full' ? 'full' : (srv.status === 'busy' ? 'busy' : '');
    const card = document.createElement('div');
    card.className = `srv-item ${isCurrent || isSelectedLobby ? 'current' : ''} ${srv.peaceful ? 'peaceful' : ''}`;
    let btnText = state.joined ? 'Switch Server' : 'Select Server';
    let btnCls = '';
    if (isCurrent) { btnText = '✓ Current Server'; btnCls = 'equipped-btn'; }
    else if (isSelectedLobby) { btnText = '✓ Selected'; btnCls = 'owned-btn'; }
    else if (srv.online >= srv.capacity) { btnText = 'Server Full'; btnCls = 'equipped-btn'; }
    card.innerHTML = `
      <div class="srv-top">
        <div class="srv-name">${srv.name}</div>
      </div>
      <div class="srv-tags">
        <span class="srv-tag">${srv.region}</span>
        <span class="srv-tag">${srv.mapId === 'rocky' ? '🏔 Rocky Peaks' : '🌲 Pine Valley'}</span>
        ${srv.peaceful ? '<span class="srv-tag peace">🛡 Safe PvE</span>' : ''}
      </div>
      <div class="srv-bar-wrap"><div class="srv-bar-fill ${fillCls}" style="width:${Math.max(4, pct)}%"></div></div>
      <div class="srv-meta">
        <span><b>${srv.online}</b> / ${srv.capacity} Hunters</span>
        <span>${srv.status.toUpperCase()}</span>
      </div>
      <button class="shop-buy-btn ${btnCls}" type="button">${btnText}</button>
    `;
    card.querySelector('button').addEventListener('click', () => {
      if (isCurrent || srv.online >= srv.capacity) return;
      state.selectedServerId = srv.id;
      if (lobbyServerLabelEl) lobbyServerLabelEl.textContent = `${srv.name} (${srv.online}/${srv.capacity})`;
      if (state.joined) {
        toggleServerModal(false);
        showScorePopup(`🏆 TRAVELING TO ${srv.name.toUpperCase()}...`);
        socket.emit('switchServer', { mode: 'public', serverId: srv.id });
      } else {
        toggleServerModal(false);
      }
    });
    serverGridEl.appendChild(card);
  });
}

async function fetchServerList() {
  try {
    const resp = await fetch('/api/servers');
    if (!resp.ok) return;
    const data = await resp.json();
    serverListCache = Array.isArray(data.servers) ? data.servers : [];
    state.fleetInfo = {
      totalOnline: data.totalOnline || 0,
      totalCapacity: data.totalCapacity || 1000,
      totalServers: data.totalServers || serverListCache.length
    };
    if (serverFleetBadgeEl) {
      serverFleetBadgeEl.textContent = `${state.fleetInfo.totalOnline} / ${state.fleetInfo.totalCapacity} Online • ${state.fleetInfo.totalServers} Servers`;
    }
    if (lobbyServerLabelEl && !state.selectedServerId) {
      lobbyServerLabelEl.textContent = `Auto-Best • ${state.fleetInfo.totalOnline}/${state.fleetInfo.totalCapacity} Online (${state.fleetInfo.totalServers} Servers)`;
    }
    updateServerPillUI();
    renderServerGrid();
  } catch (_) { /* ignore transient fetch errors */ }
}

function toggleServerModal(forceOpen) {
  const open = typeof forceOpen === 'boolean' ? forceOpen : !state.serverModalOpen;
  state.serverModalOpen = open;
  if (serverModalEl) serverModalEl.classList.toggle('hidden', !open);
  if (open) {
    if (state.shopOpen) { state.shopOpen = false; if (shopModalEl) shopModalEl.classList.add('hidden'); }
    state.aiming = false; state.rmbAiming = false; state.bowDrawing = false;
    Object.keys(keys).forEach(k => (keys[k] = false));
    if (document.pointerLockElement) document.exitPointerLock();
    fetchServerList();
  } else if (state.joined && menuOverlay.classList.contains('hidden')) {
    tryLockPointer();
  }
}

if (playersOnlineBoxEl) playersOnlineBoxEl.addEventListener('click', () => toggleServerModal(true));
if (lobbyServersBtn) lobbyServersBtn.addEventListener('click', () => toggleServerModal(true));
if (serverRefreshBtn) serverRefreshBtn.addEventListener('click', () => fetchServerList());
if (serverCloseBtn) serverCloseBtn.addEventListener('click', () => toggleServerModal(false));
if (modalHomeBtn) {
  modalHomeBtn.addEventListener('click', () => {
    if (state.joined && state.currentServer && state.currentServer.mode === 'home') return;
    toggleServerModal(false);
    if (!authToken) { showAuthError('Please sign in first to enter your Home Hunting Land.'); return; }
    sound.init();
    if (state.joined) {
      showScorePopup('🏡 TRAVELING TO MY HOME HUNTING LAND...');
      socket.emit('switchServer', { mode: 'home' });
    } else {
      socket.emit('join', { token: authToken, mode: 'home' });
    }
  });
}
if (serverRegionsEl) {
  serverRegionsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.srv-tab');
    if (!btn) return;
    serverRegionFilter = btn.dataset.region || 'All';
    serverRegionsEl.querySelectorAll('.srv-tab').forEach(b => b.classList.toggle('active', b === btn));
    renderServerGrid();
  });
}
fetchServerList();

// === FRIENDS & CLANS SOCIAL MODAL ([F] key or Top Bar Pill) ===
const socialBtnEl = document.getElementById('social-btn');
const socialBadgeEl = document.getElementById('social-badge');
const socialModalEl = document.getElementById('social-modal');
const socialCloseBtn = document.getElementById('social-close-btn');
const socialRefreshBtn = document.getElementById('social-refresh-btn');
const socialMsgEl = document.getElementById('social-msg');
const socialTabsEl = document.getElementById('social-tabs');
const socialBodyEl = document.getElementById('social-body');

let socialTab = 'friends';
let selectedClanColor = '#f59e0b';
let socialData = { friends: [], requests: [], myClan: null, topClans: [], serverHunters: [], clanTag: '' };

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function updateSocialBadge() {
  if (!socialBadgeEl) return;
  const reqCount = (socialData.requests || []).length;
  socialBadgeEl.textContent = String(reqCount);
  socialBadgeEl.classList.toggle('hidden', reqCount <= 0);
}

function renderSocialModal() {
  if (!socialBodyEl) return;
  socialBodyEl.innerHTML = '';

  if (socialTab === 'friends') {
    // 1. Add Friend bar
    const addRow = document.createElement('form');
    addRow.className = 'social-form-row';
    addRow.innerHTML = `
      <input type="text" class="social-input" id="friend-add-input" placeholder="Enter Hunter Name or Email to add friend..." maxlength="64" />
      <button type="submit" class="social-btn-sm green">+ Send Friend Request</button>
    `;
    addRow.addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = addRow.querySelector('#friend-add-input');
      const q = inp ? inp.value.trim() : '';
      if (q) { socket.emit('friendAdd', { query: q }); inp.value = ''; }
    });
    socialBodyEl.appendChild(addRow);

    // 2. Incoming Friend Requests
    if (socialData.requests && socialData.requests.length) {
      const t = document.createElement('div');
      t.className = 'social-section-title';
      t.textContent = `Incoming Friend Requests (${socialData.requests.length})`;
      socialBodyEl.appendChild(t);
      const list = document.createElement('div');
      list.className = 'social-list';
      socialData.requests.forEach(r => {
        const row = document.createElement('div');
        row.className = 'social-row';
        row.innerHTML = `
          <div class="social-row-left">
            ${r.clanTag ? `<span class="clan-tag-pill">[${escapeHtml(r.clanTag)}]</span>` : ''}
            <b>${escapeHtml(r.name)}</b>
            <span style="font-size:11.5px;color:#94a3b8">${r.score.toLocaleString()} pts</span>
          </div>
          <div class="social-row-actions">
            <button type="button" class="social-btn-sm green" data-act="accept">✓ Accept</button>
            <button type="button" class="social-btn-sm danger" data-act="decline">✕</button>
          </div>
        `;
        row.querySelector('[data-act="accept"]').addEventListener('click', () => socket.emit('friendRespond', { email: r.email, accept: true }));
        row.querySelector('[data-act="decline"]').addEventListener('click', () => socket.emit('friendRespond', { email: r.email, accept: false }));
        list.appendChild(row);
      });
      socialBodyEl.appendChild(list);
    }

    // 3. Friends List
    const ft = document.createElement('div');
    ft.className = 'social-section-title';
    const onlineF = (socialData.friends || []).filter(f => f.online).length;
    ft.textContent = `Friends (${onlineF} online / ${(socialData.friends || []).length} total)`;
    socialBodyEl.appendChild(ft);

    const flist = document.createElement('div');
    flist.className = 'social-list';
    if (!socialData.friends || !socialData.friends.length) {
      flist.innerHTML = '<div style="font-size:12.5px;color:#94a3b8;padding:10px 4px">No friends yet! Add a friend by their Hunter Name or Email above — once friends, you can join each other\'s server or visit their Home Land!</div>';
    } else {
      socialData.friends.forEach(f => {
        const row = document.createElement('div');
        row.className = 'social-row';
        row.innerHTML = `
          <div class="social-row-left">
            <span class="social-dot ${f.online ? 'on' : ''}"></span>
            ${f.clanTag ? `<span class="clan-tag-pill" style="border-color:${escapeHtml(f.clanColor || '#f59e0b')}">[${escapeHtml(f.clanTag)}]</span>` : ''}
            <div>
              <div style="font-weight:800;font-size:13px">${escapeHtml(f.name)}</div>
              <div style="font-size:11px;color:#94a3b8">${f.online ? `🟢 ${escapeHtml(f.serverName)}` : 'Offline'} • ${f.score.toLocaleString()} pts</div>
            </div>
          </div>
          <div class="social-row-actions">
            ${f.online ? `<button type="button" class="social-btn-sm" data-act="join">${f.serverMode === 'home' ? '🏡 Visit Home' : '🌐 Join Server'}</button>` : ''}
            <button type="button" class="social-btn-sm danger" data-act="remove" title="Remove Friend">Remove</button>
          </div>
        `;
        const jBtn = row.querySelector('[data-act="join"]');
        if (jBtn) jBtn.addEventListener('click', () => { toggleSocialModal(false); socket.emit('joinFriend', { email: f.email }); });
        row.querySelector('[data-act="remove"]').addEventListener('click', () => socket.emit('friendRemove', { email: f.email }));
        flist.appendChild(row);
      });
    }
    socialBodyEl.appendChild(flist);
  } else if (socialTab === 'clans') {
    // 1. My Clan OR Create Clan Card
    if (socialData.myClan) {
      const c = socialData.myClan;
      const hero = document.createElement('div');
      hero.className = 'clan-card-hero';
      hero.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <div style="display:flex;align-items:center;gap:8px">
            <span class="clan-tag-pill" style="font-size:13px;border-color:${escapeHtml(c.color)};color:${escapeHtml(c.color)}">[${escapeHtml(c.tag)}]</span>
            <div>
              <div style="font-size:15px;font-weight:800;color:#fff">${escapeHtml(c.name)}</div>
              <div style="font-size:11.5px;color:#cbd5e1">${c.members.length} Members • 🏆 ${c.totalScore.toLocaleString()} Combined Clan Points • 🤝 Friendly-Fire Protected</div>
            </div>
          </div>
          <button type="button" class="social-btn-sm danger" id="clan-leave-btn">Leave Clan</button>
        </div>
        <form class="social-form-row" id="clan-chat-form">
          <input type="text" class="social-input" id="clan-chat-input" placeholder="Message all [${escapeHtml(c.tag)}] clanmates across every server (or type /c in chat)..." maxlength="150" />
          <button type="submit" class="social-btn-sm purple">Send Clan Chat</button>
        </form>
      `;
      hero.querySelector('#clan-leave-btn').addEventListener('click', () => socket.emit('clanLeave'));
      hero.querySelector('#clan-chat-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const inp = hero.querySelector('#clan-chat-input');
        const txt = inp ? inp.value.trim() : '';
        if (txt) { socket.emit('clanChat', { text: txt }); inp.value = ''; }
      });
      const mList = document.createElement('div');
      mList.className = 'social-list';
      c.members.forEach(m => {
        const mr = document.createElement('div');
        mr.className = 'social-row';
        mr.innerHTML = `
          <div class="social-row-left">
            <span class="social-dot ${m.online ? 'on' : ''}"></span>
            <b>${escapeHtml(m.name)}</b> ${m.isLeader ? '<span class="clan-tag-pill">👑 Leader</span>' : ''}
            <span style="font-size:11px;color:#94a3b8">${m.online ? escapeHtml(m.serverName) : 'Offline'}</span>
          </div>
          <span style="font-size:12px;font-weight:700;color:#fbbf24">${m.score.toLocaleString()} pts</span>
        `;
        mList.appendChild(mr);
      });
      hero.appendChild(mList);
      socialBodyEl.appendChild(hero);
    } else {
      const form = document.createElement('form');
      form.className = 'clan-card-hero';
      const swatches = ['#f59e0b', '#ef4444', '#38bdf8', '#10b981', '#a855f7', '#ec4899', '#eab308'];
      form.innerHTML = `
        <div style="font-size:14px;font-weight:800;color:#f3e8ff">🛡 Create Your Own Hunting Clan</div>
        <div class="social-form-row">
          <input type="text" class="social-input" id="clan-tag-input" placeholder="Tag (2–5 chars, e.g. APEX)" maxlength="5" style="max-width:165px;text-transform:uppercase" />
          <input type="text" class="social-input" id="clan-name-input" placeholder="Clan Name (e.g. Timber Wolves)" maxlength="20" />
          <button type="submit" class="social-btn-sm purple">+ Create Clan</button>
        </div>
        <div class="clan-color-row">
          <span style="font-size:11.5px;color:#cbd5e1;margin-right:4px">Clan Color:</span>
          ${swatches.map(col => `<span class="clan-swatch ${col === selectedClanColor ? 'active' : ''}" data-col="${col}" style="background:${col}"></span>`).join('')}
        </div>
      `;
      form.querySelectorAll('.clan-swatch').forEach(sw => {
        sw.addEventListener('click', () => {
          selectedClanColor = sw.dataset.col;
          form.querySelectorAll('.clan-swatch').forEach(s => s.classList.toggle('active', s === sw));
        });
      });
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const tag = (form.querySelector('#clan-tag-input').value || '').trim();
        const name = (form.querySelector('#clan-name-input').value || '').trim();
        socket.emit('clanCreate', { tag, name, color: selectedClanColor });
      });
      socialBodyEl.appendChild(form);
    }

    // 2. Top Clans Leaderboard
    const ct = document.createElement('div');
    ct.className = 'social-section-title';
    ct.textContent = `Top Hunting Clans (${(socialData.topClans || []).length})`;
    socialBodyEl.appendChild(ct);
    const clist = document.createElement('div');
    clist.className = 'social-list';
    if (!socialData.topClans || !socialData.topClans.length) {
      clist.innerHTML = '<div style="font-size:12.5px;color:#94a3b8;padding:8px 4px">No clans created yet — be the first to start a Hunting Clan above!</div>';
    } else {
      socialData.topClans.forEach((c, idx) => {
        const isMine = socialData.myClan && socialData.myClan.tag === c.tag;
        const row = document.createElement('div');
        row.className = 'social-row';
        row.innerHTML = `
          <div class="social-row-left">
            <span style="font-size:12px;color:#94a3b8;width:20px">#${idx + 1}</span>
            <span class="clan-tag-pill" style="border-color:${escapeHtml(c.color)};color:${escapeHtml(c.color)}">[${escapeHtml(c.tag)}]</span>
            <div>
              <div style="font-weight:800;font-size:13px">${escapeHtml(c.name)}</div>
              <div style="font-size:11px;color:#94a3b8">${c.memberCount} Members (${c.onlineCount} online) • 🏆 ${c.totalScore.toLocaleString()} pts</div>
            </div>
          </div>
          <div class="social-row-actions">
            ${isMine ? '<span class="clan-tag-pill">✓ Your Clan</span>' : '<button type="button" class="social-btn-sm green" data-act="join">Join Clan</button>'}
          </div>
        `;
        const jb = row.querySelector('[data-act="join"]');
        if (jb) jb.addEventListener('click', () => socket.emit('clanJoin', { tag: c.tag }));
        clist.appendChild(row);
      });
    }
    socialBodyEl.appendChild(clist);
  } else {
    // 3. Hunters currently in this server
    const nt = document.createElement('div');
    nt.className = 'social-section-title';
    nt.textContent = `Other Hunters in This Server (${(socialData.serverHunters || []).length})`;
    socialBodyEl.appendChild(nt);
    const nlist = document.createElement('div');
    nlist.className = 'social-list';
    if (!socialData.serverHunters || !socialData.serverHunters.length) {
      nlist.innerHTML = '<div style="font-size:12.5px;color:#94a3b8;padding:10px 4px">No other hunters in this server right now. Switch to another Public server [L] or add friends by name/email in the Friends tab!</div>';
    } else {
      socialData.serverHunters.forEach(h => {
        const row = document.createElement('div');
        row.className = 'social-row';
        row.innerHTML = `
          <div class="social-row-left">
            <span class="social-dot on"></span>
            ${h.clanTag ? `<span class="clan-tag-pill">[${escapeHtml(h.clanTag)}]</span>` : ''}
            <b>${escapeHtml(h.name)}</b>
            <span style="font-size:11.5px;color:#94a3b8">${h.score.toLocaleString()} pts</span>
          </div>
          <div class="social-row-actions">
            ${h.isFriend ? '<span class="clan-tag-pill">✓ Friend</span>' : '<button type="button" class="social-btn-sm green" data-act="add">+ Add Friend</button>'}
          </div>
        `;
        const ab = row.querySelector('[data-act="add"]');
        if (ab) ab.addEventListener('click', () => socket.emit('friendAdd', { query: h.name }));
        nlist.appendChild(row);
      });
    }
    socialBodyEl.appendChild(nlist);
  }
}

function toggleSocialModal(forceOpen) {
  if (!state.joined) return;
  const open = typeof forceOpen === 'boolean' ? forceOpen : !state.socialOpen;
  state.socialOpen = open;
  if (socialModalEl) socialModalEl.classList.toggle('hidden', !open);
  if (open) {
    if (state.shopOpen) { state.shopOpen = false; if (shopModalEl) shopModalEl.classList.add('hidden'); }
    if (state.serverModalOpen) { state.serverModalOpen = false; if (serverModalEl) serverModalEl.classList.add('hidden'); }
    state.aiming = false; state.rmbAiming = false; state.bowDrawing = false; state.lmbHeld = false;
    Object.keys(keys).forEach(k => (keys[k] = false));
    if (document.pointerLockElement) document.exitPointerLock();
    if (socialMsgEl) socialMsgEl.classList.add('hidden');
    socket.emit('socialSync');
    renderSocialModal();
  } else if (menuOverlay.classList.contains('hidden')) {
    tryLockPointer();
  }
}

if (socialBtnEl) socialBtnEl.addEventListener('click', () => toggleSocialModal(true));
if (socialCloseBtn) socialCloseBtn.addEventListener('click', () => toggleSocialModal(false));
if (socialRefreshBtn) socialRefreshBtn.addEventListener('click', () => socket.emit('socialSync'));
if (socialTabsEl) {
  socialTabsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.srv-tab');
    if (!btn) return;
    socialTab = btn.dataset.stab || 'friends';
    socialTabsEl.querySelectorAll('.srv-tab').forEach(b => b.classList.toggle('active', b === btn));
    renderSocialModal();
  });
}

const medkitSlotEl = document.getElementById('medkit-slot');
const medkitCountEl = document.getElementById('medkit-count');
const trapSlotEl = document.getElementById('trap-slot');
const trapCountEl = document.getElementById('trap-count');
const hitmarkerEl = document.getElementById('hitmarker');
const scorePopupEl = document.getElementById('score-popup');
const compassDirEl = document.getElementById('compass-dir');
const compassDegEl = document.getElementById('compass-deg');
const locationLabelEl = document.getElementById('location-label');
const timeIconEl = document.getElementById('time-icon');
const timeLabelEl = document.getElementById('time-label');
const onlineCountEl = document.getElementById('online-count');
const woodCountEl = document.getElementById('wood-count');
const streakPillEl = document.getElementById('streak-pill');
const buildBarEl = document.getElementById('build-bar');
const buildPiecesRowEl = document.getElementById('build-pieces-row');
const snapLabelEl = document.getElementById('snap-label');
const eventBannerEl = document.getElementById('event-banner');
const eventTitleEl = document.getElementById('event-title');
const eventTimerEl = document.getElementById('event-timer');
const embedHintEl = document.getElementById('embed-hint');
const popoutLinkEl = document.getElementById('popout-link');

const radarCanvas = document.getElementById('radar-canvas');
const radarCtx = radarCanvas.getContext('2d');
const lbListEl = document.getElementById('leaderboard-list');
const killFeedEl = document.getElementById('kill-feed');
const chatPanel = document.getElementById('chat-panel');
const chatToggleBtn = document.getElementById('chat-toggle-btn');
const chatMessagesEl = document.getElementById('chat-messages');
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');

const weaponNameEl = document.getElementById('weapon-name');
const ammoPipsEl = document.getElementById('ammo-pips');
const ammoTextEl = document.getElementById('ammo-text');
const ammoMaxEl = document.getElementById('ammo-max');
const reloadBarWrap = document.getElementById('reload-bar-wrap');
const reloadBar = document.getElementById('reload-bar');
const hpBar = document.getElementById('hp-bar');
const staminaBar = document.getElementById('stamina-bar');
const camModeBadge = document.getElementById('cam-mode-badge');
const weaponSlotEls = document.querySelectorAll('.w-slot[data-weapon]');
const callSlotEl = document.getElementById('call-slot');

if (popoutLinkEl) popoutLinkEl.href = window.location.href;

// ============================================================================
// UI Helpers & Self-Deleting Chat (No Scroll!)
// ============================================================================
function renderBuildBar() {
  buildPiecesRowEl.innerHTML = '';
  BUILD_CATALOG.forEach((bp, idx) => {
    const pill = document.createElement('div');
    pill.className = 'bp-pill' + (idx === state.buildPieceIdx ? ' active' : '');
    pill.innerHTML = `${bp.label}<span class="bp-cost">${bp.cost}🪵</span>`;
    buildPiecesRowEl.appendChild(pill);
  });
  snapLabelEl.textContent = state.buildSnap ? 'Snap: ON' : 'Snap: OFF';
}

function updateWoodUI() {
  woodCountEl.textContent = String(Math.round(state.wood));
}

function renderWeaponUI() {
  const def = WEAPONS[state.weapon];
  const curAmmo = state.ammoByWeapon[state.weapon];
  weaponNameEl.textContent = def.name;
  ammoTextEl.textContent = state.weapon === 'bow' ? '∞' : (state.weapon === 'fishing_rod' ? '🎣' : (state.weapon === 'hammer' ? '🔨' : String(curAmmo)));
  ammoMaxEl.textContent = (state.weapon === 'bow' || state.weapon === 'fishing_rod' || state.weapon === 'hammer') ? '' : `/${def.maxAmmo}`;

  ammoPipsEl.innerHTML = '';
  const pipCount = state.weapon === 'bow' ? 6 : def.maxAmmo;
  for (let i = 0; i < pipCount; i++) {
    const pip = document.createElement('div');
    pip.className = `ammo-pip ${def.pipClass}` + (state.weapon !== 'bow' && state.weapon !== 'fishing_rod' && state.weapon !== 'hammer' && i >= curAmmo ? ' spent' : '');
    ammoPipsEl.appendChild(pip);
  }

  weaponSlotEls.forEach(el => el.classList.toggle('active', el.dataset.weapon === state.weapon));
  Object.entries(fpModels).forEach(([k, m]) => { m.visible = k === state.weapon; });
  crosshairEl.classList.toggle('shotgun', state.weapon === 'shotgun');
  buildBarEl.classList.toggle('hidden', state.weapon !== 'hammer');
  if (buildGhost) buildGhost.visible = state.weapon === 'hammer';
  if (def.zoomLabel) scopeRangeEl.textContent = def.zoomLabel;
  if (state.weapon === 'hammer') renderBuildBar();
}

function cancelFishing() {
  if (state.fishingState !== 'idle') {
    state.fishingState = 'idle';
    localBobber.visible = false;
    fishingLine.visible = false;
    socket.emit('fishCancel');
  }
}

function updateBolt200UnlockUI(newScore, announce = true) {
  if (typeof newScore === 'number') state.score = newScore;
  const unlocked = !!state.vipBolt200 || (state.score || 0) >= 5000;
  const slotEl = document.getElementById('bolt200-slot');
  if (slotEl) {
    slotEl.classList.toggle('locked', !unlocked);
    slotEl.innerHTML = unlocked ? '<kbd>9</kbd>🔥200' : '<kbd>9</kbd>🔒5K';
  }
  if (unlocked && !state.bolt200Unlocked) {
    state.bolt200Unlocked = true;
    if (announce && state.joined) {
      sound.playChestOpen();
      showScorePopup('🔥 UNLOCKED: APEX 200-BULLET MINIGUN! Press [9] to unleash 200 bullets!');
    }
  }
}

function switchWeapon(w) {
  if (!WEAPONS[w] || state.weapon === w) return;
  const unlockReq = WEAPONS[w].unlockScore;
  if (unlockReq && !state.vipBolt200 && (state.score || 0) < unlockReq) {
    showScorePopup(`🔒 LOCKED — Reach ${unlockReq.toLocaleString()}+ Points for APEX 200-BULLET MINIGUN! (${Math.round(state.score || 0).toLocaleString()} pts)`);
    return;
  }
  if (state.weapon === 'fishing_rod') cancelFishing();
  if (state.weapon !== 'hammer') state.lastCombatWeapon = state.weapon;
  state.weapon = w;
  state.reloading = false;
  state.bowDrawing = false;
  state.bowCharge = 0;
  bowChargeWrap.classList.add('hidden');
  reloadBarWrap.classList.add('hidden');
  state.shotCooldown = 0.22;
  renderWeaponUI();
}

function setCameraMode(mode) {
  state.cameraMode = mode;
  camFpBtn.classList.toggle('active', mode === 'fp');
  camTpBtn.classList.toggle('active', mode === 'tp');
  camModeBadge.textContent = mode === 'fp' ? '1P [V]' : '3P [V]';
  if (localAvatar) localAvatar.visible = mode === 'tp';
  if (mode === 'tp') { fpWeaponHolder.visible = false; scopeOverlay.classList.add('hidden'); }
  else fpWeaponHolder.visible = true;
}

let hitmarkerTimeout = null;
function showHitmarker(isKill) {
  hitmarkerEl.classList.remove('hidden', 'kill');
  if (isKill) hitmarkerEl.classList.add('kill');
  clearTimeout(hitmarkerTimeout);
  hitmarkerTimeout = setTimeout(() => hitmarkerEl.classList.add('hidden'), isKill ? 240 : 140);
}

let popupTimeout = null;
function showScorePopup(text) {
  scorePopupEl.textContent = text;
  scorePopupEl.classList.remove('hidden');
  clearTimeout(popupTimeout);
  popupTimeout = setTimeout(() => scorePopupEl.classList.add('hidden'), 2800);
}

function updateStreakUI(streak) {
  state.streak = streak || 0;
  if (state.streak >= 2) {
    const mult = 1 + (state.streak - 1) * 0.25;
    streakPillEl.textContent = `STREAK x${mult.toFixed(2).replace(/\.00$/, '')}`;
    streakPillEl.classList.remove('hidden');
  } else {
    streakPillEl.classList.add('hidden');
  }
}

function addKillFeed(text, accentColor) {
  const el = document.createElement('div');
  el.className = 'kf-entry';
  el.style.borderLeftColor = accentColor || '#fbbf24';
  el.textContent = text;
  killFeedEl.prepend(el);
  while (killFeedEl.children.length > 5) killFeedEl.lastChild.remove();
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 450); }, 5500);
}

// Auto-fading, self-deleting chat messages (NO scrollbar!)
function appendChatMessage(msg) {
  const div = document.createElement('div');
  div.className = 'chat-msg' + (msg.system ? ' system' : '') + (msg.isClan ? ' clan' : '');
  const author = document.createElement('span');
  author.className = 'chat-author';
  author.style.color = msg.color || '#fbbf24';
  author.textContent = msg.system ? `[${msg.name}]` : `${msg.name}:`;
  const body = document.createElement('span');
  body.textContent = msg.text;
  div.append(author, body);
  chatMessagesEl.appendChild(div);

  // Keep at most 6 messages visible; softly drop oldest immediately if overflowing
  while (chatMessagesEl.children.length > 6) {
    chatMessagesEl.firstChild.remove();
  }

  // Slowly fade out after 9.5 seconds, then delete itself cleanly
  setTimeout(() => {
    div.classList.add('fading');
    setTimeout(() => {
      if (div.parentNode) div.remove();
    }, 1850);
  }, 9500);
}

function renderLeaderboard(list) {
  lbListEl.innerHTML = '';
  const selfEntry = list.find(e => e.id === state.selfId);
  if (selfEntry) {
    const lifetime = typeof selfEntry.totalScore === 'number' ? selfEntry.totalScore : selfEntry.score;
    if (typeof lifetime === 'number') updateBolt200UnlockUI(lifetime, true);
  }
  if (state.currentServer) {
    state.currentServer.online = list.length;
    updateServerPillUI();
  } else {
    onlineCountEl.textContent = `${list.length} ${list.length === 1 ? 'Hunter' : 'Hunters'}`;
  }
  list.forEach((entry, idx) => {
    const li = document.createElement('li');
    li.className = 'lb-item' + (entry.id === state.selfId ? ' self' : '');
    const left = document.createElement('div'); left.className = 'lb-left';
    const rank = document.createElement('span'); rank.className = 'lb-rank'; rank.textContent = `${idx + 1}.`;
    const dot = document.createElement('span'); dot.className = 'lb-dot'; dot.style.background = entry.color || '#fbbf24';
    const name = document.createElement('span'); name.className = 'lb-name';
    name.textContent = entry.clanTag ? `[${entry.clanTag}] ${entry.name}` : entry.name;
    left.append(rank, dot, name);
    const score = document.createElement('span'); score.className = 'lb-score'; score.textContent = `${entry.score}`;
    li.append(left, score);
    lbListEl.appendChild(li);
  });
}

function toggleChatPanel(forceOpen) {
  if (forceOpen === true) chatPanel.classList.remove('collapsed');
  else chatPanel.classList.toggle('collapsed');
}

renderWeaponUI();

// ============================================================================
// Socket.io Networking
// ============================================================================
const socket = io();

socket.on('connect', () => {
  connStatus.textContent = 'Connected to Wildlands server — Ready to hunt & fish!';
  connStatus.classList.add('ready');
  // Automatically rejoin after any server restart or brief disconnect so progress NEVER stops saving!
  if (state.joined && authToken) {
    const mode = (state.currentServer && state.currentServer.mode === 'home') ? 'home' : 'public';
    const srvId = (state.currentServer && state.currentServer.id) || state.selectedServerId || '';
    socket.emit('join', buildJoinPayload(mode, srvId));
    showScorePopup('🔄 Reconnected to server — progress synced!');
  }
});
socket.on('disconnect', () => {
  connStatus.textContent = 'Disconnected from server. Reconnecting...';
  connStatus.classList.remove('ready');
});

function damp(a, b, lambda, dt) {
  return THREE.MathUtils.lerp(a, b, 1 - Math.exp(-lambda * dt));
}
function dampAngle(a, b, lambda, dt) {
  const diff = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + diff * (1 - Math.exp(-lambda * dt));
}
function dampVec3(v, target, lambda, dt) {
  return v.lerp(target, 1 - Math.exp(-lambda * dt));
}
const _extrapTmp = new THREE.Vector3();
const ANIMAL_STATE_LIST = ['idle', 'wander', 'alert', 'flee', 'charge', 'curious', 'dead'];

function upsertRemotePlayer(pData) {
  if (pData.id === state.selfId) {
    if (typeof pData.hp === 'number') state.hp = pData.hp;
    if (typeof pData.medkits === 'number') {
      state.medkits = pData.medkits;
      medkitCountEl.textContent = String(state.medkits);
      medkitSlotEl.classList.toggle('empty', state.medkits <= 0);
    }
    return;
  }
  const nowMs = performance.now();
  let rp = remotePlayers.get(pData.id);
  if (!rp) {
    const tagLabel = pData.clanTag ? `[${pData.clanTag}] ${pData.name}` : pData.name;
    const mesh = buildHunterAvatar(tagLabel, pData.color, true, pData.outfit || 'default');
    tagHunterHitboxes(mesh, { playerId: pData.id });
    mesh.position.set(pData.x, pData.y, pData.z);
    mesh.rotation.y = (pData.yaw || 0) + Math.PI;
    scene.add(mesh);
    rp = {
      id: pData.id, name: pData.name, clanTag: pData.clanTag || '', color: pData.color, outfit: pData.outfit || 'default', mesh,
      targetPos: new THREE.Vector3(pData.x, pData.y, pData.z),
      velEst: new THREE.Vector3(),
      lastNetMs: nowMs,
      targetYaw: pData.yaw || 0, targetPitch: pData.pitch || 0,
      state: pData.state || 'idle', aiming: !!pData.aiming, crouching: !!pData.crouching
    };
    remotePlayers.set(pData.id, rp);
  } else {
    const dtNet = Math.max(0.025, Math.min(0.35, (nowMs - (rp.lastNetMs || nowMs)) / 1000));
    const dx = pData.x - rp.targetPos.x, dy = pData.y - rp.targetPos.y, dz = pData.z - rp.targetPos.z;
    if (Math.hypot(dx, dz) > 16) {
      rp.velEst.set(0, 0, 0);
      rp.mesh.position.set(pData.x, pData.y, pData.z);
    } else {
      rp.velEst.set(
        THREE.MathUtils.lerp(rp.velEst.x, THREE.MathUtils.clamp(dx / dtNet, -24, 24), 0.55),
        THREE.MathUtils.lerp(rp.velEst.y, THREE.MathUtils.clamp(dy / dtNet, -16, 16), 0.55),
        THREE.MathUtils.lerp(rp.velEst.z, THREE.MathUtils.clamp(dz / dtNet, -24, 24), 0.55)
      );
    }
    rp.lastNetMs = nowMs;
    rp.targetPos.set(pData.x, pData.y, pData.z);
    rp.targetYaw = pData.yaw; rp.targetPitch = pData.pitch;
    rp.state = pData.state; rp.aiming = pData.aiming; rp.crouching = pData.crouching;
    if (pData.outfit && pData.outfit !== rp.outfit) {
      rp.outfit = pData.outfit;
      applyHunterOutfit(rp.mesh, rp.outfit);
    }
  }
}

function upsertOutlawClient(oData) {
  let entry = outlawsMap.get(oData.id);
  if (!entry) {
    const mesh = buildHunterAvatar(`☠ ${oData.name}`, '#dc2626', true);
    tagHunterHitboxes(mesh, { outlawId: oData.id });
    mesh.position.set(oData.x, oData.y, oData.z);
    scene.add(mesh);
    entry = { id: oData.id, name: oData.name, mesh, targetPos: new THREE.Vector3(oData.x, oData.y, oData.z), targetYaw: oData.yaw, state: oData.state, aiming: !!oData.aiming, deathProgress: 0 };
    outlawsMap.set(oData.id, entry);
  } else {
    entry.targetPos.set(oData.x, oData.y, oData.z);
    entry.targetYaw = oData.yaw;
    entry.state = oData.state;
    entry.aiming = !!oData.aiming;
  }
}

function updateSupplyCrateClient(cData) {
  supplyCrateData = cData;
  if (!cData) {
    if (supplyCrateMesh) { scene.remove(supplyCrateMesh); supplyCrateMesh = null; }
    return;
  }
  if (!supplyCrateMesh) {
    supplyCrateMesh = buildSupplyCrateMesh();
    scene.add(supplyCrateMesh);
  }
  supplyCrateMesh.position.set(cData.x, cData.y, cData.z);
  supplyCrateMesh.userData.chute.visible = !cData.landed;
}

function spawnAnimalClient(aData) {
  if (animalsMap.has(aData.id)) return;
  let mesh;
  if (aData.species === 'deer' || aData.species === 'moose') mesh = buildDeerMesh(aData);
  else if (aData.species === 'bear') mesh = buildBearMesh(aData);
  else if (aData.species === 'wolf' || aData.species === 'fox') mesh = buildCanineMesh(aData);
  else if (aData.species === 'boar') mesh = buildBoarMesh(aData);
  else if (aData.species === 'eagle') mesh = buildEagleMesh(aData);
  else if (aData.species === 'duck') mesh = buildDuckMesh(aData);
  else if (aData.species === 'ram') mesh = buildRamMesh(aData);
  else if (aData.species === 'cougar') mesh = buildCougarMesh(aData);
  else if (aData.species === 'turkey') mesh = buildTurkeyMesh(aData);
  else if (aData.species === 'bison') mesh = buildBisonMesh(aData);
  else if (aData.species === 'elk') mesh = buildElkMesh(aData);
  else if (aData.species === 'raccoon') mesh = buildRaccoonMesh(aData);
  else if (aData.species === 'otter') mesh = buildOtterMesh(aData);
  else if (aData.species === 'goat') mesh = buildGoatMesh(aData);
  else if (aData.species === 'owl') mesh = buildOwlMesh(aData);
  else mesh = buildRabbitMesh(aData);

  // Disable per-part shadow casting on wildlife (~1,500 fewer shadow-pass draw calls/frame!)
  mesh.traverse(o => { if (o.isMesh) o.castShadow = false; });
  mesh.position.set(aData.x, aData.y, aData.z);
  mesh.rotation.y = aData.yaw;
  scene.add(mesh);
  animalsMap.set(aData.id, {
    id: aData.id, species: aData.species, isGolden: !!aData.isGolden, mesh,
    targetPos: new THREE.Vector3(aData.x, aData.y, aData.z),
    velEst: new THREE.Vector3(),
    lastNetMs: performance.now(),
    targetYaw: aData.yaw, speed: aData.speed || 0, state: aData.state || 'idle'
  });
}

// ============================================================================
// Realistic Off-Road 4x4 ATV, Explosive Barrels, Steel Bear Traps & Explosion VFX
// ============================================================================
function buildAtvMesh(colorHex = '#2d6a4f') {
  const root = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.42, metalness: 0.28 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x1e2428, roughness: 0.55, metalness: 0.72 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.92 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3, metalness: 0.85 });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0x26201c, roughness: 0.88 });
  const chromeMat = new THREE.MeshStandardMaterial({ color: 0xd1d5db, roughness: 0.22, metalness: 0.9 });
  const lightMat = new THREE.MeshBasicMaterial({ color: 0xfef9c3 });
  const tailMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });

  const addM = (m) => { m.castShadow = true; m.receiveShadow = true; root.add(m); return m; };

  // Lower chassis & sculpted smooth upper cowling/fenders (ATV faces -Z in local space!)
  const chassis = addM(new THREE.Mesh(new THREE.CapsuleGeometry(0.36, 1.35, 8, 12), frameMat));
  chassis.rotation.x = Math.PI / 2; chassis.scale.set(1.35, 1.0, 0.7); chassis.position.set(0, 0.55, 0);

  const hood = addM(new THREE.Mesh(new THREE.CapsuleGeometry(0.42, 0.85, 8, 14), bodyMat));
  hood.rotation.x = Math.PI / 2; hood.scale.set(1.22, 1.0, 0.65); hood.position.set(0, 0.88, -0.52);

  const rearBody = addM(new THREE.Mesh(new THREE.CapsuleGeometry(0.4, 0.65, 8, 12), bodyMat));
  rearBody.rotation.x = Math.PI / 2; rearBody.scale.set(1.28, 1.0, 0.62); rearBody.position.set(0, 0.85, 0.65);

  // Contoured padded saddle seat
  const seat = addM(new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.62, 6, 10), seatMat));
  seat.rotation.x = Math.PI / 2; seat.scale.set(1.1, 1.0, 0.72); seat.position.set(0, 1.04, 0.22);

  // Tubular front steel bullbar & rear utility rack
  const bullL = addM(new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.95, 7), frameMat));
  bullL.rotation.z = Math.PI / 2; bullL.position.set(0, 0.88, -1.24);
  const bullB = addM(new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.88, 7), frameMat));
  bullB.rotation.z = Math.PI / 2; bullB.position.set(0, 0.62, -1.22);
  [-0.44, 0.44].forEach(bx => {
    const up = addM(new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.34, 6), frameMat));
    up.position.set(bx, 0.75, -1.23);
  });
  // Rear cargo rack + chrome exhaust muffler
  [-0.42, 0.42].forEach(rx => {
    const bar = addM(new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.62, 6), frameMat));
    bar.rotation.x = Math.PI / 2; bar.position.set(rx, 1.06, 0.82);
  });
  const rackBack = addM(new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.88, 6), frameMat));
  rackBack.rotation.z = Math.PI / 2; rackBack.position.set(0, 1.06, 1.12);
  const exhaust = addM(new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.75, 8), chromeMat));
  exhaust.rotation.x = Math.PI / 2 - 0.12; exhaust.position.set(0.32, 0.62, 0.95);

  // Steering column & curved handlebars
  const stem = addM(new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, 0.56, 8), frameMat));
  stem.position.set(0, 1.18, -0.45); stem.rotation.x = 0.28;
  const bar = addM(new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.92, 8), chromeMat));
  bar.rotation.z = Math.PI / 2; bar.position.set(0, 1.42, -0.36);
  [-0.44, 0.44].forEach(gx => {
    const grip = addM(new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.16, 8), seatMat));
    grip.rotation.z = Math.PI / 2; grip.position.set(gx, 1.42, -0.36);
  });

  // Twin headlights + brake tail light
  [-0.28, 0.28].forEach(hx => {
    const hl = new THREE.Mesh(new THREE.SphereGeometry(0.095, 10, 8), lightMat);
    hl.position.set(hx, 0.9, -1.12); root.add(hl);
  });
  const tail = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), tailMat);
  tail.position.set(0, 0.88, 1.14); root.add(tail);

  // 4 chunky knobby off-road wheels (front 2 inside steer pivots!)
  const wheels = [];
  const frontSteerPivots = [];
  [
    { x: -0.68, z: -0.78, front: true },
    { x: 0.68, z: -0.78, front: true },
    { x: -0.7, z: 0.76, front: false },
    { x: 0.7, z: 0.76, front: false }
  ].forEach(w => {
    const pivot = new THREE.Group();
    pivot.position.set(w.x, 0.38, w.z);
    const wheelGroup = new THREE.Group();
    const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.3, 16), tireMat);
    tire.rotation.z = Math.PI / 2; tire.castShadow = true;
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.32, 12), rimMat);
    rim.rotation.z = Math.PI / 2;
    const lug = new THREE.Mesh(new THREE.BoxGeometry(0.33, 0.06, 0.26), frameMat);
    wheelGroup.add(tire, rim, lug);
    pivot.add(wheelGroup);
    root.add(pivot);
    wheels.push(wheelGroup);
    if (w.front) frontSteerPivots.push(pivot);
  });

  return { root, wheels, frontSteerPivots };
}

function buildBarrelMesh(id) {
  const g = new THREE.Group();
  const redMat = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.48, metalness: 0.45 });
  const bandMat = new THREE.MeshStandardMaterial({ color: 0xfef08a, roughness: 0.55, metalness: 0.2 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4, metalness: 0.75 });

  const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 1.24, 16), redMat);
  drum.position.y = 0.62; drum.castShadow = true; drum.receiveShadow = true; drum.userData.barrelId = id;
  g.add(drum);
  const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.47, 0.47, 0.24, 16), bandMat);
  stripe.position.y = 0.72; stripe.userData.barrelId = id; g.add(stripe);
  [0.12, 0.42, 0.92, 1.22].forEach(ry => {
    const rib = new THREE.Mesh(new THREE.TorusGeometry(0.465, 0.025, 6, 16), rimMat);
    rib.rotation.x = Math.PI / 2; rib.position.y = ry; rib.userData.barrelId = id; g.add(rib);
  });
  return g;
}

function buildTrapMesh() {
  const g = new THREE.Group();
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x3f3f46, roughness: 0.55, metalness: 0.85 });
  const panMat = new THREE.MeshStandardMaterial({ color: 0x71717a, roughness: 0.45, metalness: 0.8 });
  const flagMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });

  const jaw = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.048, 8, 18), ironMat);
  jaw.rotation.x = Math.PI / 2; jaw.position.y = 0.08; jaw.castShadow = true; g.add(jaw);
  const pan = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.04, 12), panMat);
  pan.position.y = 0.05; g.add(pan);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.11, 5), ironMat);
    tooth.position.set(Math.cos(a) * 0.4, 0.14, Math.sin(a) * 0.4);
    g.add(tooth);
  }
  // Tiny reflective orange pin so hunters can spot armed traps
  const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.35, 5), ironMat);
  pin.position.set(0.48, 0.18, 0); g.add(pin);
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 6), flagMat);
  tip.position.set(0.48, 0.37, 0); g.add(tip);
  return g;
}

function spawnExplosionVFX(pos) {
  const dist = state.pos.distanceTo(pos);
  sound.playExplosion(dist);
  if (dist < 42) state.cameraShake = Math.max(state.cameraShake, THREE.MathUtils.clamp((1 - dist / 42) * 1.45, 0.25, 1.45));

  const shock = new THREE.Mesh(
    new THREE.SphereGeometry(1.0, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0xff8c1a, transparent: true, opacity: 0.88 })
  );
  shock.position.copy(pos).add(new THREE.Vector3(0, 0.8, 0));
  scene.add(shock);

  dynamicFxLight.color.setHex(0xff7b00);
  dynamicFxLight.position.copy(shock.position).add(new THREE.Vector3(0, 1.2, 0));
  dynamicFxLight.intensity = 14;

  explosions.push({ shock, life: 0.65, maxLife: 0.65 });

  // 26 fiery embers & rising thick smoke plumes
  const emberGeo = new THREE.SphereGeometry(0.22, 7, 6);
  for (let i = 0; i < 26; i++) {
    const isSmoke = i >= 16;
    const col = isSmoke ? 0x27272a : (i % 2 === 0 ? 0xff6b00 : 0xfef08a);
    const m = new THREE.Mesh(emberGeo, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: isSmoke ? 0.62 : 0.95 }));
    m.position.copy(shock.position);
    if (isSmoke) m.scale.setScalar(2.4);
    scene.add(m);
    const ang = Math.random() * Math.PI * 2;
    const spd = isSmoke ? (1.2 + Math.random() * 2.5) : (5.5 + Math.random() * 11.5);
    impactParticles.push({
      mesh: m,
      vel: new THREE.Vector3(Math.cos(ang) * spd, isSmoke ? (3.5 + Math.random() * 3.5) : (5.5 + Math.random() * 10.0), Math.sin(ang) * spd),
      life: isSmoke ? 1.85 : 0.95,
      maxLife: isSmoke ? 1.85 : 0.95,
      isBlood: false
    });
  }
}

function upsertVehicleClient(vData) {
  let entry = vehiclesMap.get(vData.id);
  if (!entry) {
    const built = buildAtvMesh(vData.color);
    built.root.position.set(vData.x, vData.y, vData.z);
    built.root.rotation.y = vData.yaw || 0;
    scene.add(built.root);
    entry = {
      data: { ...vData },
      mesh: built.root,
      wheels: built.wheels,
      frontSteerPivots: built.frontSteerPivots,
      targetPos: new THREE.Vector3(vData.x, vData.y, vData.z),
      velEst: new THREE.Vector3(),
      lastNetMs: performance.now(),
      targetYaw: vData.yaw || 0
    };
    vehiclesMap.set(vData.id, entry);
  } else {
    entry.data.driverId = vData.driverId;
    if (vData.driverId !== state.selfId) {
      const nowMs = performance.now();
      const dtNet = Math.max(0.025, Math.min(0.35, (nowMs - (entry.lastNetMs || nowMs)) / 1000));
      const dx = vData.x - entry.targetPos.x, dy = vData.y - entry.targetPos.y, dz = vData.z - entry.targetPos.z;
      if (Math.hypot(dx, dz) > 20) {
        entry.velEst.set(0, 0, 0);
        entry.mesh.position.set(vData.x, vData.y, vData.z);
      } else {
        entry.velEst.set(
          THREE.MathUtils.lerp(entry.velEst.x, THREE.MathUtils.clamp(dx / dtNet, -35, 35), 0.55),
          THREE.MathUtils.lerp(entry.velEst.y, THREE.MathUtils.clamp(dy / dtNet, -18, 18), 0.55),
          THREE.MathUtils.lerp(entry.velEst.z, THREE.MathUtils.clamp(dz / dtNet, -35, 35), 0.55)
        );
      }
      entry.lastNetMs = nowMs;
      entry.targetPos.set(vData.x, vData.y, vData.z);
      entry.targetYaw = vData.yaw || 0;
      entry.data.speed = vData.speed || 0;
      entry.data.steer = vData.steer || 0;
    }
  }
  if (vData.driverId === state.selfId && state.drivingAtvId !== vData.id) {
    state.drivingAtvId = vData.id;
    state.atvSpeed = 0;
    state.atvSteer = 0;
    state.yaw = entry.mesh.rotation.y;
    showScorePopup(`🏍 DRIVING ${entry.data.name.toUpperCase()} • WASD to Drive • E to Dismount`);
  } else if (state.drivingAtvId === vData.id && vData.driverId !== state.selfId) {
    state.drivingAtvId = null;
    sound.updateAtvEngine(false, 0);
  }
}

function upsertBarrelClient(bData) {
  let entry = barrelsMap.get(bData.id);
  if (!entry) {
    const mesh = buildBarrelMesh(bData.id);
    mesh.position.set(bData.x, bData.y, bData.z);
    mesh.visible = !!bData.alive;
    scene.add(mesh);
    entry = { data: { ...bData }, mesh };
    barrelsMap.set(bData.id, entry);
  } else {
    entry.data.alive = !!bData.alive;
    entry.mesh.visible = !!bData.alive;
  }
}

function upsertTrapClient(tData) {
  if (trapsMap.has(tData.id)) return;
  const mesh = buildTrapMesh();
  mesh.position.set(tData.x, tData.y, tData.z);
  scene.add(mesh);
  trapsMap.set(tData.id, { data: { ...tData }, mesh });
}

function updateTrapUI() {
  if (trapCountEl) trapCountEl.textContent = String(state.traps ?? 0);
  if (trapSlotEl) trapSlotEl.classList.toggle('empty', (state.traps ?? 0) <= 0);
}

function tryLockPointer() {
  try {
    const res = renderer.domElement.requestPointerLock();
    if (res && typeof res.catch === 'function') {
      res.catch(() => { state.embedFallback = true; embedHintEl.classList.remove('hidden'); });
    }
  } catch (_) {
    state.embedFallback = true; embedHintEl.classList.remove('hidden');
  }
}

socket.on('worldInit', (data) => {
  state.selfId = data.selfId;
  state.playerName = data.self.name;
  state.playerColor = data.self.color;
  state.pos.set(data.self.x, data.self.y, data.self.z);
  state.yaw = data.self.yaw; state.pitch = 0; state.hp = 100;
  state.wood = typeof data.self.wood === 'number' ? data.self.wood : 450;
  updateWoodUI();
  state.worldTime = data.worldTime || 0.44;
  state.activeEvent = data.activeEvent || null;
  state.joined = true;

  if (localAvatar) scene.remove(localAvatar);
  localAvatar = buildHunterAvatar(state.playerName, state.playerColor, false, data.self.outfit || 'default');
  localAvatar.visible = state.cameraMode === 'tp';
  scene.add(localAvatar);

  state.coins = typeof data.self.coins === 'number' ? data.self.coins : 250;
  state.score = typeof data.self.score === 'number' ? data.self.score : 0;
  state.vipBolt200 = !!data.self.bolt200Unlocked;
  updateBolt200UnlockUI(state.score, false);
  state.outfit = data.self.outfit || 'default';
  state.ownedItems = Array.isArray(data.ownedItems) ? data.ownedItems : [];
  state.shopItems = Array.isArray(data.shopItems) ? data.shopItems : [];
  updateCoinsUI();

  for (const rp of remotePlayers.values()) scene.remove(rp.mesh);
  remotePlayers.clear();
  for (const rb of remoteBobbers.values()) scene.remove(rb.mesh);
  remoteBobbers.clear();
  (data.players || []).forEach(upsertRemotePlayer);

  if (data.server) {
    state.currentServer = data.server;
    state.selectedServerId = data.server.id;
  }
  if (data.fleet) state.fleetInfo = data.fleet;
  state.safeMode = !!data.self.safeMode;
  updateServerPillUI();
  if (state.serverModalOpen) { state.serverModalOpen = false; if (serverModalEl) serverModalEl.classList.add('hidden'); }
  if (data.server) showScorePopup(`🌐 ${data.server.name.toUpperCase()} (${data.server.online}/${data.server.capacity})`);

  for (const a of animalsMap.values()) scene.remove(a.mesh);
  animalsMap.clear();
  (data.animals || []).forEach(spawnAnimalClient);

  for (const b of buildingsMap.values()) scene.remove(b.mesh);
  buildingsMap.clear();
  (data.buildings || []).forEach(spawnBuildingClient);

  for (const o of outlawsMap.values()) scene.remove(o.mesh);
  outlawsMap.clear();
  (data.outlaws || []).forEach(upsertOutlawClient);

  for (const v of vehiclesMap.values()) scene.remove(v.mesh);
  vehiclesMap.clear();
  if (state.inTurret && state.inTurret.turret && state.inTurret.turret.yawPivot) {
    state.inTurret.turret.yawPivot.visible = true;
  }
  state.drivingAtvId = null;
  state.zipline = null;
  state.inTurret = null;
  state.lmbHeld = false;
  (data.vehicles || []).forEach(upsertVehicleClient);

  for (const b of barrelsMap.values()) scene.remove(b.mesh);
  barrelsMap.clear();
  (data.barrels || []).forEach(upsertBarrelClient);

  for (const t of trapsMap.values()) scene.remove(t.mesh);
  trapsMap.clear();
  (data.traps || []).forEach(upsertTrapClient);

  for (const c of chestsMap.values()) scene.remove(c.mesh);
  chestsMap.clear();
  (data.chests || []).forEach(upsertChestClient);

  syncCabinTrophies(data.trophies || []);
  if (data.mapId && data.mapId !== state.mapId) applyClientMap(data.mapId);

  state.weather = data.weather || 'clear';
  sound.setRain(state.weather === 'rain');
  updateSupplyCrateClient(data.supplyDrop || null);
  state.medkits = typeof data.self.medkits === 'number' ? data.self.medkits : 2;
  medkitCountEl.textContent = String(state.medkits);
  medkitSlotEl.classList.toggle('empty', state.medkits <= 0);
  state.traps = typeof data.self.traps === 'number' ? data.self.traps : 3;
  updateTrapUI();

  chatMessagesEl.innerHTML = '';
  renderLeaderboard(data.leaderboard || []);

  authSection.classList.add('hidden');
  playBtn.classList.remove('hidden');
  playBtn.textContent = 'Resume Hunt';
  menuOverlay.classList.add('hidden');
  hudEl.classList.remove('hidden');
  if (isEmbedded) embedHintEl.classList.remove('hidden');
  tryLockPointer();
});

socket.on('fleetStatus', (evt) => {
  if (!evt) return;
  state.fleetInfo = { totalOnline: evt.totalOnline, totalCapacity: evt.totalCapacity, totalServers: evt.totalServers };
  if (evt.server) state.currentServer = evt.server;
  updateServerPillUI();
});

socket.on('socialState', (evt) => {
  if (!evt) return;
  socialData = evt;
  state.myClanTag = evt.clanTag || '';
  updateSocialBadge();
  if (state.socialOpen) {
    renderSocialModal();
    if (socialMsgEl && (evt.message || evt.error)) {
      socialMsgEl.textContent = evt.error || evt.message;
      socialMsgEl.classList.toggle('err', !!evt.error);
      socialMsgEl.classList.remove('hidden');
    }
  } else if (evt.message) {
    showScorePopup(evt.message);
  }
});

socket.on('playerClanUpdated', (evt) => {
  if (!evt) return;
  if (evt.id === state.selfId) {
    state.myClanTag = evt.clanTag || '';
    return;
  }
  const rp = remotePlayers.get(evt.id);
  if (rp) {
    rp.clanTag = evt.clanTag || '';
    // Rebuild avatar nametag cleanly so new [CLAN] tag shows overhead immediately!
    const pos = rp.mesh.position.clone();
    const rotY = rp.mesh.rotation.y;
    scene.remove(rp.mesh);
    const label = rp.clanTag ? `[${rp.clanTag}] ${rp.name}` : rp.name;
    rp.mesh = buildHunterAvatar(label, rp.color, true, rp.outfit || 'default');
    tagHunterHitboxes(rp.mesh, { playerId: rp.id });
    rp.mesh.position.copy(pos);
    rp.mesh.rotation.y = rotY;
    scene.add(rp.mesh);
  }
});

socket.on('serverFull', (evt) => {
  if (evt && evt.message) showScorePopup(`⚠ ${evt.message}`);
});

socket.on('publicDayReset', (evt) => {
  for (const b of buildingsMap.values()) scene.remove(b.mesh);
  buildingsMap.clear();
  for (const t of trapsMap.values()) scene.remove(t.mesh);
  trapsMap.clear();
  if (state.inTurret && state.inTurret.id !== 'landmark_mg_tower') {
    state.inTurret = null;
    state.lmbHeld = false;
  }
  if (state.currentServer && evt && evt.nextResetAt) {
    state.currentServer.nextResetAt = evt.nextResetAt;
    state.currentServer.dayKey = evt.dayKey;
    updateServerPillUI();
  }
  const winStr = evt && evt.winner && evt.winner.score > 0 ? ` • Champion: ${evt.winner.name} (${evt.winner.score} pts)!` : '';
  showScorePopup(`🌅 NEW PUBLIC HUNTING DAY! Yesterday's builds cleared${winStr}`);
});

socket.on('authRequired', (evt) => {
  clearSavedAuth();
  showAuthError((evt && evt.error) || 'Please sign in with your email to play.');
  menuOverlay.classList.remove('hidden');
  hudEl.classList.add('hidden');
});

socket.on('profileBackup', (evt) => {
  if (evt && evt.vault) saveAccountVault(evt.vault, null);
});
socket.on('homeBackup', (evt) => {
  if (evt && evt.email && evt.homeLand) saveHomeVault(evt.email, evt.homeLand);
});

socket.on('playerJoined', upsertRemotePlayer);
socket.on('playerLeft', ({ id }) => {
  const rp = remotePlayers.get(id);
  if (rp) { scene.remove(rp.mesh); remotePlayers.delete(id); }
  const rb = remoteBobbers.get(id);
  if (rb) { scene.remove(rb.mesh); remoteBobbers.delete(id); }
});

socket.on('worldTick', (tick) => {
  if (!state.joined) return;
  if (typeof tick.t === 'number') state.worldTime = tick.t;
  if (tick.w && tick.w !== state.weather) {
    state.weather = tick.w;
    sound.setRain(state.weather === 'rain');
  }
  if (tick.c !== undefined) updateSupplyCrateClient(tick.c);
  if (Array.isArray(tick.p)) for (let i = 0; i < tick.p.length; i++) upsertRemotePlayer(tick.p[i]);
  if (Array.isArray(tick.o)) for (let i = 0; i < tick.o.length; i++) upsertOutlawClient(tick.o[i]);
  if (Array.isArray(tick.v)) for (let i = 0; i < tick.v.length; i++) upsertVehicleClient(tick.v[i]);
  if (Array.isArray(tick.a)) {
    const nowMs = performance.now();
    for (let i = 0; i < tick.a.length; i++) {
      const snap = tick.a[i];
      const isTuple = Array.isArray(snap);
      const id = isTuple ? snap[0] : snap.id;
      const entry = animalsMap.get(id);
      if (entry) {
        const nx = isTuple ? snap[1] : snap.x;
        const ny = isTuple ? snap[2] : snap.y;
        const nz = isTuple ? snap[3] : snap.z;
        const nyaw = isTuple ? snap[4] : snap.yaw;
        const nspd = isTuple ? snap[5] : snap.speed;
        const nst = isTuple ? (ANIMAL_STATE_LIST[snap[6]] || 'idle') : snap.state;
        const nbleed = isTuple ? !!(snap[7] & 1) : !!snap.bleeding;

        const dtNet = Math.max(0.03, Math.min(0.4, (nowMs - (entry.lastNetMs || nowMs)) / 1000));
        const dx = nx - entry.targetPos.x, dy = ny - entry.targetPos.y, dz = nz - entry.targetPos.z;
        if (Math.hypot(dx, dz) > 16) {
          entry.velEst.set(0, 0, 0);
          entry.mesh.position.set(nx, ny, nz);
        } else {
          entry.velEst.set(
            THREE.MathUtils.lerp(entry.velEst.x, THREE.MathUtils.clamp(dx / dtNet, -22, 22), 0.55),
            THREE.MathUtils.lerp(entry.velEst.y, THREE.MathUtils.clamp(dy / dtNet, -16, 16), 0.55),
            THREE.MathUtils.lerp(entry.velEst.z, THREE.MathUtils.clamp(dz / dtNet, -22, 22), 0.55)
          );
        }
        entry.lastNetMs = nowMs;
        entry.targetPos.set(nx, ny, nz);
        entry.targetYaw = nyaw;
        entry.speed = nspd;
        entry.state = nst;
        entry.bleeding = nbleed;
      }
    }
  }
});

socket.on('forestEvent', (evt) => {
  state.activeEvent = evt;
  if (evt) { showScorePopup(evt.title); sound.playHit(true, true); }
});

socket.on('animalSpawned', spawnAnimalClient);
function disposeObject3D(obj) {
  if (!obj) return;
  obj.traverse(o => {
    if (!o.isMesh) return;
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      if (Array.isArray(o.material)) o.material.forEach(m => m && m.dispose && m.dispose());
      else if (o.material.dispose) o.material.dispose();
    }
  });
}

socket.on('animalRemoved', ({ id }) => {
  const entry = animalsMap.get(id);
  if (entry) { scene.remove(entry.mesh); disposeObject3D(entry.mesh); animalsMap.delete(id); }
});

socket.on('deerCallSound', (evt) => {
  sound.playDeerCall(Math.hypot(evt.x - state.pos.x, evt.z - state.pos.z));
  radarPings.push({ x: evt.x, z: evt.z, color: '#38bdf8', life: 1.8, maxLife: 1.8 });
  if (evt.callerId === state.selfId) {
    showScorePopup(evt.lured > 0 ? `DEER CALL • ${evt.lured} deer/moose curious!` : 'DEER CALL • Echoed through the pines');
  }
});

socket.on('predatorAlert', (evt) => {
  sound.playPredatorSound(evt.species, Math.hypot(evt.x - state.pos.x, evt.z - state.pos.z));
  radarPings.push({ x: evt.x, z: evt.z, color: '#ef4444', life: 2.2, maxLife: 2.2 });
});

socket.on('playerDamaged', (evt) => {
  state.hp = evt.hp; state.cameraShake = 0.72;
  state.vel.x += (evt.knockX || 0) * 13; state.vel.z += (evt.knockZ || 0) * 13; state.vel.y = 6.2; state.onGround = false;
  sound.playClawSlash();
  sound.playPredatorSound(evt.species || 'bear', 1);
  damageVignette.classList.add('active');
  clawOverlay.classList.add('active');
  setTimeout(() => { damageVignette.classList.remove('active'); clawOverlay.classList.remove('active'); }, 450);
  showScorePopup(`MAULED BY ${(evt.source || 'PREDATOR').toUpperCase()}! -${evt.damage} HP`);
});

socket.on('playerRespawn', (evt) => {
  if (state.drivingAtvId) dismountAtv();
  state.zipline = null; sound.updateZiplineSound(false, 0);
  state.pos.set(evt.x, evt.y, evt.z); state.vel.set(0, 0, 0); state.hp = evt.hp || 100;
  updateStreakUI(0); showScorePopup('RESPAWNED AT CAMP');
});

// Fishing socket events
socket.on('playerFishing', (evt) => {
  if (evt.playerId === state.selfId) return;
  let rb = remoteBobbers.get(evt.playerId);
  if (!evt.active) {
    if (rb) { scene.remove(rb.mesh); remoteBobbers.delete(evt.playerId); }
    return;
  }
  if (!rb) {
    const mesh = buildBobberMesh();
    scene.add(mesh);
    rb = { mesh, x: evt.x, z: evt.z, biting: !!evt.biting };
    remoteBobbers.set(evt.playerId, rb);
  }
  rb.x = evt.x; rb.z = evt.z; rb.biting = !!evt.biting;
  rb.mesh.position.set(evt.x, T.WATER_LEVEL, evt.z);
});

socket.on('fishBite', () => {
  if (state.fishingState === 'waiting') {
    state.fishingState = 'bite';
    sound.playFishBite();
    spawnWaterRipple(state.bobberPos.x, state.bobberPos.z, 0xfde047);
  }
});

socket.on('fishCaught', (evt) => {
  const bonusStr = evt.bonuses && evt.bonuses.length ? ` • ${evt.bonuses.join(' ')}` : '';
  addKillFeed(`${evt.anglerName} caught ${evt.lbs}lb ${evt.fishName} +${evt.points}`, evt.color);
  if (evt.anglerId === state.selfId) {
    state.fishingState = 'idle';
    localBobber.visible = false;
    fishingLine.visible = false;
    sound.playSplash(true);
    sound.playHit(true, evt.rarity === 'legendary' || evt.rarity === 'epic');
    showScorePopup(`CAUGHT ${evt.lbs} LB ${evt.fishName.toUpperCase()}! +${evt.points} PTS${bonusStr}`);
  }
});

socket.on('fishMissed', (evt) => {
  if (evt.reason && evt.reason.includes('Cast into')) {
    state.fishingState = 'idle';
    localBobber.visible = false;
    fishingLine.visible = false;
  } else if (state.fishingState === 'bite') {
    state.fishingState = 'waiting';
  } else {
    state.fishingState = 'idle';
    localBobber.visible = false;
    fishingLine.visible = false;
  }
  showScorePopup(evt.reason || 'Fish got away!');
});

socket.on('bulletFired', (evt) => {
  const start = new THREE.Vector3(evt.origin.x, evt.origin.y, evt.origin.z);
  const end = new THREE.Vector3(evt.endPoint.x, evt.endPoint.y, evt.endPoint.z);
  if (evt.weapon !== 'bow') radarPings.push({ x: start.x, z: start.z, color: '#fbbf24', life: 1.4, maxLife: 1.4 });
  if (evt.shooterId !== state.selfId) {
    if (evt.weapon === 'bolt200') {
      sound.playBolt200Volley(start.distanceTo(state.pos));
      spawnBolt200Volley(start, end.clone().sub(start).normalize(), 0.09);
    } else if (evt.weapon === 'mg_turret') {
      sound.playMgShot(start.distanceTo(state.pos));
      spawnMgTracerBullet(start, end.clone().sub(start).normalize(), false);
    } else {
      sound.playGunshot(start.distanceTo(state.pos), evt.weapon || 'rifle');
      if (evt.pellets && evt.pellets.length) evt.pellets.forEach(pt => spawnTracer(start, new THREE.Vector3(pt.x, pt.y, pt.z), 0xffcc66));
      else if (evt.weapon === 'bow') spawnFlyingArrow(start, end);
      else spawnTracer(start, end, evt.weapon === 'sniper' ? 0xfb923c : 0xffe58f);
    }
    if (evt.hitKind !== 'none') spawnImpactBurst(end, evt.hitKind === 'animal' ? 0xdc2626 : 0xd6c7a1);
  }
});

socket.on('animalWounded', (evt) => {
  const pt = new THREE.Vector3(evt.x, evt.y + 0.9, evt.z);
  spawnBloodSpray(pt, evt.heavy ? 24 : 14, evt.heavy ? 7.5 : 5.2);
  spawnBloodDecal(evt.x, evt.z, evt.heavy ? 0.85 : 0.55);
});

socket.on('animalHit', (evt) => {
  showHitmarker(false); sound.playHit(false);
  showScorePopup(`${evt.isHeadshot ? 'CRITICAL ' : ''}HIT ${evt.species.toUpperCase()} (${evt.distance}m) • ${Math.max(1, Math.round((evt.hp / evt.maxHp) * 100))}% HP`);
});

socket.on('animalKilled', (evt) => {
  const entry = animalsMap.get(evt.animalId);
  if (entry) {
    entry.state = 'dead';
    entry.speed = 0;
    entry.bleeding = false;
    // Dramatic ballistic knockback tumble away from bullet!
    const heavy = evt.weapon === 'sniper' || evt.weapon === 'shotgun' || evt.isHeadshot;
    const kb = heavy ? 1.85 : 0.75;
    entry.targetPos.x += (evt.dirX || 0) * kb;
    entry.targetPos.z += (evt.dirZ || 0) * kb;
  }
  const killPt = new THREE.Vector3(evt.x, evt.y + 0.95, evt.z);
  spawnBloodSpray(killPt, evt.isHeadshot || evt.weapon === 'sniper' || evt.weapon === 'shotgun' ? 38 : 24, 8.8, new THREE.Vector3(evt.dirX || 0, 0.35, evt.dirZ || 0));
  spawnBloodDecal(evt.x, evt.z, evt.species === 'bear' || evt.species === 'moose' ? 1.55 : 1.1);
  if (evt.isGolden) spawnImpactBurst(killPt, 0xfde047);

  const labels = {
    deer: evt.isGolden ? 'Golden Stag' : (evt.isBuck ? 'Buck' : 'Deer'),
    moose: 'Giant Moose', bear: 'Grizzly Bear', wolf: 'Timber Wolf',
    boar: 'Wild Boar', fox: 'Red Fox', eagle: 'Eagle', rabbit: 'Rabbit',
    duck: 'Mallard Duck', ram: 'Bighorn Ram', cougar: 'Mountain Lion',
    turkey: 'Wild Turkey', bison: 'American Bison',
    elk: 'Rocky Mountain Elk', raccoon: 'Masked Raccoon',
    otter: 'River Otter', goat: 'Mountain Goat', owl: 'Great Horned Owl'
  };
  const label = labels[evt.species] || evt.species;
  const bonusStr = evt.bonuses && evt.bonuses.length ? ` • ${evt.bonuses.join(' • ')}` : '';
  addKillFeed(`${evt.killerName} hunted ${label} (${evt.distance}m) +${evt.points}`, evt.isGolden ? '#fde047' : evt.killerColor);

  if (evt.killerId === state.selfId) {
    showHitmarker(true);
    sound.playHit(true, !!evt.isGolden || evt.species === 'moose' || evt.species === 'bison' || evt.species === 'elk');
    updateStreakUI(evt.streak);
    showScorePopup(`+${evt.points} PTS • ${label.toUpperCase()} (${evt.distance}m)${bonusStr}`);
  }
});

socket.on('leaderboard', renderLeaderboard);
socket.on('chatMessage', appendChatMessage);

function spawnBuildingClient(bData) {
  if (buildingsMap.has(bData.id)) return;
  const mesh = buildStructureMesh(bData.type, false, bData.id);
  mesh.position.set(bData.x, bData.y, bData.z);
  mesh.rotation.y = bData.rotY || 0;
  scene.add(mesh);
  buildingsMap.set(bData.id, { data: bData, mesh });
}

socket.on('buildPlaced', (bData) => {
  spawnBuildingClient(bData);
  spawnImpactBurst(new THREE.Vector3(bData.x, bData.y + 1.0, bData.z), 0xd4a373);
  if (bData.ownerId !== state.selfId && Math.hypot(bData.x - state.pos.x, bData.z - state.pos.z) < 40) {
    sound.playBuildPlace();
  }
});

socket.on('buildRemoved', ({ id }) => {
  const entry = buildingsMap.get(id);
  if (entry) {
    spawnImpactBurst(new THREE.Vector3(entry.data.x, entry.data.y + 1.0, entry.data.z), 0x9ca3af);
    scene.remove(entry.mesh);
    buildingsMap.delete(id);
  }
});

socket.on('woodUpdate', (evt) => {
  if (typeof evt.wood === 'number') {
    state.wood = evt.wood;
    updateWoodUI();
  }
  if (evt.gained) {
    sound.playWoodChop();
    showScorePopup(`+${evt.gained} WOOD 🪵 (Total: ${state.wood})`);
  }
});

socket.on('buildFeedback', (evt) => {
  if (evt && evt.message) showScorePopup(evt.message);
});

socket.on('weatherChange', (evt) => {
  state.weather = (evt && evt.weather) || 'clear';
  sound.setRain(state.weather === 'rain');
  if (state.weather === 'rain') showScorePopup('🌧 A rain shower is rolling over the forest...');
});

socket.on('supplyDrop', (cData) => updateSupplyCrateClient(cData));

socket.on('crateLooted', (evt) => {
  addKillFeed(`📦 ${evt.looterName} claimed Supply Drop (+300 pts)`, '#fde047');
  if (evt.looterId === state.selfId) {
    sound.playHit(true, true);
    showScorePopup('📦 SUPPLY DROP CLAIMED! +300 PTS • +150 WOOD • FULL MEDKITS!');
  }
});

socket.on('medkitUsed', (evt) => {
  state.hp = evt.hp;
  state.medkits = evt.medkits;
  medkitCountEl.textContent = String(state.medkits);
  medkitSlotEl.classList.toggle('empty', state.medkits <= 0);
  if (typeof evt.traps === 'number') { state.traps = evt.traps; updateTrapUI(); }
  if (state.shopOpen) renderShopModal();
  if (!evt.silent) {
    sound.playBandage();
    showScorePopup(`✚ BANDAGED (+55 HP) • ${state.medkits} Medkits left`);
  }
});

socket.on('vehicleUpdate', upsertVehicleClient);
socket.on('barrelExploded', (evt) => {
  const b = barrelsMap.get(evt.id);
  if (b) { b.data.alive = false; b.mesh.visible = false; }
  spawnExplosionVFX(new THREE.Vector3(evt.x, evt.y, evt.z));
  addRadarPing(evt.x, evt.z, '#f97316');
  if (evt.shooterId === state.selfId) showHitmarker(true);
});
socket.on('barrelRespawned', upsertBarrelClient);
socket.on('targetHit', (evt) => {
  const tgt = shootingTargets[evt.targetIdx];
  if (tgt) tgt.swingVel = evt.bullseye ? 13.5 : 8.5;
  sound.playTargetClang(evt.bullseye);
  if (evt.shooterId === state.selfId) {
    showHitmarker(evt.bullseye);
    showScorePopup(evt.bullseye ? `🎯 BULLSEYE! ${evt.distance}m (+${evt.points} pts)` : `🔔 STEEL HIT ${evt.distance}m (+${evt.points} pts)`);
  }
});
socket.on('trapPlaced', (trap) => {
  upsertTrapClient(trap);
  if (trap.ownerId === state.selfId) {
    sound.playTrapSnap();
    showScorePopup(`⚙ STEEL BEAR TRAP ARMED! (${state.traps} left)`);
  }
});
socket.on('trapTriggered', (evt) => {
  const tr = trapsMap.get(evt.id);
  if (tr) { scene.remove(tr.mesh); trapsMap.delete(evt.id); }
  sound.playTrapSnap();
  spawnBloodSpray(new THREE.Vector3(evt.x, evt.y + 0.5, evt.z), 20, 6.5);
  addRadarPing(evt.x, evt.z, '#ef4444');
  if (evt.ownerId === state.selfId) {
    showHitmarker(true);
    showScorePopup(`⚙ TRAP SNAPPED ${String(evt.victimName || 'TARGET').toUpperCase()}!`);
  }
});

socket.on('safeModeUpdated', (evt) => {
  state.safeMode = !!evt.safeMode;
  if (typeof evt.hp === 'number') state.hp = evt.hp;
  updateCompassAndZone();
  showScorePopup(state.safeMode
    ? '🛡 SAFE MODE ON — Protected from predators, PvP, traps & explosions!'
    : '⚔ SAFE MODE OFF — PvP & predator combat active!');
});

socket.on('fireworkLaunched', (evt) => {
  sound.playFireworkLaunch();
  const rocket = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), new THREE.MeshBasicMaterial({ color: 0xfef08a }));
  rocket.position.set(evt.x, evt.y, evt.z);
  scene.add(rocket);
  fireworks.push({
    mesh: rocket,
    pos: new THREE.Vector3(evt.x, evt.y, evt.z),
    vel: new THREE.Vector3((Math.random() - 0.5) * 4, 29 + Math.random() * 6, (Math.random() - 0.5) * 4),
    fuse: 1.05 + Math.random() * 0.25,
    colors: evt.colors || [0xfef08a, 0xf97316, 0x38bdf8]
  });
});

socket.on('stuntConfirmed', (evt) => {
  sound.playHit(true, true);
  showScorePopup(`🚀 BIG AIR! ${evt.airTime}s • ${evt.distance}m ATV STUNT JUMP (+${evt.points} pts)`);
});

socket.on('campfireRoasted', (evt) => {
  if (typeof evt.hp === 'number') state.hp = evt.hp;
  state.stamina = 100;
  sound.playCampfireSizzle();
  showScorePopup('🔥 ROASTED CAMPFIRE SNACK! (+35 HP & Full Stamina)');
});

socket.on('chestLooted', (evt) => {
  const c = chestsMap.get(evt.id);
  if (c) { c.data.alive = false; c.mesh.visible = false; }
  sound.playChestOpen();
  const pos = new THREE.Vector3(evt.x, evt.y + 0.6, evt.z);
  for (let i = 0; i < 16; i++) {
    const coin = new THREE.Mesh(gunSmokeGeo, new THREE.MeshBasicMaterial({ color: 0xfde047, transparent: true, opacity: 1 }));
    coin.scale.setScalar(0.8); coin.position.copy(pos); scene.add(coin);
    impactParticles.push({ mesh: coin, vel: new THREE.Vector3((Math.random() - 0.5) * 6, 4 + Math.random() * 5, (Math.random() - 0.5) * 6), life: 1.0, maxLife: 1.0, isBlood: false });
  }
  if (evt.looterId === state.selfId) {
    showScorePopup('💰 TREASURE CHEST FOUND! +200 PTS • +100 WOOD • +1 MEDKIT • +1 TRAP!');
  } else {
    addKillFeed(`💰 ${evt.looterName} found a Hidden Treasure Chest!`, '#fde047');
  }
});
socket.on('chestRespawned', upsertChestClient);

socket.on('skeetConfirmed', (evt) => {
  showHitmarker(true);
  showScorePopup(evt.sweep ? `🏆 PERFECT 3/3 CLAY SWEEP! (+${evt.points} PTS)` : `🟠 CLAY SHATTERED! (+${evt.points} PTS)`);
});

socket.on('migrationConfirmed', (evt) => {
  showHitmarker(true);
  showScorePopup(`🦆 MIGRATING GOOSE BAGGED! (+${evt.points} PTS • +${evt.coins}🪙)`);
});

socket.on('mapChanged', (evt) => {
  if (state.drivingAtvId) dismountAtv();
  state.inBoat = false; state.inRaft = false; state.inBalloon = false; state.ridingHorseIdx = -1;
  state.zipline = null; state.gliding = false; state.grappleTarget = null;
  applyClientMap(evt.mapId);
  (evt.vehicles || []).forEach(upsertVehicleClient);
  (evt.barrels || []).forEach(upsertBarrelClient);
  (evt.chests || []).forEach(upsertChestClient);
  const me = (evt.players || []).find(p => p.id === state.selfId);
  if (me) { state.pos.set(me.x, me.y, me.z); state.vel.set(0, 0, 0); }
});

socket.on('trophyUnlocked', (evt) => {
  syncCabinTrophies(evt.trophies || []);
  showScorePopup(`🏆 NEW TROPHY MOUNTED IN TIMBER CREEK CABIN: ${String(evt.key || '').replace('_', ' ').toUpperCase()}!`);
});

socket.on('photoScored', (evt) => {
  showScorePopup(evt.isGolden
    ? `📸 LEGENDARY PHOTO: ${evt.subject.toUpperCase()}! (+${evt.points} PTS)`
    : `📸 WILDLIFE PHOTO: ${evt.subject.toUpperCase()} (${evt.distance}m) +${evt.points} PTS`);
});

socket.on('raceFinished', (evt) => {
  sound.playCheckpointChime(true);
  const tag = evt.isRecord ? '🏆 NEW TRACK RECORD!' : '🏁 LAP COMPLETE!';
  if (evt.racerId === state.selfId) {
    showScorePopup(`${tag} ${evt.time}s (+${evt.points} PTS)`);
  }
  addKillFeed(`🏁 ${evt.racerName} finished the Off-Road Race in ${evt.time}s!${evt.isRecord ? ' (RECORD!)' : ''}`, '#facc15');
});

socket.on('raftRunFinished', (evt) => {
  if (evt.rafterId === state.selfId) {
    showScorePopup(`🛶 WHITEWATER RUN COMPLETE! ${evt.timeSec}s • ${evt.gatesCleared}/6 Gates • +${evt.points} PTS • +${evt.coins} COINS • [R] Run Again!`);
  }
  addKillFeed(`🛶 ${evt.rafterName} conquered the Rocky Whitewater Rapids in ${evt.timeSec}s (${evt.gatesCleared}/6 Gates)! +${evt.points}`, '#22d3ee');
});

socket.on('emotePlayed', (evt) => {
  if (evt.kind === 'guitar') {
    if (Math.hypot(state.pos.x - evt.x, state.pos.z - evt.z) < 48) sound.playGuitarChord();
    addKillFeed(`🎸 ${evt.name} strums a cozy campfire guitar chord`, evt.color || '#fde047');
  } else {
    addKillFeed(`👋 ${evt.name} waves to nearby hunters!`, evt.color || '#86efac');
  }
});

socket.on('coinsUpdate', (evt) => {
  if (typeof evt.coins === 'number') {
    state.coins = evt.coins;
    updateCoinsUI();
    if (state.shopOpen) renderShopModal();
  }
});

socket.on('shopState', (evt) => {
  if (typeof evt.coins === 'number') state.coins = evt.coins;
  if (Array.isArray(evt.ownedItems)) state.ownedItems = evt.ownedItems;
  if (evt.outfit) {
    state.outfit = evt.outfit;
    applyHunterOutfit(localAvatar, state.outfit);
  }
  updateCoinsUI();
  renderShopModal();
  if (shopMsgEl && (evt.message || evt.error)) {
    shopMsgEl.textContent = evt.error || evt.message;
    shopMsgEl.classList.toggle('err', !!evt.error);
    shopMsgEl.classList.remove('hidden');
  }
  if (evt.message) sound.playChestOpen();
});

socket.on('playerOutfit', (evt) => {
  if (evt.id === state.selfId) {
    state.outfit = evt.outfit || 'default';
    applyHunterOutfit(localAvatar, state.outfit);
  } else if (remotePlayers.has(evt.id)) {
    applyHunterOutfit(remotePlayers.get(evt.id).mesh, evt.outfit || 'default');
  }
});

socket.on('outlawSpawned', upsertOutlawClient);
socket.on('outlawRemoved', ({ id }) => {
  const o = outlawsMap.get(id);
  if (o) { scene.remove(o.mesh); outlawsMap.delete(id); }
});

socket.on('outlawKilled', (evt) => {
  const o = outlawsMap.get(evt.outlawId);
  if (o) o.state = 'dead';
  spawnBloodSpray(new THREE.Vector3(evt.x, evt.y + 1.1, evt.z), 34, 8.5);
  spawnBloodDecal(evt.x, evt.z, 1.35);
  addKillFeed(`☠ ${evt.killerName} eliminated ${evt.outlawName} (${evt.distance}m) +${evt.points}`, '#f87171');
  if (evt.killerId === state.selfId) {
    showHitmarker(true);
    sound.playHit(true, !!evt.isHeadshot);
    updateStreakUI(evt.streak);
    showScorePopup(`+${evt.points} PTS • ELIMINATED ${evt.outlawName.toUpperCase()} (+1 MEDKIT)`);
  }
});

socket.on('pvpKillConfirm', (evt) => {
  showHitmarker(true);
  sound.playHit(true, true);
  updateStreakUI(evt.streak);
  showScorePopup(`⚔ ELIMINATED ${evt.victimName.toUpperCase()} (${evt.distance}m)${evt.isHeadshot ? ' • HEADSHOT!' : ''} +${evt.points} PTS`);
});

socket.on('playerKilled', (evt) => {
  spawnBloodSpray(new THREE.Vector3(evt.x, evt.y + 1.1, evt.z), 38, 9.0);
  spawnBloodDecal(evt.x, evt.z, 1.45);
  addKillFeed(`⚔ ${evt.killerName} eliminated ${evt.victimName} (${evt.distance}m)`, '#ef4444');
});

socket.on('playerEliminatedSelf', (evt) => {
  if (state.drivingAtvId) dismountAtv();
  state.zipline = null; sound.updateZiplineSound(false, 0);
  state.pos.set(evt.respawnX, evt.respawnY, evt.respawnZ);
  state.vel.set(0, 0, 0);
  state.hp = 100;
  updateStreakUI(0);
  deathBannerEl.innerHTML = `ELIMINATED BY ${evt.killerName.toUpperCase()}<br><span style="font-size:13px;font-weight:600;color:#fecaca">${(evt.weapon || 'rifle').toUpperCase()} • ${evt.distance}m${evt.isHeadshot ? ' • HEADSHOT' : ''} — Respawned at Safe Camp</span>`;
  deathBannerEl.classList.remove('hidden');
  setTimeout(() => deathBannerEl.classList.add('hidden'), 3400);
});

// ============================================================================
// Visual FX
// ============================================================================
const tracerGeo = new THREE.CylinderGeometry(0.014, 0.022, 1, 5);
tracerGeo.rotateX(Math.PI / 2);

function spawnTracer(start, end, colorHex = 0xffe58f) {
  const dist = start.distanceTo(end);
  if (dist < 0.2) return;
  const mat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.92 });
  const beam = new THREE.Mesh(tracerGeo, mat);
  beam.position.copy(start).lerp(end, 0.5);
  beam.lookAt(end);
  beam.scale.set(1, 1, Math.min(dist, 240));
  scene.add(beam);
  tracers.push({ mesh: beam, mat, life: 0.16, maxLife: 0.16 });
}

function spawnFlyingArrow(start, end) {
  const arrow = new THREE.Group();
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.85, 5), new THREE.MeshBasicMaterial({ color: 0xfde68a }));
  shaft.rotation.x = Math.PI / 2; arrow.add(shaft);
  const fletch = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.015, 0.14), new THREE.MeshBasicMaterial({ color: 0xef4444 }));
  fletch.position.z = -0.35; arrow.add(fletch);
  arrow.position.copy(start); arrow.lookAt(end); scene.add(arrow);
  flyingArrows.push({ mesh: arrow, start: start.clone(), end: end.clone(), t: 0, duration: Math.max(0.06, Math.min(0.45, start.distanceTo(end) / 95)), stickTimer: 1.5 });
}

const particleGeo = new THREE.SphereGeometry(0.055, 5, 5);
const bloodDecalGeo = new THREE.CircleGeometry(1, 10);
bloodDecalGeo.rotateX(-Math.PI / 2);

// Zero-Lag GPU-Instanced Blood Trail Decals (1 Draw Call Total, Zero Mesh/Material Allocations!)
const BLOOD_DECAL_MAX = 64;
const bloodDecalPool = [];
let bloodDecalCursor = 0;
const _bloodDecalMat = new THREE.MeshBasicMaterial({ color: 0x6b0f12, transparent: true, opacity: 0.78, depthWrite: false });
const bloodDecalInst = new THREE.InstancedMesh(bloodDecalGeo, _bloodDecalMat, BLOOD_DECAL_MAX);
bloodDecalInst.frustumCulled = false;
bloodDecalInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
const _bloodDummy = new THREE.Object3D();
const _bloodHideMat = new THREE.Matrix4().makeScale(0, 0, 0);
for (let i = 0; i < BLOOD_DECAL_MAX; i++) {
  bloodDecalPool.push({ active: false, x: 0, y: 0, z: 0, curR: 0, targetR: 0, life: 0 });
  bloodDecalInst.setMatrixAt(i, _bloodHideMat);
}
bloodDecalInst.instanceMatrix.needsUpdate = true;
scene.add(bloodDecalInst);

// Zero-Lag GPU-Instanced Blood Spray Droplets (1 Draw Call Total, Zero GC Churn!)
const BLOOD_SPRAY_MAX = 120;
const bloodSprayPool = [];
let bloodSprayCursor = 0;
const _bloodSprayMat = new THREE.MeshBasicMaterial({ color: 0xb91c1c });
const bloodSprayInst = new THREE.InstancedMesh(particleGeo, _bloodSprayMat, BLOOD_SPRAY_MAX);
bloodSprayInst.frustumCulled = false;
bloodSprayInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
for (let i = 0; i < BLOOD_SPRAY_MAX; i++) {
  bloodSprayPool.push({ active: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), scale: 1, life: 0, maxLife: 0.6 });
  bloodSprayInst.setMatrixAt(i, _bloodHideMat);
}
bloodSprayInst.instanceMatrix.needsUpdate = true;
scene.add(bloodSprayInst);

function spawnImpactBurst(point, colorHex) {
  for (let i = 0; i < 6; i++) {
    const p = new THREE.Mesh(particleGeo, new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.95 }));
    p.position.copy(point);
    const vel = new THREE.Vector3((Math.random() - 0.5) * 5.2, 1.8 + Math.random() * 3.8, (Math.random() - 0.5) * 5.2);
    scene.add(p);
    impactParticles.push({ mesh: p, vel, life: 0.42, maxLife: 0.42 });
  }
}

function spawnBloodSpray(point, count = 14, speed = 6.5, dirVec = null) {
  const n = Math.min(10, Math.max(4, count));
  for (let i = 0; i < n; i++) {
    const bp = bloodSprayPool[bloodSprayCursor];
    bloodSprayCursor = (bloodSprayCursor + 1) % BLOOD_SPRAY_MAX;
    bp.pos.copy(point);
    bp.vel.set(
      (Math.random() - 0.5) * speed + (dirVec ? dirVec.x * speed * 0.7 : 0),
      1.2 + Math.random() * speed * 0.65,
      (Math.random() - 0.5) * speed + (dirVec ? dirVec.z * speed * 0.7 : 0)
    );
    bp.scale = 0.75 + Math.random() * 1.1;
    bp.life = 0.58;
    bp.maxLife = 0.58;
    bp.active = true;
  }
}

function spawnBloodDecal(x, z, targetRadius = 0.8) {
  if (T.isWater(x, z, 0.2)) return;
  const slot = bloodDecalPool[bloodDecalCursor];
  bloodDecalCursor = (bloodDecalCursor + 1) % BLOOD_DECAL_MAX;
  slot.x = x;
  slot.y = T.getHeight(x, z) + 0.04;
  slot.z = z;
  slot.curR = 0.25;
  slot.targetR = targetRadius;
  slot.life = 28;
  slot.active = true;
}

// ============================================================================
// Fishing Cast / Reel + Shooting Logic
// ============================================================================
function handleFishingClick() {
  if (state.fishingState === 'bite' || state.fishingState === 'waiting') {
    socket.emit('fishReel');
    return;
  }
  // Cast bobber onto water plane!
  raycaster.setFromCamera({ x: 0, y: 0 }, camera);
  const waterHits = raycaster.intersectObject(waterMesh, false);
  let targetX = null, targetZ = null;
  if (waterHits.length > 0 && waterHits[0].distance <= 24) {
    targetX = waterHits[0].point.x;
    targetZ = waterHits[0].point.z;
  } else {
    // Fallback: project 10m forward along player look direction if near pond
    const fx = state.pos.x - Math.sin(state.yaw) * 10;
    const fz = state.pos.z - Math.cos(state.yaw) * 10;
    if (T.isWater(fx, fz, 0.35)) { targetX = fx; targetZ = fz; }
  }

  if (targetX === null || !T.isWater(targetX, targetZ, 0.35)) {
    showScorePopup('Walk to Emerald Pond or the Fishing Dock to cast!');
    return;
  }

  state.fishingState = 'waiting';
  state.bobberPos.set(targetX, T.WATER_LEVEL, targetZ);
  localBobber.position.copy(state.bobberPos);
  localBobber.visible = true;
  fishingLine.visible = true;
  state.recoilPitch += 0.04;
  sound.playSplash(false);
  spawnWaterRipple(targetX, targetZ, 0xbae6fd);
  socket.emit('fishCast', { x: targetX, z: targetZ });
}

function startReload() {
  const def = WEAPONS[state.weapon];
  if (state.weapon === 'bow' || state.weapon === 'fishing_rod' || state.reloading || state.ammoByWeapon[state.weapon] >= def.maxAmmo) return;
  state.reloading = true;
  state.reloadTimer = def.reloadTime;
  reloadBarWrap.classList.remove('hidden');
  sound.playBoltCycle();
}

// Ultra-fast heightfield terrain raymarch (~0.05ms vs 40ms for 73k triangle mesh raycast!)
function raycastTerrainFast(origin, dir, maxRange) {
  let prevT = 0;
  const step = 1.6;
  for (let t = 0.8; t <= maxRange; t += step) {
    const px = origin.x + dir.x * t;
    const py = origin.y + dir.y * t;
    const pz = origin.z + dir.z * t;
    const gh = T.getHeight(px, pz);
    if (py <= gh) {
      let lo = prevT, hi = t;
      for (let k = 0; k < 5; k++) {
        const mid = (lo + hi) * 0.5;
        const mx = origin.x + dir.x * mid;
        const my = origin.y + dir.y * mid;
        const mz = origin.z + dir.z * mid;
        if (my <= T.getHeight(mx, mz)) hi = mid; else lo = mid;
      }
      return { distance: hi, point: origin.clone().addScaledVector(dir, hi) };
    }
    prevT = t;
  }
  return null;
}

function castRayForShot(spreadX = 0, spreadY = 0, maxRange = 280) {
  raycaster.setFromCamera({ x: spreadX, y: spreadY }, camera);
  raycaster.far = maxRange;

  const terrainHit = raycastTerrainFast(raycaster.ray.origin, raycaster.ray.direction, maxRange);
  let closestDist = terrainHit ? terrainHit.distance : maxRange;
  let endPoint = terrainHit
    ? terrainHit.point
    : raycaster.ray.origin.clone().addScaledVector(raycaster.ray.direction, maxRange);
  let hitTerrain = !!terrainHit;
  let hitAnimalId = null;
  let isHeadshot = false;

  const animalRoots = [];
  for (const a of animalsMap.values()) if (a.state !== 'dead') animalRoots.push(a.mesh);
  for (const rp of remotePlayers.values()) animalRoots.push(rp.mesh);
  for (const o of outlawsMap.values()) if (o.state !== 'dead') animalRoots.push(o.mesh);
  for (const b of barrelsMap.values()) if (b.data.alive) animalRoots.push(b.mesh);
  for (let i = 0; i < shootingTargets.length; i++) animalRoots.push(shootingTargets[i].disc);
  for (let i = 0; i < clayDiscs.length; i++) if (clayDiscs[i].alive) animalRoots.push(clayDiscs[i].mesh);

  let hitPlayerId = null;
  let hitOutlawId = null;
  let hitBarrelId = null;
  let hitClayId = null;
  let hitTargetIdx = null;
  let targetBullseye = false;
  const targetHits = raycaster.intersectObjects(animalRoots, true);
  if (targetHits.length > 0 && targetHits[0].distance < closestDist) {
    const h = targetHits[0];
    closestDist = h.distance;
    endPoint = h.point.clone();
    hitAnimalId = h.object.userData.animalId || null;
    hitPlayerId = h.object.userData.playerId || null;
    hitOutlawId = h.object.userData.outlawId || null;
    hitBarrelId = h.object.userData.barrelId || null;
    hitClayId = h.object.userData.clayId || null;
    if (typeof h.object.userData.targetIdx === 'number') {
      hitTargetIdx = h.object.userData.targetIdx;
      const center = new THREE.Vector3();
      h.object.getWorldPosition(center);
      targetBullseye = h.point.distanceTo(center) <= 0.25;
    }
    isHeadshot = h.object.userData.part === 'head';
    hitTerrain = false;
  }
  const migHit = checkMigrationRayHit(raycaster.ray.origin, raycaster.ray.direction, closestDist);
  let hitMigIdx = null;
  if (migHit && migHit.distance < closestDist) {
    closestDist = migHit.distance;
    endPoint = migHit.point;
    hitMigIdx = migHit.idx;
    hitAnimalId = null; hitPlayerId = null; hitBarrelId = null; hitClayId = null; hitTargetIdx = null; hitTerrain = false;
  }
  return { endPoint, hitTerrain, hitAnimalId, hitPlayerId, hitOutlawId, hitBarrelId, hitClayId, hitMigIdx, hitTargetIdx, targetBullseye, isHeadshot, distance: closestDist, dir: raycaster.ray.direction.clone() };
}

const casingGeo = new THREE.CylinderGeometry(0.011, 0.011, 0.045, 6);
const casingMat = new THREE.MeshStandardMaterial({ color: 0xeab308, metalness: 0.9, roughness: 0.25 });
function spawnShellCasing() {
  if (state.cameraMode !== 'fp') return;
  const m = new THREE.Mesh(casingGeo, casingMat);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  m.position.copy(camera.position).addScaledVector(right, 0.26).addScaledVector(fwd, 0.35).add(new THREE.Vector3(0, -0.14, 0));
  scene.add(m);
  const vel = right.multiplyScalar(1.8 + Math.random() * 0.9).add(new THREE.Vector3(0, 1.4 + Math.random() * 0.6, 0));
  shellCasings.push({ mesh: m, vel, life: 1.4 });
}

const gunSmokeGeo = new THREE.SphereGeometry(0.11, 6, 6);
function spawnGunSmoke(origin) {
  // Never spawn blinding muzzle smoke in front of the camera while scoped/aiming or manning the MG Turret!
  if (state.inTurret || state.aiming) return;
  for (let i = 0; i < 3; i++) {
    const sm = new THREE.Mesh(gunSmokeGeo, new THREE.MeshBasicMaterial({ color: 0xd1d5db, transparent: true, opacity: 0.35, depthWrite: false }));
    sm.position.copy(origin);
    scene.add(sm);
    gunSmokePuffs.push({
      mesh: sm,
      vel: new THREE.Vector3((Math.random() - 0.5) * 0.7, 0.65 + Math.random() * 0.55, (Math.random() - 0.5) * 0.7),
      life: 0.95, maxLife: 0.95
    });
  }
}

function getMuzzleWorldPos() {
  const muzzleOrigin = new THREE.Vector3();
  const activeModel = fpModels[state.weapon];
  const isScoped = (state.weapon === 'rifle' || state.weapon === 'sniper') && state.aimFactor > 0.72;
  if (state.cameraMode === 'fp' && !isScoped && activeModel && activeModel.userData.muzzle) {
    activeModel.userData.muzzle.getWorldPosition(muzzleOrigin);
  } else {
    raycaster.setFromCamera({ x: 0, y: 0 }, camera);
    muzzleOrigin.copy(camera.position).addScaledVector(raycaster.ray.direction, 0.8).add(new THREE.Vector3(0, -0.09, 0));
  }
  return muzzleOrigin;
}

// ============================================================================
// Building Ghost Preview, Placement, Demolition & Tree Chopping
// ============================================================================
function ensureBuildGhost() {
  const bp = BUILD_CATALOG[state.buildPieceIdx];
  if (buildGhost && buildGhostType === bp.type) return;
  if (buildGhost) scene.remove(buildGhost);
  buildGhost = buildStructureMesh(bp.type, true, null);
  buildGhostType = bp.type;
  scene.add(buildGhost);
}

function updateBuildGhost() {
  if (state.weapon !== 'hammer' || !state.joined) {
    if (buildGhost) buildGhost.visible = false;
    return;
  }
  ensureBuildGhost();
  buildGhost.visible = true;

  const bp = BUILD_CATALOG[state.buildPieceIdx];
  raycaster.setFromCamera({ x: 0, y: 0 }, camera);
  const maxBuildDist = bp.type === 'hunting_lodge' ? 22 : 16;
  raycaster.far = maxBuildDist;

  const tHit = raycastTerrainFast(raycaster.ray.origin, raycaster.ray.direction, maxBuildDist);
  const bTargets = [];
  for (const b of buildingsMap.values()) bTargets.push(b.mesh);
  const bHits = bTargets.length ? raycaster.intersectObjects(bTargets, true) : [];
  let bestHit = tHit;
  if (bHits.length > 0 && (!bestHit || bHits[0].distance < bestHit.distance)) bestHit = bHits[0];

  let px, py, pz;
  if (bestHit) {
    px = bestHit.point.x;
    py = bestHit.point.y;
    pz = bestHit.point.z;
  } else {
    const dist = bp.type === 'hunting_lodge' ? 12 : (bp.type === 'cabin_hut' ? 9.5 : 7.5);
    px = state.pos.x - Math.sin(state.yaw) * dist;
    pz = state.pos.z - Math.cos(state.yaw) * dist;
    py = T.getHeight(px, pz);
  }

  // Smart 4.0m grid snapping for modular house parts (floors, walls, roofs, stairs)
  if (state.buildSnap && bp.gridSnap) {
    px = Math.round(px / 4.0) * 4.0;
    pz = Math.round(pz / 4.0) * 4.0;
    const gY = T.getHeight(px, pz);
    // If aiming onto an existing floor/wall top, snap cleanly to that elevation!
    if (py > gY + 0.2) {
      py = Math.round(py * 2) / 2;
    } else {
      py = gY;
    }
    // Offset walls neatly to the edge of the 4x4 floor tile!
    if (bp.type === 'wall' || bp.type === 'window_wall' || bp.type === 'door_wall') {
      const rot = Math.round(state.buildRotY / (Math.PI / 2)) * (Math.PI / 2);
      state.buildRotY = rot;
      px += Math.sin(rot) * 2.0;
      pz += Math.cos(rot) * 2.0;
    }
  } else {
    py = Math.max(T.getHeight(px, pz), py);
  }

  state.buildPreviewPos.set(px, py, pz);
  buildGhost.position.set(px, py, pz);
  buildGhost.rotation.y = state.buildRotY;

  const inDeepWater = T.getHeight(px, pz) < T.WATER_LEVEL - 0.5 && bp.type !== 'floor' && bp.type !== 'lantern';
  const hasWood = state.wood >= bp.cost;
  state.buildPreviewValid = hasWood && !inDeepWater;

  if (buildGhost.userData.ghostMat) {
    buildGhost.userData.ghostMat.color.setHex(state.buildPreviewValid ? 0x4ade80 : 0xef4444);
  }
}

function tryPlaceBuilding() {
  if (state.shotCooldown > 0) return;
  const bp = BUILD_CATALOG[state.buildPieceIdx];
  if (!state.buildPreviewValid) {
    showScorePopup(state.wood < bp.cost ? `Need ${bp.cost} Wood! Press E near a pine tree.` : 'Cannot place there!');
    return;
  }
  state.shotCooldown = 0.25;
  state.recoilPitch += 0.03;
  state.recoilZ = 0.08;
  sound.playBuildPlace();
  socket.emit('buildPlace', {
    type: bp.type,
    x: state.buildPreviewPos.x,
    y: state.buildPreviewPos.y,
    z: state.buildPreviewPos.z,
    rotY: state.buildRotY
  });
}

function tryDemolishBuilding() {
  raycaster.setFromCamera({ x: 0, y: 0 }, camera);
  raycaster.far = 22;
  const bMeshes = [];
  for (const b of buildingsMap.values()) bMeshes.push(b.mesh);
  const hits = raycaster.intersectObjects(bMeshes, true);
  if (hits.length > 0) {
    const id = hits[0].object.userData.buildId;
    if (id) {
      sound.playDemolish();
      socket.emit('buildRemove', { id });
      showScorePopup('Demolished structure (+Wood refunded)');
    }
  }
}

function cycleBuildPiece(delta) {
  state.buildPieceIdx = (state.buildPieceIdx + delta + BUILD_CATALOG.length) % BUILD_CATALOG.length;
  renderBuildBar();
}

function findNearbyAtv(maxDist = 5.4) {
  let best = null, bestD = maxDist;
  for (const v of vehiclesMap.values()) {
    if (v.data.driverId && v.data.driverId !== state.selfId) continue;
    const d = Math.hypot(state.pos.x - v.mesh.position.x, state.pos.z - v.mesh.position.z);
    if (d < bestD) { bestD = d; best = v; }
  }
  return best;
}

function findNearbyZipline() {
  for (let i = 0; i < ZIPLINES.length; i++) {
    const z = ZIPLINES[i];
    const hd = Math.hypot(state.pos.x - z.start.x, state.pos.z - z.start.z);
    const vd = Math.abs((state.pos.y + 1.5) - z.start.y);
    if (hd <= 5.2 && vd <= 4.2) return z;
  }
  return null;
}

function dismountAtv() {
  if (!state.drivingAtvId) return;
  const v = vehiclesMap.get(state.drivingAtvId);
  state.drivingAtvId = null;
  state.atvSpeed = 0;
  state.atvSteer = 0;
  sound.updateAtvEngine(false, 0);
  if (v) {
    v.data.driverId = null;
    const yaw = v.mesh.rotation.y;
    state.pos.set(
      v.mesh.position.x - Math.cos(yaw) * 2.1,
      T.getHeight(v.mesh.position.x - Math.cos(yaw) * 2.1, v.mesh.position.z + Math.sin(yaw) * 2.1),
      v.mesh.position.z + Math.sin(yaw) * 2.1
    );
    state.vel.set(0, 0, 0);
  }
  socket.emit('vehicleDismount');
}

function tryPlaceTrap() {
  if (!state.joined || state.drivingAtvId || state.zipline) return;
  const tx = state.pos.x - Math.sin(state.yaw) * 1.65;
  const tz = state.pos.z - Math.cos(state.yaw) * 1.65;
  socket.emit('placeTrap', { x: tx, z: tz });
}

function tryFireGrapple() {
  if (!state.joined || state.drivingAtvId || state.inBoat || state.inRaft || state.inBalloon || state.ridingHorseIdx >= 0) return;
  raycaster.setFromCamera({ x: 0, y: 0 }, camera);
  const maxD = 62;
  raycaster.far = maxD;
  const tHit = raycastTerrainFast(raycaster.ray.origin, raycaster.ray.direction, maxD);
  let best = tHit ? { point: tHit.point, distance: tHit.distance } : null;
  // Also allow grappling onto any building, tower, treehouse, or cliff!
  const grappleTargets = [];
  for (const b of buildingsMap.values()) grappleTargets.push(b.mesh);
  mapLandmarkSnaps.forEach(s => grappleTargets.push(s.obj));
  const mHits = raycaster.intersectObjects(grappleTargets, true);
  if (mHits.length > 0 && (!best || mHits[0].distance < best.distance)) {
    best = { point: mHits[0].point.clone(), distance: mHits[0].distance };
  }
  if (!best || best.distance < 3.5) {
    showScorePopup('🪝 Aim at a Cliff, Treehouse, Tower, or Cabin Roof (within 60m) & press K!');
    return;
  }
  state.grappleTarget = best.point.clone().add(new THREE.Vector3(0, 1.2, 0));
  state.gliding = false;
  state.zipline = null;
  state.onGround = false;
  sound.playGrappleFire();
  showScorePopup('🪝 GRAPPLING HOOK LATCHED!');
}

function snapWildlifePhoto() {
  if (state.shotCooldown > 0) return;
  state.shotCooldown = 0.6;
  sound.playCameraShutter();
  const flashEl = document.getElementById('camera-flash');
  if (flashEl) {
    flashEl.classList.add('flash');
    setTimeout(() => flashEl.classList.remove('flash'), 60);
  }
  const r = castRayForShot(0, 0, 180);
  if (r.hitAnimalId && animalsMap.has(r.hitAnimalId)) {
    const a = animalsMap.get(r.hitAnimalId);
    const label = a.isGolden ? 'Legendary Golden Stag' : a.species;
    socket.emit('takePhoto', { subject: label, distance: Math.round(r.distance), isAnimal: true, isGolden: !!a.isGolden });
  } else if (typeof r.hitMigIdx === 'number' && r.hitMigIdx >= 0) {
    socket.emit('takePhoto', { subject: '200-Bird Sky Migration', distance: Math.round(r.distance), isAnimal: true, isGolden: false });
  } else {
    // Check if aiming near any wild horse or landmark
    let foundHorse = null;
    for (let i = 0; i < wildHorses.length; i++) {
      const h = wildHorses[i];
      const toH = new THREE.Vector3(h.x - camera.position.x, h.y + 1.4 - camera.position.y, h.z - camera.position.z);
      const d = toH.length();
      if (d < 65 && toH.normalize().dot(r.dir) > 0.96) { foundHorse = { name: h.name, dist: Math.round(d) }; break; }
    }
    if (foundHorse) {
      socket.emit('takePhoto', { subject: foundHorse.name, distance: foundHorse.dist, isAnimal: true, isGolden: false });
    } else {
      const loc = T.getLocationAt(state.pos.x, state.pos.z);
      socket.emit('takePhoto', { subject: loc.name, distance: Math.round(r.distance), isAnimal: false, isGolden: false });
    }
  }
}

function tryChopTree() {
  if (!state.joined) return;
  // 0. Dismount Heavy Machine Gun Turret!
  if (state.inTurret) {
    const t = state.inTurret;
    if (t.turret && t.turret.flashMat) t.turret.flashMat.opacity = 0;
    if (t.turret && t.turret.yawPivot) t.turret.yawPivot.visible = true;
    state.inTurret = null;
    state.lmbHeld = false;
    showScorePopup('🔫 Stepped off Heavy Machine Gun Turret');
    return;
  }
  // 1. Release Zipline early if currently riding
  if (state.zipline) {
    state.zipline = null;
    sound.updateZiplineSound(false, 0);
    state.vel.y = 2.0;
    return;
  }
  // 1B. Hop out of Hot Air Balloon basket (press Space mid-air to Hang Glide!)
  if (state.inBalloon) {
    state.inBalloon = false;
    state.pos.set(hotAirBalloon.x + 1.8, hotAirBalloon.y + 0.5, hotAirBalloon.z);
    state.vel.set(0, 1.5, 0);
    state.onGround = false;
    showScorePopup('🎈 Stepped out of Balloon! (Press Space in mid-air to Hang Glide!)');
    return;
  }
  // 1C. Dismount Wild Horse
  if (state.ridingHorseIdx >= 0) {
    const h = wildHorses[state.ridingHorseIdx];
    state.ridingHorseIdx = -1;
    if (h) {
      h.speed = 0;
      state.pos.set(h.x - Math.cos(h.yaw) * 1.8, T.getHeight(h.x - Math.cos(h.yaw) * 1.8, h.z + Math.sin(h.yaw) * 1.8), h.z + Math.sin(h.yaw) * 1.8);
    }
    showScorePopup('🐴 Dismounted Wild Horse');
    return;
  }
  // 2. Exit Rowboat back onto nearby dock / shore
  if (state.inBoat) {
    state.inBoat = false;
    pondBoat.speed = 0;
    state.pos.set(dockInfo.x, dockInfo.y + 0.2, dockInfo.z);
    state.vel.set(0, 0, 0);
    showScorePopup('🚣 Stepped off the rowboat onto Emerald Dock');
    return;
  }
  // 2B. Exit Rocky Mountain Whitewater Raft safely onto Put-In, Lake Dock, or nearest dry riverbank!
  if (state.inRaft) {
    state.inRaft = false;
    whitewaterRaft.vx = 0; whitewaterRaft.vz = 0;
    const ri = T.getRockyRiverInfo ? T.getRockyRiverInfo(whitewaterRaft.x, whitewaterRaft.z) : null;
    if (whitewaterRaft.inLake || (ri && ri.t > 0.92)) {
      state.pos.set(dockInfo.x, dockInfo.y + 0.3, dockInfo.z);
      showScorePopup('🛶 Stepped out of the raft onto Glacial Lake Dock!');
    } else if (ri) {
      const side = ri.lateral >= 0 ? 1 : -1;
      const bankX = ri.cx + ri.rx * side * (ri.width + 4.5);
      const bankZ = ri.cz + ri.rz * side * (ri.width + 4.5);
      state.pos.set(bankX, T.getHeight(bankX, bankZ) + 0.4, bankZ);
      showScorePopup('🛶 Stepped out of the Whitewater Raft onto the riverbank');
    } else {
      state.pos.set(RAFT_PUTIN_POS.x, T.getHeight(RAFT_PUTIN_POS.x, RAFT_PUTIN_POS.z) + 0.4, RAFT_PUTIN_POS.z);
      showScorePopup('🛶 Stepped out of the Whitewater Raft');
    }
    state.vel.set(0, 0, 0);
    return;
  }
  // 3. Dismount ATV if currently driving
  if (state.drivingAtvId) {
    dismountAtv();
    return;
  }
  // 3B. Open Hunter's Camp Outfitter Trading Post Shop!
  if (Math.hypot(state.pos.x - TRADING_POST.x, state.pos.z - TRADING_POST.z) <= 4.6) {
    toggleShopModal(true);
    return;
  }
  // 3B2. Mount Nearby Heavy Machine-Gun Tower Turret (0ms Reload • Infinite Belt)!
  const nearTurret = findNearbyMgTurret();
  if (nearTurret) {
    cancelFishing();
    state.inTurret = nearTurret;
    state.turretMountAt = performance.now();
    if (nearTurret.turret && nearTurret.turret.yawPivot && state.cameraMode === 'fp') {
      nearTurret.turret.yawPivot.visible = false;
    }
    state.reloading = false;
    state.crouching = false;
    state.mgCooldown = 0;
    sound.playBoltCycle();
    showScorePopup('🔫 MOUNTED HEAVY MACHINE GUN! Hold [LMB] — 0ms Reload • [L-SHIFT] 8x Scope • [E] Dismount');
    return;
  }
  // 3C. Hop into Hot Air Balloon Basket!
  if (Math.hypot(state.pos.x - hotAirBalloon.x, state.pos.z - hotAirBalloon.z) <= 4.2 && Math.abs(state.pos.y - hotAirBalloon.y) <= 3.5) {
    cancelFishing();
    state.inBalloon = true;
    showScorePopup('🎈 IN HOT AIR BALLOON! Hold [Space] for Burner • [WASD] Drift • [E] Jump Out!');
    return;
  }
  // 3C. Mount nearby Wild Horse!
  for (let i = 0; i < wildHorses.length; i++) {
    const h = wildHorses[i];
    if (Math.hypot(state.pos.x - h.x, state.pos.z - h.z) <= 4.4) {
      cancelFishing();
      state.ridingHorseIdx = i;
      h.speed = 0;
      sound.playHorseWhinny();
      showScorePopup(`🐴 RIDING ${h.name.toUpperCase()} • WASD Gallop • Space Jump • Shoot from Horseback!`);
      return;
    }
  }
  // 4. Mount nearby ATV!
  const nearAtv = findNearbyAtv(5.4);
  if (nearAtv) {
    cancelFishing();
    socket.emit('vehicleMount', { id: nearAtv.data.id });
    return;
  }
  // 5. Hop into Emerald Pond Rowboat!
  if (Math.hypot(state.pos.x - pondBoat.x, state.pos.z - pondBoat.z) <= 5.5) {
    state.inBoat = true;
    pondBoat.speed = 0;
    state.yaw = pondBoat.yaw;
    showScorePopup('🚣 PADDLING ROWBOAT • WASD to Paddle • Equip [6] Rod to Fish • E to Exit');
    return;
  }
  // 5B. Rocky Mountain Whitewater Rafting: Board Raft, Launch at Put-In, or Take Basecamp Rapids Shuttle!
  if (state.mapId === 'rocky') {
    if (Math.hypot(state.pos.x - RAFT_SHUTTLE_POS.x, state.pos.z - RAFT_SHUTTLE_POS.z) <= 5.0) {
      cancelFishing();
      resetWhitewaterRaftToPutIn(true);
      return;
    }
    if (Math.hypot(state.pos.x - RAFT_PUTIN_POS.x, state.pos.z - RAFT_PUTIN_POS.z) <= 7.5) {
      cancelFishing();
      resetWhitewaterRaftToPutIn(true);
      return;
    }
    if (Math.hypot(state.pos.x - whitewaterRaft.x, state.pos.z - whitewaterRaft.z) <= 6.2) {
      cancelFishing();
      state.inRaft = true;
      state.yaw = whitewaterRaft.yaw;
      if (!whitewaterRaft.runActive && !whitewaterRaft.inLake) {
        whitewaterRaft.runActive = true;
        whitewaterRaft.runStartMs = performance.now();
        whitewaterRaft.gatesCleared = 0;
        RIVER_GATES.forEach(g => { g.cleared = false; g.mat.color.setHex(0x22d3ee); });
      }
      sound.playPaddleSplash();
      showScorePopup('🛶 BOARDED WHITEWATER RAFT! [WASD] Paddle & Steer • [Space] Surge • [R] Shuttle to Top • [E] Exit');
      return;
    }
  }
  // 6. Launch on nearby Canopy Zipline!
  const nearZip = findNearbyZipline();
  if (nearZip) {
    cancelFishing();
    state.zipline = { def: nearZip, t: 0, speed: 15.5 };
    state.aiming = false;
    state.bowDrawing = false;
    showScorePopup(`⚡ RIDING ${nearZip.name.toUpperCase()}! (Press E to drop)`);
    return;
  }
  // 7. Open nearby Hidden Golden Treasure Chest!
  for (const c of chestsMap.values()) {
    if (c.data.alive && Math.hypot(state.pos.x - c.data.x, state.pos.z - c.data.z) <= 5.2) {
      socket.emit('lootChest', { id: c.data.id });
      return;
    }
  }
  // 8. Trigger Clay Pigeon Skeet Thrower at Shooting Range!
  if (Math.hypot(state.pos.x - SKEET_MACHINE.x, state.pos.z - SKEET_MACHINE.z) <= 5.0) {
    launchClaySkeetBurst();
    return;
  }
  // 9. Loot landed Supply Drop
  if (supplyCrateData && supplyCrateData.landed && Math.hypot(state.pos.x - supplyCrateData.x, state.pos.z - supplyCrateData.z) <= 6.2) {
    socket.emit('lootCrate');
    return;
  }
  // 10. Roast snack at Campfire or Cabin Fireplace!
  const cf = worldObjects.campfire;
  const nearCamp = Math.hypot(state.pos.x - cf.x, state.pos.z - cf.z) <= 4.8;
  const nearCabFire = Math.hypot(state.pos.x - cabinInfo.x, state.pos.z - cabinInfo.z) <= 5.2;
  if (nearCamp || nearCabFire) {
    socket.emit('campfireRoast');
    return;
  }
  // 11. Chop nearby pine tree for Wood
  socket.emit('chopTree');
}

function handleWorldPropShot(r) {
  if (r.hitBarrelId) {
    socket.emit('shootBarrel', { id: r.hitBarrelId });
    spawnImpactBurst(r.endPoint, 0xff9f1c);
  } else if (typeof r.hitMigIdx === 'number') {
    const mb = migrationBirds[r.hitMigIdx];
    if (mb && mb.alive) {
      mb.alive = false;
      mb.respawnTimer = 18;
      sound.playDuckQuack();
      for (let k = 0; k < 10; k++) {
        const f = new THREE.Mesh(gunSmokeGeo, new THREE.MeshBasicMaterial({ color: k % 2 ? 0xf8fafc : 0x57534e, transparent: true, opacity: 0.9 }));
        f.scale.setScalar(0.55); f.position.copy(r.endPoint); scene.add(f);
        impactParticles.push({ mesh: f, vel: new THREE.Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.2) * 4, (Math.random() - 0.5) * 6), life: 1.2, maxLife: 1.2, isBlood: false });
      }
      socket.emit('migrationHit');
    }
  } else if (r.hitClayId) {
    const idx = clayDiscs.findIndex(c => c.id === r.hitClayId && c.alive);
    if (idx !== -1) {
      const c = clayDiscs[idx];
      c.alive = false;
      scene.remove(c.mesh);
      clayDiscs.splice(idx, 1);
      sound.playClayShatter();
      for (let k = 0; k < 12; k++) {
        const sh = new THREE.Mesh(gunSmokeGeo, new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 1 }));
        sh.scale.setScalar(0.65); sh.position.copy(r.endPoint); scene.add(sh);
        impactParticles.push({ mesh: sh, vel: new THREE.Vector3((Math.random() - 0.5) * 9, 2 + Math.random() * 6, (Math.random() - 0.5) * 9), life: 0.75, maxLife: 0.75, isBlood: false });
      }
      skeetWaveHits++;
      socket.emit('skeetHit', { sweep: skeetWaveTotal === 3 && skeetWaveHits === 3 });
    }
  } else if (r.hitTargetIdx !== null) {
    socket.emit('shootTarget', { targetIdx: r.hitTargetIdx, distance: Math.round(r.distance), bullseye: !!r.targetBullseye });
    spawnImpactBurst(r.endPoint, 0xfef08a);
  }
}

function fireWeapon(drawPower = 1.0) {
  if (!state.joined || state.isTypingChat || state.drivingAtvId || state.zipline || state.gliding) return;
  if (!state.pointerLocked && !state.embedFallback) return;
  if (state.weapon === 'camera') { snapWildlifePhoto(); return; }
  if (state.weapon === 'fishing_rod') { handleFishingClick(); return; }
  if (state.weapon === 'hammer') { tryPlaceBuilding(); return; }
  if (state.reloading || state.shotCooldown > 0) return;

  const def = WEAPONS[state.weapon];
  if (state.weapon !== 'bow' && state.ammoByWeapon[state.weapon] <= 0) { startReload(); return; }
  if (state.weapon !== 'bow') { state.ammoByWeapon[state.weapon]--; renderWeaponUI(); }

  state.shotCooldown = def.cooldown;
  const muzzleOrigin = getMuzzleWorldPos();

  if (state.weapon === 'shotgun') {
    state.recoilPitch += 0.085; state.recoilZ = 0.2; state.muzzleFlashTimer = 0.08;
    sound.playGunshot(0, 'shotgun');
    spawnGunSmoke(muzzleOrigin);
    const pellets = [], hits = [];
    let anyTerrain = false, firstEnd = null, hitPlayerId = null, hitOutlawId = null, pvpHead = false;
    let triggeredBarrel = null, triggeredTarget = false;
    for (let i = 0; i < 8; i++) {
      const spread = state.aiming ? 0.045 : 0.075;
      const r = castRayForShot((Math.random() - 0.5) * spread * 2, (Math.random() - 0.5) * spread * 2, 95);
      if (!firstEnd) firstEnd = r.endPoint;
      pellets.push({ x: r.endPoint.x, y: r.endPoint.y, z: r.endPoint.z });
      spawnTracer(muzzleOrigin, r.endPoint, 0xffcc66);
      if (r.hitBarrelId && triggeredBarrel !== r.hitBarrelId) { triggeredBarrel = r.hitBarrelId; handleWorldPropShot(r); }
      else if (typeof r.hitMigIdx === 'number' || r.hitClayId) { handleWorldPropShot(r); }
      else if (r.hitTargetIdx !== null && !triggeredTarget) { triggeredTarget = true; handleWorldPropShot(r); }
      else if (r.hitPlayerId) { hitPlayerId = r.hitPlayerId; pvpHead = pvpHead || r.isHeadshot; spawnBloodSpray(r.endPoint, 16, 7.2, r.dir); }
      else if (r.hitOutlawId) { hitOutlawId = r.hitOutlawId; pvpHead = pvpHead || r.isHeadshot; spawnBloodSpray(r.endPoint, 16, 7.2, r.dir); }
      else if (r.hitAnimalId) { hits.push({ animalId: r.hitAnimalId, isHeadshot: r.isHeadshot, point: { x: r.endPoint.x, y: r.endPoint.y, z: r.endPoint.z } }); spawnBloodSpray(r.endPoint, 14, 7.2, r.dir); }
      else if (r.hitTerrain) { anyTerrain = true; if (i % 2 === 0) spawnImpactBurst(r.endPoint, 0xd6c7a1); }
    }
    socket.emit('playerShoot', { weapon: 'shotgun', origin: { x: muzzleOrigin.x, y: muzzleOrigin.y, z: muzzleOrigin.z }, endPoint: { x: firstEnd.x, y: firstEnd.y, z: firstEnd.z }, pellets, hits, hitPlayerId, hitOutlawId, isHeadshot: pvpHead, hitTerrain: anyTerrain });
  } else if (state.weapon === 'bolt200') {
    state.recoilPitch += 0.085; state.recoilZ = 0.21; state.muzzleFlashTimer = 0.36;
    state.bolt200Spin = 1.0;
    state.cameraShake = Math.max(state.cameraShake, 0.42);
    sound.playBolt200Volley(0);
    spawnGunSmoke(muzzleOrigin);
    setTimeout(() => spawnGunSmoke(getMuzzleWorldPos()), 120);
    setTimeout(() => spawnGunSmoke(getMuzzleWorldPos()), 240);
    const centerRay = castRayForShot(0, 0, 240);
    const spreadRad = state.aiming ? 0.055 : 0.095;
    spawnBolt200Volley(muzzleOrigin, centerRay.dir, spreadRad, true);
    const hits = [];
    const hitAnimalSet = new Set();
    let anyTerrain = false, hitPlayerId = null, hitOutlawId = null, pvpHead = false;
    let triggeredBarrel = null, triggeredTarget = false;
    // 12 fast spread hit-rays across the 200-bolt cone (zero lag, hits multiple targets!)
    const offsets = [
      [0, 0], [0.025, 0], [-0.025, 0], [0, 0.025], [0, -0.025],
      [0.045, 0.032], [-0.045, 0.032], [0.045, -0.032], [-0.045, -0.032],
      [0.068, 0], [-0.068, 0], [0, 0.055]
    ];
    for (let i = 0; i < offsets.length; i++) {
      const r = i === 0 ? centerRay : castRayForShot(offsets[i][0] * (state.aiming ? 0.65 : 1), offsets[i][1] * (state.aiming ? 0.65 : 1), 210);
      if (r.hitBarrelId && triggeredBarrel !== r.hitBarrelId) { triggeredBarrel = r.hitBarrelId; handleWorldPropShot(r); }
      else if (typeof r.hitMigIdx === 'number' || r.hitClayId) { handleWorldPropShot(r); }
      else if (r.hitTargetIdx !== null && !triggeredTarget) { triggeredTarget = true; handleWorldPropShot(r); }
      else if (r.hitPlayerId) { hitPlayerId = r.hitPlayerId; pvpHead = pvpHead || r.isHeadshot; spawnBloodSpray(r.endPoint, 20, 8.0, r.dir); }
      else if (r.hitOutlawId) { hitOutlawId = r.hitOutlawId; pvpHead = pvpHead || r.isHeadshot; spawnBloodSpray(r.endPoint, 20, 8.0, r.dir); }
      else if (r.hitAnimalId && !hitAnimalSet.has(r.hitAnimalId)) {
        hitAnimalSet.add(r.hitAnimalId);
        hits.push({ animalId: r.hitAnimalId, isHeadshot: r.isHeadshot, point: { x: r.endPoint.x, y: r.endPoint.y, z: r.endPoint.z } });
        spawnBloodSpray(r.endPoint, 20, 8.2, r.dir);
      } else if (r.hitTerrain) {
        anyTerrain = true;
        if (i % 3 === 0) spawnImpactBurst(r.endPoint, 0xfde047);
      }
    }
    socket.emit('playerShoot', {
      weapon: 'bolt200',
      origin: { x: muzzleOrigin.x, y: muzzleOrigin.y, z: muzzleOrigin.z },
      dir: { x: centerRay.dir.x, y: centerRay.dir.y, z: centerRay.dir.z },
      endPoint: { x: centerRay.endPoint.x, y: centerRay.endPoint.y, z: centerRay.endPoint.z },
      hits, hitPlayerId, hitOutlawId, isHeadshot: pvpHead, hitTerrain: anyTerrain
    });
  } else if (state.weapon === 'bow') {
    state.recoilPitch += 0.015; state.recoilZ = 0.05;
    sound.playGunshot(0, 'bow');
    const r = castRayForShot(0, 0, 42 + drawPower * 125);
    spawnFlyingArrow(muzzleOrigin, r.endPoint);
    if (r.hitBarrelId || r.hitClayId || typeof r.hitMigIdx === 'number' || r.hitTargetIdx !== null) handleWorldPropShot(r);
    else if (r.hitAnimalId || r.hitPlayerId || r.hitOutlawId) spawnBloodSpray(r.endPoint, 16, 6.0, r.dir);
    else if (r.hitTerrain) spawnImpactBurst(r.endPoint, 0xd6c7a1);
    socket.emit('playerShoot', { weapon: 'bow', drawPower, origin: { x: muzzleOrigin.x, y: muzzleOrigin.y, z: muzzleOrigin.z }, dir: { x: r.dir.x, y: r.dir.y, z: r.dir.z }, endPoint: { x: r.endPoint.x, y: r.endPoint.y, z: r.endPoint.z }, hitAnimalId: r.hitAnimalId, hitPlayerId: r.hitPlayerId, hitOutlawId: r.hitOutlawId, isHeadshot: r.isHeadshot, hitTerrain: r.hitTerrain });
  } else {
    const isSniper = state.weapon === 'sniper';
    const isRepeater = state.weapon === 'repeater';
    state.recoilPitch += isSniper ? 0.095 : (isRepeater ? 0.028 : (state.aiming ? 0.032 : 0.048));
    state.recoilZ = isSniper ? 0.22 : (isRepeater ? 0.09 : 0.14);
    if (state.weapon === 'rifle') state.boltAnim = 1.0;
    state.muzzleFlashTimer = isSniper ? 0.09 : 0.065;
    sound.playGunshot(0, state.weapon);
    spawnGunSmoke(muzzleOrigin);
    setTimeout(() => spawnShellCasing(), isRepeater ? 90 : 260);
    if (!isRepeater) setTimeout(() => sound.playBoltCycle(), isSniper ? 380 : 240);

    const r = castRayForShot(0, 0, isSniper ? 340 : 250);
    spawnTracer(muzzleOrigin, r.endPoint, isSniper ? 0xfb923c : 0xffe58f);
    if (r.hitBarrelId || r.hitClayId || typeof r.hitMigIdx === 'number' || r.hitTargetIdx !== null) handleWorldPropShot(r);
    else if (r.hitAnimalId || r.hitPlayerId || r.hitOutlawId) spawnBloodSpray(r.endPoint, isSniper ? 28 : 18, isSniper ? 8.5 : 6.5, r.dir);
    else if (r.hitTerrain) spawnImpactBurst(r.endPoint, 0xd6c7a1);

    socket.emit('playerShoot', {
      weapon: state.weapon,
      origin: { x: muzzleOrigin.x, y: muzzleOrigin.y, z: muzzleOrigin.z },
      dir: { x: r.dir.x, y: r.dir.y, z: r.dir.z },
      endPoint: { x: r.endPoint.x, y: r.endPoint.y, z: r.endPoint.z },
      hitAnimalId: r.hitAnimalId, hitPlayerId: r.hitPlayerId, hitOutlawId: r.hitOutlawId, isHeadshot: r.isHeadshot, hitTerrain: r.hitTerrain
    });
  }

  if (state.weapon !== 'bow' && state.ammoByWeapon[state.weapon] === 0) {
    setTimeout(() => { if (state.ammoByWeapon[state.weapon] === 0 && !state.reloading) startReload(); }, 440);
  }
}

function fireMgTurretShot() {
  const t = state.inTurret;
  if (!t || !t.turret) return;
  state.mgCooldown = 0.066; // ~15 rounds/sec, 0ms reload time, infinite belt & unlimited range!
  state.mgFlashTimer = 0.055;
  state.recoilPitch += state.aiming ? 0.0018 : (Math.random() * 0.006 + 0.004);
  state.cameraShake = Math.max(state.cameraShake, state.aiming ? 0.04 : 0.11);
  sound.playMgShot(0);

  const muzzleWorld = new THREE.Vector3();
  const spread = state.aiming ? 0.0 : 0.014;
  const r = castRayForShot((Math.random() - 0.5) * spread * 2, (Math.random() - 0.5) * spread * 2, 1600);
  if (state.cameraMode === 'fp') {
    muzzleWorld.copy(camera.position).addScaledVector(r.dir, state.aiming ? 2.6 : 1.8).add(new THREE.Vector3(0, state.aiming ? -0.36 : -0.24, 0));
  } else {
    t.turret.flashMesh.getWorldPosition(muzzleWorld);
  }
  spawnMgTracerBullet(muzzleWorld, r.dir, !state.aiming);

  if (r.hitBarrelId || r.hitClayId || typeof r.hitMigIdx === 'number' || r.hitTargetIdx !== null) handleWorldPropShot(r);
  else if (r.hitAnimalId || r.hitPlayerId || r.hitOutlawId) spawnBloodSpray(r.endPoint, 14, 7.0, r.dir);
  else if (r.hitTerrain && Math.random() < 0.5) spawnImpactBurst(r.endPoint, 0xfde047);

  socket.emit('playerShoot', {
    weapon: 'mg_turret',
    origin: { x: muzzleWorld.x, y: muzzleWorld.y, z: muzzleWorld.z },
    dir: { x: r.dir.x, y: r.dir.y, z: r.dir.z },
    endPoint: { x: r.endPoint.x, y: r.endPoint.y, z: r.endPoint.z },
    hitAnimalId: r.hitAnimalId, hitPlayerId: r.hitPlayerId, hitOutlawId: r.hitOutlawId,
    isHeadshot: r.isHeadshot, hitTerrain: r.hitTerrain
  });
}

function blowDeerCall() {
  if (!state.joined || state.callCooldown > 0) return;
  state.callCooldown = 5.0;
  callSlotEl.classList.add('cooling');
  socket.emit('deerCall');
}

// ============================================================================
// Email Account Authentication + Safe Iframe Storage + Persistent Vault Backup
// ============================================================================
const _memStore = new Map();
function safeStorageGet(k) {
  try {
    const v = window.localStorage.getItem(k);
    if (v !== null && v !== undefined) return v;
  } catch (_) { /* third-party iframe storage blocked */ }
  return _memStore.has(k) ? _memStore.get(k) : '';
}
function safeStorageSet(k, v) {
  _memStore.set(k, String(v));
  try { window.localStorage.setItem(k, String(v)); } catch (_) { /* ignore iframe block */ }
}
function safeStorageRemove(k) {
  _memStore.delete(k);
  try { window.localStorage.removeItem(k); } catch (_) { /* ignore iframe block */ }
}

let authMode = 'signup'; // 'signup' | 'login'
let authToken = safeStorageGet('wildlands_token') || '';
let pendingGuestToken = '';
let authUser = null;

function saveAccountVault(vault, homeLand) {
  if (vault && vault.email) {
    const em = String(vault.email).trim().toLowerCase();
    safeStorageSet('wildlands_vault_' + em, JSON.stringify(vault));
    safeStorageSet('wildlands_last_email', em);
    if (homeLand) safeStorageSet('wildlands_home_' + em, JSON.stringify(homeLand));
  }
}

function saveHomeVault(email, homeLand) {
  if (!email || !homeLand) return;
  const em = String(email).trim().toLowerCase();
  safeStorageSet('wildlands_home_' + em, JSON.stringify(homeLand));
}

function loadAccountVault(email) {
  try {
    const em = String(email || safeStorageGet('wildlands_last_email') || '').trim().toLowerCase();
    if (!em) return { vault: null, homeLand: null };
    const rawV = safeStorageGet('wildlands_vault_' + em);
    const rawH = safeStorageGet('wildlands_home_' + em);
    return {
      vault: rawV ? JSON.parse(rawV) : null,
      homeLand: rawH ? JSON.parse(rawH) : null
    };
  } catch (_) {
    return { vault: null, homeLand: null };
  }
}

function clearSavedAuth() {
  if (authUser && authUser.isGuest && authToken) {
    pendingGuestToken = authToken;
  }
  authToken = '';
  authUser = null;
  safeStorageRemove('wildlands_token');
  signedInBar.classList.add('hidden');
  authSection.classList.remove('hidden');
  if (modeChooserEl) modeChooserEl.classList.add('hidden');
  playBtn.classList.add('hidden');
}

function showAuthError(msg) {
  if (!msg) { authErrorEl.classList.add('hidden'); authErrorEl.textContent = ''; return; }
  authErrorEl.textContent = msg;
  authErrorEl.classList.remove('hidden');
}

function setAuthMode(mode) {
  authMode = mode;
  tabSignup.classList.toggle('active', mode === 'signup');
  tabLogin.classList.toggle('active', mode === 'login');
  signupNameGroup.classList.toggle('hidden', mode !== 'signup');
  authSubmitBtn.textContent = mode === 'signup' ? 'Create Account & Enter Forest' : 'Sign In & Enter Forest';
  showAuthError('');
}

function applySignedInUI(user) {
  authUser = user;
  signedInNameEl.textContent = user.name;
  signedInEmailEl.textContent = user.isGuest ? 'Guest Mode • Sign Up to save progress' : user.email;
  if (signoutBtn) signoutBtn.textContent = user.isGuest ? 'Sign Up / Sign In' : 'Sign Out';
  const copySaveBtn = document.getElementById('copy-save-code-btn');
  if (copySaveBtn) copySaveBtn.classList.toggle('hidden', !!user.isGuest);
  signedInBar.classList.remove('hidden');
  authSection.classList.add('hidden');
  if (modeChooserEl) modeChooserEl.classList.remove('hidden');
  if (state.joined) {
    playBtn.classList.remove('hidden');
    playBtn.textContent = 'Resume Hunt';
  } else {
    playBtn.classList.add('hidden');
  }
}

tabSignup.addEventListener('click', () => setAuthMode('signup'));
tabLogin.addEventListener('click', () => setAuthMode('login'));

signoutBtn.addEventListener('click', () => {
  const wasGuest = !!(authUser && authUser.isGuest);
  clearSavedAuth();
  if (state.joined && !wasGuest) {
    window.location.reload();
  }
});

authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  showAuthError('');
  sound.init();
  const email = authEmailInput.value.trim();
  const password = authPassInput.value;
  const name = nameInput.value.trim();

  authSubmitBtn.disabled = true;
  try {
    const endpoint = authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
    const cached = authMode === 'login' ? loadAccountVault(email) : { vault: null, homeLand: null };
    const payload = authMode === 'signup'
      ? { email, password, name, guestToken: pendingGuestToken || '' }
      : { email, password, vault: cached.vault, homeLand: cached.homeLand };
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await resp.json();
    if (!resp.ok) {
      showAuthError(data.error || 'Authentication failed.');
      return;
    }
    pendingGuestToken = '';
    authToken = data.token;
    safeStorageSet('wildlands_token', authToken);
    if (data.vault) saveAccountVault(data.vault, data.homeLand || null);
    applySignedInUI(data.user);
    // Let the player choose between Public Hunting Day Competition and My Home Hunting Land!
  } catch (_) {
    showAuthError('Could not reach server. Please try again.');
  } finally {
    authSubmitBtn.disabled = false;
  }
});

const guestPlayBtn = document.getElementById('guest-play-btn');
if (guestPlayBtn) {
  guestPlayBtn.addEventListener('click', async () => {
    showAuthError('');
    sound.init();
    guestPlayBtn.disabled = true;
    try {
      const name = (nameInput && nameInput.value || '').trim();
      const resp = await fetch('/api/auth/guest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
      });
      const data = await resp.json();
      if (!resp.ok || !data.token) {
        showAuthError(data.error || 'Could not start Guest session.');
        return;
      }
      authToken = data.token;
      safeStorageSet('wildlands_token', authToken);
      applySignedInUI(data.user);
    } catch (_) {
      showAuthError('Could not reach server. Please try again.');
    } finally {
      guestPlayBtn.disabled = false;
    }
  });
}

// 1-Click Portable Save Code Export & Import (works across any device, browser, iframe, or Render redeploy!)
const copySaveCodeBtn = document.getElementById('copy-save-code-btn');
if (copySaveCodeBtn) {
  copySaveCodeBtn.addEventListener('click', async () => {
    if (!authUser || authUser.isGuest) return;
    const cached = loadAccountVault(authUser.email);
    if (!cached.vault) {
      showScorePopup('Play or sign in once first so your Save Code is ready!');
      return;
    }
    try {
      const rawJson = JSON.stringify({ vault: cached.vault, homeLand: cached.homeLand || null });
      const b64 = btoa(unescape(encodeURIComponent(rawJson))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const code = 'WL-SAVE-' + b64;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(code);
        copySaveCodeBtn.textContent = '✅ Copied!';
        setTimeout(() => { copySaveCodeBtn.textContent = '💾 Save Code'; }, 2400);
        showScorePopup('💾 Portable Save Code copied! Paste it on any device or browser to restore your account & Home Land.');
      } else {
        window.prompt('Copy your Portable Save Code:', code);
      }
    } catch (_) {
      showScorePopup('Could not copy Save Code.');
    }
  });
}

const importSaveCodeBtn = document.getElementById('import-save-code-btn');
if (importSaveCodeBtn) {
  importSaveCodeBtn.addEventListener('click', async () => {
    showAuthError('');
    const pasted = window.prompt('Paste your Wildlands Save Code (starts with WL-SAVE-):');
    if (!pasted || !pasted.trim()) return;
    importSaveCodeBtn.disabled = true;
    try {
      const resp = await fetch('/api/auth/import-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: pasted.trim() })
      });
      const data = await resp.json();
      if (!resp.ok || !data.token) {
        showAuthError(data.error || 'Could not restore Save Code.');
        return;
      }
      authToken = data.token;
      safeStorageSet('wildlands_token', authToken);
      if (data.vault) saveAccountVault(data.vault, data.homeLand || null);
      applySignedInUI(data.user);
      showScorePopup(`✅ Account "${data.user.name}" & Home Land restored!`);
    } catch (_) {
      showAuthError('Could not reach server to restore Save Code.');
    } finally {
      importSaveCodeBtn.disabled = false;
    }
  });
}

function buildJoinPayload(mode, serverId) {
  const isGuest = !!(authUser && authUser.isGuest);
  const cached = !isGuest ? loadAccountVault(authUser && authUser.email) : { vault: null, homeLand: null };
  return {
    token: authToken,
    mode,
    serverId: serverId || '',
    vault: cached.vault,
    homeLand: cached.homeLand
  };
}

if (enterPublicBtn) {
  enterPublicBtn.addEventListener('click', () => {
    sound.init();
    if (!authToken) { clearSavedAuth(); return; }
    if (!state.joined) {
      socket.emit('join', buildJoinPayload('public', state.selectedServerId || ''));
    } else if (state.currentServer && state.currentServer.mode === 'home') {
      menuOverlay.classList.add('hidden');
      socket.emit('switchServer', { mode: 'public', serverId: state.selectedServerId || '' });
    } else {
      menuOverlay.classList.add('hidden');
      tryLockPointer();
    }
  });
}

if (enterHomeBtn) {
  enterHomeBtn.addEventListener('click', () => {
    sound.init();
    if (!authToken) { clearSavedAuth(); return; }
    if (!state.joined) {
      socket.emit('join', buildJoinPayload('home', ''));
    } else if (!state.currentServer || state.currentServer.mode !== 'home') {
      menuOverlay.classList.add('hidden');
      socket.emit('switchServer', { mode: 'home' });
    } else {
      menuOverlay.classList.add('hidden');
      tryLockPointer();
    }
  });
}

// Auto-restore saved email session on load (and seamlessly recover from browser vault if server restarted!)
(async function restoreSavedSession() {
  const lastEmail = safeStorageGet('wildlands_last_email') || '';
  if (lastEmail && authEmailInput && !authEmailInput.value) {
    authEmailInput.value = lastEmail;
    setAuthMode('login');
  }
  if (!authToken) return;
  try {
    const r = await fetch('/api/auth/me', { headers: { Authorization: `Bearer ${authToken}` } });
    if (r.ok) {
      const data = await r.json();
      if (data && data.user) {
        if (data.vault) saveAccountVault(data.vault, data.homeLand || null);
        applySignedInUI(data.user);
        return;
      }
    }
    // Server disk was reset (e.g. cloud redeploy) — restore automatically from verified browser vault!
    const cached = loadAccountVault(lastEmail);
    if (cached.vault && !authToken.startsWith('guest_')) {
      const rr = await fetch('/api/auth/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: authToken, vault: cached.vault, homeLand: cached.homeLand })
      });
      if (rr.ok) {
        const rdata = await rr.json();
        if (rdata && rdata.token && rdata.user) {
          authToken = rdata.token;
          safeStorageSet('wildlands_token', authToken);
          if (rdata.vault) saveAccountVault(rdata.vault, rdata.homeLand || cached.homeLand || null);
          applySignedInUI(rdata.user);
          return;
        }
      }
    }
    clearSavedAuth();
  } catch (_) {
    clearSavedAuth();
  }
})();

playBtn.addEventListener('click', () => {
  sound.init();
  if (!authToken) { clearSavedAuth(); return; }
  if (!state.joined) socket.emit('join', buildJoinPayload('public', state.selectedServerId || ''));
  else { menuOverlay.classList.add('hidden'); tryLockPointer(); }
});
camFpBtn.addEventListener('click', () => setCameraMode('fp'));
camTpBtn.addEventListener('click', () => setCameraMode('tp'));
sensSlider.addEventListener('input', () => { state.sensitivity = parseFloat(sensSlider.value); sensVal.textContent = `${state.sensitivity.toFixed(1)}x`; });
chatToggleBtn.addEventListener('click', () => toggleChatPanel());
pvpZonePillEl.addEventListener('click', () => { if (state.joined) socket.emit('toggleSafeMode'); });
const mapSwitchPillEl = document.getElementById('map-switch-pill');
if (mapSwitchPillEl) mapSwitchPillEl.addEventListener('click', () => { if (state.joined) socket.emit('switchMap', {}); });

chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const txt = chatInput.value.trim();
  if (txt && state.joined) socket.emit('chatMessage', { text: txt });
  chatInput.value = '';
  closeChatInput(true);
});

function openChatInput() {
  state.isTypingChat = true; state.aiming = false; state.rmbAiming = false; state.bowDrawing = false;
  Object.keys(keys).forEach(k => (keys[k] = false));
  toggleChatPanel(true);
  if (document.pointerLockElement) document.exitPointerLock();
  setTimeout(() => chatInput.focus(), 10);
}

function closeChatInput(reLock) {
  state.isTypingChat = false; chatInput.blur();
  if (reLock && state.joined && menuOverlay.classList.contains('hidden')) tryLockPointer();
}

chatInput.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') { e.preventDefault(); closeChatInput(true); }
});

document.addEventListener('pointerlockchange', () => {
  state.pointerLocked = document.pointerLockElement === renderer.domElement;
  if (state.pointerLocked) { state.embedFallback = false; menuOverlay.classList.add('hidden'); }
  else {
    state.aiming = false; state.bowDrawing = false; state.lmbHeld = false;
    Object.keys(keys).forEach(k => (keys[k] = false));
    if (state.joined && !state.isTypingChat && !state.shopOpen && !state.serverModalOpen && !state.socialOpen && !state.embedFallback) menuOverlay.classList.remove('hidden');
  }
});
document.addEventListener('pointerlockerror', () => { state.embedFallback = true; embedHintEl.classList.remove('hidden'); });

renderer.domElement.addEventListener('click', () => {
  if (state.joined && !state.pointerLocked && !state.embedFallback && !state.shopOpen && !state.serverModalOpen && !state.socialOpen) {
    if (state.isTypingChat) closeChatInput(false);
    sound.init(); tryLockPointer();
  }
});

window.addEventListener('contextmenu', (e) => { if (state.joined) e.preventDefault(); });

window.addEventListener('mousemove', (e) => {
  if (!state.joined || state.isTypingChat) return;
  if (state.pointerLocked) {
    const isScoped = state.aiming && ((state.inTurret && state.aimFactor > 0.5) || (state.cameraMode === 'fp' && (state.weapon === 'rifle' || state.weapon === 'sniper')));
    const zoomScale = isScoped ? (state.inTurret ? 0.16 : (state.weapon === 'sniper' ? 0.18 : 0.34)) : (state.aiming ? 0.65 : 1.0);
    const sens = 0.0021 * state.sensitivity * zoomScale;
    state.yaw -= e.movementX * sens;
    state.pitch = Math.max(-1.42, Math.min(1.42, state.pitch - e.movementY * sens));
    state.swayX = THREE.MathUtils.clamp(state.swayX - e.movementX * 0.0005, -0.04, 0.04);
    state.swayY = THREE.MathUtils.clamp(state.swayY + e.movementY * 0.0005, -0.03, 0.03);
  } else if (state.embedFallback && state.draggingLook) {
    const dx = e.clientX - state.lastDragX, dy = e.clientY - state.lastDragY;
    state.lastDragX = e.clientX; state.lastDragY = e.clientY;
    state.yaw -= dx * 0.004 * state.sensitivity;
    state.pitch = Math.max(-1.42, Math.min(1.42, state.pitch - dy * 0.004 * state.sensitivity));
  }
});

window.addEventListener('mousedown', (e) => {
  if (!state.joined || state.isTypingChat || !menuOverlay.classList.contains('hidden')) return;
  if (!state.pointerLocked && !state.embedFallback) return;
  if (state.embedFallback && !state.pointerLocked) {
    if (e.target !== renderer.domElement) return;
    if (e.button === 0) { state.draggingLook = true; state.lastDragX = e.clientX; state.lastDragY = e.clientY; }
  }
  if (e.button === 0) {
    state.lmbHeld = true;
    if (state.inTurret) {
      if (state.mgCooldown <= 0) fireMgTurretShot();
    } else if (state.weapon === 'bow') {
      if (state.shotCooldown <= 0) { state.bowDrawing = true; state.bowCharge = 0.15; bowChargeWrap.classList.remove('hidden'); }
    } else if (state.pointerLocked) {
      fireWeapon(1.0);
    }
  } else if (e.button === 2) {
    if (state.inTurret) { state.rmbAiming = true; state.aiming = true; }
    else if (state.weapon === 'fishing_rod') cancelFishing();
    else if (state.weapon === 'hammer') tryDemolishBuilding();
    else { state.rmbAiming = true; state.aiming = true; }
  }
});

window.addEventListener('mouseup', (e) => {
  if (e.button === 0) {
    state.lmbHeld = false;
    if (state.embedFallback && state.draggingLook) {
      state.draggingLook = false;
      if (state.weapon !== 'bow' && Math.hypot(e.clientX - state.lastDragX, e.clientY - state.lastDragY) < 4) fireWeapon(1.0);
    }
    if (state.bowDrawing) {
      const pwr = state.bowCharge; state.bowDrawing = false; state.bowCharge = 0; bowChargeWrap.classList.add('hidden');
      fireWeapon(pwr);
    }
  } else if (e.button === 2) { state.rmbAiming = false; state.aiming = !!keys['ShiftLeft']; }
});

window.addEventListener('wheel', (e) => {
  if (!state.joined || !state.pointerLocked || state.isTypingChat) return;
  if (state.weapon === 'hammer') {
    cycleBuildPiece(e.deltaY > 0 ? 1 : -1);
    return;
  }
  const order = (state.vipBolt200 || (state.score || 0) >= 5000)
    ? ['rifle', 'shotgun', 'bow', 'sniper', 'repeater', 'fishing_rod', 'hammer', 'camera', 'bolt200']
    : ['rifle', 'shotgun', 'bow', 'sniper', 'repeater', 'fishing_rod', 'hammer', 'camera'];
  const next = (order.indexOf(state.weapon) + (e.deltaY > 0 ? 1 : -1) + order.length) % order.length;
  switchWeapon(order[next]);
});

window.addEventListener('keydown', (e) => {
  if (!state.joined || state.isTypingChat) return;
  if (e.code === 'KeyO' || (e.key === 'Escape' && state.shopOpen)) {
    e.preventDefault();
    toggleShopModal(!state.shopOpen);
    return;
  }
  if (e.code === 'KeyL' || (e.key === 'Escape' && state.serverModalOpen)) {
    e.preventDefault();
    toggleServerModal(!state.serverModalOpen);
    return;
  }
  if (e.code === 'KeyF' || (e.key === 'Escape' && state.socialOpen)) {
    e.preventDefault();
    toggleSocialModal(!state.socialOpen);
    return;
  }
  if (state.shopOpen || state.serverModalOpen || state.socialOpen) return;
  if (e.key === 'Enter') { e.preventDefault(); openChatInput(); return; }
  if (e.code === 'KeyT' && document.activeElement !== chatInput) { e.preventDefault(); toggleChatPanel(); return; }
  if (!state.pointerLocked && !state.embedFallback) return;

  keys[e.code] = true;
  if (e.code === 'Digit1') switchWeapon('rifle');
  else if (e.code === 'Digit2') switchWeapon('shotgun');
  else if (e.code === 'Digit3') switchWeapon('bow');
  else if (e.code === 'Digit4') switchWeapon('sniper');
  else if (e.code === 'Digit5') switchWeapon('repeater');
  else if (e.code === 'Digit6') switchWeapon('fishing_rod');
  else if (e.code === 'Digit7') switchWeapon('hammer');
  else if (e.code === 'Digit8') switchWeapon('camera');
  else if (e.code === 'Digit9') switchWeapon('bolt200');
  else if (e.code === 'KeyB') switchWeapon(state.weapon === 'hammer' ? (state.lastCombatWeapon || 'rifle') : 'hammer');
  else if (e.code === 'KeyE') tryChopTree();
  else if (e.code === 'KeyM') socket.emit('switchMap', {});
  else if (e.code === 'KeyN') {
    setThermalMode(!state.thermal);
    showScorePopup(state.thermal ? '◉ THERMAL NIGHT-VISION ON (Animals & Players Highlighted!)' : '◉ Thermal Night-Vision OFF');
  }
  else if (e.code === 'KeyK') tryFireGrapple();
  else if (e.code === 'KeyY') {
    const cf = worldObjects.campfire;
    const nearFire = Math.hypot(state.pos.x - cf.x, state.pos.z - cf.z) <= 10 || Math.hypot(state.pos.x - cabinInfo.x, state.pos.z - cabinInfo.z) <= 8;
    socket.emit('playerEmote', { kind: nearFire ? 'guitar' : 'guitar' });
  }
  else if (e.code === 'KeyP') socket.emit('toggleSafeMode');
  else if (e.code === 'KeyJ') socket.emit('launchFirework', { x: state.pos.x, y: state.pos.y + 1.8, z: state.pos.z });
  else if (e.code === 'KeyU') {
    huntingDog.active = !huntingDog.active;
    huntingDog.mesh.visible = huntingDog.active;
    sound.playDogWhistle();
    if (huntingDog.active) {
      huntingDog.pos.set(state.pos.x - Math.sin(state.yaw) * 2.5, state.pos.y, state.pos.z - Math.cos(state.yaw) * 2.5);
      huntingDog.mesh.position.copy(huntingDog.pos);
      setTimeout(() => sound.playDogBark(), 260);
      showScorePopup('🐕 BUDDY THE HUNTING DOG JOINED YOU! (Sniffs out Chests & Trophy Game)');
    } else {
      showScorePopup('🐕 Sent Buddy back to Hunter\'s Camp (Press U to call anytime)');
    }
  }
  else if (e.code === 'KeyH') socket.emit('useMedkit');
  else if (e.code === 'KeyZ' && state.weapon === 'hammer') cycleBuildPiece(-1);
  else if (e.code === 'KeyX' && state.weapon === 'hammer') cycleBuildPiece(1);
  else if (e.code === 'KeyG') {
    if (state.weapon === 'hammer') { state.buildSnap = !state.buildSnap; renderBuildBar(); }
    else tryPlaceTrap();
  }
  else if (e.code === 'KeyQ') blowDeerCall();
  else if (e.code === 'KeyF' && state.embedFallback) fireWeapon(1.0);
  else if (e.code === 'KeyV') setCameraMode(state.cameraMode === 'fp' ? 'tp' : 'fp');
  else if (e.code === 'KeyR') {
    if (state.inRaft) {
      resetWhitewaterRaftToPutIn(true);
    } else if (state.weapon === 'hammer') {
      state.buildRotY = (state.buildRotY + (state.buildSnap ? Math.PI / 2 : Math.PI / 4)) % (Math.PI * 2);
    } else {
      startReload();
    }
  }
  else if (e.code === 'KeyC') state.crouching = !state.crouching;
  else if (e.code === 'ShiftLeft' && state.weapon !== 'fishing_rod' && state.weapon !== 'hammer') state.aiming = true;
  else if (e.code === 'Space') {
    if (state.inRaft) {
      if (whitewaterRaft.boostCooldown <= 0) {
        whitewaterRaft.boostCooldown = 1.5;
        const fx = -Math.sin(whitewaterRaft.yaw), fz = -Math.cos(whitewaterRaft.yaw);
        whitewaterRaft.vx += fx * 9.0;
        whitewaterRaft.vz += fz * 9.0;
        sound.playRapidSplash(0.85);
        spawnWaterRipple(whitewaterRaft.x, whitewaterRaft.z, 0xf0fdff);
      }
    } else if (state.inBalloon) {
      sound.playBurnerRoar();
    } else if (state.ridingHorseIdx >= 0) {
      const h = wildHorses[state.ridingHorseIdx];
      if (h && h.y <= T.getHeight(h.x, h.z) + 0.25) {
        h.velY = 9.8;
        sound.playHorseWhinny();
      }
    } else if (state.gliding) {
      state.gliding = false;
      sound.updateZiplineSound(false, 0);
    } else if (state.onGround && !state.drivingAtvId && !state.inBoat && !state.inRaft && !state.zipline) {
      state.vel.y = 8.4; state.onGround = false; state.crouching = false;
    } else if (!state.onGround && !state.drivingAtvId && !state.inBoat && !state.inRaft && !state.zipline) {
      const gH = getWalkableSurfaceHeight(state.pos.x, state.pos.z, state.pos.y);
      if (state.pos.y > gH + 1.8) {
        state.gliding = true;
        state.aiming = false;
        sound.playGliderDeploy();
        showScorePopup('🪂 HANG GLIDER DEPLOYED! Steer with Mouse • [Space] to Fold');
      }
    }
  }
});
window.addEventListener('keyup', (e) => {
  keys[e.code] = false;
  if (e.code === 'ShiftLeft') state.aiming = !!state.rmbAiming;
});
window.addEventListener('resize', () => { camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix(); renderer.setSize(window.innerWidth, window.innerHeight); });

// ============================================================================
// Physics, Walkable Cabin + Treehouses + Hunting Towers + Dock + Collisions
// ============================================================================
function worldToLocalXZ(wx, wz, cx, cz, rotY) {
  const dx = wx - cx, dz = wz - cz;
  const c = Math.cos(rotY || 0), s = Math.sin(rotY || 0);
  return { lx: dx * c - dz * s, lz: dx * s + dz * c };
}
function localToWorldXZ(lx, lz, cx, cz, rotY) {
  const c = Math.cos(rotY || 0), s = Math.sin(rotY || 0);
  return { x: cx + lx * c + lz * s, z: cz - lx * s + lz * c };
}

function sampleHuntingTowerWalkH(x, z, currentY, baseX, baseY, baseZ, rotY, deckH) {
  const { lx, lz } = worldToLocalXZ(x, z, baseX, baseZ, rotY);
  let h = -Infinity;
  const deckY = baseY + deckH + 0.14;
  if (Math.abs(lx) <= 2.38 && Math.abs(lz) <= 2.38 && currentY >= deckY - 1.35) {
    h = Math.max(h, deckY);
  }
  if (lx >= 2.05 && lx <= 9.8 && Math.abs(lz) <= 1.25) {
    const t = THREE.MathUtils.clamp((9.6 - lx) / 7.4, 0, 1);
    const rampY = baseY - 0.6 + t * (deckH + 0.74);
    if (currentY >= rampY - 1.35) h = Math.max(h, rampY);
  }
  return h;
}

function sampleTreehouseWalkH(x, z, currentY, baseX, baseY, baseZ, rotY, deckH) {
  const { lx, lz } = worldToLocalXZ(x, z, baseX, baseZ, rotY);
  let h = -Infinity;
  const deckY = baseY + deckH + 0.15;
  if (Math.hypot(lx, lz) <= 3.85 && currentY >= deckY - 1.35) {
    h = Math.max(h, deckY);
  }
  if (lx >= 3.15 && lx <= 11.55 && Math.abs(lz) <= 1.25) {
    const t = THREE.MathUtils.clamp((11.35 - lx) / 8.0, 0, 1);
    const rampY = baseY - 0.6 + t * (deckH + 0.75);
    if (currentY >= rampY - 1.35) h = Math.max(h, rampY);
  }
  return h;
}

function getWalkableSurfaceHeight(x, z, currentY) {
  let highest = T.getHeight(x, z);

  // 1. All 5 World Hunting Towers (Decks & Walkable Ramps)
  for (let i = 0; i < huntingTowersList.length; i++) {
    const tw = huntingTowersList[i];
    const th = sampleHuntingTowerWalkH(x, z, currentY, tw.x, tw.y, tw.z, tw.rotY || 0, tw.deckH || TOWER_DECK_H);
    if (th > highest) highest = th;
  }
  // 1B. Permanent Camp Heavy Machine-Gun Fort Tower
  if (landmarkMgTower) {
    const mgh = sampleHuntingTowerWalkH(x, z, currentY, landmarkMgTower.x, landmarkMgTower.y, landmarkMgTower.z, landmarkMgTower.rotY, landmarkMgTower.deckH);
    if (mgh > highest) highest = mgh;
  }

  // 2. All 4 World Canopy Treehouses (Octagonal Decks & Walkable Ramps)
  for (let i = 0; i < treehousesList.length; i++) {
    const th = treehousesList[i];
    const thH = sampleTreehouseWalkH(x, z, currentY, th.x, th.y, th.z, th.rotY || 0, th.deckH || 5.0);
    if (thH > highest) highest = thH;
  }

  // 3. Walk-In Timber Creek Log Cabin (Interior Floor, Covered Porch & Front Step)
  const cabLocal = worldToLocalXZ(x, z, cabinInfo.x, cabinInfo.z, cabinInfo.rotY ?? 0.55);
  if (Math.abs(cabLocal.lx) <= 4.1 && cabLocal.lz >= -3.15 && cabLocal.lz <= 5.55) {
    const floorY = cabinInfo.y + 0.34;
    if (currentY >= floorY - 1.4) highest = Math.max(highest, floorY);
  } else if (Math.abs(cabLocal.lx) <= 1.8 && cabLocal.lz > 5.55 && cabLocal.lz <= 6.5) {
    const stepY = cabinInfo.y + THREE.MathUtils.clamp((6.45 - cabLocal.lz) / 0.9, 0, 1) * 0.34;
    if (currentY >= stepY - 1.2) highest = Math.max(highest, stepY);
  }

  // 4. Emerald Pond Wooden Fishing Dock
  const dockLocal = worldToLocalXZ(x, z, dockInfo.x, dockInfo.z, dockInfo.angle);
  if (Math.abs(dockLocal.lx) <= 1.75 && dockLocal.lz >= -1.6 && dockLocal.lz <= 11.2) {
    highest = Math.max(highest, dockInfo.y + 0.14);
  }

  // 5. Eagle Peak Wooden Platform
  if (Math.abs(x - peakInfo.x) <= 3.2 && Math.abs(z - peakInfo.z) <= 3.2) {
    highest = Math.max(highest, peakInfo.y + 0.46);
  }

  // 5B. Timber ATV Stunt Jump Ramps (local +Z low -> local -Z high takeoff lip!)
  for (let i = 0; i < STUNT_RAMPS.length; i++) {
    const rm = STUNT_RAMPS[i];
    const { lx, lz } = worldToLocalXZ(x, z, rm.x, rm.z, rm.rotY);
    if (Math.abs(lx) <= rm.width * 0.52 && Math.abs(lz) <= rm.len * 0.52) {
      const t = THREE.MathUtils.clamp((rm.len * 0.5 - lz) / rm.len, 0, 1);
      const rY = rm.y - 0.3 + t * (rm.height + 0.42);
      if (currentY >= rY - 1.4) highest = Math.max(highest, rY);
    }
  }

  // 6. Player-Built Walkable Floors, Stairs, Cabins, Lodges, Treehouses & Hunting Towers!
  for (const { data: b } of buildingsMap.values()) {
    const rot = b.rotY || 0;
    if (b.type === 'treehouse') {
      const thH = sampleTreehouseWalkH(x, z, currentY, b.x, b.y, b.z, rot, 4.8);
      if (thH > highest) highest = thH;
      continue;
    }
    if (b.type === 'hunting_tower' || b.type === 'mg_tower') {
      const twH = sampleHuntingTowerWalkH(x, z, currentY, b.x, b.y, b.z, rot, 5.1);
      if (twH > highest) highest = twH;
      continue;
    }

    const { lx: lxB, lz: lzB } = worldToLocalXZ(x, z, b.x, b.z, rot);
    if (b.type === 'floor' && Math.abs(lxB) <= 2.1 && Math.abs(lzB) <= 2.1) {
      const topY = b.y + 0.28;
      if (currentY >= topY - 1.2) highest = Math.max(highest, topY);
    } else if (b.type === 'stairs' && Math.abs(lxB) <= 2.0 && Math.abs(lzB) <= 2.1) {
      const t = THREE.MathUtils.clamp((2.0 - lzB) / 4.0, 0, 1);
      const stairY = b.y + t * 3.2;
      if (currentY >= stairY - 1.3) highest = Math.max(highest, stairY);
    } else if (b.type === 'cabin_hut' && Math.abs(lxB) <= 2.85 && lzB >= -2.75 && lzB <= 3.45) {
      const topY = b.y + 0.34;
      if (currentY >= topY - 1.4) highest = Math.max(highest, topY);
    } else if (b.type === 'hunting_lodge' && Math.abs(lxB) <= 4.45 && lzB >= -3.65 && lzB <= 5.05) {
      const topY = b.y + 0.38;
      if (currentY >= topY - 1.4) highest = Math.max(highest, topY);
    }
  }

  return highest;
}

function resolveWorldCollisions(pos) {
  const playerR = 0.55;
  const r = Math.hypot(pos.x, pos.z);
  if (r > T.PLAYABLE_RADIUS - 2) { const s = (T.PLAYABLE_RADIUS - 2) / r; pos.x *= s; pos.z *= s; }

  // Allow walking onto Fishing Dock above water; otherwise block deep water!
  const dockLocal = worldToLocalXZ(pos.x, pos.z, dockInfo.x, dockInfo.z, dockInfo.angle);
  const onDock = Math.abs(dockLocal.lx) <= 1.8 && dockLocal.lz >= -1.7 && dockLocal.lz <= 11.3;
  if (!onDock && T.getHeight(pos.x, pos.z) < T.WATER_LEVEL - 0.85) {
    const dx = pos.x - T.POND_CENTER.x, dz = pos.z - T.POND_CENTER.z;
    const len = Math.hypot(dx, dz) || 1;
    pos.x += (dx / len) * 0.28; pos.z += (dz / len) * 0.28;
  }

  for (let i = 0; i < worldObjects.trees.length; i++) {
    const tr = worldObjects.trees[i];
    const dx = pos.x - tr.x, dz = pos.z - tr.z, minD = tr.radius + playerR, d2 = dx * dx + dz * dz;
    if (d2 < minD * minD && d2 > 0.0001) { const d = Math.sqrt(d2); pos.x = tr.x + (dx / d) * minD; pos.z = tr.z + (dz / d) * minD; }
  }
  for (let i = 0; i < worldObjects.rocks.length; i++) {
    const rk = worldObjects.rocks[i];
    if (rk.scale < 1.05) continue;
    const dx = pos.x - rk.x, dz = pos.z - rk.z, minD = rk.radius * 0.72 + playerR, d2 = dx * dx + dz * dz;
    if (d2 < minD * minD && d2 > 0.0001) { const d = Math.sqrt(d2); pos.x = rk.x + (dx / d) * minD; pos.z = rk.z + (dz / d) * minD; }
  }

  // Treehouses giant redwood central trunks (so players walk cleanly around them on ground & up on deck!)
  for (let i = 0; i < treehousesList.length; i++) {
    const th = treehousesList[i];
    const trunkR = pos.y > th.y + (th.deckH || 5.0) - 0.5 ? 1.02 : 1.32;
    const dx = pos.x - th.x, dz = pos.z - th.z, minD = trunkR + playerR, d2 = dx * dx + dz * dz;
    if (d2 < minD * minD && d2 > 0.0001) { const d = Math.sqrt(d2); pos.x = th.x + (dx / d) * minD; pos.z = th.z + (dz / d) * minD; }
  }

  // Walk-In Timber Creek Log Cabin oriented wall collisions (leaves wide front doorway open!)
  if (pos.y < cabinInfo.y + 3.7 && pos.y + 1.8 > cabinInfo.y) {
    const rotC = cabinInfo.rotY ?? 0.55;
    let { lx, lz } = worldToLocalXZ(pos.x, pos.z, cabinInfo.x, cabinInfo.z, rotC);
    let pushedC = false;
    const pushCab = (cx, cz, hx, hz) => {
      const px = lx - cx, pz = lz - cz;
      const ox = hx + playerR - Math.abs(px);
      const oz = hz + playerR - Math.abs(pz);
      if (ox > 0 && oz > 0) {
        if (ox < oz) lx += px >= 0 ? ox : -ox;
        else lz += pz >= 0 ? oz : -oz;
        pushedC = true;
      }
    };
    pushCab(0, -3.0, 4.0, 0.24);        // back log wall
    pushCab(-3.8, 0, 0.24, 3.1);        // left log wall
    pushCab(3.8, 0, 0.24, 3.1);         // right log wall
    pushCab(-2.55, 3.0, 1.25, 0.24);    // front-left wall (leaves center X in [-1.3, +1.3] wide open!)
    pushCab(2.55, 3.0, 1.25, 0.24);     // front-right wall
    pushCab(0, -2.55, 1.0, 0.45);       // stone fireplace hearth
    pushCab(-2.1, 0.15, 0.85, 0.5);     // interior rustic table
    pushCab(2.65, -1.45, 0.65, 1.1);    // interior hunter's bunk
    if (pushedC) {
      const wPos = localToWorldXZ(lx, lz, cabinInfo.x, cabinInfo.z, rotC);
      pos.x = wPos.x; pos.z = wPos.z;
    }
  }

  // Player-built wall & treehouse trunk collisions (with open doorways on cabins, lodges & door_walls!)
  for (const { data: b } of buildingsMap.values()) {
    if (b.type === 'treehouse') {
      const trunkR = pos.y > b.y + 4.3 ? 1.02 : 1.32;
      const dx = pos.x - b.x, dz = pos.z - b.z, minD = trunkR + playerR, d2 = dx * dx + dz * dz;
      if (d2 < minD * minD && d2 > 0.0001) { const d = Math.sqrt(d2); pos.x = b.x + (dx / d) * minD; pos.z = b.z + (dz / d) * minD; }
      continue;
    }
    if (pos.y > b.y + 3.4 || pos.y + 1.8 < b.y) continue;
    const rot = b.rotY || 0;
    let { lx, lz } = worldToLocalXZ(pos.x, pos.z, b.x, b.z, rot);
    let pushed = false;

    const pushBox = (cx, cz, hx, hz) => {
      const px = lx - cx, pz = lz - cz;
      const ox = hx + playerR - Math.abs(px);
      const oz = hz + playerR - Math.abs(pz);
      if (ox > 0 && oz > 0) {
        if (ox < oz) lx += px >= 0 ? ox : -ox;
        else lz += pz >= 0 ? oz : -oz;
        pushed = true;
      }
    };

    if (b.type === 'wall' || b.type === 'window_wall') {
      pushBox(0, 0, 2.0, 0.22);
    } else if (b.type === 'door_wall') {
      pushBox(-1.375, 0, 0.625, 0.22);
      pushBox(1.375, 0, 0.625, 0.22);
    } else if (b.type === 'cabin_hut') {
      pushBox(0, -2.55, 2.7, 0.22); // back
      pushBox(-2.55, 0, 0.22, 2.6); // left
      pushBox(2.55, 0, 0.22, 2.6);  // right
      pushBox(-1.8, 2.55, 0.9, 0.22); // front-left (leaves center doorway open!)
      pushBox(1.8, 2.55, 0.9, 0.22);  // front-right
    } else if (b.type === 'hunting_lodge') {
      pushBox(0, -3.3, 4.3, 0.24);  // back
      pushBox(-4.2, 0, 0.24, 3.4);  // left
      pushBox(4.2, 0, 0.24, 3.4);   // right
      pushBox(-2.85, 3.3, 1.45, 0.24); // front-left (leaves grand double doorway open!)
      pushBox(2.85, 3.3, 1.45, 0.24);  // front-right
    }

    if (pushed) {
      const wPos = localToWorldXZ(lx, lz, b.x, b.z, rot);
      pos.x = wPos.x; pos.z = wPos.z;
    }
  }
}

// ============================================================================
// Forest Radar Minimap (Shows all 5 Spots + Wildlife + Hunters!)
// ============================================================================
function renderRadar(elapsed) {
  const ctx = radarCtx;
  const w = radarCanvas.width, h = radarCanvas.height, cx = w / 2, cy = h / 2;
  const range = 220;
  const scale = (w * 0.46) / range;

  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(134, 239, 172, 0.14)';
  ctx.lineWidth = 1;
  [0.33, 0.66, 0.96].forEach(f => { ctx.beginPath(); ctx.arc(cx, cy, (w / 2) * f, 0, Math.PI * 2); ctx.stroke(); });

  const cosY = Math.cos(state.yaw), sinY = Math.sin(state.yaw);
  const toRadar = (wx, wz) => {
    const dx = wx - state.pos.x, dz = wz - state.pos.z;
    return { x: cx + (dx * cosY - dz * sinY) * scale, y: cy + (dx * sinY + dz * cosY) * scale, dist: Math.hypot(dx, dz) };
  };

  // Pond
  const pondP = toRadar(T.POND_CENTER.x, T.POND_CENTER.z);
  ctx.fillStyle = 'rgba(45, 212, 191, 0.28)';
  ctx.beginPath(); ctx.arc(pondP.x, pondP.y, T.POND_RADIUS * scale, 0, Math.PI * 2); ctx.fill();

  // Rocky Mountain Whitewater River ribbon & Yellow Raft blip on radar!
  if (state.mapId === 'rocky' && T.getRockyRiverSamples) {
    const rSamps = T.getRockyRiverSamples();
    if (rSamps.length > 2) {
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.72)';
      ctx.lineWidth = 4.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < rSamps.length; i += 3) {
        const rp = toRadar(rSamps[i].x, rSamps[i].z);
        if (i === 0) ctx.moveTo(rp.x, rp.y); else ctx.lineTo(rp.x, rp.y);
      }
      ctx.stroke();
      const raftP = toRadar(whitewaterRaft.x, whitewaterRaft.z);
      if (raftP.dist <= range) {
        ctx.fillStyle = '#facc15';
        ctx.beginPath(); ctx.arc(raftP.x, raftP.y, 3.6, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#ea580c'; ctx.lineWidth = 1.2; ctx.stroke();
      }
      const shP = toRadar(RAFT_SHUTTLE_POS.x, RAFT_SHUTTLE_POS.z);
      if (shP.dist <= range) {
        ctx.fillStyle = '#06b6d4';
        ctx.fillRect(shP.x - 2.5, shP.y - 2.5, 5, 5);
      }
    }
  }

  // 5 Named Landmarks pinned cleanly (clamped to radar edge if far so you can navigate to them!)
  ctx.font = 'bold 8px Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  T.LOCATIONS.forEach(loc => {
    const p = toRadar(loc.x, loc.z);
    let rx = p.x, ry = p.y;
    const rd = Math.hypot(rx - cx, ry - cy);
    if (rd > cx - 10) { rx = cx + ((rx - cx) / rd) * (cx - 10); ry = cy + ((ry - cy) / rd) * (cx - 10); }
    ctx.fillStyle = loc.color;
    ctx.fillRect(rx - 2.5, ry - 2.5, 5, 5);
    ctx.fillStyle = 'rgba(241, 245, 249, 0.85)';
    ctx.fillText(loc.short, rx, ry - 5);
  });

  // 5 Hunting Towers (amber diamonds) & 4 Canopy Treehouses (lime triangles)
  huntingTowersList.forEach(tw => {
    const p = toRadar(tw.x, tw.z);
    if (p.dist > range + 15) return;
    let rx = p.x, ry = p.y;
    const rd = Math.hypot(rx - cx, ry - cy);
    if (rd > cx - 10) { rx = cx + ((rx - cx) / rd) * (cx - 10); ry = cy + ((ry - cy) / rd) * (cx - 10); }
    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.moveTo(rx, ry - 4); ctx.lineTo(rx + 3.5, ry); ctx.lineTo(rx, ry + 4); ctx.lineTo(rx - 3.5, ry);
    ctx.closePath(); ctx.fill();
  });
  treehousesList.forEach(th => {
    const p = toRadar(th.x, th.z);
    if (p.dist > range + 15) return;
    let rx = p.x, ry = p.y;
    const rd = Math.hypot(rx - cx, ry - cy);
    if (rd > cx - 10) { rx = cx + ((rx - cx) / rd) * (cx - 10); ry = cy + ((ry - cy) / rd) * (cx - 10); }
    ctx.fillStyle = '#84cc16';
    ctx.beginPath();
    ctx.moveTo(rx, ry - 4.2); ctx.lineTo(rx + 3.8, ry + 3); ctx.lineTo(rx - 3.8, ry + 3);
    ctx.closePath(); ctx.fill();
  });

  // Permanent Camp Heavy Machine-Gun Fort Tower (crimson-gold star blip on radar!)
  if (landmarkMgTower) {
    const p = toRadar(landmarkMgTower.x, landmarkMgTower.z);
    if (p.dist <= range + 20) {
      let rx = p.x, ry = p.y;
      const rd = Math.hypot(rx - cx, ry - cy);
      if (rd > cx - 10) { rx = cx + ((rx - cx) / rd) * (cx - 10); ry = cy + ((ry - cy) / rd) * (cx - 10); }
      ctx.fillStyle = '#ef4444';
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(rx, ry, 4.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
  }

  // Rideable Ziplines (sky-blue lines), Off-Road ATVs (cyan squares) & Armed Traps (orange dots)
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
  ctx.lineWidth = 1.2;
  ZIPLINES.forEach(z => {
    const p1 = toRadar(z.start.x, z.start.z);
    const p2 = toRadar(z.end.x, z.end.z);
    ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
    if (p1.dist <= range) { ctx.fillStyle = '#38bdf8'; ctx.beginPath(); ctx.arc(p1.x, p1.y, 2.8, 0, Math.PI * 2); ctx.fill(); }
  });
  for (const v of vehiclesMap.values()) {
    const p = toRadar(v.mesh.position.x, v.mesh.position.z);
    if (p.dist > range) continue;
    ctx.fillStyle = '#22d3ee';
    ctx.fillRect(p.x - 3, p.y - 3, 6, 6);
  }
  for (const t of trapsMap.values()) {
    const p = toRadar(t.data.x, t.data.z);
    if (p.dist > range) continue;
    ctx.fillStyle = '#fb923c';
    ctx.beginPath(); ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2); ctx.fill();
  }
  GEYSERS.forEach(gs => {
    const p = toRadar(gs.x, gs.z);
    if (p.dist > range) return;
    ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(p.x, p.y, 3.2, 0, Math.PI * 2); ctx.stroke();
  });
  STUNT_RAMPS.forEach(rm => {
    const p = toRadar(rm.x, rm.z);
    if (p.dist > range) return;
    ctx.fillStyle = '#facc15';
    ctx.fillRect(p.x - 2.5, p.y - 2.5, 5, 5);
  });
  // Hot Air Balloon (red/yellow circle), Wild Horses (tan dots) & Next Race Checkpoint
  {
    const bp = toRadar(hotAirBalloon.x, hotAirBalloon.z);
    if (bp.dist <= range) {
      ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.arc(bp.x, bp.y, 4.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fde047'; ctx.beginPath(); ctx.arc(bp.x, bp.y, 2.0, 0, Math.PI * 2); ctx.fill();
    }
    wildHorses.forEach(h => {
      const hp = toRadar(h.x, h.z);
      if (hp.dist > range) return;
      ctx.fillStyle = '#d4a359'; ctx.beginPath(); ctx.arc(hp.x, hp.y, 2.6, 0, Math.PI * 2); ctx.fill();
    });
    const nextCp = RACE_CHECKPOINTS[state.raceNextCp % RACE_CHECKPOINTS.length];
    if (nextCp) {
      const cpP = toRadar(nextCp.x, nextCp.z);
      if (cpP.dist <= range + 20) {
        ctx.strokeStyle = '#facc15'; ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(cpP.x, cpP.y, 4.5 + Math.sin(elapsed * 7) * 1.2, 0, Math.PI * 2); ctx.stroke();
      }
    }
  }

  // Hidden Treasure Chests (detected within 48m, or 90m when Buddy the Hunting Dog is out!)
  const chestRange = huntingDog.active ? 95 : 48;
  for (const c of chestsMap.values()) {
    if (!c.data.alive) continue;
    const p = toRadar(c.data.x, c.data.z);
    if (p.dist > chestRange) continue;
    ctx.fillStyle = '#fde047';
    ctx.beginPath(); ctx.arc(p.x, p.y, 3.0 + Math.sin(elapsed * 8) * 0.9, 0, Math.PI * 2); ctx.fill();
  }

  // Player-built cabins, lodges, treehouses, towers & campfires on radar
  for (const { data: b } of buildingsMap.values()) {
    if (b.type !== 'cabin_hut' && b.type !== 'hunting_lodge' && b.type !== 'campfire' && b.type !== 'treehouse' && b.type !== 'hunting_tower' && b.type !== 'mg_tower') continue;
    const p = toRadar(b.x, b.z);
    if (p.dist > range) continue;
    ctx.fillStyle = b.type === 'mg_tower' ? '#ef4444' : (b.type === 'campfire' ? '#fb923c' : (b.type === 'treehouse' ? '#a3e635' : (b.type === 'hunting_tower' ? '#fbbf24' : '#fde68a')));
    ctx.fillRect(p.x - 2.5, p.y - 2.5, 5, 5);
  }

  // Sound pings
  for (let i = radarPings.length - 1; i >= 0; i--) {
    const pg = radarPings[i], p = toRadar(pg.x, pg.z), prog = 1 - pg.life / pg.maxLife;
    ctx.strokeStyle = pg.color; ctx.globalAlpha = Math.max(0, 1 - prog); ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(p.x, p.y, 4 + prog * 18, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1;
  }

  // Wildlife
  for (const a of animalsMap.values()) {
    if (a.state === 'dead') continue;
    const p = toRadar(a.mesh.position.x, a.mesh.position.z);
    const isPred = a.species === 'bear' || a.species === 'wolf' || a.species === 'boar' || a.species === 'cougar';
    const maxR = a.isGolden ? 185 : (isPred ? 98 : 88);
    if (p.dist > maxR) continue;
    let rx = p.x, ry = p.y;
    const rd = Math.hypot(rx - cx, ry - cy);
    if (rd > cx - 6) { rx = cx + ((rx - cx) / rd) * (cx - 6); ry = cy + ((ry - cy) / rd) * (cx - 6); }

    if (a.isGolden) {
      ctx.fillStyle = '#fde047';
      ctx.beginPath(); ctx.arc(rx, ry, 3.5 + Math.sin(elapsed * 7) * 1.3, 0, Math.PI * 2); ctx.fill();
    } else if (isPred) {
      ctx.fillStyle = a.state === 'charge' ? '#ff2a2a' : '#ef4444';
      ctx.beginPath(); ctx.arc(rx, ry, a.state === 'charge' ? 3.8 : 2.8, 0, Math.PI * 2); ctx.fill();
    } else if (a.species === 'eagle' || a.species === 'duck' || a.species === 'owl' || a.species === 'otter') {
      ctx.fillStyle = (a.species === 'duck' || a.species === 'otter') ? '#2dd4bf' : (a.species === 'owl' ? '#f59e0b' : '#38bdf8');
      ctx.fillRect(rx - 2, ry - 2, 4, 4);
    } else {
      ctx.fillStyle = (a.species === 'moose' || a.species === 'bison' || a.species === 'elk') ? '#a78bfa' : (a.species === 'fox' || a.species === 'turkey' || a.species === 'raccoon' ? '#fb923c' : (a.species === 'ram' || a.species === 'goat' ? '#e2e8f0' : '#86efac'));
      ctx.beginPath(); ctx.arc(rx, ry, (a.species === 'moose' || a.species === 'bison' || a.species === 'elk') ? 3.2 : 2.2, 0, Math.PI * 2); ctx.fill();
    }
  }

  // Supply Drop Crate on radar (clamped to rim!)
  if (supplyCrateData) {
    const p = toRadar(supplyCrateData.x, supplyCrateData.z);
    let rx = p.x, ry = p.y;
    const rd = Math.hypot(rx - cx, ry - cy);
    if (rd > cx - 8) { rx = cx + ((rx - cx) / rd) * (cx - 8); ry = cy + ((ry - cy) / rd) * (cx - 8); }
    ctx.fillStyle = '#fb923c';
    ctx.fillRect(rx - 4, ry - 4, 8, 8);
    ctx.strokeStyle = '#fde047'; ctx.lineWidth = 1.5; ctx.strokeRect(rx - 4, ry - 4, 8, 8);
  }

  // Rival Outlaws on radar (crimson diamonds)
  for (const o of outlawsMap.values()) {
    if (o.state === 'dead') continue;
    const p = toRadar(o.mesh.position.x, o.mesh.position.z);
    if (p.dist > 110) continue;
    ctx.fillStyle = '#ff2a2a';
    ctx.beginPath(); ctx.moveTo(p.x, p.y - 4); ctx.lineTo(p.x + 4, p.y); ctx.lineTo(p.x, p.y + 4); ctx.lineTo(p.x - 4, p.y); ctx.closePath(); ctx.fill();
  }

  const friendNames = new Set((socialData.friends || []).map(f => f.name));
  for (const rp of remotePlayers.values()) {
    const p = toRadar(rp.mesh.position.x, rp.mesh.position.z);
    const isAlly = (state.myClanTag && rp.clanTag && rp.clanTag === state.myClanTag) || friendNames.has(rp.name);
    if (!isAlly && p.dist > range) continue;
    let rx = p.x, ry = p.y;
    const rd = Math.hypot(rx - cx, ry - cy);
    if (rd > cx - 6) { rx = cx + ((rx - cx) / rd) * (cx - 6); ry = cy + ((ry - cy) / rd) * (cx - 6); }
    ctx.fillStyle = isAlly ? '#2dd4bf' : (rp.color || '#f59e0b');
    ctx.beginPath(); ctx.arc(rx, ry, isAlly ? 4.2 : 3.5, 0, Math.PI * 2); ctx.fill();
    if (isAlly) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.3; ctx.stroke(); }
  }

  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.moveTo(cx, cy - 5.5); ctx.lineTo(cx - 4, cy + 4.5); ctx.lineTo(cx + 4, cy + 4.5); ctx.closePath(); ctx.fill();
}

// ============================================================================
// Lighting, Compass, Location & Animations
// ============================================================================
const cSkyDayTop = new THREE.Color(0x2867a8);
const cSkyDayHor = new THREE.Color(0xb1d4cb);
const cSkySunsetTop = new THREE.Color(0x3a2e5c);
const cSkySunsetHor = new THREE.Color(0xe88b5a);
const cSkyNightTop = new THREE.Color(0x091124);
const cSkyNightHor = new THREE.Color(0x162436);

function updateDayCycle(worldTime, playerPos) {
  const sunAngle = (worldTime - 0.25) * Math.PI * 2;
  const sunElevation = Math.sin(sunAngle);
  const sunX = Math.cos(sunAngle) * 140, sunY = sunElevation * 135, sunZ = -65;

  sunLight.position.set(playerPos.x + sunX, Math.max(12, playerPos.y + sunY), playerPos.z + sunZ);
  sunLight.target.position.set(playerPos.x, playerPos.y, playerPos.z);
  sunLight.target.updateMatrixWorld();
  skyUniforms.sunDir.value.set(sunX, sunY, sunZ).normalize();
  skyDome.position.copy(playerPos);

  const dayFactor = THREE.MathUtils.clamp((sunElevation + 0.12) / 0.55, 0, 1);
  const sunsetFactor = THREE.MathUtils.clamp(1 - Math.abs(sunElevation - 0.08) * 3.6, 0, 1);
  skyUniforms.topColor.value.copy(cSkyNightTop).lerp(cSkyDayTop, dayFactor).lerp(cSkySunsetTop, sunsetFactor * 0.65);
  skyUniforms.horizonColor.value.copy(cSkyNightHor).lerp(cSkyDayHor, dayFactor).lerp(cSkySunsetHor, sunsetFactor * 0.85);
  skyUniforms.starIntensity.value = THREE.MathUtils.clamp(1 - dayFactor * 1.8, 0, 0.9);
  fog.color.copy(skyUniforms.horizonColor.value);
  sunLight.intensity = 0.25 + dayFactor * 1.7;
  sunLight.color.setHex(sunsetFactor > 0.35 ? 0xffb370 : 0xfff5dc);
  hemiLight.intensity = 0.28 + dayFactor * 0.52;

  const totalMinutes = Math.floor(worldTime * 24 * 60);
  timeLabelEl.textContent = `${String(Math.floor(totalMinutes / 60) % 24).padStart(2, '0')}:${String(totalMinutes % 60).padStart(2, '0')}`;
  timeIconEl.textContent = sunElevation > 0.12 ? '☀' : (sunElevation > -0.08 ? '🌅' : '🌙');
}

function updateCompassAndZone() {
  let deg = ((-state.yaw * 180) / Math.PI) % 360;
  if (deg < 0) deg += 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  compassDirEl.textContent = dirs[Math.round(deg / 45) % 8];
  compassDegEl.textContent = `${String(Math.round(deg) % 360).padStart(3, '0')}°`;

  const loc = T.getLocationAt(state.pos.x, state.pos.z);
  locationLabelEl.textContent = loc.name;

  const inSafe = Math.hypot(state.pos.x - T.CAMP_CENTER.x, state.pos.z - T.CAMP_CENTER.z) <= 16;
  if (state.safeMode) {
    pvpZonePillEl.className = 'safe';
    pvpZonePillEl.textContent = '🛡 SAFE MODE [P]';
  } else {
    pvpZonePillEl.className = inSafe ? 'safe' : 'pvp';
    pvpZonePillEl.textContent = inSafe ? '🛡 SAFE CAMP [P]' : '⚔ PVP ZONE [P]';
  }
}

function animateHunterMesh(mesh, moveState, aiming, crouching, pitch, dt) {
  const u = mesh.userData;
  const moving = moveState === 'walk' || moveState === 'run';
  const isRun = moveState === 'run';
  u.moveBlend = damp(u.moveBlend || 0, moving ? 1 : 0, 11, dt);
  u.runBlend = damp(u.runBlend || 0, isRun ? 1 : 0, 9, dt);
  if (u.moveBlend > 0.01) {
    const freq = THREE.MathUtils.lerp(7.2, 12.2, u.runBlend);
    u.animPhase = ((u.animPhase || 0) + dt * freq * (0.4 + 0.6 * u.moveBlend)) % (Math.PI * 200);
  }
  const amp = THREE.MathUtils.lerp(0.42, 0.74, u.runBlend) * u.moveBlend;
  const swing = Math.sin(u.animPhase || 0) * amp;
  const strideBob = Math.abs(Math.sin(u.animPhase || 0)) * THREE.MathUtils.lerp(0.03, 0.08, u.runBlend) * u.moveBlend;

  u.leftLeg.rotation.x = damp(u.leftLeg.rotation.x, swing, 18, dt);
  u.rightLeg.rotation.x = damp(u.rightLeg.rotation.x, -swing, 18, dt);
  const targetRightArm = aiming ? (-1.35 - pitch * 0.6) : (-0.42 - swing * 0.35);
  const targetLeftArm = aiming ? (-1.15 - pitch * 0.5) : (swing * 0.58);
  u.rightArm.rotation.x = damp(u.rightArm.rotation.x, targetRightArm, aiming ? 15 : 12, dt);
  u.leftArm.rotation.x = damp(u.leftArm.rotation.x, targetLeftArm, aiming ? 15 : 12, dt);
  u.headGroup.rotation.x = damp(u.headGroup.rotation.x, -pitch * 0.5, 14, dt);
  u.bodyGroup.position.y = damp(u.bodyGroup.position.y, (crouching ? -0.35 : 0) + strideBob, 14, dt);
  u.bodyGroup.rotation.z = damp(u.bodyGroup.rotation.z, Math.cos(u.animPhase || 0) * 0.035 * u.moveBlend, 12, dt);
}

function animateAnimal(entry, dt) {
  const u = entry.mesh.userData;
  const isAirborneSpecies = entry.species === 'eagle' || entry.species === 'owl' || (entry.species === 'duck' && (entry.state === 'flee' || entry.targetPos.y > T.WATER_LEVEL + 0.5));
  // Smart GPU Distance Culling: skip drawing & bone animation for far-away wildlife (auto-expands when scoped!)
  const refPos = state.joined ? state.pos : camera.position;
  const dxC = entry.targetPos.x - refPos.x;
  const dzC = entry.targetPos.z - refPos.z;
  const distSq = dxC * dxC + dzC * dzC;
  const scopedNow = state.aiming && (state.inTurret || state.weapon === 'sniper' || state.weapon === 'rifle');
  const maxDraw = scopedNow
    ? (isAirborneSpecies ? 380 : 285)
    : (isAirborneSpecies ? (perfCfg.animalDist + 95) : perfCfg.animalDist);
  if (distSq > maxDraw * maxDraw) {
    entry.mesh.visible = false;
    entry.mesh.position.copy(entry.targetPos);
    return;
  }
  entry.mesh.visible = true;
  // Velocity-guided dead-reckoning + exponential damping eliminates 10Hz network stutter!
  const ageSec = Math.min(0.14, Math.max(0, (performance.now() - (entry.lastNetMs || 0)) / 1000));
  _extrapTmp.copy(entry.targetPos);
  if (entry.state !== 'dead' && entry.velEst) {
    _extrapTmp.addScaledVector(entry.velEst, ageSec);
  }
  dampVec3(entry.mesh.position, _extrapTmp, 11.5, dt);
  // Keep ground animals smoothly glued to terrain surface so they never hover or clip on slopes
  if (!isAirborneSpecies && entry.species !== 'duck' && entry.species !== 'otter') {
    const gY = T.getHeight(entry.mesh.position.x, entry.mesh.position.z);
    entry.mesh.position.y = damp(entry.mesh.position.y, gY, 22, dt);
  }
  entry.mesh.rotation.y = dampAngle(entry.mesh.rotation.y, entry.targetYaw, 9.5, dt);

  if (entry.state === 'dead') {
    u.deathProgress = Math.min(1, u.deathProgress + dt * 3.8);
    const ease = 1 - Math.pow(1 - u.deathProgress, 3);
    if (entry.species === 'eagle' || entry.species === 'owl' || (entry.species === 'duck' && entry.mesh.position.y > T.WATER_LEVEL + 0.45)) {
      u.bodyRoot.rotation.z += dt * 7;
    } else {
      u.bodyRoot.rotation.z = damp(u.bodyRoot.rotation.z, ease * (Math.PI / 2), 14, dt);
      u.bodyRoot.position.y = damp(u.bodyRoot.position.y, -ease * (entry.species === 'rabbit' || entry.species === 'duck' || entry.species === 'otter' || entry.species === 'raccoon' ? 0.08 : 0.34), 14, dt);
    }
    return;
  }

  const rawSpeed = entry.speed || 0;
  u.smoothSpeed = damp(u.smoothSpeed || 0, rawSpeed, 8, dt);
  const speed = u.smoothSpeed;

  if (entry.species === 'eagle' || entry.species === 'owl') {
    u.animPhase = ((u.animPhase || 0) + dt * (entry.species === 'owl' ? 5.2 : 4.2)) % (Math.PI * 200);
    const flap = Math.sin(u.animPhase) * (entry.species === 'owl' ? 0.44 : 0.35);
    u.leftWing.rotation.z = damp(u.leftWing.rotation.z, flap, 16, dt);
    u.rightWing.rotation.z = damp(u.rightWing.rotation.z, -flap, 16, dt);
    return;
  }
  if (entry.species === 'otter') {
    const swimFreq = 4.2 + speed * 2.1;
    u.animPhase = ((u.animPhase || 0) + dt * swimFreq) % (Math.PI * 200);
    const bobY = Math.sin(u.animPhase) * 0.045;
    u.bodyRoot.position.y = damp(u.bodyRoot.position.y, bobY, 12, dt);
    u.bodyRoot.rotation.x = damp(u.bodyRoot.rotation.x, Math.cos(u.animPhase) * 0.06, 12, dt);
    if (u.tailPivot) u.tailPivot.rotation.y = damp(u.tailPivot.rotation.y, Math.sin(u.animPhase * 1.15) * 0.42, 16, dt);
    if (u.legs && u.legs.length >= 4) {
      const pad = Math.sin(u.animPhase) * 0.45;
      u.legs[0].rotation.x = damp(u.legs[0].rotation.x, pad, 14, dt);
      u.legs[1].rotation.x = damp(u.legs[1].rotation.x, -pad, 14, dt);
      u.legs[2].rotation.x = damp(u.legs[2].rotation.x, -pad, 14, dt);
      u.legs[3].rotation.x = damp(u.legs[3].rotation.x, pad, 14, dt);
    }
    return;
  }
  if (entry.species === 'duck') {
    const flying = entry.state === 'flee' || entry.mesh.position.y > T.WATER_LEVEL + 0.55;
    u.flyBlend = damp(u.flyBlend || 0, flying ? 1 : 0, 8, dt);
    const freq = THREE.MathUtils.lerp(2.6 + speed * 1.4, 16.0, u.flyBlend);
    u.animPhase = ((u.animPhase || 0) + dt * freq) % (Math.PI * 200);
    const flapTarget = THREE.MathUtils.lerp(-0.12, Math.sin(u.animPhase) * 0.82, u.flyBlend);
    if (u.leftWing) u.leftWing.rotation.z = damp(u.leftWing.rotation.z, flapTarget, 18, dt);
    if (u.rightWing) u.rightWing.rotation.z = damp(u.rightWing.rotation.z, -flapTarget, 18, dt);
    const bobY = Math.sin(u.animPhase) * THREE.MathUtils.lerp(0.04, 0.06, u.flyBlend);
    const pitchX = THREE.MathUtils.lerp(Math.cos(u.animPhase * 0.7) * 0.04, -0.14, u.flyBlend);
    u.bodyRoot.position.y = damp(u.bodyRoot.position.y, bobY, 12, dt);
    u.bodyRoot.rotation.x = damp(u.bodyRoot.rotation.x, pitchX, 10, dt);
    u.quackCooldown = (u.quackCooldown || (4 + Math.random() * 9)) - dt;
    if (u.quackCooldown <= 0) {
      u.quackCooldown = 6 + Math.random() * 11;
      const dToPlayer = Math.hypot(entry.mesh.position.x - state.pos.x, entry.mesh.position.z - state.pos.z);
      if (dToPlayer < 58 && sound.playDuckQuack) sound.playDuckQuack(dToPlayer);
    }
    return;
  }
  if (entry.species === 'rabbit') {
    const hopBlend = THREE.MathUtils.clamp((speed - 0.1) / 1.2, 0, 1);
    const fast = entry.state === 'flee' ? 1 : 0;
    u.fastBlend = damp(u.fastBlend || 0, fast, 8, dt);
    if (hopBlend > 0.02) {
      u.animPhase = ((u.animPhase || 0) + dt * THREE.MathUtils.lerp(7.5, 13.8, u.fastBlend)) % (Math.PI * 200);
    }
    const targetHopY = Math.max(0, Math.sin(u.animPhase || 0)) * THREE.MathUtils.lerp(0.24, 0.46, u.fastBlend) * hopBlend;
    const targetHopX = Math.cos(u.animPhase || 0) * 0.22 * hopBlend;
    u.bodyRoot.position.y = damp(u.bodyRoot.position.y, targetHopY, 16, dt);
    u.bodyRoot.rotation.x = damp(u.bodyRoot.rotation.x, targetHopX, 14, dt);
    const earTilt = entry.state === 'alert' || entry.state === 'flee' ? 0.1 : -0.35;
    u.ears.forEach(e => (e.rotation.x = damp(e.rotation.x, earTilt, 8, dt)));
    return;
  }

  // Bipeds & Quadrupeds: Smooth blended gait (Zero snapping between idle / walk / gallop!)
  if (u.legs && u.legs.length >= 2) {
    const moveW = THREE.MathUtils.clamp((speed - 0.12) / 1.4, 0, 1);
    u.fastBlend = damp(u.fastBlend || 0, (entry.state === 'flee' || entry.state === 'charge') ? 1 : 0, 7, dt);
    if (moveW > 0.01) {
      const freq = THREE.MathUtils.lerp(6.0, 13.2, u.fastBlend);
      u.animPhase = ((u.animPhase || 0) + dt * freq * (0.45 + 0.55 * moveW)) % (Math.PI * 200);
    }
    const amp = THREE.MathUtils.lerp(0.38, 0.72, u.fastBlend) * moveW;
    const s = Math.sin(u.animPhase || 0) * amp;
    if (u.legs.length === 2) {
      u.legs[0].rotation.x = damp(u.legs[0].rotation.x, s, 16, dt);
      u.legs[1].rotation.x = damp(u.legs[1].rotation.x, -s, 16, dt);
      const bob = Math.abs(Math.sin(u.animPhase || 0)) * THREE.MathUtils.lerp(0.04, 0.09, u.fastBlend) * moveW;
      u.bodyRoot.position.y = damp(u.bodyRoot.position.y, bob, 14, dt);
    } else {
      // Smoothly blend diagonal walk trot into synchronized gallop!
      const walkL1 = -s, gallopL1 = s * 0.88;
      const walkL3 = s, gallopL3 = -s * 0.88;
      u.legs[0].rotation.x = damp(u.legs[0].rotation.x, s, 16, dt);
      u.legs[1].rotation.x = damp(u.legs[1].rotation.x, THREE.MathUtils.lerp(walkL1, gallopL1, u.fastBlend), 16, dt);
      u.legs[2].rotation.x = damp(u.legs[2].rotation.x, -s, 16, dt);
      u.legs[3].rotation.x = damp(u.legs[3].rotation.x, THREE.MathUtils.lerp(walkL3, gallopL3, u.fastBlend), 16, dt);
      const walkBob = Math.abs(Math.sin((u.animPhase || 0) * 2)) * 0.04;
      const runBob = Math.abs(Math.sin(u.animPhase || 0)) * 0.16;
      u.bodyRoot.position.y = damp(u.bodyRoot.position.y, THREE.MathUtils.lerp(walkBob, runBob, u.fastBlend) * moveW, 14, dt);
      u.bodyRoot.rotation.x = damp(u.bodyRoot.rotation.x, Math.cos(u.animPhase || 0) * 0.08 * u.fastBlend * moveW, 12, dt);
    }
  }
  if (u.neckGroup) {
    const targetNeckX = entry.state === 'idle' ? 0.38 : (entry.state === 'alert' || entry.state === 'curious' ? -0.15 : 0.05);
    u.neckGroup.rotation.x = damp(u.neckGroup.rotation.x, targetNeckX, 6, dt);
  }
  if (u.tailPivot) {
    if (entry.species === 'deer' || entry.species === 'moose') {
      u.tailPivot.rotation.x = damp(u.tailPivot.rotation.x, entry.state === 'flee' ? -2.2 : 0, 9, dt);
    } else if (entry.species === 'cougar' || entry.species === 'raccoon') {
      u.tailPivot.rotation.y = damp(u.tailPivot.rotation.y, Math.sin((u.animPhase || 0) * 0.9) * 0.32, 10, dt);
    } else if (entry.species === 'turkey') {
      u.tailPivot.rotation.x = damp(u.tailPivot.rotation.x, entry.state === 'idle' ? -0.22 : 0.25, 6, dt);
    }
  }
}

// ============================================================================
// Main Loop
// ============================================================================
const clock = new THREE.Clock();
let _smoothDt = 1 / 60;

// ============================================================================
// Dynamic Graphics Quality Manager & Live FPS Auto-Scaler (60 FPS Everywhere!)
// ============================================================================
const PERF_PRESETS = {
  low:  { label: 'Fast', pixelRatioCap: 0.82, shadows: false, shadowInterval: 999, animalDist: 105, grassFrac: 0.45, far: 950 },
  med:  { label: 'Med',  pixelRatioCap: 1.0,  shadows: true,  shadowInterval: 3,   animalDist: 145, grassFrac: 0.78, far: 1250 },
  high: { label: 'High', pixelRatioCap: 1.25, shadows: true,  shadowInterval: 1,   animalDist: 210, grassFrac: 1.0,  far: 1600 }
};
let perfMode = safeStorageGet('wildlands_gfx') || 'med';
if (!PERF_PRESETS[perfMode]) perfMode = 'med';
let perfUserPinned = !!safeStorageGet('wildlands_gfx');
const perfCfg = { ...PERF_PRESETS[perfMode] };
let perfFrame = 0;
let lastRadarMs = 0;
let lastHudTickMs = 0;
let fpsAccumFrames = 0;
let fpsLastSampleMs = performance.now();
let currentFps = 60;
let lowFpsStreak = 0;
const perfPillEl = document.getElementById('perf-pill');
const fpsLabelEl = document.getElementById('fps-label');

function applyPerfMode(mode, fromUser = false) {
  if (!PERF_PRESETS[mode]) mode = 'med';
  perfMode = mode;
  Object.assign(perfCfg, PERF_PRESETS[mode]);
  if (fromUser) {
    perfUserPinned = true;
    safeStorageSet('wildlands_gfx', mode);
  }
  const dpr = Math.min(window.devicePixelRatio || 1, perfCfg.pixelRatioCap);
  renderer.setPixelRatio(dpr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.shadowMap.enabled = perfCfg.shadows;
  sunLight.castShadow = perfCfg.shadows;
  if (perfCfg.shadows) renderer.shadowMap.needsUpdate = true;
  if (mapFoliageRefs.grassInst && mapFoliageRefs.grassCoords.length) {
    mapFoliageRefs.grassInst.count = Math.max(200, Math.floor(mapFoliageRefs.grassCoords.length * perfCfg.grassFrac));
  }
  if (extraDetailRefs.fernInst && extraDetailRefs.fernCoords.length) {
    extraDetailRefs.fernInst.count = Math.max(40, Math.floor(extraDetailRefs.fernCoords.length * perfCfg.grassFrac));
  }
  if (extraDetailRefs.flowerInst && extraDetailRefs.flowerCoords.length) {
    extraDetailRefs.flowerInst.count = Math.max(120, Math.floor(extraDetailRefs.flowerCoords.length * perfCfg.grassFrac));
  }
  camera.far = perfCfg.far;
  camera.updateProjectionMatrix();
  if (fpsLabelEl) fpsLabelEl.textContent = `${currentFps} FPS • ${perfCfg.label}`;
}
applyPerfMode(perfMode, false);
if (perfPillEl) {
  perfPillEl.addEventListener('click', () => {
    const next = perfMode === 'med' ? 'low' : (perfMode === 'low' ? 'high' : 'med');
    applyPerfMode(next, true);
    showScorePopup(`⚡ Graphics Mode: ${PERF_PRESETS[next].label.toUpperCase()} (${next === 'low' ? 'Max FPS • Shadows Off' : (next === 'med' ? 'Balanced 60 FPS' : 'Full Shadows & Detail')})`);
  });
}

function animate() {
  requestAnimationFrame(animate);
  try {
  perfFrame++;
  const rawDt = Math.min(0.045, Math.max(0.001, clock.getDelta()));
  _smoothDt = THREE.MathUtils.lerp(_smoothDt, rawDt, 0.35);
  const dt = _smoothDt;
  const elapsed = clock.elapsedTime;

  // Live FPS Counter & Automatic Performance Protection (auto-switches to Fast if laptop FPS < 34!)
  fpsAccumFrames++;
  const _fpsNow = performance.now();
  if (_fpsNow - fpsLastSampleMs >= 1000) {
    currentFps = Math.min(144, Math.round((fpsAccumFrames * 1000) / (_fpsNow - fpsLastSampleMs)));
    fpsAccumFrames = 0;
    fpsLastSampleMs = _fpsNow;
    if (fpsLabelEl) fpsLabelEl.textContent = `${currentFps} FPS • ${perfCfg.label}`;
    if (state.joined && !perfUserPinned && perfMode !== 'low') {
      if (currentFps < 34) {
        lowFpsStreak++;
        if (lowFpsStreak >= 3) {
          applyPerfMode('low', false);
          showScorePopup('⚡ Auto-switched to FAST Graphics for smooth FPS! (Click ⚡ FPS pill to change)');
        }
      } else {
        lowFpsStreak = 0;
      }
    }
  }

  // Pond water waves (throttled every 3rd frame & only when near pond!) & swimming ambient fish
  const _wRef = state.joined ? state.pos : camera.position;
  if (perfFrame % 3 === 0 && Math.hypot(_wRef.x - T.POND_CENTER.x, _wRef.z - T.POND_CENTER.z) < 135) {
    const wPos = waterGeo.attributes.position;
    for (let i = 0; i < wPos.count; i++) {
      const wx = wPos.getX(i), wz = wPos.getZ(i);
      wPos.setY(i, Math.sin(wx * 0.25 + elapsed * 1.9) * 0.055 + Math.cos(wz * 0.28 + elapsed * 1.5) * 0.045);
    }
    wPos.needsUpdate = true;
  }

  for (let i = 0; i < pondFish.length; i++) {
    const pf = pondFish[i];
    pf.angle += pf.speed * dt;
    const nx = T.POND_CENTER.x + Math.cos(pf.angle) * pf.orbitR;
    const nz = T.POND_CENTER.z + Math.sin(pf.angle) * pf.orbitR;
    pf.mesh.rotation.y = Math.atan2(nx - pf.mesh.position.x, nz - pf.mesh.position.z);
    pf.mesh.position.set(nx, T.WATER_LEVEL - 0.36 + Math.sin(elapsed * 2 + i) * 0.06, nz);
  }

  for (let i = 0; i < clouds.length; i++) {
    clouds[i].group.position.x += clouds[i].speed * dt;
    if (clouds[i].group.position.x > 240) clouds[i].group.position.x = -240;
  }

  if (peakFlagMesh) peakFlagMesh.rotation.y = Math.sin(elapsed * 4.5) * 0.24;

  // Whispering Stone Ruins floating emerald fireflies
  for (let i = 0; i < ruinFireflies.length; i++) {
    const ff = ruinFireflies[i];
    const a = elapsed * 0.45 + ff.phase;
    ff.mesh.position.set(
      ruinsInfo.x + Math.cos(a) * ff.radius,
      ruinsInfo.y + ff.height + Math.sin(elapsed * 2.2 + ff.phase) * 0.55,
      ruinsInfo.z + Math.sin(a * 1.3) * ff.radius
    );
  }

  if (campfireLight) {
    campfireLight.intensity = 2.9 + Math.sin(elapsed * 14) * 0.55 + Math.cos(elapsed * 23) * 0.3;
    campfireFlames.forEach((f, idx) => { f.scale.y = 0.8 + Math.sin(elapsed * (11 + idx * 4) + idx) * 0.26; f.scale.x = 0.9 + Math.cos(elapsed * (9 + idx * 3)) * 0.14; });
  }
  for (let i = 0; i < smokeParticles.length; i++) {
    const s = smokeParticles[i], prog = ((elapsed * 0.45 + s.phase) % 3.2) / 3.2;
    s.mesh.position.set(s.baseX + Math.sin(elapsed + s.phase) * prog * 1.1, s.baseY + prog * 5.2, s.baseZ + Math.cos(elapsed * 0.7 + s.phase) * prog * 0.8);
    s.mesh.scale.setScalar(0.6 + prog * 2.2); s.mesh.material.opacity = (1 - prog) * 0.26;
  }

  // Water ripples
  for (let i = waterRipples.length - 1; i >= 0; i--) {
    const wr = waterRipples[i];
    wr.life -= dt;
    if (wr.life <= 0) { scene.remove(wr.mesh); wr.mesh.geometry.dispose(); wr.mesh.material.dispose(); waterRipples.splice(i, 1); }
    else {
      const prog = 1 - wr.life / wr.maxLife;
      wr.mesh.scale.setScalar(1 + prog * 5.2);
      wr.mesh.material.opacity = (1 - prog) * 0.85;
    }
  }

  if (state.activeEvent) {
    const rem = Math.max(0, Math.ceil((state.activeEvent.endsAt - Date.now()) / 1000));
    if (rem > 0) { eventTitleEl.textContent = state.activeEvent.title; eventTimerEl.textContent = `${rem}s`; eventBannerEl.classList.remove('hidden'); }
    else eventBannerEl.classList.add('hidden');
  } else eventBannerEl.classList.add('hidden');

  for (let i = radarPings.length - 1; i >= 0; i--) { radarPings[i].life -= dt; if (radarPings[i].life <= 0) radarPings.splice(i, 1); }

  // Remote bobbers bobbing
  for (const rb of remoteBobbers.values()) {
    rb.mesh.position.y = T.WATER_LEVEL + (rb.biting ? -0.18 + Math.sin(elapsed * 28) * 0.08 : Math.sin(elapsed * 3.5) * 0.05);
  }

  if (state.joined) {
    if (!state.isTypingChat) {
      const lookSpeed = 1.85 * state.sensitivity;
      if (keys['ArrowLeft']) state.yaw += lookSpeed * dt;
      if (keys['ArrowRight']) state.yaw -= lookSpeed * dt;
      if (keys['ArrowUp']) state.pitch = Math.min(1.42, state.pitch + lookSpeed * 0.75 * dt);
      if (keys['ArrowDown']) state.pitch = Math.max(-1.42, state.pitch - lookSpeed * 0.75 * dt);
    }

    if (state.shotCooldown > 0) state.shotCooldown -= dt;
    if (state.callCooldown > 0) {
      state.callCooldown = Math.max(0, state.callCooldown - dt);
      if (state.callCooldown <= 0) callSlotEl.classList.remove('cooling');
    }

    if (state.reloading) {
      const def = WEAPONS[state.weapon];
      state.reloadTimer -= dt;
      reloadBar.style.width = `${Math.max(0, Math.min(100, (1 - state.reloadTimer / def.reloadTime) * 100))}%`;
      if (state.reloadTimer <= 0) {
        state.reloading = false; state.ammoByWeapon[state.weapon] = def.maxAmmo;
        reloadBarWrap.classList.add('hidden'); renderWeaponUI();
      }
    }

    if (state.bowDrawing) {
      state.bowCharge = Math.min(1.0, state.bowCharge + dt * 1.15);
      bowChargeFill.style.width = `${Math.round(state.bowCharge * 100)}%`;
    }

    // Fishing prompt & bobber animation
    if (state.weapon === 'fishing_rod') {
      const nearPond = Math.hypot(state.pos.x - T.POND_CENTER.x, state.pos.z - T.POND_CENTER.z) <= T.POND_RADIUS + 18;
      if (state.fishingState === 'bite') {
        fishingPromptEl.textContent = '🐟 FISH ON! LEFT-CLICK NOW TO REEL!';
        fishingPromptEl.classList.remove('hidden');
        fishingPromptEl.classList.add('bite');
      } else if (state.fishingState === 'waiting') {
        fishingPromptEl.textContent = 'Bobber out — waiting for a bite... (RMB to cancel)';
        fishingPromptEl.classList.remove('hidden', 'bite');
      } else if (nearPond) {
        fishingPromptEl.textContent = 'Aim at Emerald Pond & Left-Click to Cast!';
        fishingPromptEl.classList.remove('hidden', 'bite');
      } else {
        fishingPromptEl.textContent = 'Head to Emerald Pond & Dock (check Radar) to fish!';
        fishingPromptEl.classList.remove('hidden', 'bite');
      }
    } else {
      fishingPromptEl.classList.add('hidden');
    }

    // Movement
    let inputForward = 0, inputRight = 0;
    if ((state.pointerLocked || state.embedFallback) && !state.isTypingChat) {
      if (keys['KeyW']) inputForward += 1;
      if (keys['KeyS']) inputForward -= 1;
      if (keys['KeyD']) inputRight += 1;
      if (keys['KeyA']) inputRight -= 1;
    }

    const canAimNow = !state.isTypingChat && (!!state.inTurret || (state.weapon !== 'fishing_rod' && state.weapon !== 'hammer' && !state.drivingAtvId && !state.zipline));
    state.aiming = canAimNow && (!!keys['ShiftLeft'] || !!state.rmbAiming);

    const wantsMove = inputForward !== 0 || inputRight !== 0;
    const inShallowWater = T.getHeight(state.pos.x, state.pos.z) < T.WATER_LEVEL + 0.18 && state.pos.y < T.WATER_LEVEL + 0.35;
    const wantsSprint = !!(keys['ControlLeft'] || keys['ShiftRight']) && wantsMove && !state.aiming && !state.bowDrawing && !state.crouching && state.stamina > 2 && !inShallowWater;

    if (wantsSprint) state.stamina = Math.max(0, state.stamina - 24 * dt);
    else state.stamina = Math.min(100, state.stamina + (wantsMove ? 11 : 22) * dt);
    staminaBar.style.width = `${state.stamina}%`;
    hpBar.style.width = `${Math.max(0, Math.min(100, state.hp))}%`;

    // Low-HP pulsing blood edges + muffled heartbeat sound!
    const lowHp = state.hp > 0 && state.hp < 45;
    damageVignette.classList.toggle('low-hp', lowHp);
    if (lowHp) {
      state.heartbeatTimer = (state.heartbeatTimer || 0) - dt;
      if (state.heartbeatTimer <= 0) {
        state.heartbeatTimer = 0.85;
        sound.playHeartbeat();
      }
    }

    let horizSpeed = 0;
    if (state.inTurret) {
      // === MOUNTED HEAVY MACHINE GUN TURRET (0ms RELOAD • INFINITE BELT!) ===
      const t = state.inTurret;
      if (t.id !== 'landmark_mg_tower' && !buildingsMap.has(t.id)) {
        state.inTurret = null;
        state.lmbHeld = false;
      } else {
        const deckY = t.y + (t.deckH || 5.1) + 0.16;
        // Stand smoothly behind the spade grips opposite the gun barrel
        const gx = t.x + Math.sin(state.yaw) * 0.92;
        const gz = t.z + Math.cos(state.yaw) * 0.92;
        state.pos.set(gx, deckY, gz);
        state.vel.set(0, 0, 0);
        state.onGround = true;
        state.moveState = 'idle';

        // Hide bulky mounted gun model in First-Person for crystal-clear view; show in 3rd-Person!
        if (t.turret.yawPivot) t.turret.yawPivot.visible = state.cameraMode !== 'fp';
        // Swivel the 3D mounted machine gun smoothly to track your aim!
        const localYaw = state.yaw - (t.rotY || 0);
        t.turret.yawPivot.rotation.y = dampAngle(t.turret.yawPivot.rotation.y, localYaw, 26, dt);
        const clampedPitch = THREE.MathUtils.clamp(state.pitch, -0.78, 0.95);
        t.turret.pitchPivot.rotation.x = damp(t.turret.pitchPivot.rotation.x, clampedPitch, 26, dt);

        if (state.mgCooldown > 0) state.mgCooldown -= dt;
        if (state.lmbHeld && !state.isTypingChat && (state.pointerLocked || state.embedFallback) && state.mgCooldown <= 0) {
          fireMgTurretShot();
        }
        if (state.mgFlashTimer > 0) {
          state.mgFlashTimer -= dt;
          const f = Math.max(0, state.mgFlashTimer / 0.055);
          t.turret.flashMat.opacity = f;
          t.turret.flashMesh.scale.setScalar(0.8 + f * 1.3);
          t.turret.flashMesh.rotation.z += dt * 32;
          t.turret.pitchPivot.position.z = f * 0.08;
        } else {
          t.turret.flashMat.opacity = 0;
          t.turret.pitchPivot.position.z = damp(t.turret.pitchPivot.position.z, 0, 20, dt);
        }
      }
    } else if (state.grappleTarget) {
      // === ALPINE GRAPPLING HOOK REEL PHYSICS ===
      const toT = new THREE.Vector3().subVectors(state.grappleTarget, state.pos);
      const distG = toT.length();
      if (distG < 2.2) {
        state.pos.copy(state.grappleTarget);
        state.vel.set(0, 3.2, 0);
        state.grappleTarget = null;
        grappleLine.visible = false;
      } else {
        toT.normalize();
        state.pos.addScaledVector(toT, 29.0 * dt);
        state.vel.set(0, 0, 0);
        state.onGround = false;
        horizSpeed = 29.0;
        grappleLine.visible = true;
        const gPos = grappleGeo.attributes.position;
        gPos.setXYZ(0, state.pos.x, state.pos.y + 1.2, state.pos.z);
        gPos.setXYZ(1, state.grappleTarget.x, state.grappleTarget.y - 1.0, state.grappleTarget.z);
        gPos.needsUpdate = true;
      }
      state.moveState = 'jump';
    } else if (state.inBalloon) {
      // === FLYABLE HOT AIR BALLOON PHYSICS ===
      sound.updateAtvEngine(false, 0);
      sound.updateZiplineSound(false, 0);
      const burnerOn = !!keys['Space'];
      const descend = !!keys['KeyC'];
      hotAirBalloon.flame.scale.setScalar(burnerOn ? (1.1 + Math.sin(elapsed * 26) * 0.2) : 0.3);
      const targetVy = burnerOn ? 6.8 : (descend ? -5.8 : -0.45);
      hotAirBalloon.velY = THREE.MathUtils.lerp(hotAirBalloon.velY, targetVy, Math.min(1, dt * 3.5));
      hotAirBalloon.y += hotAirBalloon.velY * dt;
      const bGround = T.getHeight(hotAirBalloon.x, hotAirBalloon.z);
      if (hotAirBalloon.y < bGround) { hotAirBalloon.y = bGround; hotAirBalloon.velY = 0; }
      if (hotAirBalloon.y > bGround + 76) { hotAirBalloon.y = bGround + 76; hotAirBalloon.velY = 0; }
      const driftSpd = hotAirBalloon.y > bGround + 2.5 ? 7.8 : 0;
      const bmx = (-Math.sin(state.yaw) * inputForward + Math.cos(state.yaw) * inputRight) * driftSpd;
      const bmz = (-Math.cos(state.yaw) * inputForward - Math.sin(state.yaw) * inputRight) * driftSpd;
      const nbx = hotAirBalloon.x + bmx * dt, nbz = hotAirBalloon.z + bmz * dt;
      if (Math.hypot(nbx, nbz) < T.PLAYABLE_RADIUS - 12) { hotAirBalloon.x = nbx; hotAirBalloon.z = nbz; }
      hotAirBalloon.mesh.position.set(hotAirBalloon.x, hotAirBalloon.y, hotAirBalloon.z);
      state.pos.set(hotAirBalloon.x, hotAirBalloon.y + 0.25, hotAirBalloon.z);
      state.vel.set(0, 0, 0);
      state.onGround = true;
      horizSpeed = Math.hypot(bmx, bmz);
      state.moveState = 'idle';
    } else if (state.ridingHorseIdx >= 0 && wildHorses[state.ridingHorseIdx]) {
      // === RIDEABLE WILD HORSE GALLOP & JUMP PHYSICS ===
      const h = wildHorses[state.ridingHorseIdx];
      sound.updateAtvEngine(false, 0);
      sound.updateZiplineSound(false, 0);
      const gallop = !!(keys['ControlLeft'] || keys['ShiftRight']);
      const maxHSpd = gallop ? 16.5 : 10.5;
      if (inputForward > 0) h.speed = Math.min(maxHSpd, h.speed + 16 * dt);
      else if (inputForward < 0) h.speed = Math.max(-5.0, h.speed - 14 * dt);
      else h.speed = THREE.MathUtils.lerp(h.speed, 0, Math.min(1, dt * 4.5));

      h.yaw -= inputRight * 2.35 * dt;
      const hnx = h.x - Math.sin(h.yaw) * h.speed * dt;
      const hnz = h.z - Math.cos(h.yaw) * h.speed * dt;
      if (!T.isWater(hnx, hnz, 0.2) && Math.hypot(hnx, hnz) < T.PLAYABLE_RADIUS - 5) {
        h.x = hnx; h.z = hnz;
      } else { h.speed *= -0.2; }

      const hGround = getWalkableSurfaceHeight(h.x, h.z, h.y + 0.6);
      h.velY -= 22.0 * dt;
      h.y += h.velY * dt;
      if (h.y <= hGround) { h.y = hGround; h.velY = 0; }
      h.mesh.position.set(h.x, h.y, h.z);
      h.mesh.rotation.y = h.yaw;
      if (Math.abs(h.speed) > 1.2 && h.y <= hGround + 0.15) {
        h.stepAccum += dt * (gallop ? 4.4 : 2.7);
        if (h.stepAccum >= 1) { h.stepAccum = 0; sound.playHorseHoof(gallop); }
      }
      state.pos.set(h.x, h.y + 1.05, h.z);
      state.vel.set(0, 0, 0);
      state.onGround = true;
      horizSpeed = Math.abs(h.speed);
      state.moveState = 'idle';
    } else if (state.zipline) {
      // === RIDEABLE CANOPY ZIPLINE PHYSICS ===
      const zp = state.zipline;
      zp.speed = Math.min(28, zp.speed + 9.5 * dt);
      zp.t += (zp.speed * dt) / Math.max(1, zp.def.length);
      sound.updateAtvEngine(false, 0);
      sound.updateZiplineSound(true, zp.speed / 28);
      if (zp.t >= 1) {
        state.pos.set(zp.def.end.x, T.getHeight(zp.def.end.x, zp.def.end.z), zp.def.end.z);
        state.vel.set(0, 0, 0);
        state.onGround = true;
        state.zipline = null;
        sound.updateZiplineSound(false, 0);
      } else {
        const sag = Math.sin(zp.t * Math.PI) * Math.min(3.2, zp.def.length * 0.035);
        state.pos.lerpVectors(zp.def.start, zp.def.end, zp.t);
        state.pos.y -= (1.55 + sag);
        state.vel.set(0, 0, 0);
        state.onGround = false;
        horizSpeed = zp.speed;
      }
      state.moveState = 'jump';
    } else if (state.drivingAtvId && vehiclesMap.has(state.drivingAtvId)) {
      // === OFF-ROAD 4x4 ATV DRIVING PHYSICS ===
      const atv = vehiclesMap.get(state.drivingAtvId);
      sound.updateZiplineSound(false, 0);
      const turboMult = state.ownedItems.includes('turbo_atv') ? 1.35 : 1.0;
      const accelForce = (inputForward > 0 ? 18.5 : (inputForward < 0 ? 15.0 : 0)) * turboMult;
      if (inputForward > 0) state.atvSpeed = Math.min(23.5 * turboMult, state.atvSpeed + accelForce * dt);
      else if (inputForward < 0) state.atvSpeed = Math.max(-9.5, state.atvSpeed - accelForce * dt);
      else state.atvSpeed = THREE.MathUtils.lerp(state.atvSpeed, 0, Math.min(1, dt * 3.8));

      const targetSteer = -inputRight * 0.48;
      state.atvSteer = THREE.MathUtils.lerp(state.atvSteer, targetSteer, Math.min(1, dt * 10));
      const speedFactor = THREE.MathUtils.clamp(Math.abs(state.atvSpeed) / 5.0, 0.15, 1.0);
      const turnSign = state.atvSpeed >= -0.2 ? 1 : -1;
      if (Math.abs(state.atvSpeed) > 0.25) {
        atv.mesh.rotation.y += state.atvSteer * 3.1 * speedFactor * turnSign * dt;
      }

      const yawA = atv.mesh.rotation.y;
      const nx = atv.mesh.position.x - Math.sin(yawA) * state.atvSpeed * dt;
      const nz = atv.mesh.position.z - Math.cos(yawA) * state.atvSpeed * dt;
      const clampedR = Math.hypot(nx, nz);
      const inDeepWater = T.getHeight(nx, nz) < T.WATER_LEVEL - 0.5;
      if (!inDeepWater && clampedR < T.PLAYABLE_RADIUS - 4) {
        atv.mesh.position.x = nx;
        atv.mesh.position.z = nz;
      } else {
        state.atvSpeed *= -0.35;
      }
      // Keep ATV from clipping straight through trees/rocks/cabin
      resolveWorldCollisions(atv.mesh.position);
      const atvGround = getWalkableSurfaceHeight(atv.mesh.position.x, atv.mesh.position.z, atv.mesh.position.y + 0.6);

      // Check if driving fast up one of the 3 Stunt Ramps for BIG AIR launch!
      let onRamp = false;
      for (let i = 0; i < STUNT_RAMPS.length; i++) {
        const rm = STUNT_RAMPS[i];
        const { lx, lz } = worldToLocalXZ(atv.mesh.position.x, atv.mesh.position.z, rm.x, rm.z, rm.rotY);
        if (Math.abs(lx) <= rm.width * 0.52 && Math.abs(lz) <= rm.len * 0.52) {
          onRamp = true;
          if (lz < -rm.len * 0.25 && state.atvSpeed > 8.5 && state.atvVelY < 4) {
            state.atvVelY = Math.min(13.5, state.atvSpeed * 0.56);
            state.atvAirTime = 0.01;
            state.atvJumpStart = new THREE.Vector3(atv.mesh.position.x, atv.mesh.position.y, atv.mesh.position.z);
          }
        }
      }

      if (atv.mesh.position.y > atvGround + 0.15 || state.atvVelY > 0.1) {
        state.atvVelY -= 19.5 * dt;
        atv.mesh.position.y += state.atvVelY * dt;
        state.atvAirTime += dt;
        if (atv.mesh.position.y <= atvGround) {
          atv.mesh.position.y = atvGround;
          if (state.atvAirTime >= 0.55 && state.atvJumpStart) {
            const jDist = Math.hypot(atv.mesh.position.x - state.atvJumpStart.x, atv.mesh.position.z - state.atvJumpStart.z);
            if (jDist >= 9) socket.emit('stuntBonus', { airTime: state.atvAirTime, distance: jDist });
            state.cameraShake = Math.max(state.cameraShake, 0.35);
          }
          state.atvVelY = 0;
          state.atvAirTime = 0;
          state.atvJumpStart = null;
        }
      } else {
        atv.mesh.position.y = THREE.MathUtils.lerp(atv.mesh.position.y, atvGround, Math.min(1, dt * 16));
        state.atvVelY = 0;
        if (!onRamp) { state.atvAirTime = 0; state.atvJumpStart = null; }
      }

      // Align ATV pitch smoothly to hillside slopes or airborne jump angle!
      const fwdH = T.getHeight(atv.mesh.position.x - Math.sin(yawA) * 1.1, atv.mesh.position.z - Math.cos(yawA) * 1.1);
      const backH = T.getHeight(atv.mesh.position.x + Math.sin(yawA) * 1.1, atv.mesh.position.z + Math.cos(yawA) * 1.1);
      const targetPitchA = state.atvAirTime > 0.05
        ? THREE.MathUtils.clamp(state.atvVelY * 0.045, -0.45, 0.45)
        : THREE.MathUtils.clamp(Math.atan2(fwdH - backH, 2.2), -0.45, 0.45);
      atv.mesh.rotation.order = 'YXZ';
      atv.mesh.rotation.x = THREE.MathUtils.lerp(atv.mesh.rotation.x, targetPitchA, Math.min(1, dt * 10));

      atv.data.speed = state.atvSpeed;
      atv.data.steer = state.atvSteer;
      state.pos.set(atv.mesh.position.x, atv.mesh.position.y + 0.52, atv.mesh.position.z);
      state.vel.set(0, 0, 0);
      state.onGround = true;
      horizSpeed = Math.abs(state.atvSpeed);
      state.moveState = 'idle';
      sound.updateAtvEngine(true, Math.abs(state.atvSpeed) / 23.5);

      // Stream vehicle state to multiplayer server (~18Hz)
      const nowAtv = performance.now();
      if (nowAtv - state.lastAtvSend > 55) {
        state.lastAtvSend = nowAtv;
        socket.emit('vehicleSync', {
          id: state.drivingAtvId,
          x: atv.mesh.position.x, y: atv.mesh.position.y, z: atv.mesh.position.z,
          yaw: atv.mesh.rotation.y, speed: state.atvSpeed, steer: state.atvSteer
        });
      }
    } else if (state.inBoat) {
      // === DRIVEABLE EMERALD POND ROWBOAT PHYSICS ===
      sound.updateAtvEngine(false, 0);
      sound.updateZiplineSound(false, 0);
      if (inputForward > 0) pondBoat.speed = Math.min(8.5, pondBoat.speed + 9.0 * dt);
      else if (inputForward < 0) pondBoat.speed = Math.max(-4.5, pondBoat.speed - 8.0 * dt);
      else pondBoat.speed = THREE.MathUtils.lerp(pondBoat.speed, 0, Math.min(1, dt * 2.8));

      pondBoat.yaw -= inputRight * 2.0 * dt;
      const bnx = pondBoat.x - Math.sin(pondBoat.yaw) * pondBoat.speed * dt;
      const bnz = pondBoat.z - Math.cos(pondBoat.yaw) * pondBoat.speed * dt;
      // Stay cleanly inside Emerald Pond water!
      if (T.getHeight(bnx, bnz) < T.WATER_LEVEL - 0.15) {
        pondBoat.x = bnx;
        pondBoat.z = bnz;
      } else {
        pondBoat.speed *= -0.25;
      }
      pondBoat.mesh.position.set(pondBoat.x, T.WATER_LEVEL + 0.04 + Math.sin(elapsed * 2.4) * 0.045, pondBoat.z);
      pondBoat.mesh.rotation.y = pondBoat.yaw;
      if (Math.abs(pondBoat.speed) > 1.2 && Math.random() < dt * 4) spawnWaterRipple(pondBoat.x, pondBoat.z, 0xe0f2fe);
      state.pos.set(pondBoat.x, T.WATER_LEVEL + 0.42, pondBoat.z);
      state.vel.set(0, 0, 0);
      state.onGround = true;
      horizSpeed = Math.abs(pondBoat.speed);
      state.moveState = 'idle';
    } else if (state.inRaft && state.mapId === 'rocky') {
      // === ROCKY MOUNTAIN WHITEWATER RIVER RAFTING PHYSICS ===
      sound.updateAtvEngine(false, 0);
      sound.updateZiplineSound(false, 0);
      whitewaterRaft.boostCooldown = Math.max(0, whitewaterRaft.boostCooldown - dt);
      whitewaterRaft.splashTimer = Math.max(0, whitewaterRaft.splashTimer - dt);

      const ri = T.getRockyRiverInfo ? T.getRockyRiverInfo(whitewaterRaft.x, whitewaterRaft.z) : null;
      const onRiver = !!(ri && ri.dist < ri.width * 1.45 && ri.t < 0.96);

      // Steering & forward/reverse paddling
      whitewaterRaft.yaw -= inputRight * 2.35 * dt;
      const fwdX = -Math.sin(whitewaterRaft.yaw), fwdZ = -Math.cos(whitewaterRaft.yaw);
      const rightX = Math.cos(whitewaterRaft.yaw), rightZ = -Math.sin(whitewaterRaft.yaw);

      const paddleAcc = inputForward > 0 ? 14.5 : (inputForward < 0 ? -10.5 : 0);
      whitewaterRaft.vx += fwdX * paddleAcc * dt;
      whitewaterRaft.vz += fwdZ * paddleAcc * dt;
      // Lateral paddle carving force so you can dodge boulders cleanly!
      if (inputRight !== 0) {
        whitewaterRaft.vx += rightX * inputRight * 7.5 * dt;
        whitewaterRaft.vz += rightZ * inputRight * 7.5 * dt;
      }

      if (onRiver) {
        whitewaterRaft.inLake = false;
        // Authentic downhill whitewater current accelerated by gorge slope!
        const currentSpd = 6.8 + ri.slope * 72.0;
        const curX = ri.tx * currentSpd, curZ = ri.tz * currentSpd;
        const drag = Math.min(1, dt * 1.9);
        whitewaterRaft.vx = THREE.MathUtils.lerp(whitewaterRaft.vx, curX + fwdX * (inputForward > 0 ? 7.5 : (inputForward < 0 ? -4.5 : 0)), drag);
        whitewaterRaft.vz = THREE.MathUtils.lerp(whitewaterRaft.vz, curZ + fwdZ * (inputForward > 0 ? 7.5 : (inputForward < 0 ? -4.5 : 0)), drag);
      } else {
        // Calm Glacial Alpine Lake paddling at bottom of the rapids!
        const lakeDrag = Math.min(1, dt * 2.4);
        whitewaterRaft.vx = THREE.MathUtils.lerp(whitewaterRaft.vx, fwdX * (inputForward > 0 ? 8.5 : (inputForward < 0 ? -4.2 : 0)), lakeDrag);
        whitewaterRaft.vz = THREE.MathUtils.lerp(whitewaterRaft.vz, fwdZ * (inputForward > 0 ? 8.5 : (inputForward < 0 ? -4.2 : 0)), lakeDrag);
        if (whitewaterRaft.runActive && T.getPondFactor(whitewaterRaft.x, whitewaterRaft.z).ratio < 1.15) {
          whitewaterRaft.runActive = false;
          whitewaterRaft.inLake = true;
          const runSec = +((performance.now() - whitewaterRaft.runStartMs) / 1000).toFixed(1);
          if (!whitewaterRaft.bestTimeSec || runSec < whitewaterRaft.bestTimeSec) whitewaterRaft.bestTimeSec = runSec;
          sound.playRapidSplash(1.0);
          spawnWaterRipple(whitewaterRaft.x, whitewaterRaft.z, 0xf0fdff);
          socket.emit('raftRunComplete', { timeSec: runSec, gatesCleared: whitewaterRaft.gatesCleared });
          showScorePopup(`🎉 WHITEWATER RUN COMPLETE! ${runSec}s • ${whitewaterRaft.gatesCleared}/${RIVER_GATES.length} Gates! Press [R] to Shuttle Back to Top!`);
        }
      }

      // Clamp max raft speed & advance position
      const rSpd = Math.hypot(whitewaterRaft.vx, whitewaterRaft.vz);
      if (rSpd > 24) { whitewaterRaft.vx = (whitewaterRaft.vx / rSpd) * 24; whitewaterRaft.vz = (whitewaterRaft.vz / rSpd) * 24; }
      let nx = whitewaterRaft.x + whitewaterRaft.vx * dt;
      let nz = whitewaterRaft.z + whitewaterRaft.vz * dt;

      // Soft riverbank containment OR Glacial Lake shore containment
      const riNext = T.getRockyRiverInfo ? T.getRockyRiverInfo(nx, nz) : null;
      if (riNext && riNext.t < 0.94) {
        const maxLat = Math.max(2.5, riNext.width - 1.55);
        if (Math.abs(riNext.lateral) > maxLat) {
          const sign = riNext.lateral > 0 ? 1 : -1;
          nx = riNext.cx + riNext.rx * sign * maxLat;
          nz = riNext.cz + riNext.rz * sign * maxLat;
          // Push velocity gently back toward channel center
          whitewaterRaft.vx -= riNext.rx * sign * 3.8;
          whitewaterRaft.vz -= riNext.rz * sign * 3.8;
          if (whitewaterRaft.splashTimer <= 0) {
            whitewaterRaft.splashTimer = 0.55;
            sound.playRapidSplash(0.5);
          }
        }
        whitewaterRaft.x = nx;
        whitewaterRaft.z = nz;
      } else if (T.getHeight(nx, nz) < T.WATER_LEVEL - 0.12) {
        whitewaterRaft.x = nx;
        whitewaterRaft.z = nz;
        whitewaterRaft.inLake = true;
      } else {
        whitewaterRaft.vx *= -0.35;
        whitewaterRaft.vz *= -0.35;
      }

      // Slalom Boulder collisions (bouncy inflatable Hypalon rebound + spray!)
      for (let i = 0; i < RIVER_BOULDERS.length; i++) {
        const b = RIVER_BOULDERS[i];
        const dx = whitewaterRaft.x - b.x, dz = whitewaterRaft.z - b.z;
        const d = Math.hypot(dx, dz);
        const minD = b.radius + 1.25;
        if (d > 0.001 && d < minD) {
          const pushX = dx / d, pushZ = dz / d;
          whitewaterRaft.x = b.x + pushX * minD;
          whitewaterRaft.z = b.z + pushZ * minD;
          whitewaterRaft.vx = pushX * 7.5 + whitewaterRaft.vx * 0.35;
          whitewaterRaft.vz = pushZ * 7.5 + whitewaterRaft.vz * 0.35;
          if (whitewaterRaft.splashTimer <= 0) {
            whitewaterRaft.splashTimer = 0.45;
            sound.playRapidSplash(0.95);
            spawnWaterRipple(whitewaterRaft.x, whitewaterRaft.z, 0xf0fdff);
          }
        }
      }

      // Check 6 Whitewater Slalom Buoy Gates!
      if (whitewaterRaft.runActive) {
        for (let i = 0; i < RIVER_GATES.length; i++) {
          const g = RIVER_GATES[i];
          if (g.cleared) continue;
          if (Math.hypot(whitewaterRaft.x - g.x, whitewaterRaft.z - g.z) <= g.radius) {
            g.cleared = true;
            g.mat.color.setHex(0xfde047);
            whitewaterRaft.gatesCleared++;
            sound.playPaddleSplash();
            showScorePopup(`🚩 RAPIDS GATE ${whitewaterRaft.gatesCleared}/${RIVER_GATES.length} CLEARED! (+35 BONUS PTS)`);
          }
        }
      }

      // Compute authentic water surface height, rapids chop & pitch/roll tilt!
      const riCur = T.getRockyRiverInfo ? T.getRockyRiverInfo(whitewaterRaft.x, whitewaterRaft.z) : null;
      const onRivCur = !!(riCur && riCur.dist < riCur.width * 1.45 && riCur.t < 0.96);
      const baseWY = onRivCur ? riCur.waterY : T.WATER_LEVEL;
      const chop = onRivCur ? (Math.sin(elapsed * 7.5 + whitewaterRaft.x * 0.5) * 0.14 + Math.cos(elapsed * 5.2 + whitewaterRaft.z * 0.4) * 0.09) : Math.sin(elapsed * 2.4) * 0.045;
      whitewaterRaft.y = damp(whitewaterRaft.y, baseWY + 0.08 + chop, 18, dt);

      const targetPitch = onRivCur ? -Math.atan(riCur.slope) * 1.35 + Math.sin(elapsed * 6.4) * 0.06 : 0;
      const targetRoll = (inputRight * 0.16) + (onRivCur ? Math.cos(elapsed * 5.8 + whitewaterRaft.z * 0.3) * 0.11 : 0);
      whitewaterRaft.pitch = damp(whitewaterRaft.pitch, targetPitch, 10, dt);
      whitewaterRaft.roll = damp(whitewaterRaft.roll, targetRoll, 10, dt);

      whitewaterRaft.mesh.position.set(whitewaterRaft.x, whitewaterRaft.y, whitewaterRaft.z);
      whitewaterRaft.mesh.rotation.order = 'YXZ';
      whitewaterRaft.mesh.rotation.set(whitewaterRaft.pitch, whitewaterRaft.yaw, whitewaterRaft.roll);

      // Animate paddle dipping & sweeping in sync with steering / paddling!
      if (whitewaterRaft.paddlePivot) {
        const stroking = inputForward !== 0 || inputRight !== 0;
        if (stroking) {
          whitewaterRaft.paddlePhase += dt * 7.5;
          if (inputRight !== 0) whitewaterRaft.paddleSide = inputRight > 0 ? -1 : 1;
          if (Math.sin(whitewaterRaft.paddlePhase) < -0.92 && whitewaterRaft.splashTimer <= 0) {
            whitewaterRaft.splashTimer = 0.42;
            sound.playPaddleSplash();
          }
        }
        whitewaterRaft.paddlePivot.position.x = damp(whitewaterRaft.paddlePivot.position.x, whitewaterRaft.paddleSide * 0.82, 12, dt);
        whitewaterRaft.paddlePivot.rotation.x = stroking ? Math.sin(whitewaterRaft.paddlePhase) * 0.72 : damp(whitewaterRaft.paddlePivot.rotation.x, 0, 8, dt);
        whitewaterRaft.paddlePivot.rotation.z = whitewaterRaft.paddleSide < 0 ? 0.45 : -0.45;
      }

      if (rSpd > 3.5 && Math.random() < dt * (onRivCur ? 8 : 3)) {
        spawnWaterRipple(whitewaterRaft.x, whitewaterRaft.z, 0xf0fdff);
      }
      state.pos.set(whitewaterRaft.x, whitewaterRaft.y + 0.52, whitewaterRaft.z);
      state.vel.set(0, 0, 0);
      state.onGround = true;
      horizSpeed = rSpd;
      state.moveState = 'idle';
    } else if (state.gliding) {
      // === SOARING ALPINE HANG GLIDER PHYSICS ===
      sound.updateAtvEngine(false, 0);
      sound.updateZiplineSound(true, 0.72);
      const glideSpd = inputForward > 0 ? 18.5 : (inputForward < 0 ? 11.5 : 15.2);
      const gx = -Math.sin(state.yaw) * glideSpd + Math.cos(state.yaw) * inputRight * 4.5;
      const gz = -Math.cos(state.yaw) * glideSpd - Math.sin(state.yaw) * inputRight * 4.5;
      state.vel.x = THREE.MathUtils.lerp(state.vel.x, gx, Math.min(1, dt * 4.5));
      state.vel.z = THREE.MathUtils.lerp(state.vel.z, gz, Math.min(1, dt * 4.5));
      state.vel.y = THREE.MathUtils.lerp(state.vel.y, -2.05, Math.min(1, dt * 5.0));

      state.pos.x += state.vel.x * dt;
      state.pos.z += state.vel.z * dt;
      state.pos.y += state.vel.y * dt;
      resolveWorldCollisions(state.pos);

      const floorH = getWalkableSurfaceHeight(state.pos.x, state.pos.z, state.pos.y);
      if (state.pos.y <= floorH) {
        state.pos.y = floorH;
        state.vel.y = 0;
        state.onGround = true;
        state.gliding = false;
        sound.updateZiplineSound(false, 0);
      } else {
        state.onGround = false;
      }
      horizSpeed = Math.hypot(state.vel.x, state.vel.z);
      state.moveState = 'jump';
    } else {
      sound.updateAtvEngine(false, 0);
      sound.updateZiplineSound(false, 0);
      const bootsMult = state.ownedItems.includes('boots') ? 1.22 : 1.0;
      let moveSpeed = 6.6 * bootsMult;
      if (wantsSprint) moveSpeed = 11.4 * bootsMult;
      else if (state.crouching) moveSpeed = 3.2 * bootsMult;
      else if (state.aiming || state.bowDrawing) moveSpeed = 3.6 * bootsMult;
      if (inShallowWater) moveSpeed *= 0.62;

      let moveX = -Math.sin(state.yaw) * inputForward + Math.cos(state.yaw) * inputRight;
      let moveZ = -Math.cos(state.yaw) * inputForward - Math.sin(state.yaw) * inputRight;
      const moveLen = Math.hypot(moveX, moveZ);
      if (moveLen > 0) { moveX = (moveX / moveLen) * moveSpeed; moveZ = (moveZ / moveLen) * moveSpeed; }

      const accel = state.onGround ? 14 : 4.5;
      state.vel.x = THREE.MathUtils.lerp(state.vel.x, moveX, Math.min(1, dt * accel));
      state.vel.z = THREE.MathUtils.lerp(state.vel.z, moveZ, Math.min(1, dt * accel));
      state.vel.y -= 22.0 * dt;

      state.pos.x += state.vel.x * dt;
      state.pos.z += state.vel.z * dt;
      state.pos.y += state.vel.y * dt;

      resolveWorldCollisions(state.pos);

      const floorH = getWalkableSurfaceHeight(state.pos.x, state.pos.z, state.pos.y);
      if (state.pos.y <= floorH) { state.pos.y = floorH; state.vel.y = 0; state.onGround = true; }

      if (state.fishingState !== 'idle' && Math.hypot(state.pos.x - state.bobberPos.x, state.pos.z - state.bobberPos.z) > 25) {
        cancelFishing();
      }

      horizSpeed = Math.hypot(state.vel.x, state.vel.z);
      state.moveState = !state.onGround ? 'jump' : (horizSpeed > 8.2 ? 'run' : (horizSpeed > 0.6 ? 'walk' : 'idle'));

      if (state.onGround && horizSpeed > 1.0) {
        state.bobPhase += dt * (wantsSprint ? 13 : 8.5);
        state.stepAccum += dt * (wantsSprint ? 3.1 : 1.9);
        if (state.stepAccum >= 1) { state.stepAccum = 0; sound.playFootstep(inShallowWater); }
      }

      // Check Steaming Alpine Thermal Geysers (18m sky launch!)
      if (state.geyserCooldown > 0) state.geyserCooldown -= dt;
      else {
        for (let i = 0; i < GEYSERS.length; i++) {
          const gs = GEYSERS[i];
          if (Math.hypot(state.pos.x - gs.x, state.pos.z - gs.z) <= 1.85 && Math.abs(state.pos.y - gs.y) <= 1.5) {
            state.vel.y = 18.2;
            state.onGround = false;
            state.geyserCooldown = 1.4;
            sound.playGeyserLaunch();
            showScorePopup(`💦 ${gs.name.toUpperCase()} BOOST!`);
            for (let k = 0; k < 12; k++) {
              const sp = new THREE.Mesh(gunSmokeGeo, new THREE.MeshBasicMaterial({ color: 0xbae6fd, transparent: true, opacity: 0.72, depthWrite: false }));
              sp.position.set(gs.x + (Math.random() - 0.5) * 1.1, gs.y + 0.9, gs.z + (Math.random() - 0.5) * 1.1);
              scene.add(sp);
              impactParticles.push({ mesh: sp, vel: new THREE.Vector3((Math.random() - 0.5) * 3, 9 + Math.random() * 8, (Math.random() - 0.5) * 3), life: 0.95, maxLife: 0.95, isBlood: false });
            }
            break;
          }
        }
      }
    }

    // Animate 200-Bird Sky Migration Flocks (5 V-formations soaring across the 880x880 valley!) + 30 Butterflies!
    if (migBodyInst) {
      let nearestFlockDist = Infinity;
      for (let f = 0; f < migrationFlocks.length; f++) {
        const fl = migrationFlocks[f];
        fl.x += Math.sin(fl.yaw) * fl.speed * dt;
        fl.z += Math.cos(fl.yaw) * fl.speed * dt;
        if (fl.x > 460) fl.x = -460; else if (fl.x < -460) fl.x = 460;
        if (fl.z > 460) fl.z = -460; else if (fl.z < -460) fl.z = 460;
        const dP = Math.hypot(fl.x - state.pos.x, fl.z - state.pos.z);
        if (dP < nearestFlockDist) nearestFlockDist = dP;
      }
      if (nearestFlockDist < 95) {
        migHonkTimer -= dt;
        if (migHonkTimer <= 0) {
          migHonkTimer = 7.5 + Math.random() * 5.0;
          sound.playGeeseMigration();
        }
      }
      if (perfFrame % 2 === 0) {
        for (let i = 0; i < migrationBirds.length; i++) {
          const mb = migrationBirds[i];
          if (!mb.alive) {
            mb.respawnTimer -= dt * 2;
            if (mb.respawnTimer <= 0) mb.alive = true;
            dummy.position.set(0, -200, 0); dummy.scale.setScalar(0.001); dummy.updateMatrix();
            migBodyInst.setMatrixAt(i, dummy.matrix);
            migLeftWingInst.setMatrixAt(i, dummy.matrix);
            migRightWingInst.setMatrixAt(i, dummy.matrix);
            continue;
          }
          const fl = migrationFlocks[mb.flockIdx];
          const cy = Math.cos(fl.yaw), sy = Math.sin(fl.yaw);
          const wx = fl.x + mb.localX * cy + mb.localZ * sy;
          const wz = fl.z - mb.localX * sy + mb.localZ * cy;
          const wy = fl.alt + mb.localY + Math.sin(elapsed * 1.4 + mb.phase) * 1.1;
          mb.wx = wx; mb.wy = wy; mb.wz = wz;

          const flap = Math.sin(elapsed * mb.flapSpd + mb.phase) * 0.58;
          dummy.position.set(wx, wy, wz);
          dummy.rotation.order = 'YXZ';
          dummy.rotation.set(0, fl.yaw, 0);
          dummy.scale.setScalar(1.0);
          dummy.updateMatrix();
          migBodyInst.setMatrixAt(i, dummy.matrix);

          dummy.rotation.set(0, fl.yaw, flap);
          dummy.updateMatrix();
          migLeftWingInst.setMatrixAt(i, dummy.matrix);

          dummy.rotation.set(0, fl.yaw, -flap);
          dummy.updateMatrix();
          migRightWingInst.setMatrixAt(i, dummy.matrix);
        }
        migBodyInst.instanceMatrix.needsUpdate = true;
        migLeftWingInst.instanceMatrix.needsUpdate = true;
        migRightWingInst.instanceMatrix.needsUpdate = true;
      }
    }
    if (butterflyInst) {
      for (let i = 0; i < butterflies.length; i++) {
        const bf = butterflies[i];
        const bx = bf.baseX + Math.sin(elapsed * 0.7 + bf.phase) * bf.rad;
        const bz = bf.baseZ + Math.cos(elapsed * 0.55 + bf.phase) * bf.rad;
        const by = T.getHeight(bx, bz) + 1.3 + Math.sin(elapsed * 3.8 + bf.phase) * 0.45;
        dummy.position.set(bx, by, bz);
        dummy.rotation.set(0.3, elapsed * 1.5 + bf.phase, Math.sin(elapsed * 22 + bf.phase) * 0.85);
        dummy.scale.setScalar(1.0);
        dummy.updateMatrix();
        butterflyInst.setMatrixAt(i, dummy.matrix);
      }
      butterflyInst.instanceMatrix.needsUpdate = true;
    }

    // Ambient Waterfall scroll, Wild Horse herd roaming, Hot Air Balloon tether, Off-Road Race Checkpoints & Camera HUD!
    if (!state.grappleTarget) grappleLine.visible = false;
    if (waterfallMesh && waterfallMesh.material.map) {
      waterfallMesh.material.map.offset.y = (elapsed * 0.85) % 1;
    }
    if (!state.inBalloon) {
      const bG = T.getHeight(hotAirBalloon.x, hotAirBalloon.z);
      if (hotAirBalloon.y > bG + 0.1) hotAirBalloon.y = Math.max(bG, hotAirBalloon.y - 3.5 * dt);
      hotAirBalloon.mesh.position.set(hotAirBalloon.x, hotAirBalloon.y + Math.sin(elapsed * 1.4) * 0.12, hotAirBalloon.z);
      hotAirBalloon.flame.scale.setScalar(0.32 + Math.sin(elapsed * 8) * 0.06);
    }
    // Animate all 3 Wild Horses (roaming peacefully when unmounted + galloping leg animation!)
    for (let i = 0; i < wildHorses.length; i++) {
      const h = wildHorses[i];
      if (i !== state.ridingHorseIdx) {
        h.wanderTimer -= dt;
        const dx = h.targetX - h.x, dz = h.targetZ - h.z;
        if (Math.hypot(dx, dz) < 2.2 || h.wanderTimer <= 0) {
          h.wanderTimer = 4 + Math.random() * 5;
          const a = Math.random() * Math.PI * 2;
          const tx = THREE.MathUtils.clamp(h.x + Math.cos(a) * 32, -340, 340);
          const tz = THREE.MathUtils.clamp(h.z + Math.sin(a) * 32, -340, 340);
          if (!T.isWater(tx, tz, 1.0)) { h.targetX = tx; h.targetZ = tz; }
          h.speed = 0;
        } else {
          const desired = Math.atan2(-dx, -dz);
          h.yaw += Math.atan2(Math.sin(desired - h.yaw), Math.cos(desired - h.yaw)) * Math.min(1, dt * 3.5);
          h.speed = 2.6;
          const nx = h.x - Math.sin(h.yaw) * h.speed * dt;
          const nz = h.z - Math.cos(h.yaw) * h.speed * dt;
          if (!T.isWater(nx, nz, 0.8)) { h.x = nx; h.z = nz; }
        }
        h.y = T.getHeight(h.x, h.z);
        h.mesh.position.set(h.x, h.y, h.z);
        h.mesh.rotation.y = h.yaw;
      }
      const spdAbs = Math.abs(h.speed || 0);
      h.smoothSpd = damp(h.smoothSpd || 0, spdAbs, 8, dt);
      const hMove = THREE.MathUtils.clamp((h.smoothSpd - 0.15) / 1.5, 0, 1);
      const hGallop = THREE.MathUtils.clamp((h.smoothSpd - 5) / 6, 0, 1);
      h.animPhase = ((h.animPhase || 0) + dt * THREE.MathUtils.lerp(7.5, 14, hGallop) * (0.3 + 0.7 * hMove)) % (Math.PI * 200);
      const sw = Math.sin(h.animPhase) * THREE.MathUtils.lerp(0.42, 0.72, hGallop) * hMove;
      h.legs[0].rotation.x = damp(h.legs[0].rotation.x, sw, 16, dt);
      h.legs[1].rotation.x = damp(h.legs[1].rotation.x, THREE.MathUtils.lerp(-sw, sw * 0.85, hGallop), 16, dt);
      h.legs[2].rotation.x = damp(h.legs[2].rotation.x, -sw, 16, dt);
      h.legs[3].rotation.x = damp(h.legs[3].rotation.x, THREE.MathUtils.lerp(sw, -sw * 0.85, hGallop), 16, dt);
      h.tail.rotation.z = Math.sin(elapsed * 4 + i) * 0.16;
    }

    // Off-Road ATV / Horse Race Track Checkpoint Detection + Live Stopwatch HUD!
    const raceHudEl = document.getElementById('race-hud');
    const raceTimerEl = document.getElementById('race-timer');
    const raceCpEl = document.getElementById('race-cp');
    const activeCp = RACE_CHECKPOINTS[state.raceNextCp % RACE_CHECKPOINTS.length];
    if (activeCp && Math.hypot(state.pos.x - activeCp.x, state.pos.z - activeCp.z) <= 6.2) {
      if (!state.raceActive && state.raceNextCp === 0) {
        state.raceActive = true;
        state.raceStartMs = performance.now();
        state.raceNextCp = 1;
        sound.playCheckpointChime(false);
        showScorePopup('🏁 OFF-ROAD RACE STARTED! Follow Yellow Rings on Radar (1/6)');
      } else if (state.raceActive) {
        if (state.raceNextCp === RACE_CHECKPOINTS.length) {
          const lapSec = (performance.now() - state.raceStartMs) / 1000;
          state.raceActive = false;
          state.raceNextCp = 0;
          socket.emit('raceComplete', { time: lapSec });
        } else {
          state.raceNextCp++;
          sound.playCheckpointChime(false);
          showScorePopup(`🏁 CHECKPOINT ${state.raceNextCp}/${RACE_CHECKPOINTS.length}!`);
        }
      }
    }
    if (raceHudEl) {
      raceHudEl.classList.toggle('hidden', !state.raceActive);
      if (state.raceActive && raceTimerEl && raceCpEl) {
        raceTimerEl.textContent = `${((performance.now() - state.raceStartMs) / 1000).toFixed(1)}s`;
        raceCpEl.textContent = `${state.raceNextCp}/${RACE_CHECKPOINTS.length}`;
      }
    }

    // DSLR Camera Viewfinder Overlay when holding Slot 8 Camera
    const camOv = document.getElementById('camera-overlay');
    if (camOv) camOv.classList.toggle('hidden', state.weapon !== 'camera' || state.cameraMode !== 'fp' || !!state.drivingAtvId);

    // Ambient Geyser Steam Puffs, Idle Rowboat Bobbing, Glider Wing, Hunting Dog, Clay Skeets, Chests & Sky Fireworks!
    gliderMesh.visible = !!state.gliding;
    if (state.gliding) {
      gliderMesh.position.set(state.pos.x, state.pos.y + 1.45, state.pos.z);
      gliderMesh.rotation.order = 'YXZ';
      gliderMesh.rotation.y = state.yaw;
      gliderMesh.rotation.x = -0.1;
      gliderMesh.rotation.z = THREE.MathUtils.lerp(gliderMesh.rotation.z, -inputRight * 0.28, Math.min(1, dt * 6));
    }

    // Loyal Hunting Dog Companion AI (follows you, sniffs out Chests & Trophy Game, wags tail!)
    if (huntingDog.active) {
      let targetX = state.pos.x + Math.cos(state.yaw) * 2.2 + Math.sin(state.yaw) * 1.4;
      let targetZ = state.pos.z - Math.sin(state.yaw) * 2.2 + Math.cos(state.yaw) * 1.4;
      let pointingInteresting = false;
      // Sniff for nearby Treasure Chest within 36m!
      for (const c of chestsMap.values()) {
        if (c.data.alive && Math.hypot(state.pos.x - c.data.x, state.pos.z - c.data.z) <= 36) {
          targetX = c.data.x; targetZ = c.data.z; pointingInteresting = true; break;
        }
      }
      const dxD = targetX - huntingDog.pos.x;
      const dzD = targetZ - huntingDog.pos.z;
      const dDog = Math.hypot(dxD, dzD);
      if (dDog > 42) {
        huntingDog.pos.set(state.pos.x - Math.sin(state.yaw) * 2.5, state.pos.y, state.pos.z - Math.cos(state.yaw) * 2.5);
      } else if (dDog > (pointingInteresting ? 2.2 : 1.8)) {
        const dSpd = dDog > 8 ? 11.5 : 6.4;
        huntingDog.yaw = dampAngle(huntingDog.yaw, Math.atan2(dxD, dzD), 9.5, dt);
        const nx = huntingDog.pos.x + (dxD / dDog) * dSpd * dt;
        const nz = huntingDog.pos.z + (dzD / dDog) * dSpd * dt;
        if (!T.isWater(nx, nz, 0.2)) { huntingDog.pos.x = nx; huntingDog.pos.z = nz; }
        huntingDog.speed = dSpd;
      } else {
        huntingDog.speed = 0;
        if (pointingInteresting) {
          huntingDog.barkTimer -= dt;
          if (huntingDog.barkTimer <= 0) {
            huntingDog.barkTimer = 4.2;
            sound.playDogBark();
            addRadarPing(targetX, targetZ, '#fde047');
          }
        }
      }
      huntingDog.pos.y = damp(huntingDog.pos.y, T.getHeight(huntingDog.pos.x, huntingDog.pos.z), 18, dt);
      huntingDog.mesh.position.copy(huntingDog.pos);
      huntingDog.mesh.rotation.y = huntingDog.yaw;
      huntingDog.smoothSpd = damp(huntingDog.smoothSpd || 0, huntingDog.speed, 9, dt);
      const dogMove = THREE.MathUtils.clamp((huntingDog.smoothSpd - 0.15) / 2.2, 0, 1);
      huntingDog.animPhase = ((huntingDog.animPhase || 0) + dt * THREE.MathUtils.lerp(6, 14, dogMove)) % (Math.PI * 200);
      const legSw = Math.sin(huntingDog.animPhase) * 0.65 * dogMove;
      huntingDog.legs[0].rotation.x = damp(huntingDog.legs[0].rotation.x, legSw, 16, dt);
      huntingDog.legs[1].rotation.x = damp(huntingDog.legs[1].rotation.x, -legSw, 16, dt);
      huntingDog.legs[2].rotation.x = damp(huntingDog.legs[2].rotation.x, -legSw, 16, dt);
      huntingDog.legs[3].rotation.x = damp(huntingDog.legs[3].rotation.x, legSw, 16, dt);
      if (huntingDog.tail) huntingDog.tail.rotation.z = Math.sin(elapsed * (pointingInteresting ? 18 : 10)) * 0.45;
    }

    // Treasure Chest floating golden shimmer
    for (const c of chestsMap.values()) {
      if (c.data.alive && c.mesh.userData.shimmer) {
        c.mesh.userData.shimmer.rotation.y += dt * 2.5;
        c.mesh.userData.shimmer.position.y = 1.15 + Math.sin(elapsed * 3.5) * 0.14;
      }
    }

    // Flying Clay Pigeon Skeet Discs
    for (let i = clayDiscs.length - 1; i >= 0; i--) {
      const cd = clayDiscs[i];
      cd.life -= dt;
      cd.vel.y -= 9.8 * dt;
      cd.mesh.position.addScaledVector(cd.vel, dt);
      cd.mesh.rotation.y += dt * 16;
      cd.mesh.rotation.z = 0.28;
      if (cd.life <= 0 || cd.mesh.position.y <= T.getHeight(cd.mesh.position.x, cd.mesh.position.z)) {
        scene.remove(cd.mesh);
        clayDiscs.splice(i, 1);
      }
    }

    if (!state.inBoat) {
      pondBoat.mesh.position.set(pondBoat.x, T.WATER_LEVEL + 0.04 + Math.sin(elapsed * 2.2) * 0.04, pondBoat.z);
    }
    // Animate Rocky Mountain Whitewater River flowing texture, 120 GPU-instanced foam crests & moored raft!
    if (state.mapId === 'rocky') {
      if (riverWaterTex) riverWaterTex.offset.y -= dt * 1.45;
      if (riverFoamInst && T.getRockyRiverSamples && perfFrame % 2 === 0 && (state.inRaft || Math.hypot(state.pos.x - 155, state.pos.z - 15) < 250)) {
        const rSamps = T.getRockyRiverSamples();
        const maxIdx = rSamps.length - 1;
        for (let i = 0; i < riverFoamItems.length; i++) {
          const fm = riverFoamItems[i];
          fm.t = (fm.t + fm.speed * dt * 2) % 1.0;
          const fIdx = fm.t * maxIdx;
          const i0 = Math.floor(fIdx), i1 = Math.min(maxIdx, i0 + 1), frac = fIdx - i0;
          const s0 = rSamps[i0], s1 = rSamps[i1];
          const sx = s0.x + (s1.x - s0.x) * frac;
          const sy = s0.y + (s1.y - s0.y) * frac;
          const sz = s0.z + (s1.z - s0.z) * frac;
          const sw = s0.width + (s1.width - s0.width) * frac;
          const rx = -(s0.tz + (s1.tz - s0.tz) * frac), rz = (s0.tx + (s1.tx - s0.tx) * frac);
          const wx = sx + rx * sw * fm.latFrac * 0.56;
          const wz = sz + rz * sw * fm.latFrac * 0.56;
          const bob = Math.sin(elapsed * 6.5 + fm.phase) * 0.07;
          dummy.position.set(wx, sy + 0.08 + bob, wz);
          dummy.rotation.set(0, Math.atan2(s0.tx, s0.tz), 0);
          const sc = fm.scale * (0.75 + 0.25 * Math.sin(elapsed * 5 + fm.phase));
          dummy.scale.set(sc, sc * 0.65, sc);
          dummy.updateMatrix();
          riverFoamInst.setMatrixAt(i, dummy.matrix);
        }
        riverFoamInst.instanceMatrix.needsUpdate = true;
      }
      if (!state.inRaft) {
        whitewaterRaft.mesh.position.set(whitewaterRaft.x, whitewaterRaft.y + Math.sin(elapsed * 3.1) * 0.06, whitewaterRaft.z);
      }
    }
    for (let i = 0; i < GEYSERS.length; i++) {
      const gs = GEYSERS[i];
      gs.mistTimer -= dt;
      if (gs.mistTimer <= 0) {
        gs.mistTimer = 0.45;
        const gdx = gs.x - state.pos.x, gdz = gs.z - state.pos.z;
        if (gdx * gdx + gdz * gdz < 85 * 85) {
          const m = new THREE.Mesh(gunSmokeGeo, new THREE.MeshBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.4, depthWrite: false }));
          m.position.set(gs.x + (Math.random() - 0.5) * 0.7, gs.y + 0.75, gs.z + (Math.random() - 0.5) * 0.7);
          scene.add(m);
          gunSmokePuffs.push({ mesh: m, vel: new THREE.Vector3((Math.random() - 0.5) * 0.4, 3.2 + Math.random() * 1.8, (Math.random() - 0.5) * 0.4), life: 1.1, maxLife: 1.1 });
        }
      }
    }
    for (let i = fireworks.length - 1; i >= 0; i--) {
      const fw = fireworks[i];
      fw.fuse -= dt;
      fw.pos.addScaledVector(fw.vel, dt);
      fw.vel.y -= 6.5 * dt;
      fw.mesh.position.copy(fw.pos);
      if (Math.random() < dt * 24) {
        const tr = new THREE.Mesh(gunSmokeGeo, new THREE.MeshBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.65, depthWrite: false }));
        tr.scale.setScalar(0.5); tr.position.copy(fw.pos); scene.add(tr);
        impactParticles.push({ mesh: tr, vel: new THREE.Vector3((Math.random() - 0.5) * 1.2, -1.5, (Math.random() - 0.5) * 1.2), life: 0.35, maxLife: 0.35, isBlood: false });
      }
      if (fw.fuse <= 0) {
        scene.remove(fw.mesh);
        sound.playFireworkBurst(state.pos.distanceTo(fw.pos));
        for (let s = 0; s < 34; s++) {
          const col = fw.colors[s % fw.colors.length];
          const star = new THREE.Mesh(gunSmokeGeo, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 1.0 }));
          star.scale.setScalar(1.35);
          star.position.copy(fw.pos);
          scene.add(star);
          const theta = Math.random() * Math.PI * 2;
          const phi = Math.acos(2 * Math.random() - 1);
          const spd = 7.5 + Math.random() * 9.5;
          impactParticles.push({
            mesh: star,
            vel: new THREE.Vector3(Math.sin(phi) * Math.cos(theta) * spd, Math.cos(phi) * spd + 3.5, Math.sin(phi) * Math.sin(theta) * spd),
            life: 1.35 + Math.random() * 0.5, maxLife: 1.85, isBlood: false
          });
        }
        fireworks.splice(i, 1);
      }
    }

    // Animate all ATVs (wheel spin, steering pivots & smooth velocity-guided remote interpolation!)
    const isDark = Math.sin((state.worldTime - 0.25) * Math.PI * 2) < 0.15;
    for (const v of vehiclesMap.values()) {
      if (v.data.id !== state.drivingAtvId) {
        const ageSec = Math.min(0.14, Math.max(0, (performance.now() - (v.lastNetMs || 0)) / 1000));
        _extrapTmp.copy(v.targetPos);
        if (v.velEst) _extrapTmp.addScaledVector(v.velEst, ageSec);
        dampVec3(v.mesh.position, _extrapTmp, 13, dt);
        v.mesh.rotation.y = dampAngle(v.mesh.rotation.y, v.targetYaw, 12, dt);
      }
      const wSpin = -(v.data.speed || 0) * dt * 2.6;
      v.wheels.forEach(w => { w.rotation.x += wSpin; });
      v.frontSteerPivots.forEach(p => { p.rotation.y = damp(p.rotation.y, v.data.steer || 0, 14, dt); });
    }

    // Animate Swinging Shooting Range Steel Targets & Explosion Shockwaves
    for (let i = 0; i < shootingTargets.length; i++) {
      const st = shootingTargets[i];
      st.swingVel += (-st.swingAngle * 28 - st.swingVel * 3.8) * dt;
      st.swingAngle += st.swingVel * dt;
      st.pivot.rotation.x = st.swingAngle;
    }
    let activeExplosionFlash = 0;
    for (let i = explosions.length - 1; i >= 0; i--) {
      const ex = explosions[i];
      ex.life -= dt;
      const prog = 1 - Math.max(0, ex.life / ex.maxLife);
      ex.shock.scale.setScalar(1 + prog * 9.5);
      ex.shock.material.opacity = Math.max(0, (1 - prog) * 0.82);
      activeExplosionFlash = Math.max(activeExplosionFlash, (1 - prog) * 14);
      if (ex.life <= 0) {
        scene.remove(ex.shock);
        explosions.splice(i, 1);
      }
    }
    if (activeExplosionFlash > 0) {
      dynamicFxLight.intensity = activeExplosionFlash;
    } else if (state.drivingAtvId && vehiclesMap.has(state.drivingAtvId) && isDark) {
      const atv = vehiclesMap.get(state.drivingAtvId);
      const yawA = atv.mesh.rotation.y;
      dynamicFxLight.color.setHex(0xfff4c2);
      dynamicFxLight.position.set(atv.mesh.position.x - Math.sin(yawA) * 2.2, atv.mesh.position.y + 1.2, atv.mesh.position.z - Math.cos(yawA) * 2.2);
      dynamicFxLight.intensity = 4.2;
    } else {
      dynamicFxLight.intensity = 0;
    }

    state.recoilPitch = THREE.MathUtils.lerp(state.recoilPitch, 0, Math.min(1, dt * 9));
    state.recoilZ = THREE.MathUtils.lerp(state.recoilZ, 0, Math.min(1, dt * 11));
    state.swayX = THREE.MathUtils.lerp(state.swayX, 0, Math.min(1, dt * 8));
    state.swayY = THREE.MathUtils.lerp(state.swayY, 0, Math.min(1, dt * 8));
    state.cameraShake = Math.max(0, state.cameraShake - dt * 1.4);

    const aimTarget = (state.aiming || (state.weapon === 'bow' && state.bowDrawing)) && !state.reloading ? 1 : 0;
    state.aimFactor = THREE.MathUtils.lerp(state.aimFactor, aimTarget, Math.min(1, dt * 11));

    const def = WEAPONS[state.weapon];
    const targetFov = state.inTurret
      ? THREE.MathUtils.lerp(72, 9.5, state.aimFactor)
      : (state.cameraMode === 'fp'
        ? THREE.MathUtils.lerp(72, def.scopeFov || 50, state.aimFactor)
        : THREE.MathUtils.lerp(72, 44, state.aimFactor));
    if (Math.abs(camera.fov - targetFov) > 0.05) { camera.fov = targetFov; camera.updateProjectionMatrix(); }

    const showScope = (state.inTurret || (state.cameraMode === 'fp' && (state.weapon === 'rifle' || state.weapon === 'sniper'))) && state.aimFactor > 0.72;
    scopeOverlay.classList.toggle('hidden', !showScope);
    crosshairEl.classList.toggle('hidden', showScope);
    crosshairEl.classList.toggle('moving', horizSpeed > 2.5 || !state.onGround);
    crosshairEl.classList.toggle('crouching', state.crouching);

    // Live Rangefinder inside Scope!
    if (showScope) {
      state.rangeTimer = (state.rangeTimer || 0) - dt;
      if (state.rangeTimer <= 0) {
        state.rangeTimer = 0.12;
        const rf = castRayForShot(0, 0, state.inTurret ? 1600 : 320);
        let tag = '';
        if (rf.hitPlayerId && remotePlayers.has(rf.hitPlayerId)) tag = ` • ⚔ ${remotePlayers.get(rf.hitPlayerId).name.toUpperCase()}`;
        else if (rf.hitOutlawId && outlawsMap.has(rf.hitOutlawId)) tag = ` • ☠ ${outlawsMap.get(rf.hitOutlawId).name.toUpperCase()}`;
        else if (rf.hitAnimalId && animalsMap.has(rf.hitAnimalId)) tag = ` • ${animalsMap.get(rf.hitAnimalId).species.toUpperCase()}`;
        else if (typeof rf.hitMigIdx === 'number') tag = ' • 🦆 MIGRATION';
        const prefix = state.inTurret ? 'MG OPTIC 8.0x • ∞ RANGE' : def.zoomLabel.split('•')[0].trim();
        scopeRangeEl.textContent = `${prefix} • ${Math.round(rf.distance)}m${tag}`;
      }
    }

    // Universal Context Interact Prompt (Balloon / Horse / Glider / ATV / Boat / Zipline / Chest / Skeet / Campfire / Supply Drop)
    let interactText = '';
    if (state.inTurret) {
      if (performance.now() - (state.turretMountAt || 0) < 2800) {
        interactText = '🔫 HEAVY MG MOUNTED • HOLD [LMB] 0ms RELOAD • [L-SHIFT / RMB] 8x Scope • [E] Dismount';
      }
    }
    else if (state.inBalloon) interactText = `🎈 ALTITUDE ${Math.round(hotAirBalloon.y - T.getHeight(hotAirBalloon.x, hotAirBalloon.z))}m • Hold [Space] Burner • [C] Descend • [E] Jump Out`;
    else if (state.ridingHorseIdx >= 0) interactText = `🐴 RIDING ${wildHorses[state.ridingHorseIdx].name.toUpperCase()} • [WASD] Gallop • [Space] Jump • [E] Dismount`;
    else if (state.gliding) interactText = '🪂 HANG GLIDING • Steer with Mouse • [Space] Fold Glider';
    else if (state.zipline) interactText = '⚡ Press [E] to Drop Off Zipline';
    else if (state.inBoat) interactText = '🚣 [WASD] Paddle Rowboat • Equip [6] Rod to Fish • [E] Exit to Dock';
    else if (state.inRaft) {
      const mph = Math.round(Math.hypot(whitewaterRaft.vx, whitewaterRaft.vz) * 2.2);
      const sec = whitewaterRaft.runActive ? ((performance.now() - whitewaterRaft.runStartMs) / 1000).toFixed(1) + 's • ' : '';
      const cls = whitewaterRaft.inLake ? 'GLACIAL LAKE' : (mph >= 26 ? 'CLASS IV RAPIDS' : 'CLASS III RAPIDS');
      interactText = `🛶 ${cls} • ${mph} MPH • ${sec}Gates ${whitewaterRaft.gatesCleared}/${RIVER_GATES.length} • [WASD] Paddle • [Space] Surge • [R] Top • [E] Exit`;
    }
    else if (state.drivingAtvId) interactText = `🏍 ${Math.round(Math.abs(state.atvSpeed) * 2.2)} MPH • [WASD] Drive • Hit Yellow Ramps or Start Race! • [E] Dismount`;
    else {
      const nearShop = Math.hypot(state.pos.x - TRADING_POST.x, state.pos.z - TRADING_POST.z) <= 4.6;
      const nearTurret = findNearbyMgTurret();
      const nearRaftShuttle = state.mapId === 'rocky' && Math.hypot(state.pos.x - RAFT_SHUTTLE_POS.x, state.pos.z - RAFT_SHUTTLE_POS.z) <= 5.0;
      const nearRaftPutIn = state.mapId === 'rocky' && Math.hypot(state.pos.x - RAFT_PUTIN_POS.x, state.pos.z - RAFT_PUTIN_POS.z) <= 7.5;
      const nearRaft = state.mapId === 'rocky' && Math.hypot(state.pos.x - whitewaterRaft.x, state.pos.z - whitewaterRaft.z) <= 6.2;
      const nearBalloon = Math.hypot(state.pos.x - hotAirBalloon.x, state.pos.z - hotAirBalloon.z) <= 4.2 && Math.abs(state.pos.y - hotAirBalloon.y) <= 3.5;
      const nearHorse = wildHorses.find(h => Math.hypot(state.pos.x - h.x, state.pos.z - h.z) <= 4.4);
      const nearAtv = findNearbyAtv(5.4);
      const nearBoat = Math.hypot(state.pos.x - pondBoat.x, state.pos.z - pondBoat.z) <= 5.5;
      const nearZip = findNearbyZipline();
      let nearChest = null;
      for (const c of chestsMap.values()) { if (c.data.alive && Math.hypot(state.pos.x - c.data.x, state.pos.z - c.data.z) <= 5.2) { nearChest = c; break; } }
      const nearSkeet = Math.hypot(state.pos.x - SKEET_MACHINE.x, state.pos.z - SKEET_MACHINE.z) <= 5.0;
      const nearCrate = !!(supplyCrateData && supplyCrateData.landed && Math.hypot(state.pos.x - supplyCrateData.x, state.pos.z - supplyCrateData.z) <= 6.2);
      const cf = worldObjects.campfire;
      const nearFire = Math.hypot(state.pos.x - cf.x, state.pos.z - cf.z) <= 4.8 || Math.hypot(state.pos.x - cabinInfo.x, state.pos.z - cabinInfo.z) <= 5.2;
      if (nearTurret) interactText = '🔫 Press [E] to Mount Heavy Machine Gun! (0ms Reload • Infinite Belt)';
      else if (nearRaftShuttle) interactText = '🛶 Press [E] for Instant Shuttle to Rocky Mountain Whitewater Rapids!';
      else if (nearRaftPutIn) interactText = '🛶 Press [E] to Launch Inflatable Raft Down Whitewater Rapids!';
      else if (nearRaft) interactText = '🛶 Press [E] to Board Rocky Mountain Whitewater Raft!';
      else if (nearShop) interactText = '🏕 Press [E] or [O] to Open Outfitter Trading Post Shop!';
      else if (nearBalloon) interactText = '🎈 Press [E] to Board Hot Air Balloon!';
      else if (nearHorse) interactText = `🐴 Press [E] to Mount ${nearHorse.name}!`;
      else if (nearAtv) interactText = `🏍 Press [E] to Drive ${nearAtv.data.name}`;
      else if (nearBoat) interactText = '🚣 Press [E] to Paddle Emerald Pond Rowboat!';
      else if (nearZip) interactText = `⚡ Press [E] to Ride ${nearZip.name}`;
      else if (nearChest) interactText = '💰 Press [E] to Open Golden Treasure Chest! (+200 pts, +100 Wood)';
      else if (nearSkeet) interactText = '🟠 Press [E] to Launch 3 Flying Clay Skeets! (Grab [2] Shotgun!)';
      else if (nearCrate) interactText = '📦 Press [E] to Loot Supply Drop! (+300 pts, +150 Wood, Traps & Medkits)';
      else if (nearFire) interactText = '🔥 Press [E] to Roast Snack (+35 HP) • Press [Y] for Campfire Guitar!';
      else if (!state.onGround && state.pos.y > getWalkableSurfaceHeight(state.pos.x, state.pos.z, state.pos.y) + 2.0) {
        interactText = '🪂 Press [Space] to Deploy Hang Glider!';
      }
    }
    if (interactText) {
      cratePromptEl.textContent = interactText;
      cratePromptEl.classList.remove('hidden');
    } else {
      cratePromptEl.classList.add('hidden');
    }

    const breathX = showScope ? Math.sin(elapsed * 1.4) * 0.0018 : 0;
    const breathY = showScope ? Math.cos(elapsed * 2.1) * 0.0022 : 0;
    const shakeX = state.cameraShake > 0 ? (Math.random() - 0.5) * state.cameraShake * 0.14 : 0;
    const shakeY = state.cameraShake > 0 ? (Math.random() - 0.5) * state.cameraShake * 0.14 : 0;
    const effectivePitch = Math.max(-1.45, Math.min(1.45, state.pitch + state.recoilPitch + breathY + shakeY));
    const effectiveYaw = state.yaw + breathX + shakeX;
    state.smoothEyeHeight = damp(state.smoothEyeHeight ?? 1.72, state.crouching ? 1.15 : 1.72, 16, dt);
    const eyeHeight = state.smoothEyeHeight;
    state.bobBlend = damp(state.bobBlend || 0, (state.onGround && horizSpeed > 0.8) ? 1 : 0, 11, dt);
    state.smoothSprintTilt = damp(state.smoothSprintTilt || 0, wantsSprint ? -0.35 : 0, 11, dt);
    state.smoothReloadTilt = damp(state.smoothReloadTilt || 0, state.reloading ? 1 : 0, 12, dt);

    if (state.drivingAtvId && vehiclesMap.has(state.drivingAtvId)) {
      // Dynamic Third-Person Off-Road Chase Camera while driving the ATV!
      const atv = vehiclesMap.get(state.drivingAtvId);
      fpWeaponHolder.visible = false;
      muzzlePointLight.intensity = 0;
      const chaseYaw = atv.mesh.rotation.y;
      const backX = Math.sin(chaseYaw) * 5.6;
      const backZ = Math.cos(chaseYaw) * 5.6;
      const desiredCam = new THREE.Vector3(atv.mesh.position.x + backX, atv.mesh.position.y + 3.05, atv.mesh.position.z + backZ);
      const minY = T.getHeight(desiredCam.x, desiredCam.z) + 0.65;
      if (desiredCam.y < minY) desiredCam.y = minY;
      dampVec3(camera.position, desiredCam, 10, dt);
      camera.lookAt(atv.mesh.position.x - Math.sin(chaseYaw) * 6, atv.mesh.position.y + 1.35, atv.mesh.position.z - Math.cos(chaseYaw) * 6);
      if (localAvatar) {
        localAvatar.visible = true;
        localAvatar.position.set(atv.mesh.position.x, atv.mesh.position.y + 0.32, atv.mesh.position.z);
        localAvatar.rotation.y = chaseYaw + Math.PI;
        animateHunterMesh(localAvatar, 'idle', false, true, 0, dt);
      }
    } else if (state.cameraMode === 'fp') {
      const bobY = Math.sin(state.bobPhase) * 0.042 * (1 - state.aimFactor * 0.85) * state.bobBlend;
      camera.position.set(state.pos.x, state.pos.y + eyeHeight + bobY, state.pos.z);
      camera.rotation.order = 'YXZ';
      camera.rotation.y = effectiveYaw; camera.rotation.x = effectivePitch; camera.rotation.z = 0;

      fpWeaponHolder.visible = !showScope && !state.zipline && !state.gliding && !state.inTurret;
      if (localAvatar) localAvatar.visible = false;
      const hipPos = state.weapon === 'bow' || state.weapon === 'fishing_rod' ? tmpVec.set(0.24, -0.14, -0.44) : tmpVec.set(0.24, -0.22, -0.44);
      const adsPos = state.weapon === 'bow' ? tmpDir.set(0.11, -0.07, -0.36) : tmpDir.set(0.0, -0.072, -0.28);
      fpWeaponHolder.position.lerpVectors(hipPos, adsPos, state.aimFactor);
      fpWeaponHolder.position.x += state.swayX * (1 - state.aimFactor * 0.7) + Math.cos(state.bobPhase * 0.5) * 0.012 * state.bobBlend;
      fpWeaponHolder.position.y += state.swayY * (1 - state.aimFactor * 0.7) - state.smoothReloadTilt * 0.14;
      fpWeaponHolder.position.z += state.recoilZ;

      const sprintTilt = state.smoothSprintTilt;
      const reloadTilt = state.smoothReloadTilt * 0.45;
      const biteTug = state.weapon === 'fishing_rod' && state.fishingState === 'bite' ? Math.sin(elapsed * 26) * 0.12 : 0;
      fpWeaponHolder.rotation.set(
        state.recoilPitch * 2.1 - state.smoothReloadTilt * 0.32 + biteTug,
        sprintTilt * (1 - state.aimFactor) + reloadTilt,
        sprintTilt * 0.55 * (1 - state.aimFactor)
      );

      if (state.weapon === 'bow') {
        const pull = state.bowCharge * 0.24;
        fpModels.bow.userData.arrowGroup.position.z = pull;
        fpModels.bow.userData.stringUpper.position.z = 0.095 + pull * 0.65;
        fpModels.bow.userData.stringLower.position.z = 0.095 + pull * 0.65;
        fpModels.bow.userData.stringUpper.rotation.x = -pull * 1.4;
        fpModels.bow.userData.stringLower.rotation.x = pull * 1.4;
      }

      if (state.boltAnim > 0) {
        state.boltAnim = Math.max(0, state.boltAnim - dt * 2.4);
        const lift = Math.sin(state.boltAnim * Math.PI);
        fpModels.rifle.userData.boltPivot.rotation.z = lift * 0.9;
        fpModels.rifle.userData.boltPivot.position.z = 0.04 + lift * 0.06;
      }

      if (state.bolt200Spin > 0 && fpModels.bolt200 && fpModels.bolt200.userData.barrelSpinGroup) {
        state.bolt200Spin = Math.max(0, state.bolt200Spin - dt * 1.15);
        fpModels.bolt200.userData.barrelSpinGroup.rotation.z += dt * (4 + state.bolt200Spin * 36);
      }

      const activeGun = fpModels[state.weapon];
      if (state.muzzleFlashTimer > 0 && activeGun.userData.flashMat) {
        state.muzzleFlashTimer -= dt;
        const f = Math.max(0, state.muzzleFlashTimer / 0.08);
        activeGun.userData.flashMat.opacity = Math.min(1, f);
        activeGun.userData.flashMesh.scale.setScalar(0.8 + Math.min(1.5, f * 1.2));
        activeGun.userData.flashMesh.rotation.z += dt * 25;
        muzzlePointLight.intensity = Math.min(5.5, f * 4.5);
      } else {
        ['rifle', 'shotgun', 'sniper', 'repeater', 'bolt200'].forEach(k => { if (fpModels[k] && fpModels[k].userData.flashMat) fpModels[k].userData.flashMat.opacity = 0; });
        muzzlePointLight.intensity = 0;
      }
    } else {
      fpWeaponHolder.visible = false;
      muzzlePointLight.intensity = 0;
      const camDist = THREE.MathUtils.lerp(4.6, 2.2, state.aimFactor);
      const shoulderOffset = THREE.MathUtils.lerp(0.68, 0.55, state.aimFactor);
      const lookOrigin = new THREE.Vector3(state.pos.x + Math.cos(effectiveYaw) * shoulderOffset, state.pos.y + eyeHeight + 0.15, state.pos.z - Math.sin(effectiveYaw) * shoulderOffset);
      const backDir = new THREE.Vector3(Math.sin(effectiveYaw) * Math.cos(effectivePitch), -Math.sin(effectivePitch), Math.cos(effectiveYaw) * Math.cos(effectivePitch)).normalize();
      const desiredCamPos = lookOrigin.clone().addScaledVector(backDir, camDist);
      const minCamY = T.getHeight(desiredCamPos.x, desiredCamPos.z) + 0.45;
      if (desiredCamPos.y < minCamY) desiredCamPos.y = minCamY;
      if (camera.position.distanceToSquared(desiredCamPos) > 100) camera.position.copy(desiredCamPos);
      else dampVec3(camera.position, desiredCamPos, 18, dt);
      camera.lookAt(lookOrigin.clone().addScaledVector(backDir, -35));
      if (localAvatar) {
        localAvatar.visible = true; localAvatar.position.copy(state.pos); localAvatar.rotation.y = dampAngle(localAvatar.rotation.y, effectiveYaw + Math.PI, 20, dt);
        animateHunterMesh(localAvatar, state.moveState, state.aiming || state.bowDrawing, state.crouching, effectivePitch, dt);
      }
    }

    // Update Local Fishing Bobber & 3D Line geometry
    if (state.fishingState !== 'idle') {
      const plunge = state.fishingState === 'bite' ? (-0.2 + Math.sin(elapsed * 28) * 0.09) : Math.sin(elapsed * 3.5) * 0.055;
      localBobber.position.set(state.bobberPos.x, T.WATER_LEVEL + plunge, state.bobberPos.z);
      if (state.fishingState === 'bite' && Math.random() < dt * 4) spawnWaterRipple(state.bobberPos.x, state.bobberPos.z, 0xfde047);

      const tipWorld = new THREE.Vector3();
      if (state.cameraMode === 'fp') {
        camera.updateMatrixWorld();
        fpModels.fishing_rod.userData.tip.getWorldPosition(tipWorld);
      } else {
        tipWorld.set(state.pos.x, state.pos.y + 1.9, state.pos.z);
      }
      const linePos = fishingLineGeo.attributes.position;
      linePos.setXYZ(0, tipWorld.x, tipWorld.y, tipWorld.z);
      linePos.setXYZ(1, localBobber.position.x, localBobber.position.y + 0.14, localBobber.position.z);
      linePos.needsUpdate = true;
    }

    const nowMs = performance.now();
    if (nowMs - lastHudTickMs >= 100) {
      lastHudTickMs = nowMs;
      updateCompassAndZone();
    }
    updateBuildGhost();
    if (nowMs - lastRadarMs >= 66) {
      lastRadarMs = nowMs;
      renderRadar(elapsed);
    }

    if (nowMs - state.lastNetSend >= 50) {
      state.lastNetSend = nowMs;
      socket.emit('playerMove', {
        x: state.pos.x, y: state.pos.y, z: state.pos.z,
        yaw: state.yaw, pitch: state.pitch,
        state: state.moveState, aiming: state.aiming || state.bowDrawing,
        crouching: state.crouching, weapon: state.weapon
      });
    }
  } else {
    const orbitAngle = elapsed * 0.08;
    const cx = T.POND_CENTER.x + Math.cos(orbitAngle) * 48;
    const cz = T.POND_CENTER.z + Math.sin(orbitAngle) * 48;
    camera.position.set(cx, Math.max(T.getHeight(cx, cz) + 12, 16), cz);
    camera.lookAt(T.POND_CENTER.x * 0.5, 2.5, T.POND_CENTER.z * 0.5);
    fpWeaponHolder.visible = false;
  }

  updateDayCycle(state.worldTime, state.joined ? state.pos : camera.position);

  // Dynamic Weather FX (Rain & Mist Fog tuned for expanded 880x880 valley!)
  const baseFog = state.weather === 'rain' ? 0.0055 : (state.weather === 'mist' ? 0.0068 : 0.0028);
  const targetFog = (state.inTurret && state.aimFactor > 0.5) ? baseFog * 0.35 : baseFog;
  fog.density = THREE.MathUtils.lerp(fog.density, targetFog, Math.min(1, dt * (state.inTurret ? 6.0 : 0.6)));
  rainLines.visible = state.weather === 'rain';
  if (rainLines.visible) {
    const rPos = rainGeo.attributes.position;
    const base = state.joined ? state.pos : camera.position;
    for (let i = 0; i < RAIN_COUNT; i++) {
      let y = rPos.getY(i * 2) - 34 * dt;
      if (y < -2) y = 26;
      const x = rPos.getX(i * 2);
      const z = rPos.getZ(i * 2);
      rPos.setY(i * 2, y);
      rPos.setXYZ(i * 2 + 1, x - 0.1, y - 0.9, z);
    }
    rPos.needsUpdate = true;
    rainLines.position.set(base.x, base.y, base.z);
  }

  // Supply Crate Rising Orange Signal Flare Smoke (distance-culled!)
  if (supplyCrateData && Math.random() < dt * 3 && Math.hypot(supplyCrateData.x - state.pos.x, supplyCrateData.z - state.pos.z) < 145) {
    const fl = new THREE.Mesh(gunSmokeGeo, new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.48, depthWrite: false }));
    fl.position.set(supplyCrateData.x + (Math.random() - 0.5) * 0.6, supplyCrateData.y + 1.2, supplyCrateData.z + (Math.random() - 0.5) * 0.6);
    scene.add(fl);
    crateFlareSmoke.push({ mesh: fl, life: 3.4, maxLife: 3.4 });
  }
  for (let i = crateFlareSmoke.length - 1; i >= 0; i--) {
    const cf = crateFlareSmoke[i]; cf.life -= dt;
    if (cf.life <= 0) { scene.remove(cf.mesh); cf.mesh.material.dispose(); crateFlareSmoke.splice(i, 1); }
    else {
      const p = 1 - cf.life / cf.maxLife;
      cf.mesh.position.y += 4.2 * dt;
      cf.mesh.position.x += Math.sin(elapsed + i) * 0.4 * dt;
      cf.mesh.scale.setScalar(1.2 + p * 6.5);
      cf.mesh.material.opacity = (1 - p) * 0.45;
    }
  }

  // Animate Rival Outlaws
  for (const o of outlawsMap.values()) {
    o.mesh.position.lerp(o.targetPos, Math.min(1, dt * 10));
    if (o.state === 'dead') {
      o.deathProgress = Math.min(1, o.deathProgress + dt * 3.8);
      o.mesh.userData.bodyGroup.rotation.x = -o.deathProgress * (Math.PI / 2);
      o.mesh.userData.bodyGroup.position.y = -o.deathProgress * 0.25;
      continue;
    }
    let diff = (o.targetYaw + Math.PI) - o.mesh.rotation.y;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    o.mesh.rotation.y += diff * Math.min(1, dt * 10);
    animateHunterMesh(o.mesh, o.state === 'combat' ? 'run' : 'walk', o.aiming, false, 0, dt);
  }

  // Brass Shell Casings & Gun Smoke Puffs
  for (let i = shellCasings.length - 1; i >= 0; i--) {
    const sc = shellCasings[i]; sc.life -= dt;
    if (sc.life <= 0) { scene.remove(sc.mesh); shellCasings.splice(i, 1); }
    else { sc.vel.y -= 14 * dt; sc.mesh.position.addScaledVector(sc.vel, dt); sc.mesh.rotation.x += 18 * dt; sc.mesh.rotation.z += 12 * dt; }
  }
  for (let i = gunSmokePuffs.length - 1; i >= 0; i--) {
    const gs = gunSmokePuffs[i]; gs.life -= dt;
    if (gs.life <= 0) { scene.remove(gs.mesh); gs.mesh.material.dispose(); gunSmokePuffs.splice(i, 1); }
    else {
      const p = 1 - gs.life / gs.maxLife;
      gs.mesh.position.addScaledVector(gs.vel, dt);
      gs.mesh.scale.setScalar(1 + p * 3.2);
      gs.mesh.material.opacity = (1 - p) * 0.34;
    }
  }

  const _rpNow = performance.now();
  for (const rp of remotePlayers.values()) {
    const ageSec = Math.min(0.14, Math.max(0, (_rpNow - (rp.lastNetMs || 0)) / 1000));
    _extrapTmp.copy(rp.targetPos);
    if (rp.velEst) _extrapTmp.addScaledVector(rp.velEst, ageSec);
    dampVec3(rp.mesh.position, _extrapTmp, 14, dt);
    rp.mesh.rotation.y = dampAngle(rp.mesh.rotation.y, rp.targetYaw + Math.PI, 14, dt);
    animateHunterMesh(rp.mesh, rp.state, rp.aiming, rp.crouching, rp.targetPitch, dt);
  }
  for (const animal of animalsMap.values()) {
    animateAnimal(animal, dt);
    // Wounded animals leave a lightweight instanced crimson blood trail when within 90m!
    if (animal.bleeding && animal.state !== 'dead' && animal.species !== 'eagle' && animal.species !== 'owl' && animal.species !== 'otter' && animal.speed > 0.8) {
      animal.dripTimer = (animal.dripTimer || 0) - dt;
      if (animal.dripTimer <= 0) {
        animal.dripTimer = 0.75;
        const dxB = animal.mesh.position.x - state.pos.x;
        const dzB = animal.mesh.position.z - state.pos.z;
        if (dxB * dxB + dzB * dzB <= 90 * 90) {
          spawnBloodDecal(animal.mesh.position.x, animal.mesh.position.z, 0.34 + Math.random() * 0.22);
        }
      }
    }
  }

  // Update GPU-instanced Blood Trails (1 draw call, zero lag!)
  let bloodDecalsDirty = false;
  for (let i = 0; i < BLOOD_DECAL_MAX; i++) {
    const bd = bloodDecalPool[i];
    if (!bd.active) continue;
    bd.life -= dt;
    if (bd.life <= 0) {
      bd.active = false;
      bloodDecalInst.setMatrixAt(i, _bloodHideMat);
      bloodDecalsDirty = true;
      continue;
    }
    let rScale = bd.curR;
    let changed = false;
    if (bd.curR < bd.targetR) {
      bd.curR = Math.min(bd.targetR, bd.curR + dt * 1.4);
      rScale = bd.curR;
      changed = true;
    }
    if (bd.life < 4) {
      rScale = bd.curR * (bd.life / 4);
      changed = true;
    }
    if (changed) {
      _bloodDummy.position.set(bd.x, bd.y, bd.z);
      _bloodDummy.rotation.set(0, 0, 0);
      _bloodDummy.scale.set(rScale, 1, rScale);
      _bloodDummy.updateMatrix();
      bloodDecalInst.setMatrixAt(i, _bloodDummy.matrix);
      bloodDecalsDirty = true;
    }
  }
  if (bloodDecalsDirty) bloodDecalInst.instanceMatrix.needsUpdate = true;

  // Update GPU-instanced Blood Spray Droplets (1 draw call, zero lag!)
  let bloodSprayDirty = false;
  for (let i = 0; i < BLOOD_SPRAY_MAX; i++) {
    const bp = bloodSprayPool[i];
    if (!bp.active) continue;
    bloodSprayDirty = true;
    bp.life -= dt;
    if (bp.life <= 0) {
      bp.active = false;
      bloodSprayInst.setMatrixAt(i, _bloodHideMat);
      continue;
    }
    bp.vel.y -= 13.5 * dt;
    bp.pos.addScaledVector(bp.vel, dt);
    const sc = bp.scale * (bp.life / bp.maxLife);
    _bloodDummy.position.copy(bp.pos);
    _bloodDummy.rotation.set(0, 0, 0);
    _bloodDummy.scale.setScalar(sc);
    _bloodDummy.updateMatrix();
    bloodSprayInst.setMatrixAt(i, _bloodDummy.matrix);
  }
  if (bloodSprayDirty) bloodSprayInst.instanceMatrix.needsUpdate = true;

  for (let i = tracers.length - 1; i >= 0; i--) {
    const tr = tracers[i]; tr.life -= dt;
    if (tr.life <= 0) { scene.remove(tr.mesh); tr.mat.dispose(); tracers.splice(i, 1); }
    else tr.mat.opacity = (tr.life / tr.maxLife) * 0.92;
  }
  for (let i = flyingArrows.length - 1; i >= 0; i--) {
    const ar = flyingArrows[i];
    if (ar.t < 1) {
      ar.t = Math.min(1, ar.t + dt / ar.duration);
      ar.mesh.position.lerpVectors(ar.start, ar.end, ar.t);
      ar.mesh.position.y += Math.sin(ar.t * Math.PI) * 0.9;
    } else {
      ar.stickTimer -= dt;
      if (ar.stickTimer <= 0) { scene.remove(ar.mesh); flyingArrows.splice(i, 1); }
    }
  }
  // Animate GPU-Instanced 200-Bullet Tracer Stream & Brass Shell Casing Fountain (2 Draw Calls, Zero Lag!)
  let boltsDirty = false;
  const _liveMuzzle = state.joined && state.weapon === 'bolt200' ? getMuzzleWorldPos() : null;
  for (let i = 0; i < BOLT_POOL_MAX; i++) {
    const b = boltPool[i];
    if (!b.active) continue;
    boltsDirty = true;
    if (b.delay > 0) {
      b.delay -= dt;
      if (b.delay <= 0 && b.followLocal && _liveMuzzle) b.pos.copy(_liveMuzzle);
      boltVolleyInst.setMatrixAt(i, _boltHideMat);
      continue;
    }
    b.life -= dt;
    if (b.life <= 0) {
      b.active = false;
      boltVolleyInst.setMatrixAt(i, _boltHideMat);
      continue;
    }
    if (!b.noDrop) b.vel.y -= 9.5 * dt;
    b.pos.addScaledVector(b.vel, dt);
    const gY = T.getHeight(b.pos.x, b.pos.z);
    if (b.pos.y <= gY) {
      b.active = false;
      boltVolleyInst.setMatrixAt(i, _boltHideMat);
      continue;
    }
    _boltDummy.position.copy(b.pos);
    _boltLook.copy(b.pos).add(b.vel);
    _boltDummy.lookAt(_boltLook);
    _boltDummy.scale.setScalar(1);
    _boltDummy.updateMatrix();
    boltVolleyInst.setMatrixAt(i, _boltDummy.matrix);
  }
  if (boltsDirty) boltVolleyInst.instanceMatrix.needsUpdate = true;

  let brassDirty = false;
  for (let i = 0; i < BRASS_POOL_MAX; i++) {
    const c = brassPool[i];
    if (!c.active) continue;
    brassDirty = true;
    if (c.delay > 0) {
      c.delay -= dt;
      if (c.delay <= 0 && _liveMuzzle) c.pos.copy(_liveMuzzle);
      brassBurstInst.setMatrixAt(i, _boltHideMat);
      continue;
    }
    c.life -= dt;
    if (c.life <= 0) {
      c.active = false;
      brassBurstInst.setMatrixAt(i, _boltHideMat);
      continue;
    }
    c.vel.y -= 14.5 * dt;
    c.pos.addScaledVector(c.vel, dt);
    const gY = T.getHeight(c.pos.x, c.pos.z) + 0.03;
    if (c.pos.y < gY) { c.pos.y = gY; c.vel.y = Math.abs(c.vel.y) * 0.35; c.vel.x *= 0.6; c.vel.z *= 0.6; }
    c.rot.x += dt * 16; c.rot.z += dt * 12;
    _boltDummy.position.copy(c.pos);
    _boltDummy.rotation.set(c.rot.x, c.rot.y, c.rot.z);
    _boltDummy.scale.setScalar(1);
    _boltDummy.updateMatrix();
    brassBurstInst.setMatrixAt(i, _boltDummy.matrix);
  }
  if (brassDirty) brassBurstInst.instanceMatrix.needsUpdate = true;

  for (let i = impactParticles.length - 1; i >= 0; i--) {
    const ip = impactParticles[i]; ip.life -= dt;
    if (ip.life <= 0) { scene.remove(ip.mesh); ip.mesh.material.dispose(); impactParticles.splice(i, 1); }
    else { ip.vel.y -= 13.5 * dt; ip.mesh.position.addScaledVector(ip.vel, dt); ip.mesh.material.opacity = ip.life / ip.maxLife; }
  }

  if (perfCfg.shadows && perfFrame % perfCfg.shadowInterval === 0) {
    renderer.shadowMap.needsUpdate = true;
  }
  renderer.render(scene, camera);
  } catch (err) {
    console.error('Frame error:', err);
  }
}

animate();
