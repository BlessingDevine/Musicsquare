// Squaredrum Polish: runs the chain live while you listen. Loaded by app.js with audioWorklet.addModule.
import { Chain } from "./dsp.js";

class PolishProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chain = new Chain(sampleRate);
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
    return true;
  }
}

registerProcessor("polish", PolishProcessor);
