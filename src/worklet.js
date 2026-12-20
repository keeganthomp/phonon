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
    this.rate = sampleRate;
    this.fadeStep = 250 / this.rate;
    this.count = 0;
    this.sent = false;
    const lanes = this.grid.length / (128 * 4);
    this.meter = new Float64Array(lanes + 1);
    this.peaks = new Float32Array(this.e.memory.buffer, this.e.peaks(), lanes);
    this.fade = 0;
    this.last = 0;
    this.offset = 0;
    this.port.onmessage = ({ data: d }) => {
      if (d === false) {
        this.sent = false;
        return;
      }
      this.e.bars(d.p.bars);
      this.e.synth(d.p.synth);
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
      for (let i = 0; i < d.mix.length; i++) this.e.lane(i, ...d.mix[i]);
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
    const clock = this.e.render(out.length, this.rate, p.bpm, p.style);
    if (this.fade === 1 && out.length === this.quantum.length)
      out.set(this.quantum);
    else
      for (let i = 0; i < out.length; i++) {
        this.fade += this.fadeStep;
        if (this.fade > 1) this.fade = 1;
        out[i] = this.audio[i] * this.fade + this.offset * (1 - this.fade);
      }
    this.last = out[out.length - 1];
    for (let k = 0; k < this.peaks.length; k++)
      if (this.peaks[k] > this.meter[k + 1]) this.meter[k + 1] = this.peaks[k];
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
