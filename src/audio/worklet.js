class Music extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.e = new WebAssembly.Instance(o.processorOptions.mod).exports;
    this.grid = new Float32Array(
      this.e.memory.buffer,
      this.e.grid(),
      this.e.grid_len(),
    );
    // The engine writes the whole left channel, then the whole right.
    this.audio = [0, 1].map(
      (ear) =>
        new Float32Array(
          this.e.memory.buffer,
          this.e.output() + ear * 4096 * 4,
          4096,
        ),
    );
    this.quantum = this.audio.map((audio) => audio.subarray(0, 128));
    this.rate = sampleRate;
    this.fadeStep = 250 / this.rate;
    this.meterPeriod = this.rate / 60;
    this.count = this.meterPeriod;
    this.sent = false;
    const lanes = this.grid.length / (128 * 4);
    this.meter = new Float64Array(lanes + 1);
    this.peaks = new Float32Array(this.e.memory.buffer, this.e.peaks(), lanes);
    this.fade = 0;
    this.last = [0, 0];
    this.offset = [0, 0];
    this.port.onmessage = ({ data: d }) => {
      if (d === false) {
        this.sent = false;
        return;
      }
      this.e.bars(d.p.bars);
      this.e.synth(d.p.synth);
      this.e.finish(...d.master);
      if (d.seek !== undefined) {
        this.e.seek(d.seek);
        this.offset = this.last.slice();
        this.fade = 0;
        this.meter.fill(0);
        this.count = this.meterPeriod;
      }
      for (let i = 0; i < d.patches.length; i++) {
        const patch = d.patches[i];
        this.grid.set(patch.values, patch.offset);
      }
      for (let i = 0; i < d.mix.length; i++) this.e.lane(i, ...d.mix[i]);
      this.p = d.p;
      this.play = d.play;
      this.loop = d.loop;
      this.probe = d.onset ? this.e.remaining(this.rate, d.p.bpm) : 0;
      this.port.postMessage(true);
    };
  }
  process(_, [ears]) {
    if (!this.play || !this.p) {
      for (let ear = 0; ear < ears.length; ear++) {
        const out = ears[ear],
          last = this.last[ear];
        if (last !== 0)
          for (let i = 0; i < out.length; i++)
            out[i] = last * (1 - (i + 1) / out.length);
      }
      this.last.fill(0);
      this.offset.fill(0);
      this.fade = 0;
      return true;
    }
    const size = ears[0].length,
      p = this.p;
    // Stop on the audio thread even if the UI is stalled or a meter message
    // is outstanding. Fade across blocks, never into the next downbeat.
    const left = this.loop ? Infinity : this.e.remaining(this.rate, p.bpm);
    const frames = Math.min(left, size);
    const clock = this.e.render(frames, this.rate, p.bpm, p.style);
    const initialFade = this.fade;
    const steady =
      initialFade === 1 &&
      size === this.quantum[0].length &&
      (left - frames) * this.fadeStep >= 1;
    for (let ear = 0; ear < ears.length; ear++) {
      const out = ears[ear],
        audio = this.audio[ear],
        offset = this.offset[ear];
      if (steady) {
        out.set(this.quantum[ear]);
        continue;
      }
      let fade = initialFade;
      for (let i = 0; i < frames; i++) {
        fade += this.fadeStep;
        if (fade > 1) fade = 1;
        out[i] =
          (audio[i] * fade + offset * (1 - fade)) *
          Math.min(1, (left - i - 1) * this.fadeStep);
      }
      this.fade = fade;
    }
    if (this.probe) {
      // Measure once, within the first pass. A fading previous note cannot
      // qualify by itself: the fresh signal must also reach -60 dBFS.
      const end = Math.min(this.probe, frames);
      this.probe -= end;
      for (let i = 0; i < end; i++) {
        const gain = Math.min(1, initialFade + (i + 1) * this.fadeStep);
        if (!this.audible(ears, i, gain)) continue;
        this.probe = 0;
        this.port.postMessage((currentFrame + i) / this.rate);
        break;
      }
    }
    if (left <= size) {
      for (let ear = 0; ear < ears.length; ear++) ears[ear].fill(0, frames);
      this.last.fill(0);
      this.play = false;
      this.port.postMessage(null);
      return true;
    }
    for (let ear = 0; ear < ears.length; ear++)
      this.last[ear] = ears[ear][size - 1];
    for (let k = 0; k < this.peaks.length; k++)
      if (this.peaks[k] > this.meter[k + 1]) this.meter[k + 1] = this.peaks[k];
    // Follow elapsed audio time, even at high rates or variable block sizes.
    this.count += frames;
    if (!this.sent && this.count >= this.meterPeriod) {
      this.count %= this.meterPeriod;
      this.sent = true;
      this.meter[0] = clock;
      this.port.postMessage(this.meter);
      this.meter.fill(0);
    }
    return true;
  }
  // Whether a fresh sound reaches either ear at this frame.
  audible(ears, i, gain) {
    for (let ear = 0; ear < ears.length; ear++)
      if (
        Math.abs(ears[ear][i]) >= 0.001 &&
        Math.abs(this.audio[ear][i]) * gain >= 0.001
      )
        return true;
    return false;
  }
}
registerProcessor("music", Music);

// Collect contiguous microphone samples without routing the mic to speakers.
// The port clones each packet, allowing this small buffer to be reused.
class Input extends AudioWorkletProcessor {
  constructor() {
    super();
    this.packet = new Float32Array(Math.round(sampleRate * 0.02));
    this.index = 0;
    this.running = true;
    this.inFlight = 0;
    this.port.onmessage = ({ data }) => {
      if (data === "stop") this.running = false;
      else this.inFlight--;
    };
  }
  process(inputs) {
    if (!this.running) return false;
    const mono = inputs[0]?.[0];
    if (mono)
      for (let i = 0; i < mono.length; i++) {
        this.packet[this.index++] = mono[i];
        if (this.index === this.packet.length) {
          // Stop a stalled consumer before it can grow an unbounded mic queue.
          if (this.inFlight >= 50) {
            this.port.postMessage(null);
            return false;
          }
          this.inFlight++;
          this.port.postMessage(this.packet);
          this.index = 0;
        }
      }
    return true;
  }
}
registerProcessor("input", Input);
