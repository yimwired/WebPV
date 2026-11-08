/**
 * The stall's sounds, synthesised so there is nothing to download: a griddle's
 * sizzle, the flop of a landing crepe, fruit dropping, a stamp on the bill.
 * Browsers only start audio from a gesture, so this waits for the first click.
 */

export class StallSound {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private sizzleGain: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private on = false;

  async enable(): Promise<boolean> {
    if (typeof window === "undefined" || !("AudioContext" in window)) return false;
    if (!this.context) {
      const context = new AudioContext();
      this.context = context;
      this.master = context.createGain();
      this.master.gain.value = 0.8;
      this.master.connect(context.destination);

      const length = context.sampleRate * 2;
      this.noise = context.createBuffer(1, length, context.sampleRate);
      const samples = this.noise.getChannelData(0);
      for (let i = 0; i < length; i++) samples[i] = Math.random() * 2 - 1;

      // Sizzle is noise pushed up high, with slow random swells.
      const source = context.createBufferSource();
      source.buffer = this.noise;
      source.loop = true;
      const high = context.createBiquadFilter();
      high.type = "highpass";
      high.frequency.value = 3400;
      const peak = context.createBiquadFilter();
      peak.type = "peaking";
      peak.frequency.value = 6800;
      peak.gain.value = 7;
      // The swell scales the sizzle rather than adding to it, so a level of 0 is silence. Added
      // to the level's own gain, it went on hissing with the sound switched off.
      const swellGain = context.createGain();
      swellGain.gain.value = 1;
      const swell = context.createOscillator();
      swell.frequency.value = 0.37;
      const swellDepth = context.createGain();
      swellDepth.gain.value = 0.34;
      swell.connect(swellDepth);
      swellDepth.connect(swellGain.gain);
      this.sizzleGain = context.createGain();
      this.sizzleGain.gain.value = 0;
      source.connect(high);
      high.connect(peak);
      peak.connect(swellGain);
      swellGain.connect(this.sizzleGain);
      this.sizzleGain.connect(this.master);
      source.start();
      swell.start();
    }
    if (this.context.state === "suspended") await this.context.resume();
    this.on = this.context.state === "running";
    return this.on;
  }

  disable() {
    this.on = false;
    if (this.sizzleGain && this.context) this.sizzleGain.gain.setTargetAtTime(0, this.context.currentTime, 0.08);
  }

  /** How hard the griddle is frying, from 0 to 1. */
  setSizzle(level: number) {
    if (!this.on || !this.sizzleGain || !this.context) return;
    this.sizzleGain.gain.setTargetAtTime(level * 0.035, this.context.currentTime, 0.2);
  }

  private burst(frequency: number, q: number, peak: number, length: number, type: BiquadFilterType = "bandpass") {
    if (!this.on || !this.context || !this.noise || !this.master) return;
    const now = this.context.currentTime;
    const source = this.context.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    const filter = this.context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const gain = this.context.createGain();
    gain.gain.setValueAtTime(peak, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + length);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    source.start(now, Math.random());
    source.stop(now + length + 0.02);
  }

  private thump(frequency: number, peak: number, length: number) {
    if (!this.on || !this.context || !this.master) return;
    const now = this.context.currentTime;
    const oscillator = this.context.createOscillator();
    oscillator.frequency.setValueAtTime(frequency * 1.8, now);
    oscillator.frequency.exponentialRampToValueAtTime(frequency, now + 0.06);
    const gain = this.context.createGain();
    gain.gain.setValueAtTime(peak, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + length);
    oscillator.connect(gain);
    gain.connect(this.master);
    oscillator.start(now);
    oscillator.stop(now + length + 0.02);
  }

  /** A soft, wet slap as the crepe lands. */
  flop() {
    this.thump(82, 0.4, 0.18);
    this.burst(900, 0.7, 0.2, 0.16);
    this.burst(6000, 0.5, 0.05, 0.5, "highpass");
  }

  whoosh() {
    this.burst(1200, 0.5, 0.1, 0.34);
  }

  drop() {
    this.thump(190 + Math.random() * 90, 0.09, 0.07);
    this.burst(2600 + Math.random() * 1500, 2.4, 0.05, 0.06);
  }

  scrape() {
    this.burst(2400, 1.4, 0.13, 0.75);
  }

  /** The bottle's nozzle letting go. */
  squeeze() {
    this.burst(1500, 3.5, 0.045, 0.09);
  }

  stamp() {
    this.thump(120, 0.6, 0.14);
    this.burst(700, 0.8, 0.26, 0.07);
  }

  dispose() {
    void this.context?.close();
    this.context = null;
  }
}
