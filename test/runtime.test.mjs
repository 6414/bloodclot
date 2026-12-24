import test from "node:test";
import assert from "node:assert/strict";
import { cacheGet, cacheSet, cacheWrap, coalesce } from "../src/cache.mjs";
import { classifyHolder } from "../src/collect.mjs";
import { runDiff, runEngine } from "../src/engine.mjs";
import { extractSiteNarrative, normalizePitch } from "../src/narrativeExtract.mjs";
import { customRpcUrl, historyResultUsable } from "../src/rpc.mjs";
import { buildLinkageEdges, feePayerOf, mintTransfers, traceCoverage } from "../src/trace.mjs";
import { isBurnAddress, lookupKnown } from "../src/known.mjs";
import { Gate, TokenBucket } from "../src/limit.mjs";

test("known programs and exchange wallets skip traces", () => {
  const ray = lookupKnown("675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8");
  assert.equal(ray.kind, "amm");
  assert.equal(ray.skipTrace, true);
  const binance = lookupKnown("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM");
  assert.equal(binance.label, "Binance");
  assert.equal(binance.skipTrace, true);
  assert.equal(lookupKnown("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"), null);
});

test("cache returns fresh values and coalesces concurrent work", async () => {
  const key = `test:${Date.now()}`;
  let calls = 0;
  const load = () =>
    cacheWrap(key, 5_000, async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return { n: calls };
    });
  const [a, b] = await Promise.all([load(), load()]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.deepEqual(cacheGet(key), a);
});

test("coalesce shares one in-flight promise", async () => {
  let calls = 0;
  const job = () =>
    coalesce("same-job", async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return calls;
    });
  const [a, b] = await Promise.all([job(), job()]);
  assert.equal(a, 1);
  assert.equal(b, 1);
  assert.equal(calls, 1);
});

test("token bucket spaces a burst", async () => {
  const bucket = new TokenBucket({ ratePerSec: 20, burst: 1 });
  const start = Date.now();
  await bucket.take();
  await bucket.take();
  assert.ok(Date.now() - start >= 30);
});

test("token bucket accepts a cost larger than the burst", async () => {
  const bucket = new TokenBucket({ ratePerSec: 40, burst: 4 });
  const start = Date.now();
  await bucket.take(8);
  assert.ok(Date.now() - start < 1000);
});

test("gate limits concurrency", async () => {
  const gate = new Gate(1);
  let active = 0;
  let max = 0;
  const task = () =>
    gate.run(async () => {
      active += 1;
      max = Math.max(max, active);
      await new Promise((r) => setTimeout(r, 20));
      active -= 1;
    });
  await Promise.all([task(), task(), task()]);
  assert.equal(max, 1);
});

test("cacheSet survives a fresh read", () => {
  cacheSet("persist-check", { ok: true }, 10_000, 20_000);
  assert.deepEqual(cacheGet("persist-check"), { ok: true });
});

test("burn addresses and dex pair accounts tag as vaults", () => {
  assert.equal(isBurnAddress("11111111111111111111111111111111"), true);
  assert.equal(isBurnAddress("1nc1nerator11111111111111111111111111111111"), true);
  const burn = classifyHolder("1nc1nerator11111111111111111111111111111111", "TokenAcct", {}, new Set());
  assert.equal(burn.kind, "burn");
  const pairs = new Set(["Pair1111111111111111111111111111111111111"]);
  const lp = classifyHolder("Pair1111111111111111111111111111111111111", "VaultAcct", {}, pairs);
  assert.equal(lp.kind, "lp");
  const vault = classifyHolder("Wallet", "VaultToken", {}, new Set(), new Set(["VaultToken"]));
  assert.equal(vault.kind, "lp");
  const ray = classifyHolder("675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8", "X", {}, new Set());
  assert.equal(ray.kind, "lp");
});

test("custom RPC URL accepts only http endpoints without credentials", () => {
  assert.equal(customRpcUrl(""), "");
  assert.equal(customRpcUrl("https://rpc.example/solana"), "https://rpc.example/solana");
  assert.equal(customRpcUrl("ftp://rpc.example"), "");
  assert.equal(customRpcUrl("https://user:pass@rpc.example"), "");
});

test("empty signature history is not treated as a usable transaction", () => {
  assert.equal(historyResultUsable("getTransaction", null), false);
  assert.equal(historyResultUsable("getSignaturesForAddress", []), true);
  assert.equal(traceCoverage(2, 8).complete, false);
  assert.equal(traceCoverage(4, 8).complete, true);
});

test("token-account traces link shared fee payers and launch slots", () => {
  const tx = {
    slot: 50,
    blockTime: 1_700_000_100,
    transaction: { message: { accountKeys: [{ pubkey: "Bundler111" }, { pubkey: "HolderA" }], instructions: [] } },
    meta: { preBalances: [], postBalances: [], preTokenBalances: [], postTokenBalances: [], innerInstructions: [] },
  };
  assert.equal(feePayerOf(tx), "Bundler111");
  const edges = buildLinkageEdges(
    [
      {
        owner: "HolderA",
        token_account: "AtaA",
        traced: true,
        fee_payer: "Bundler111",
        slot: 100,
        time: 1_700_000_000,
        receipt: "https://solscan.io/tx/a",
        transfers: [],
      },
      {
        owner: "HolderB",
        token_account: "AtaB",
        traced: true,
        fee_payer: "Bundler111",
        slot: 101,
        time: 1_700_000_001,
        receipt: "https://solscan.io/tx/b",
        transfers: [{ source: "AtaA", destination: "AtaB", authority: "HolderA" }],
      },
    ],
    { mint: "Mint", pairCreatedUnix: 1_699_999_900 },
  );
  const kinds = edges.map((edge) => edge.kind).sort();
  assert.deepEqual(kinds, ["same_slot", "shared_fee_payer", "transfer"]);
});

test("mint transfer parser reads a holder-to-holder token move", () => {
  const tx = {
    transaction: {
      message: {
        accountKeys: [],
        instructions: [
          {
            parsed: {
              type: "transferChecked",
              info: { mint: "Mint", source: "AtaA", destination: "AtaB", authority: "HolderA" },
            },
          },
        ],
      },
    },
    meta: { innerInstructions: [], preTokenBalances: [], postTokenBalances: [] },
  };
  const moves = mintTransfers(tx, "Mint");
  assert.equal(moves[0].source, "AtaA");
  assert.equal(moves[0].destination, "AtaB");
});

test("site narrative extraction keeps the live pitch and drops scripts", () => {
  const extracted = extractSiteNarrative(`
    <html><head>
      <title>Night Dog</title>
      <meta name="description" content="A meme coin for night traders.">
      <meta property="og:description" content="Night Dog culture coin">
    </head><body>
      <h1>Night Dog</h1>
      <h2>Just a meme</h2>
      <script>window.secret = "nope"</script>
      <p>Hold the dog. No roadmap, no fake protocol.</p>
    </body></html>
  `);
  assert.equal(extracted.title, "Night Dog");
  assert.match(extracted.quote, /meme coin/i);
  assert.equal(extracted.pitch.includes("night dog"), true);
  assert.equal(extracted.excerpt.includes("secret"), false);
  assert.equal(normalizePitch("AI Protocol").includes(" ai protocol "), true);
});

test("blood narrative and incomplete trace stay honest", async () => {
  const incomplete = await runEngine({
    mint: "Mint1111111111111111111111111111111111111",
    now_unix: 1_800_000_000,
    name: "Test",
    symbol: "TST",
    supply: "1000000",
    holders: [
      { owner: "A", token_account: "A", amount: "100000", kind: "wallet", traced: true },
      { owner: "B", token_account: "B", amount: "80000", kind: "wallet", traced: true },
    ],
    liquidity_usd: 80000,
    website: "https://example.com",
    website_status: "live",
    holders_requested: 8,
    holders_traced: 2,
    site_pitch: " test meme dog ",
    pitch_quote: "A dog meme.",
    pitch_source: "website",
    site_chars: 200,
  });
  assert.equal(incomplete.ok, true);
  assert.equal(incomplete.trace_status, "incomplete");
  assert.match(incomplete.thesis, /TRACE INCOMPLETE \(2\/8 traced\)/);
  assert.equal(incomplete.green_flags.some((flag) => flag.code === "no_bundle"), false);
  assert.equal(incomplete.narrative_archetype, "PURE MEME / CULTURE");
  assert.ok(incomplete.narrative_brief.length > 20);
  assert.ok(incomplete.narrative_strong.length > 0);
  assert.ok(incomplete.narrative_weak.length > 0);
});

test("blood diff marks a shrinking holder", async () => {
  const out = await runDiff({
    supply: "1000000",
    before: [{ owner: "A", amount: "200000", kind: "wallet", rank: 1 }],
    after: [{ owner: "A", amount: "100000", kind: "wallet", rank: 1 }],
  });
  assert.equal(out.ok, true);
  assert.equal(out.shrunk, 1);
  assert.equal(out.deltas[0].direction, "down");
  assert.match(out.summary, /down/);
});
