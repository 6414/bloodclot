# Bloodclot

Bloodclot is a read-only Solana memecoin intelligence terminal. It combines Bubblemaps-style wallet clustering with receipt-backed Narrative Strength and larp verification. Clustering, scores, and the narrative verdict are computed by a compiled [Blood](https://blood-lang.org/) engine. Every red and green flag keeps a receipt URL.

Paste a mint. Bloodclot reads public market, chain, domain, and repository data, maps linked holders, and stamps a verdict: `CLEAN`, `CAUTION`, `CLOTTED`, `SKETCHY`, or `LARP`.

## Features

- **Compiled Blood engine.** Holder concentration, cluster unions, coin score, narrative score, and snapshot diffs run in `engine/*.blood`, compiled to a native binary with a WebAssembly fallback.
- **Token-account tracing.** Linked wallets are traced from each top holder's token account (ATA), not from a short window of the owner wallet's latest signatures. The tracer looks for shared fee payers, launch-window co-entry, direct holder transfers, and a shared SOL funder when that funder is visible.
- **Honest incomplete traces.** If fewer than half of the requested non-LP holders can be traced, the dossier says `TRACE INCOMPLETE` and does not award a clean cluster read.
- **LP and burn exclusion.** AMM vaults, burn addresses, and known program accounts are tagged and left out of Top 10 concentration by default.
- **Narrative Strength.** The dossier classifies the pitch, quotes the live site or public metadata, and lists evidence-backed reasons the story is strong or weak.
- **Compare, diffs, and case files.** Compare two mints side by side, diff a saved holder snapshot, and export a case-file PNG.
- **Free public data.** Scans use public Solana RPC, DexScreener, GeckoTerminal, RugCheck, RDAP, and unauthenticated GitHub. RPC calls are batched, paced, retried, coalesced, and cached.

## Architecture

```text
Browser  →  Node HTTP server  →  collectors (RPC, market, site, RDAP, GitHub)
                              →  Blood engine (clusters, scores, narrative, diffs)
                              →  editorial dossier, bubble map, compare, export
```

- `engine/` is the Blood core: types, clustering, scoring, narrative evaluation, and snapshot diffs.
- `server.mjs` and `src/` collect public data, cache RPC results, and serve scans, compare, and snapshots.
- `public/` is the editorial-noir frontend: dossier, bubble map, evidence ledger, and case-file export.

Holder snapshots use Postgres when `DATABASE_URL` is set, and local PGlite otherwise. The RPC cache stays in memory and a best-effort SQLite file.

## Prerequisites

- Node.js 20 or newer
- Blood 0.0.21 or newer, matching the pin in `engine/package.blood`
- Git

Blood is early pre-alpha. Install the toolchain before building the engine from source.

### Install Blood on Linux or macOS

```sh
curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh
sh install.sh --version 0.0.21
export PATH="$HOME/.blood/bin:$PATH"
blood --version
```

Platform notes from the Blood project:

| Platform | Needs |
|---|---|
| macOS 15+ on Apple Silicon | Xcode Command Line Tools |
| Linux x86-64 | glibc 2.27+, Clang 16+, an Intel Haswell or AMD Zen CPU or newer |
| Linux arm64 | glibc 2.27+, Clang 16+, an AWS Graviton2 or Raspberry Pi 5 CPU or newer |

On macOS and Linux, `blood update` installs a newer release. Bloodclot currently pins toolchain `0.0.21`.

### Windows

Windows 10/11 x86-64 support in Blood is experimental. Follow the official [Windows guide](https://github.com/anomalyco/blood/blob/HEAD/docs/windows-bootstrap.md). If the `0.0.21` release includes `blood-0.0.21-windows-x86_64.zip`, the installer is:

```powershell
pwsh -File install.ps1 -Version 0.0.21
```

Bloodclot itself is a Node server. It has been exercised on Linux. Treat Windows as experimental until you have run the tests there.

## Quickstart

```sh
git clone https://github.com/6414/bloodclot.git
cd bloodclot
npm install
npm run build
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). A scan lives at `/scan/<mint>`. Compare two mints at `/compare/<mintA>/<mintB>`.

`npm run build` runs `blood test`, compiles the native engine, and builds the Wasm fallback. Prebuilt engine binaries are included so a checkout can start even before a rebuild, but a public clone should rebuild with the installed toolchain.

### Tests

```sh
cd engine && blood test && blood check
cd .. && npm test
```

`npm test` runs the Node runtime tests, then `blood test` and `blood check`.

## Public RPC and configuration

By default Bloodclot uses free public Solana RPC:

- `https://api.mainnet-beta.solana.com`
- `https://api.mainnet.solana.com`

Account reads may fall back to PublicNode. Signature history does not: PublicNode has returned empty history for accounts that still have transactions on a full-history node. Official public RPC currently disables `getTokenLargestAccounts`. When that happens, Bloodclot loads the free RugCheck holder report, verifies token accounts on RPC, and labels the holder source.

Public RPC is rate-limited. Bloodclot stays under the published per-method budget, batches calls, and caches results. A cold scan of a fresh mint can still take a minute.

To prefer your own full-history RPC, set `SOLANA_RPC_URL` before starting the server. The public endpoints remain fallbacks.

```sh
export SOLANA_RPC_URL="https://your-rpc.example"
npm start
```

Copy `.env.example` if you want a local checklist of optional variables. Do not commit a real `.env` file.

Other optional variables:

| Variable | Purpose |
|---|---|
| `PORT` | HTTP port. Default `3000`. |
| `DATABASE_URL` | Postgres URL for holder snapshots. |
| `BLOODCLOT_CACHE` | SQLite cache path. Default `/tmp/bloodclot-cache.sqlite`. |
| `BLOODCLOT_PGLITE` | Local PGlite directory when Postgres is unset. |

## Disclaimer

Bloodclot is a read-only analysis tool. It does not trade, sign transactions, or custody funds. Scores and verdicts are research aids, not financial advice. Do your own research.

Blood is pre-alpha and may change without backward compatibility before 1.0. Public data sources can be incomplete, delayed, or rate-limited. An incomplete holder trace is labeled as incomplete; it is not a clean bill of health.

## License

MIT. See [LICENSE](LICENSE). Copyright 2026 Divine Uzuyem.
