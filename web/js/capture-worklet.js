// Hands every microphone sample to the page, in order, with the audio clock.
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.b = new Float32Array(1024); this.n = 0; this.t = 0; }
  process(inputs) {
    const x = inputs[0]?.[0]; if (!x) return true;
    if (this.n === 0) this.t = currentTime;
    this.b.set(x, this.n); this.n += x.length;
    if (this.n >= 1024) { this.port.postMessage({ x: this.b, t: this.t }, [this.b.buffer]); this.b = new Float32Array(1024); this.n = 0; }
    return true;
  }
}
registerProcessor('etude-capture', Capture);
