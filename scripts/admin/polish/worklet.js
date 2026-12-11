// Squaredrum Polish: runs the chain live while you listen. Loaded by app.js with audioWorklet.addModule.
import { Chain } from "./dsp.js";

class PolishProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chain = new Chain(sampleRate);
    this.chain.meterOn = true; // live loudness for the Output card
    this.mx = {}; this.acc = 0; // live meters: the most each module cut in the last ~50 ms
    this.port.onmessage = ({ data }) => {
      if (data.type === "params") this.chain.setParams(data.p);
      else if (data.type === "ab") this.chain.setAB(data.ab, data.fair);
      else if (data.type === "reset") this.chain.reset();
    };
  }
  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const l = inp[0], r = inp[1] ?? inp[0];
    const pol = outputs[1];
    this.chain.process(l, r, out[0], out[1] ?? new Float32Array(l.length), pol?.[0] ?? null, pol?.[1] ?? null);
    const c = this.chain, s = c.s, mx = this.mx;
    const up = Math.max(c.dc[0].up, c.dc[1].up); c.dc[0].up = c.dc[1].up = 1; // the highest flat top rebuilt since the last look
    const v = { declip: 20 * Math.log10(up), denoise: c.dn.red, reso: c.resoNow, low: -s.boom.v, smart: c.sm.now, mud: -s.mud.v, vocal: -s.tail.v, fizz: Math.max(-s.fizz.v, -s.fizz2.v), punch: Math.abs(c.pg), stereo: -s.stab.v, level: -s.lev.v, out: -20 * Math.log10(c.limMin) };
    c.limMin = 1;
    for (const k in v) if (!(mx[k] >= v[k])) mx[k] = v[k];
    this.acc += l.length;
    if (this.acc >= sampleRate * 0.05) { this.port.postMessage({ type: "meter", v: mx, loud: c.loud() }); this.mx = {}; this.acc = 0; }
    return true;
  }
}

registerProcessor("polish", PolishProcessor);
