// Notes played by hand, on their own copy of the engine. Playback and exports
// never depend on what the player is doing. The loop passes straight through.
class Live extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.e = new WebAssembly.Instance(o.processorOptions.mod).exports;
    // The engine writes the whole left channel, then the whole right.
    this.audio = [0, 1].map(
      (ear) =>
        new Float32Array(
          this.e.memory.buffer,
          this.e.output() + ear * 4096 * 4,
          4096,
        ),
    );
    this.bpm = 96;
    this.style = 0;
    // The engine learns its sample rate from its first block.
    this.e.render(128, sampleRate, this.bpm, this.style);
    this.port.onmessage = ({ data: d }) => {
      if (d.type === "strike")
        this.e.strike(d.lane, d.pitch, d.velocity, d.steps);
      else if (d.type === "lift") this.e.lift(d.lane, d.pitch);
      else {
        this.bpm = d.bpm;
        this.style = d.style;
        this.e.synth(d.synth);
        this.e.finish(...d.master);
        for (let i = 0; i < d.mix.length; i++) this.e.lane(i, ...d.mix[i]);
      }
    };
  }
  process([input], [ears]) {
    this.e.render(ears[0].length, sampleRate, this.bpm, this.style);
    for (let ear = 0; ear < ears.length; ear++) {
      const out = ears[ear],
        audio = this.audio[ear],
        loop = input[ear];
      for (let i = 0; i < out.length; i++) {
        const played = audio[i];
        const under = loop ? loop[i] : 0;
        // Round off only what the player adds, so an untouched loop stays exact.
        out[i] = played ? under + knee(under + played) - knee(under) : under;
      }
    }
    return true;
  }
}
// The engine's own output curve above 0.7.
function knee(x) {
  const over = Math.abs(x) - 0.7;
  return over > 0 ? Math.sign(x) * (0.7 + over / (1 + over / 0.3)) : x;
}
registerProcessor("live", Live);
