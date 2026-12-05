/**
 * Tuin AI - Real-Time Syllable-Contrast Lip-Sync Engine (window.TuinLipSync)
 * - Strictly resets all viseme weights to 0 at idle (zero frozen lip smudge).
 * - Uses adaptive vocal-envelope contrast tracking (running floor/peak) + F1/F2 formants
 *   so every spoken syllable clearly opens/closes and never stays stuck open across pauses.
 * - Cross-aligns spoken text phonemes with live Audio.currentTime & AnalyserNode energy.
 */
(() => {
  const VISEME_EMPTY = { rest: 1, mid: 0, aa: 0, ee: 0, oo: 0, ff: 0, pp: 0 };

  function makeWeights(mid = 0, aa = 0, ee = 0, oo = 0, ff = 0, pp = 0) {
    const sum = mid + aa + ee + oo + ff + pp;
    if (sum <= 0.001) return { ...VISEME_EMPTY };
    const rest = Math.max(0, 1 - sum);
    const norm = rest + sum;
    return {
      rest: rest / norm,
      mid: mid / norm,
      aa: aa / norm,
      ee: ee / norm,
      oo: oo / norm,
      ff: ff / norm,
      pp: pp / norm,
    };
  }

  function tokenizeWordToVisemes(word) {
    const clean = String(word || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    if (!clean) return [{ v: makeWeights(0, 0, 0, 0, 0, 0), dur: 1.0 }];

    const seq = [];
    let i = 0;
    while (i < clean.length) {
      const two = clean.slice(i, i + 2);
      const ch = clean[i];

      if (two === "aa" || two === "ah" || two === "ha" || two === "ai" || two === "au" || two === "ya") {
        seq.push({ v: makeWeights(0.05, 0.95, 0.00, 0.00, 0.00, 0.00), dur: 1.45 });
        i += 2;
      } else if (two === "ee" || two === "ea" || two === "ie" || two === "ei") {
        seq.push({ v: makeWeights(0.08, 0.05, 0.87, 0.00, 0.00, 0.00), dur: 1.30 });
        i += 2;
      } else if (two === "oo" || two === "ou" || two === "ow" || two === "oh" || two === "uu" || two === "tu") {
        seq.push({ v: makeWeights(0.05, 0.05, 0.00, 0.90, 0.00, 0.00), dur: 1.35 });
        i += 2;
      } else if (two === "th" || two === "sh" || two === "ch" || two === "jh" || two === "kh" || two === "bh") {
        seq.push({ v: makeWeights(0.70, 0.10, 0.15, 0.05, 0.00, 0.00), dur: 0.85 });
        i += 2;
      } else if (ch === "a") {
        seq.push({ v: makeWeights(0.08, 0.88, 0.04, 0.00, 0.00, 0.00), dur: 1.20 });
        i += 1;
      } else if (ch === "e" || ch === "i" || ch === "y") {
        seq.push({ v: makeWeights(0.12, 0.08, 0.80, 0.00, 0.00, 0.00), dur: 1.10 });
        i += 1;
      } else if (ch === "o" || ch === "u" || ch === "w") {
        seq.push({ v: makeWeights(0.06, 0.06, 0.00, 0.88, 0.00, 0.00), dur: 1.15 });
        i += 1;
      } else if ("pbm".includes(ch)) {
        // Bilabial closure: upper and lower lips gently press together on m/p/b
        seq.push({ v: makeWeights(0.05, 0.00, 0.00, 0.00, 0.00, 0.95), dur: 0.72 });
        i += 1;
      } else if ("fv".includes(ch)) {
        // Labiodental tuck: lower lip tucks gently while upper lip subtly lifts on f/v
        seq.push({ v: makeWeights(0.28, 0.00, 0.14, 0.00, 0.58, 0.00), dur: 0.75 });
        i += 1;
      } else {
        seq.push({ v: makeWeights(0.78, 0.08, 0.10, 0.04, 0.00, 0.00), dur: 0.68 });
        i += 1;
      }
    }
    return seq;
  }

  function buildTimeline(text) {
    const rawTokens = String(text || "").trim().split(/\s+/).filter(Boolean);
    if (rawTokens.length === 0) return [];

    const units = [];
    for (const tok of rawTokens) {
      const frames = tokenizeWordToVisemes(tok);
      for (const f of frames) units.push(f);
      if (/[,;:]$/.test(tok)) {
        units.push({ v: makeWeights(0, 0, 0, 0), dur: 1.5 });
      } else if (/[.!?]$/.test(tok)) {
        units.push({ v: makeWeights(0, 0, 0, 0), dur: 2.2 });
      } else {
        units.push({ v: makeWeights(0.18, 0, 0, 0), dur: 0.45 });
      }
    }

    let totalDur = 0;
    for (const u of units) totalDur += u.dur;
    if (totalDur <= 0) return [];

    let acc = 0;
    return units.map((u) => {
      const start = acc / totalDur;
      acc += u.dur;
      const end = acc / totalDur;
      return { start, end, v: u.v };
    });
  }

  class LipSyncController {
    constructor() {
      this.active = false;
      this.timeline = [];
      this.startedAt = 0;
      this.estimatedDurationSec = 2.0;
      this.inHoldTail = false;
      this.lastTick = performance.now();
      this.envFloor = 0.02;
      this.envPeak = 0.12;

      this.state = {
        audioLevel: 0,
        openness: 0,
        upperLip: 0,
        lowerLip: 0,
        mid: 0,
        aa: 0,
        ee: 0,
        oo: 0,
        ff: 0,
        pp: 0,
        rest: 1,
      };
      this.vel = {
        audioLevel: 0,
        openness: 0,
        upperLip: 0,
        lowerLip: 0,
        mid: 0,
        aa: 0,
        ee: 0,
        oo: 0,
        ff: 0,
        pp: 0,
      };
    }

    _springChannel(key, target, omega, dt) {
      const x = this.state[key] || 0;
      const v = this.vel[key] || 0;
      const acc = (target - x) * (omega * omega) - 2 * omega * v;
      const nextV = v + acc * dt;
      const nextX = Math.max(0, Math.min(1, x + nextV * dt));
      this.vel[key] = nextV;
      this.state[key] = nextX;
    }

    startUtterance(text) {
      const clean = String(text || "").trim();
      const words = clean.split(/\s+/).filter(Boolean).length;
      this.timeline = buildTimeline(clean);
      this.estimatedDurationSec = Math.max(1.2, words * 0.34);
      this.startedAt = performance.now();
      this.inHoldTail = false;
      this.active = true;
      this.envFloor = 0.018;
      this.envPeak = 0.10;
      this.lastTick = performance.now();
    }

    beginHoldTail() {
      this.inHoldTail = true;
    }

    stop() {
      this.active = false;
      this.inHoldTail = false;
      this.timeline = [];
      this.state.audioLevel = 0;
      // Decay cleanly to rest on next animation frame AND immediately zero openness
      this.state.openness = 0;
      this.state.upperLip = 0;
      this.state.lowerLip = 0;
      this.state.mid = 0;
      this.state.aa = 0;
      this.state.ee = 0;
      this.state.oo = 0;
      this.state.ff = 0;
      this.state.pp = 0;
      this.state.rest = 1;
      for (const k of Object.keys(this.vel)) {
        this.vel[k] = 0;
      }
    }

    sampleTimeline(progress) {
      if (!this.timeline.length) return makeWeights(0.25, 0.55, 0.12, 0.08);
      const p = Math.max(0, Math.min(0.9999, progress));
      for (let i = 0; i < this.timeline.length; i++) {
        const seg = this.timeline[i];
        if (p >= seg.start && p <= seg.end) {
          return seg.v;
        }
      }
      return this.timeline[this.timeline.length - 1].v;
    }

    analyzeAudio(analyser, timeData, freqData) {
      if (!analyser || !timeData) {
        return { rawRms: 0, rms: 0, f1: 0, f2: 0 };
      }
      analyser.getByteTimeDomainData(timeData);
      let sum = 0;
      for (let i = 0; i < timeData.length; i++) {
        const v = (timeData[i] - 128) / 128;
        sum += v * v;
      }
      const rawRms = Math.sqrt(sum / timeData.length);
      const rms = rawRms < 0.015 ? 0 : Math.min(1, Math.pow((rawRms - 0.015) * 4.2, 0.80));

      let f1 = 0;
      let f2 = 0;
      if (freqData) {
        analyser.getByteFrequencyData(freqData);
        let s1 = 0;
        const b1End = Math.min(6, freqData.length - 1);
        for (let b = 2; b <= b1End; b++) s1 += freqData[b];
        f1 = s1 / (Math.max(1, b1End - 1) * 255);

        let s2 = 0;
        const b2End = Math.min(20, freqData.length - 1);
        for (let b = 7; b <= b2End; b++) s2 += freqData[b];
        f2 = s2 / (Math.max(1, b2End - 6) * 255);
      }
      return { rawRms, rms, f1, f2 };
    }

    // Called every frame (60fps) by avatar.js when idle so residual openness always returns to 0.000
    tickIdle() {
      if (this.active) return this.state;
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.004, (now - this.lastTick) / 1000));
      this.lastTick = now;
      for (const ch of ["audioLevel", "openness", "upperLip", "lowerLip", "mid", "aa", "ee", "oo", "ff", "pp"]) {
        this._springChannel(ch, 0, 22, dt);
      }
      if (this.state.openness < 0.008 && this.state.upperLip < 0.005 && this.state.pp < 0.008) {
        this.state.audioLevel = 0;
        this.state.openness = 0;
        this.state.upperLip = 0;
        this.state.lowerLip = 0;
        this.state.mid = 0;
        this.state.aa = 0;
        this.state.ee = 0;
        this.state.oo = 0;
        this.state.ff = 0;
        this.state.pp = 0;
        this.state.rest = 1;
        for (const k of Object.keys(this.vel)) this.vel[k] = 0;
      } else {
        this.state.rest = Math.max(0, 1 - (this.state.mid + this.state.aa + this.state.ee + this.state.oo + this.state.ff + this.state.pp));
      }
      return this.state;
    }

    tick({ audio = null, analyser = null, timeData = null, freqData = null, simSpeechLevel = 0 } = {}) {
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.004, (now - this.lastTick) / 1000));
      this.lastTick = now;

      let targetLevel = 0;
      let targetMid = 0;
      let targetAA = 0;
      let targetEE = 0;
      let targetOO = 0;
      let targetFF = 0;
      let targetPP = 0;
      let targetOpen = 0;
      let targetLower = 0;
      let targetUpper = 0;

      const audioPlaying = Boolean(audio && !audio.paused && !audio.ended);

      if (this.active && (audioPlaying || this.inHoldTail || simSpeechLevel > 0)) {
        const acoustic = audioPlaying
          ? this.analyzeAudio(analyser, timeData, freqData)
          : { rawRms: simSpeechLevel * 0.22, rms: simSpeechLevel, f1: simSpeechLevel * 0.7, f2: simSpeechLevel * 0.4 };

        // Adaptive syllable-contrast envelope: opens cleanly on voiced peaks, dips cleanly between syllables/pauses
        const vocalEnergy = acoustic.f1 > 0 || acoustic.f2 > 0
          ? Math.max(acoustic.rawRms, acoustic.f1 * 0.42 + acoustic.f2 * 0.20)
          : acoustic.rawRms;

        if (vocalEnergy < this.envFloor) {
          this.envFloor = Math.max(0.010, this.envFloor * 0.85 + vocalEnergy * 0.15);
        } else {
          this.envFloor = Math.min(0.06, this.envFloor * 0.992 + vocalEnergy * 0.008);
        }
        if (vocalEnergy > this.envPeak) {
          this.envPeak = vocalEnergy;
        } else {
          this.envPeak = Math.max(this.envFloor + 0.045, this.envPeak * (1 - dt * 1.1));
        }

        const normEnv = Math.max(
          0,
          Math.min(1, (vocalEnergy - this.envFloor * 1.15) / Math.max(0.04, this.envPeak - this.envFloor))
        );

        let progress = 0;
        if (audio && audio.duration > 0 && isFinite(audio.duration)) {
          const effectiveDur = Math.max(0.3, audio.duration - 0.10);
          progress = Math.min(0.998, Math.max(0, (audio.currentTime - 0.03) / effectiveDur));
        } else {
          const elapsed = (now - this.startedAt) / 1000;
          progress = Math.min(0.98, elapsed / this.estimatedDurationSec);
        }

        const tv = this.sampleTimeline(progress);

        const fSum = acoustic.f1 + acoustic.f2 + 0.001;
        const acAA = Math.min(1, (acoustic.f1 * 1.5) / fSum);
        const acEE = Math.min(1, (acoustic.f2 * 1.7) / fSum);
        const acOO = acoustic.f1 > acoustic.f2 * 1.2 ? 0.85 : 0.15;

        const silentAudio = acoustic.rawRms < 0.015;
        const isBilabial = (tv.pp || 0) > 0.45 && normEnv < 0.65;
        const weakClosure = (tv.rest > 0.72 && normEnv < 0.42) || isBilabial;
        const rawSyllable = (silentAudio || weakClosure) ? 0.0 : Math.pow(Math.max(normEnv * 0.78, acoustic.rms * 0.62), 0.85);

        const phonemeAperture =
          (tv.aa || 0) * 0.92 +
          (tv.ee || 0) * 0.64 +
          (tv.oo || 0) * 0.66 +
          (tv.ff || 0) * 0.34 +
          (tv.mid || 0) * 0.38;
        let syllableAmp = rawSyllable * (0.35 + 0.65 * Math.max(0.28, phonemeAperture));

        if (this.inHoldTail) {
          syllableAmp = Math.max(0.12, syllableAmp * 0.42);
        }

        targetLevel = acoustic.rms;
        targetOpen = Math.min(0.90, syllableAmp);
        targetLower = targetOpen;

        const txtWeight = tv.rest > 0.72 ? 0.25 : 0.72;
        const acWeight = 1.0 - txtWeight;

        const wMidRaw = (tv.mid || 0) * txtWeight + (normEnv < 0.45 ? 0.45 : 0.15) * acWeight;
        const wAARaw = (tv.aa || 0) * txtWeight + acAA * acWeight;
        const wEERaw = (tv.ee || 0) * txtWeight + acEE * acWeight;
        const wOORaw = (tv.oo || 0) * txtWeight + acOO * acWeight;
        const wFFRaw = (tv.ff || 0) * txtWeight;
        const wPPRaw = (tv.pp || 0) * txtWeight;

        const pMid = Math.pow(wMidRaw, 1.8);
        const pAA = Math.pow(wAARaw, 1.8);
        const pEE = Math.pow(wEERaw, 1.8);
        const pOO = Math.pow(wOORaw, 1.8);
        const pFF = Math.pow(wFFRaw, 1.6);
        const pPP = Math.pow(wPPRaw, 1.6);
        const pSum = Math.max(0.001, pMid + pAA + pEE + pOO + pFF + pPP);

        targetMid = (pMid / pSum) * targetOpen;
        targetAA = (pAA / pSum) * targetOpen;
        targetEE = (pEE / pSum) * targetOpen;
        targetOO = (pOO / pSum) * targetOpen;
        targetFF = (pFF / pSum) * Math.max(0.25, targetOpen);
        targetPP = isBilabial ? Math.min(1, (tv.pp || 0.85) * Math.max(0.45, acoustic.rms + 0.35)) : 0;

        // Anatomically natural proportional upper-lip articulation (~18%–28% of lower-lip excursion)
        const upperRatio = Math.max(
          0.18,
          Math.min(0.28, 0.22 + (tv.aa || 0) * 0.04 + (tv.oo || 0) * 0.03 + (tv.ff || 0) * 0.02 - (tv.mid || 0) * 0.02)
        );
        targetUpper = targetLower > 0.01 ? targetLower * upperRatio : 0;
      }

      // 60 FPS critically damped spring-damper smoothing (responsive ~35ms attack, organic ~65ms release)
      const atkOmega = 28;
      const relOmega = 20;
      const drive = (k, tgt) => this._springChannel(k, tgt, tgt > this.state[k] ? atkOmega : relOmega, dt);

      drive("audioLevel", targetLevel);
      drive("openness", targetOpen);
      drive("lowerLip", targetLower);
      drive("upperLip", targetUpper);
      drive("mid", targetMid);
      drive("aa", targetAA);
      drive("ee", targetEE);
      drive("oo", targetOO);
      drive("ff", targetFF);
      drive("pp", targetPP);

      // Keep upper-lip excursion proportionally coordinated with lower-lip at 60 FPS
      if (this.state.lowerLip > 0.02) {
        const minUp = this.state.lowerLip * 0.18;
        const maxUp = this.state.lowerLip * 0.28;
        if (this.state.upperLip < minUp) this.state.upperLip = minUp;
        else if (this.state.upperLip > maxUp) this.state.upperLip = maxUp;
      } else if (this.state.lowerLip <= 0.005) {
        this.state.upperLip = 0;
      }

      const visSum = this.state.mid + this.state.aa + this.state.ee + this.state.oo + this.state.ff + this.state.pp;
      if (visSum > 1.0) {
        this.state.mid /= visSum;
        this.state.aa /= visSum;
        this.state.ee /= visSum;
        this.state.oo /= visSum;
        this.state.ff /= visSum;
        this.state.pp /= visSum;
        this.state.rest = 0;
      } else {
        this.state.rest = Math.max(0, 1 - visSum);
      }

      return this.state;
    }
  }

  window.TuinLipSync = new LipSyncController();
})();
