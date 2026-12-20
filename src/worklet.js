class Music extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.e = new WebAssembly.Instance(o.processorOptions.mod).exports;
    this.grid = new Float32Array(
      this.e.memory.buffer,
      this.e.grid(),
      this.e.grid_len(),
    );
    this.audio = new Float32Array(this.e.memory.buffer, this.e.output(), 4096);
    this.quantum = this.audio.subarray(0, 128);
    this.fadeStep = 250 / sampleRate;
    this.count = 0;
    this.sent = false;
    this.meter = new Float64Array(5);
    this.peaks = new Float32Array(this.e.memory.buffer, this.e.peaks(), 4);
    this.levels = new Float32Array(this.e.memory.buffer, this.e.levels(), 4);
    this.fade = 0;
    this.last = 0;
    this.offset = 0;
    this.port.onmessage = ({ data: d }) => {
      if (d === false) {
        this.sent = false;
        return;
      }
      if (d.seek !== undefined) {
        this.e.seek(d.seek);
        this.offset = this.last;
        this.fade = 0;
        this.meter.fill(0);
        this.count = 0;
      }
      for (let i = 0; i < d.patches.length; i++) {
        const patch = d.patches[i];
        this.grid.set(patch.values, patch.offset);
      }
      this.levels.set(d.levels);
      this.p = d.p;
      this.play = d.play;
      this.port.postMessage(true);
    };
  }
  process(_, outputs) {
    if (!this.play || !this.p) {
      if (this.last !== 0) {
        const out = outputs[0][0];
        for (let i = 0; i < out.length; i++)
          out[i] = this.last * (1 - (i + 1) / out.length);
        this.last = 0;
      }
      this.fade = 0;
      this.offset = 0;
      return true;
    }
    const out = outputs[0][0],
      p = this.p;
    const clock = this.e.render(
      out.length,
      sampleRate,
      p.bpm,
      p.wet,
      p.style,
      p.bright,
    );
    if (this.fade === 1 && out.length === this.quantum.length)
      out.set(this.quantum);
    else
      for (let i = 0; i < out.length; i++) {
        this.fade = Math.min(1, this.fade + this.fadeStep);
        out[i] = this.audio[i] * this.fade + this.offset * (1 - this.fade);
      }
    this.last = out[out.length - 1];
    for (let k = 0; k < 4; k++)
      this.meter[k + 1] = Math.max(this.peaks[k], this.meter[k + 1]);
    if (!(this.count++ % 6) && !this.sent) {
      this.sent = true;
      this.meter[0] = clock;
      this.port.postMessage(this.meter);
      this.meter.fill(0);
    }
    return true;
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
