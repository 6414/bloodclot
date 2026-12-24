/** Public program IDs and widely published exchange wallets. Used only to label and skip traces. */
const PROGRAMS = {
  "11111111111111111111111111111111": { kind: "program", label: "System Program", skipTrace: true },
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: { kind: "program", label: "Token Program", skipTrace: true },
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: { kind: "program", label: "Token-2022", skipTrace: true },
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: { kind: "program", label: "Associated Token", skipTrace: true },
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": { kind: "amm", label: "Raydium AMM v4", skipTrace: true },
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: { kind: "amm", label: "Raydium CPMM", skipTrace: true },
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: { kind: "amm", label: "Raydium CLMM", skipTrace: true },
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: { kind: "amm", label: "Orca Whirlpool", skipTrace: true },
  "9W959DqEETiGZocYWCQPaJ6sBmUzgfxXfqGeTEdp3aQP": { kind: "amm", label: "Orca Swap v2", skipTrace: true },
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: { kind: "amm", label: "Meteora DLMM", skipTrace: true },
  Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: { kind: "amm", label: "Meteora Pools", skipTrace: true },
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: { kind: "amm", label: "Meteora DAMM v2", skipTrace: true },
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": { kind: "amm", label: "Pump.fun", skipTrace: true },
  "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1": { kind: "amm", label: "Raydium authority", skipTrace: true },
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: { kind: "amm", label: "PumpSwap", skipTrace: true },
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: { kind: "program", label: "Jupiter v6", skipTrace: true },
};

const EXCHANGES = {
  "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM": "Binance",
  "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9": "Binance",
  "2ojv9BAiHUrvsm9gxDe7fJSzbNZSJcxZvf8dqmWGHG8S": "Binance",
  "53unSgGWqEWANcPYRF35B2Bgf8BkszUtcccKiXwGGLyr": "Binance US",
  H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS: "Coinbase",
  "2AQdpHJ2JpcEgPiATUXjQxA8QmafFegfQwSLWSprPicm": "Coinbase",
  GJRs4FwHtemZ5ZE9x3FNvJ8TMwitKTh21yxdRPqn7npE: "Coinbase",
  "5VCwKtCXgCJ6kit5FybXjvriW3xELsFDhYrPSqtJNmcD": "OKX",
  AC5RDfQFmDS1deWZos921JfqscXdByf8BKHs5ACWjtW2: "Bybit",
  FWznbcNXWQuHTawe9RxvQ2LdCENssh12dsznf4RiouN5: "Kraken",
};

const BURNS = {
  "11111111111111111111111111111111": "Burn",
  "1nc1nerator11111111111111111111111111111111": "Incinerator",
};

export function lookupKnown(address) {
  if (!address) return null;
  if (BURNS[address]) return { kind: "burn", label: BURNS[address], skipTrace: true };
  if (PROGRAMS[address]) return { ...PROGRAMS[address] };
  if (EXCHANGES[address]) return { kind: "exchange", label: EXCHANGES[address], skipTrace: true };
  return null;
}

export function isBurnAddress(address) {
  return Boolean(address && BURNS[address]);
}

export function isVaultKind(kind) {
  return kind === "lp" || kind === "burn" || kind === "amm" || kind === "program";
}
