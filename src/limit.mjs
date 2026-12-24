import { sleep } from "./http.mjs";

export function jitter(baseMs, spread = 0.35) {
  const delta = baseMs * spread;
  return Math.max(0, Math.round(baseMs - delta + Math.random() * delta * 2));
}

export class TokenBucket {
  constructor({ ratePerSec = 6, burst = 8 } = {}) {
    this.ratePerSec = ratePerSec;
    this.burst = burst;
    this.tokens = burst;
    this.updated = Date.now();
    this.chain = Promise.resolve();
  }

  refill() {
    const now = Date.now();
    const add = ((now - this.updated) / 1000) * this.ratePerSec;
    this.tokens = Math.min(this.burst, this.tokens + add);
    this.updated = now;
  }

  take(cost = 1) {
    const run = this.chain.then(async () => {
      let left = Math.max(1, cost);
      while (left > 0) {
        const need = Math.min(left, this.burst);
        for (;;) {
          this.refill();
          if (this.tokens >= need) {
            this.tokens -= need;
            break;
          }
          const missing = need - this.tokens;
          await sleep(jitter((missing / this.ratePerSec) * 1000, 0.15));
        }
        left -= need;
      }
    });
    this.chain = run.catch(() => {});
    return run;
  }
}

export class Gate {
  constructor(limit = 2) {
    this.limit = limit;
    this.active = 0;
    this.waiters = [];
  }

  async run(fn) {
    if (this.active >= this.limit) {
      await new Promise((resolve) => this.waiters.push(resolve));
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}
