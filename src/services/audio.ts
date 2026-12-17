import type { AmbientKind, SoundTone } from '../core/types';

const SAMPLE_RATE = 22050;

/**
 * Encode mono Float32 PCM [-1, 1] into a standard 16-bit PCM WAV Blob.
 * Using HTMLAudioElement with in-memory WAV blobs routes audio through iOS's
 * media "playback" channel (audible even when the iPhone physical silent switch is ON).
 */
export function encodeWavBuffer(samples: Float32Array, sampleRate = SAMPLE_RATE): ArrayBuffer {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

function normalizePeak(samples: Float32Array, targetPeak: number): void {
  let maxAbs = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs < 1e-6) return;
  const scale = targetPeak / maxAbs;
  for (let i = 0; i < samples.length; i++) {
    samples[i] *= scale;
  }
}

export function synthesizeTonePcm(tone: Exclude<SoundTone, 'silent'>): Float32Array {
  if (tone === 'chime') {
    const dur = 2.0;
    const out = new Float32Array(Math.floor(SAMPLE_RATE * dur));
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const startSec = idx * 0.14;
      const startIdx = Math.floor(startSec * SAMPLE_RATE);
      const len = Math.floor(1.25 * SAMPLE_RATE);
      for (let i = 0; i < len && startIdx + i < out.length; i++) {
        const t = i / SAMPLE_RATE;
        const env = Math.min(1, t / 0.025) * Math.exp(-t * 3.4);
        const wave =
          Math.sin(2 * Math.PI * freq * t) + 0.25 * Math.sin(2 * Math.PI * freq * 2 * t);
        out[startIdx + i] += wave * env * 0.35;
      }
    });
    normalizePeak(out, 0.72);
    return out;
  }

  if (tone === 'bowl') {
    const dur = 2.6;
    const out = new Float32Array(Math.floor(SAMPLE_RATE * dur));
    for (let i = 0; i < out.length; i++) {
      const t = i / SAMPLE_RATE;
      const attack = Math.min(1, t / 0.07);
      const decay = Math.exp(-t * 1.45);
      const wave =
        Math.sin(2 * Math.PI * 396 * t) +
        0.42 * Math.sin(2 * Math.PI * 793.2 * t) +
        0.18 * Math.sin(2 * Math.PI * 1188 * t);
      out[i] = wave * attack * decay;
    }
    normalizePeak(out, 0.75);
    return out;
  }

  // Soft double bell
  const dur = 1.5;
  const out = new Float32Array(Math.floor(SAMPLE_RATE * dur));
  [587.33, 880].forEach((freq, idx) => {
    const startIdx = Math.floor(idx * 0.22 * SAMPLE_RATE);
    const len = Math.floor(0.95 * SAMPLE_RATE);
    for (let i = 0; i < len && startIdx + i < out.length; i++) {
      const t = i / SAMPLE_RATE;
      const env = Math.min(1, t / 0.015) * Math.exp(-t * 4.2);
      const wave =
        Math.sin(2 * Math.PI * freq * t) + 0.3 * Math.sin(2 * Math.PI * freq * 2 * t);
      out[startIdx + i] += wave * env;
    }
  });
  normalizePeak(out, 0.7);
  return out;
}

export function synthesizeAmbientPcm(kind: Exclude<AmbientKind, 'off'>): Float32Array {
  const loopSec = 6;
  const fadeSec = 0.45;
  const loopLen = SAMPLE_RATE * loopSec;
  const fadeLen = Math.floor(SAMPLE_RATE * fadeSec);
  const raw = new Float32Array(loopLen + fadeLen);

  // Deterministic PRNG for clean repeatable audio
  let seed = kind === 'pink' ? 1337 : kind === 'rain' ? 4242 : 9001;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  if (kind === 'white') {
    let lp = 0;
    for (let i = 0; i < raw.length; i++) {
      const w = nextRand();
      lp = lp + 0.36 * (w - lp); // soft ~2.8kHz low-pass
      raw[i] = lp;
    }
  } else {
    // Paul Kellet pink noise
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    let lp = 0;
    let hpPrevIn = 0;
    let hpPrevOut = 0;

    for (let i = 0; i < raw.length; i++) {
      const white = nextRand();
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.12;
      b6 = white * 0.115926;

      if (kind === 'rain') {
        // Gentle band-pass rain texture + subtle droplet shimmer
        const hp = 0.94 * (hpPrevOut + pink - hpPrevIn);
        hpPrevIn = pink;
        hpPrevOut = hp;
        lp = lp + 0.28 * (hp - lp);
        const mod = 0.88 + 0.12 * Math.sin((2 * Math.PI * i) / (SAMPLE_RATE * 2.0));
        raw[i] = lp * mod;
      } else {
        // Warm low-passed pink noise
        lp = lp + 0.22 * (pink - lp);
        raw[i] = lp;
      }
    }
  }

  // Seamless cosine crossfade tail -> head so <audio loop> has zero clicks
  const out = new Float32Array(loopLen);
  for (let i = 0; i < loopLen; i++) {
    out[i] = raw[i];
  }
  for (let i = 0; i < fadeLen; i++) {
    const t = i / fadeLen;
    const fadeIn = Math.sin(t * Math.PI * 0.5);
    const fadeOut = Math.cos(t * Math.PI * 0.5);
    out[i] = raw[i] * fadeIn + raw[loopLen + i] * fadeOut;
  }

  normalizePeak(out, kind === 'white' ? 0.38 : 0.48);
  return out;
}

export class AudioService {
  private toneUrls = new Map<string, string>();
  private ambientUrls = new Map<string, string>();
  private silentUrl: string | null = null;

  private toneEl: HTMLAudioElement | null = null;
  private ambientEl: HTMLAudioElement | null = null;
  private currentAmbient: AmbientKind = 'off';
  private volume = 0.65;
  private muted = false;
  private unlocked = false;
  private previewTimer: number | null = null;

  private setIosPlaybackSession(): void {
    try {
      const nav = navigator as unknown as { audioSession?: { type: string } };
      if (nav.audioSession) {
        nav.audioSession.type = 'playback';
      }
    } catch {
      // ignore on unsupported browsers
    }
  }

  private getSilentUrl(): string {
    if (!this.silentUrl) {
      const buf = encodeWavBuffer(new Float32Array(440), SAMPLE_RATE);
      this.silentUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    }
    return this.silentUrl;
  }

  private getToneUrl(tone: Exclude<SoundTone, 'silent'>): string {
    let url = this.toneUrls.get(tone);
    if (!url) {
      const pcm = synthesizeTonePcm(tone);
      const buf = encodeWavBuffer(pcm, SAMPLE_RATE);
      url = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
      this.toneUrls.set(tone, url);
    }
    return url;
  }

  private getAmbientUrl(kind: Exclude<AmbientKind, 'off'>): string {
    let url = this.ambientUrls.get(kind);
    if (!url) {
      const pcm = synthesizeAmbientPcm(kind);
      const buf = encodeWavBuffer(pcm, SAMPLE_RATE);
      url = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
      this.ambientUrls.set(kind, url);
    }
    return url;
  }

  private ensureAudioElements(): void {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return;
    if (!this.toneEl) {
      const el = new Audio();
      el.preload = 'auto';
      el.setAttribute('playsinline', '');
      this.toneEl = el;
    }
    if (!this.ambientEl) {
      const el = new Audio();
      el.loop = true;
      el.preload = 'auto';
      el.setAttribute('playsinline', '');
      this.ambientEl = el;
    }
  }

  /**
   * Call synchronously inside a user tap handler so iOS Safari unlocks
   * HTMLAudioElement playback for later timer-end notifications.
   */
  unlock(): void {
    this.setIosPlaybackSession();
    this.ensureAudioElements();
    if (this.unlocked || !this.toneEl) return;
    this.unlocked = true;

    try {
      const silent = this.getSilentUrl();
      if (!this.toneEl.src) {
        this.toneEl.src = silent;
        this.toneEl.volume = 0.01;
        const p = this.toneEl.play();
        if (p) {
          void p
            .then(() => {
              this.toneEl?.pause();
              if (this.toneEl) {
                this.toneEl.currentTime = 0;
                this.toneEl.volume = 1;
              }
            })
            .catch(() => {
              this.unlocked = false;
            });
        }
      }
    } catch {
      this.unlocked = false;
    }
  }

  playTone(tone: SoundTone): void {
    if (tone === 'silent') return;
    this.setIosPlaybackSession();
    this.ensureAudioElements();
    if (!this.toneEl) return;

    const url = this.getToneUrl(tone);
    try {
      this.toneEl.pause();
      if (this.toneEl.src !== url) {
        this.toneEl.src = url;
      }
      this.toneEl.currentTime = 0;
      this.toneEl.volume = 1;
      void this.toneEl.play().catch(() => undefined);
    } catch {
      // ignore
    }
  }

  previewAmbient(kind: AmbientKind, volumePercent: number, durationMs = 4000): void {
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    if (kind === 'off') {
      this.stopAmbient();
      return;
    }
    this.startAmbient(kind, volumePercent);
    this.previewTimer = window.setTimeout(() => {
      this.previewTimer = null;
      this.stopAmbient();
    }, durationMs);
  }

  startAmbient(kind: AmbientKind, volumePercent: number): void {
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    this.volume = Math.min(1, Math.max(0, volumePercent / 100));
    if (kind === 'off') {
      this.stopAmbient();
      return;
    }

    this.setIosPlaybackSession();
    this.ensureAudioElements();
    if (!this.ambientEl) return;

    const url = this.getAmbientUrl(kind);
    const sameKind = this.currentAmbient === kind && this.ambientEl.src === url;
    this.currentAmbient = kind;
    this.applyAmbientVolume();

    if (sameKind && !this.ambientEl.paused) {
      return;
    }

    try {
      if (this.ambientEl.src !== url) {
        this.ambientEl.src = url;
      }
      this.ambientEl.loop = true;
      void this.ambientEl.play().catch(() => undefined);
    } catch {
      // ignore
    }
  }

  stopAmbient(): void {
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    if (this.ambientEl) {
      try {
        this.ambientEl.pause();
        this.ambientEl.currentTime = 0;
      } catch {
        // ignore
      }
    }
    this.currentAmbient = 'off';
  }

  setAmbientVolume(volumePercent: number): void {
    this.volume = Math.min(1, Math.max(0, volumePercent / 100));
    this.applyAmbientVolume();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyAmbientVolume();
  }

  isMuted(): boolean {
    return this.muted;
  }

  private applyAmbientVolume(): void {
    if (!this.ambientEl) return;
    this.ambientEl.muted = this.muted;
    // Note: iOS ignores HTMLAudioElement.volume (uses hardware volume buttons),
    // while desktop honors el.volume smoothly.
    this.ambientEl.volume = this.muted ? 0 : Math.min(1, Math.max(0.02, this.volume));
  }
}
