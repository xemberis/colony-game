import type { AmbientMix } from '../state/ambientMix';

/** Uses Phaser's existing context; never creates/resumes/closes a context. */
export class AmbientAudio {
  private channels: { source: AudioBufferSourceNode; filter: BiquadFilterNode; gain: GainNode; key: keyof AmbientMix }[] = [];
  private disposed = false;

  constructor(private readonly context: AudioContext, private readonly destination: AudioNode) {}

  update(mix: AmbientMix, volume: number): void {
    if (this.disposed || this.context.state !== 'running') return;
    try {
      if (!this.channels.length && volume > 0 && Object.values(mix).some(v => v > 0)) this.create();
      const now = this.context.currentTime;
      for (const c of this.channels) {
        const value = Number.isFinite(mix[c.key]) ? Math.max(0, Math.min(1, mix[c.key])) : 0;
        // Keep substantial headroom for BGM and event effects. No overlapping ramps.
        c.gain.gain.cancelScheduledValues(now);
        c.gain.gain.setTargetAtTime(value * Math.max(0, Math.min(1, volume)) * 0.12, now, 0.18);
      }
    } catch { this.destroy(); }
  }

  private create(): void {
    for (const [key, frequency, type] of [
      ['market', 650, 'bandpass'], ['forge', 2450, 'lowpass'], ['river', 450, 'lowpass'],
    ] as const) {
      const source = this.context.createBufferSource();
      const filter = this.context.createBiquadFilter();
      const gain = this.context.createGain();
      // Register nodes before setup so partial initialization is cleaned up on failure.
      this.channels.push({ source, filter, gain, key });
      const buffer = this.context.createBuffer(1, this.context.sampleRate * 2, this.context.sampleRate);
      const data = buffer.getChannelData(0);
      let seed: number = frequency;
      for (let i = 0; i < data.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
        const noise = seed / 2147483648;
        if (key !== 'forge') {
          data[i] = noise;
          continue;
        }
        const time = i / this.context.sampleRate;
        // An uneven pair of blows with a short damped ring and a quiet hearth.
        const elapsed = time - (time >= 1.11 ? 1.11 : 0.43);
        const ring = elapsed >= 0
          ? (Math.sin(elapsed * Math.PI * 2 * 630) * 0.72 + Math.sin(elapsed * Math.PI * 2 * 1143) * 0.28)
            * Math.exp(-elapsed * 26) + 0.19 * noise * Math.exp(-elapsed * 105)
          : 0;
        data[i] = (time >= 1.11 ? 0.68 : 1) * ring + noise * 0.045;
      }
      source.buffer = buffer;
      source.loop = true;
      filter.type = type;
      filter.frequency.value = frequency;
      gain.gain.value = 0;
      source.connect(filter); filter.connect(gain); gain.connect(this.destination);
      source.start();
    }
  }

  destroy(): void {
    this.disposed = true;
    for (const c of this.channels) {
      try { c.source.stop(); } catch { /* may not have started */ }
      for (const node of [c.source, c.filter, c.gain]) { try { node.disconnect(); } catch { /* context may be gone */ } }
    }
    this.channels = [];
  }
}
