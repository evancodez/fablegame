// Module worker: builds character parts off the main thread (see buildHumanAssets in humanparts.js).
import { buildPart } from './humanparts.js';

self.onmessage = (e) => {
  const { names, quality } = e.data;
  for (const name of names) {
    try {
      const result = buildPart(name, quality);
      const transfer = [];
      const add = (m) => { for (const v of Object.values(m)) if (ArrayBuffer.isView(v) && !transfer.includes(v.buffer)) transfer.push(v.buffer); };
      for (const m of Object.values(result.G)) add(m);
      for (const m of Object.values(result.G1)) add(m);
      if (result.hit) add(result.hit);
      self.postMessage({ result }, transfer);
    } catch (err) {
      self.postMessage({ error: `${name}: ${err && err.stack || err}` });
    }
  }
};
