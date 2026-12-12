/**
 * K-Pulse Pro — Web Audio Multi-Genre BGM & Trading SFX Synthesizer (v1.1)
 * Zero external audio files required; 100% browser-native Web Audio API.
 * Genres:
 * 1. lofi     — ☕ Lo-Fi 專注看盤 (Warm Rhodes chords + soft beat)
 * 2. synth    — 🌃 賽博龐克電子 (Synthwave arpeggio + punchy bass)
 * 3. epic     — ⚔️ 史詩對戰交響 (Heroic battle pulse + dramatic strings)
 * 4. chiptune — 🎹 8-Bit 街機電玩 (Playful retro chiptune)
 */

export const BGM_TRACKS = [
  { id: 'off', name: '🔇 關閉背景音樂' },
  { id: 'lofi', name: '☕ Lo-Fi 專注看盤' },
  { id: 'synth', name: '🌃 賽博龐克電子' },
  { id: 'epic', name: '⚔️ 史詩對戰交響' },
  { id: 'chiptune', name: '🎹 8-Bit 街機電玩' },
];

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.bgmGain = null;
    this.sfxGain = null;
    this.currentTrack = 'off';
    this.sfxEnabled = localStorage.getItem('kpulse_sfx') !== 'false';
    this.volume = Number(localStorage.getItem('kpulse_bgm_vol') || 0.35);
    this.stepTimer = null;
    this.stepIdx = 0;
  }

  _ensureCtx() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 1.0;
      this.masterGain.connect(this.ctx.destination);

      this.bgmGain = this.ctx.createGain();
      this.bgmGain.gain.value = this.volume * 0.45;
      this.bgmGain.connect(this.masterGain);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = 0.5;
      this.sfxGain.connect(this.masterGain);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setVolume(val) {
    this.volume = Math.max(0, Math.min(1, val));
    localStorage.setItem('kpulse_bgm_vol', String(this.volume));
    if (this.bgmGain && this.ctx) {
      this.bgmGain.gain.setTargetAtTime(this.volume * 0.45, this.ctx.currentTime, 0.04);
    }
  }

  setSfxEnabled(on) {
    this.sfxEnabled = Boolean(on);
    localStorage.setItem('kpulse_sfx', String(this.sfxEnabled));
  }

  setTrack(trackId) {
    this.currentTrack = trackId;
    if (this.stepTimer) {
      clearInterval(this.stepTimer);
      this.stepTimer = null;
    }
    if (trackId === 'off') return;
    this._ensureCtx();
    this.stepIdx = 0;

    const bpmMap = { lofi: 82, synth: 118, epic: 132, chiptune: 128 };
    const bpm = bpmMap[trackId] || 110;
    const stepMs = (60 / bpm / 2) * 1000; // Eighth-note grid

    this._tickBgm();
    this.stepTimer = setInterval(() => this._tickBgm(), stepMs);
  }

  _playTone(freq, dur, { type = 'sine', gain = 0.2, target = this.bgmGain, slideTo = null, attack = 0.01 } = {}) {
    const ctx = this._ensureCtx();
    if (!ctx || !target) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), now + dur);

    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(gain, now + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(g);
    g.connect(target);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  _playNoiseHit(dur = 0.05, gain = 0.12, highpass = 4000) {
    const ctx = this._ensureCtx();
    if (!ctx || !this.bgmGain) return;
    const bufSize = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = highpass;

    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);

    src.connect(filter);
    filter.connect(g);
    g.connect(this.bgmGain);
    src.start();
  }

  _tickBgm() {
    if (this.currentTrack === 'off') return;
    const s = this.stepIdx++;

    if (this.currentTrack === 'lofi') {
      // Warm jazz-7th chords every 8 steps
      const chords = [
        [261.63, 329.63, 392.0, 493.88], // Cmaj7
        [220.0, 261.63, 329.63, 392.0],  // Am7
        [174.61, 220.0, 261.63, 329.63], // Fmaj7
        [196.0, 246.94, 293.66, 349.23], // G7
      ];
      if (s % 8 === 0) {
        const ch = chords[Math.floor(s / 8) % chords.length];
        ch.forEach((f) => this._playTone(f, 1.3, { type: 'triangle', gain: 0.065, attack: 0.06 }));
        this._playTone(ch[0] / 2, 0.9, { type: 'sine', gain: 0.14, attack: 0.02 });
      }
      if (s % 4 === 0) this._playTone(110, 0.16, { type: 'sine', gain: 0.22, slideTo: 42 }); // soft kick
      if (s % 4 === 2) this._playNoiseHit(0.06, 0.05, 5500); // soft hat
      if (s % 8 === 4) this._playNoiseHit(0.09, 0.07, 1800); // snare brush
    } else if (this.currentTrack === 'synth') {
      // 118 BPM Synthwave driving bass + arpeggio
      const bassNotes = [110, 110, 87.31, 87.31, 98.0, 98.0, 82.41, 98.0];
      const arpScale = [220, 261.63, 329.63, 392, 440, 392, 329.63, 261.63];
      const bar = Math.floor(s / 8) % 4;
      const rootShift = [1, 0.7937, 0.8909, 0.749][bar];
      this._playTone(bassNotes[s % 8], 0.18, { type: 'sawtooth', gain: 0.07 });
      this._playTone(arpScale[s % 8] * rootShift, 0.22, { type: 'triangle', gain: 0.08 });
      if (s % 4 === 0) this._playTone(135, 0.15, { type: 'sine', gain: 0.26, slideTo: 40 });
      if (s % 4 === 2) this._playNoiseHit(0.11, 0.1, 1600);
      if (s % 2 === 1) this._playNoiseHit(0.03, 0.05, 7000);
    } else if (this.currentTrack === 'epic') {
      // 132 BPM Epic Battle Minor Pulse
      const roots = [146.83, 116.54, 130.81, 110.0]; // Dm - Bb - C - Am
      const r = roots[Math.floor(s / 8) % roots.length];
      if (s % 8 === 0) {
        [r, r * 1.189, r * 1.498, r * 2].forEach((f) => this._playTone(f, 0.85, { type: 'sawtooth', gain: 0.04, attack: 0.08 }));
      }
      if (s % 2 === 0) this._playTone(r / 2, 0.14, { type: 'sawtooth', gain: 0.08 });
      if (s % 4 === 0 || s % 8 === 3) this._playTone(105, 0.18, { type: 'sine', gain: 0.25, slideTo: 38 });
      if (s % 4 === 2) this._playNoiseHit(0.08, 0.09, 2000);
    } else if (this.currentTrack === 'chiptune') {
      // 128 BPM Retro 8-bit Arcade
      const mel = [523.25, 659.25, 783.99, 659.25, 880, 783.99, 659.25, 587.33, 523.25, 587.33, 659.25, 783.99, 659.25, 523.25, 587.33, 392];
      const bass = [130.81, 130.81, 196.0, 196.0, 174.61, 174.61, 146.83, 196.0];
      this._playTone(mel[s % mel.length], 0.14, { type: 'square', gain: 0.05 });
      if (s % 2 === 0) this._playTone(bass[(s / 2) % bass.length], 0.18, { type: 'triangle', gain: 0.1 });
      if (s % 4 === 2) this._playNoiseHit(0.04, 0.05, 5000);
    }
  }

  /* ==================== TRADING SOUND EFFECTS (SFX) ==================== */
  playSfx(type) {
    if (!this.sfxEnabled) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;

    if (type === 'open') {
      this._playTone(523.25, 0.09, { type: 'triangle', gain: 0.18, target: this.sfxGain });
      setTimeout(() => this._playTone(659.25, 0.12, { type: 'triangle', gain: 0.18, target: this.sfxGain }), 65);
    } else if (type === 'win' || type === 'tp') {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        setTimeout(() => this._playTone(f, 0.18, { type: 'triangle', gain: 0.2, target: this.sfxGain }), i * 70);
      });
    } else if (type === 'sl') {
      this._playTone(349.23, 0.12, { type: 'sine', gain: 0.18, target: this.sfxGain });
      setTimeout(() => this._playTone(293.66, 0.16, { type: 'sine', gain: 0.16, target: this.sfxGain }), 90);
    } else if (type === 'liq') {
      this._playTone(280, 0.45, { type: 'sawtooth', gain: 0.22, target: this.sfxGain, slideTo: 55 });
      setTimeout(() => this._playTone(180, 0.4, { type: 'square', gain: 0.16, target: this.sfxGain, slideTo: 45 }), 150);
    } else if (type === 'quiz_ok' || type === 'achievement') {
      [587.33, 739.99, 880, 1174.66].forEach((f, i) => {
        setTimeout(() => this._playTone(f, 0.2, { type: 'sine', gain: 0.2, target: this.sfxGain }), i * 65);
      });
    }
  }
}

