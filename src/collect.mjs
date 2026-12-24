import { cacheWrap } from "./cache.mjs";
import { fetchJson } from "./http.mjs";
import { isBurnAddress, lookupKnown } from "./known.mjs";
import { extractSiteNarrative, normalizePitch, pitchQuote } from "./narrativeExtract.mjs";
import { explorerAccount, explorerToken, rpcCall } from "./rpc.mjs";
import { checkWebsite, domainOf } from "./safeSite.mjs";
import { traceTopHolders } from "./trace.mjs";

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isMint(value) {
  return typeof value === "string" && BASE58.test(value);
}

function pickPair(pairs, mint) {
  const list = (pairs || []).filter((p) => p?.chainId === "solana" && p?.baseToken?.address === mint);
  list.sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0));
  return list[0] || (pairs || []).find((p) => p?.chainId === "solana") || null;
}

function socialUrl(pair, geckoInfo, kind) {
  const socials = pair?.info?.socials || [];
  const hit = socials.find((s) => (s.type || "").toLowerCase() === kind);
  if (hit?.url) return hit.url;
  if (kind === "twitter" && geckoInfo?.twitter_handle) return `https://x.com/${geckoInfo.twitter_handle}`;
  if (kind === "telegram" && geckoInfo?.telegram_handle) return `https://t.me/${geckoInfo.telegram_handle}`;
  return "";
}

function websiteOf(pair, geckoInfo) {
  const sites = pair?.info?.websites || [];
  if (sites[0]?.url) return sites[0].url;
  if (geckoInfo?.websites?.[0]) return geckoInfo.websites[0];
  return "";
}

function githubOf(pair, geckoInfo) {
  const sites = [...(pair?.info?.websites || []), ...(pair?.info?.socials || [])];
  for (const s of sites) {
    const url = s.url || "";
    if (/github\.com\//i.test(url)) return url;
  }
  const desc = geckoInfo?.description || "";
  const m = desc.match(/https?:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/);
  return m ? m[0] : "";
}

function parseGithub(url) {
  const m = String(url || "").match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i);
  if (!m) return null;
  return { owner: m[1], repo: m[2].replace(/\.git$/, "") };
}

function parseRdapDate(json) {
  const events = json?.events || [];
  const reg = events.find((e) => /registration/i.test(e.eventAction || ""));
  if (!reg?.eventDate) return 0;
  const t = Date.parse(reg.eventDate);
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0;
}

function pairAddresses(pairs, mint) {
  const out = new Set();
  for (const pair of pairs || []) {
    if (pair?.chainId !== "solana") continue;
    if (pair?.baseToken?.address !== mint && pair?.quoteToken?.address !== mint) continue;
    if (pair.pairAddress) out.add(pair.pairAddress);
  }
  return out;
}

export function classifyHolder(owner, tokenAccount, known, pairs, vaults) {
  return labelFor(known, owner, tokenAccount, pairs, vaults);
}

function labelFor(known, owner, tokenAccount, pairs, vaults) {
  if (isBurnAddress(owner) || isBurnAddress(tokenAccount)) {
    return { kind: "burn", label: lookupKnown(owner)?.label || lookupKnown(tokenAccount)?.label || "Burn", skipTrace: true };
  }
  if (pairs?.has(owner) || pairs?.has(tokenAccount) || vaults?.has(owner) || vaults?.has(tokenAccount)) {
    return { kind: "lp", label: "LP vault", skipTrace: true };
  }
  const built = lookupKnown(owner) || lookupKnown(tokenAccount);
  if (built) {
    if (built.kind === "amm") return { kind: "lp", label: built.label, skipTrace: true };
    return built;
  }
  const a = known?.[owner] || known?.[tokenAccount];
  if (!a) return { kind: "wallet", label: "", skipTrace: false };
  const type = String(a.type || "").toUpperCase();
  const name = a.name || "";
  if (type === "AMM" || /pool|amm|vault|locker|raydium|orca|meteora|pumpswap|pump\.fun/i.test(name)) {
    return { kind: "lp", label: name || "LP", skipTrace: true };
  }
  if (/binance|coinbase|okx|bybit|kraken|exchange/i.test(name)) {
    return { kind: "exchange", label: name, skipTrace: true };
  }
  if (/burn|incinerator/i.test(name)) {
    return { kind: "burn", label: name, skipTrace: true };
  }
  return { kind: "wallet", label: name, skipTrace: false };
}

async function loadHolders(mint) {
  const largest = await rpcCall("getTokenLargestAccounts", [mint], { cacheTtl: 120_000 });
  if (largest.ok && Array.isArray(largest.result?.value) && largest.result.value.length) {
    return {
      source: "solana-rpc",
      receipt: explorerToken(mint),
      note: `Holder snapshot from ${largest.rpcUrl} getTokenLargestAccounts.`,
      rows: largest.result.value.slice(0, 20).map((row, i) => ({
        rank: i + 1,
        token_account: row.address,
        amount: String(row.amount || "0"),
        owner: "",
      })),
      known: {},
    };
  }

  const rugUrl = `https://api.rugcheck.xyz/v1/tokens/${mint}/report`;
  const rug = await cacheWrap(
    `rug:${mint}`,
    120_000,
    async () => {
      let last = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        last = await fetchJson(rugUrl, { timeoutMs: 16000, retries: 1 });
        if (last.ok && Array.isArray(last.json?.topHolders)) return last;
        await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
      }
      return last;
    },
    (v) => v.ok && Array.isArray(v.json?.topHolders),
    20 * 60_000,
  );
  const top = rug.json?.topHolders;
  if (rug.ok && Array.isArray(top) && top.length) {
    return {
      source: "rugcheck-public",
      receipt: rugUrl,
      note: "Official public RPC disables getTokenLargestAccounts. Top holders loaded from the free RugCheck report, then verified on Solana RPC.",
      known: rug.json?.knownAccounts || {},
      vaults: marketVaults(rug.json?.markets),
      rows: top.slice(0, 20).map((row, i) => ({
        rank: i + 1,
        token_account: row.address,
        amount: String(row.amount ?? "0"),
        owner: row.owner || "",
      })),
    };
  }

  return {
    source: "unavailable",
    receipt: explorerToken(mint),
    note: "Top holders could not be loaded from public RPC or the free RugCheck report.",
    rows: [],
    known: {},
    vaults: new Set(),
  };
}

function marketVaults(markets) {
  const out = new Set();
  for (const market of markets || []) {
    for (const key of ["pubkey", "liquidityA", "liquidityB"]) {
      if (market?.[key]) out.add(market[key]);
    }
    for (const side of ["liquidityAAccount", "liquidityBAccount"]) {
      const owner = market?.[side]?.owner;
      if (owner) out.add(owner);
    }
  }
  return out;
}

async function resolveOwners(rows) {
  const accounts = rows.filter((r) => r.token_account).map((r) => r.token_account);
  const verified = new Map();
  if (accounts.length) {
    const multi = await rpcCall("getMultipleAccounts", [accounts, { encoding: "jsonParsed" }], { cacheTtl: 90_000 });
    const values = multi.result?.value || [];
    accounts.forEach((addr, i) => {
      const info = values[i]?.data?.parsed?.info;
      if (info?.owner) verified.set(addr, { owner: info.owner, amount: info.tokenAmount?.amount });
    });
  }
  return rows.map((r) => {
    const v = verified.get(r.token_account);
    return {
      ...r,
      owner: v?.owner || r.owner,
      amount: v?.amount ? String(v.amount) : r.amount,
      verified: Boolean(v),
    };
  });
}

function baseHolders(resolved, known, pairs, vaults) {
  return resolved.map((row) => {
    const lab = labelFor(known, row.owner, row.token_account, pairs, vaults);
    return {
      rank: row.rank,
      token_account: row.token_account || "",
      owner: row.owner || "",
      amount: String(row.amount || "0"),
      kind: lab.kind,
      label: lab.label,
      skipTrace: Boolean(lab.skipTrace),
      traced: false,
      rate_limited: false,
      funder: "",
      funder_receipt: "",
      owner_receipt: row.owner ? explorerAccount(row.owner) : "",
      token_receipt: row.token_account ? explorerAccount(row.token_account) : "",
    };
  });
}

export async function collectScan(mint, { onStage } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const dexUrl = `https://api.dexscreener.com/latest/dex/tokens/${mint}`;
  const geckoUrl = `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}`;
  const geckoInfoUrl = `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}/info`;

  const rpcStarted = Date.now();
  const marketPromise = Promise.all([
    cacheWrap(`dex:${mint}`, 5 * 60_000, () => fetchJson(dexUrl), (v) => v.ok && v.json?.pairs, 30 * 60_000),
    cacheWrap(`gecko:${mint}`, 5 * 60_000, () => fetchJson(geckoUrl, { headers: { accept: "application/json" } }), (v) => v.ok && v.json?.data, 30 * 60_000),
    cacheWrap(`geckoinfo:${mint}`, 10 * 60_000, () => fetchJson(geckoInfoUrl, { headers: { accept: "application/json" } }), (v) => v.ok && v.json?.data, 30 * 60_000),
    rpcCall("getAccountInfo", [mint, { encoding: "jsonParsed" }], { cacheTtl: 5 * 60_000, staleMs: 30 * 60_000 }),
  ]);
  const holdersPromise = loadHolders(mint).then(async (pack) => ({ pack, resolved: await resolveOwners(pack.rows) }));

  const [dex, gecko, geckoInfo, mintAcc] = await marketPromise;
  const rpcMs = Date.now() - rpcStarted;
  const pairs = pairAddresses(dex.json?.pairs, mint);
  const pair = pickPair(dex.json?.pairs, mint);
  const gAttr = gecko.json?.data?.attributes || {};
  const info = geckoInfo.json?.data?.attributes || {};
  const mintInfo = mintAcc.result?.value?.data?.parsed?.info || {};
  const name = pair?.baseToken?.name || gAttr.name || info.name || "";
  const symbol = pair?.baseToken?.symbol || gAttr.symbol || info.symbol || "";
  const supply = String(mintInfo.supply || "").replace(/\.0$/, "") || String(gAttr.total_supply || "0").split(".")[0];
  const website = websiteOf(pair, info);
  const twitter = socialUrl(pair, info, "twitter");
  const telegram = socialUrl(pair, info, "telegram");
  const github = githubOf(pair, info);
  const metadataOk = Boolean(dex.ok || geckoInfo.ok);
  const liquidity = Number(pair?.liquidity?.usd) || Number(gAttr.total_reserve_in_usd) || 0;
  const volume = Number(pair?.volume?.h24) || Number(gAttr.volume_usd?.h24) || 0;
  const price = Number(pair?.priceUsd) || Number(gAttr.price_usd) || 0;
  const fdv = Number(pair?.fdv) || Number(pair?.marketCap) || Number(gAttr.fdv_usd) || Number(gAttr.market_cap_usd) || 0;
  const buys24 = Number(pair?.txns?.h24?.buys) || 0;
  const sells24 = Number(pair?.txns?.h24?.sells) || 0;
  const pairCreatedUnix = pair?.pairCreatedAt ? Math.floor(Number(pair.pairCreatedAt) / 1000) : 0;
  const metadataPitch = pitchQuote(info.description, pair?.info?.description, name);

  const draft = {
    mint,
    now_unix: now,
    name,
    symbol,
    supply: supply || "0",
    decimals: Number(mintInfo.decimals ?? gAttr.decimals ?? 0),
    mint_authority: mintInfo.mintAuthority || "",
    freeze_authority: mintInfo.freezeAuthority || "",
    mint_receipt: explorerToken(mint),
    holders: [],
    edges: [],
    liquidity_usd: liquidity,
    volume_24h_usd: volume,
    price_usd: price,
    pair_receipt: pair?.url || (pair?.pairAddress ? `https://dexscreener.com/solana/${pair.pairAddress}` : dexUrl),
    market_receipt: dex.ok ? dexUrl : geckoUrl,
    website,
    website_status: website ? "unverified" : metadataOk ? "missing" : "unverified",
    website_http_status: 0,
    website_receipt: website,
    domain: domainOf(website),
    domain_created_unix: 0,
    rdap_receipt: "",
    github_url: github,
    github_stars: 0,
    github_pushed_unix: 0,
    github_receipt: github,
    twitter,
    telegram,
    holders_requested: 0,
    holders_traced: 0,
    holders_rate_limited: 0,
    holder_source: "",
    holder_source_receipt: "",
    rpc_note: `Mint account ${mintAcc.ok ? "verified" : "unverified"} via public RPC.`,
    image: pair?.info?.imageUrl || info.image_url || gAttr.image_url || "",
    dex_ok: Boolean(dex.ok),
    gecko_ok: Boolean(gecko.ok),
    pair_created_at: pair?.pairCreatedAt || 0,
    pair_created_unix: pairCreatedUnix,
    liquidity_usd_pair: liquidity,
    fdv_usd: fdv,
    buys_24h: buys24,
    sells_24h: sells24,
    volume_24h_usd: volume,
    pitch_quote: metadataPitch,
    pitch_source: metadataPitch ? "metadata" : "none",
    site_pitch: normalizePitch(`${name} ${symbol} ${metadataPitch}`),
    site_title: "",
    site_description: "",
    site_chars: 0,
    site_generic: false,
    github_description: "",
    github_recent_commits: 0,
    dex_info_present: Boolean(website || twitter || telegram || pair?.info),
    telemetry: [`RPC ${rpcMs}ms`, mintAcc.ok ? "MINT VERIFIED" : "MINT UNVERIFIED"],
  };
  await onStage?.("metadata", draft);

  const receiptsPromise = (async () => {
    const site = website
      ? await cacheWrap(`site:v2:${website}`, 30 * 60_000, () => checkWebsite(website), (v) => v.status !== "unverified", 6 * 3600_000)
      : { status: metadataOk ? "missing" : "unverified", httpStatus: 0, receipt: "", finalUrl: "" };
    const domain = domainOf(site.finalUrl || website);
    let domainCreated = 0;
    let rdapReceipt = "";
    if (domain) {
      rdapReceipt = `https://rdap.org/domain/${domain}`;
      const rdap = await cacheWrap(`rdap:${domain}`, 6 * 3600_000, () => fetchJson(rdapReceipt, { timeoutMs: 10000 }), (v) => v.ok && v.json, 24 * 3600_000);
      domainCreated = parseRdapDate(rdap.json);
    }
    let githubStars = 0;
    let githubPushed = 0;
    let githubReceipt = "";
    let githubDescription = "";
    let githubCommits = 0;
    const gh = parseGithub(github);
    if (gh) {
      githubReceipt = `https://api.github.com/repos/${gh.owner}/${gh.repo}`;
      const repo = await cacheWrap(
        `gh:${gh.owner}/${gh.repo}`,
        30 * 60_000,
        () => fetchJson(githubReceipt, { headers: { accept: "application/vnd.github+json" } }),
        (v) => v.ok && v.json,
        6 * 3600_000,
      );
      githubStars = Number(repo.json?.stargazers_count || 0);
      githubPushed = repo.json?.pushed_at ? Math.floor(Date.parse(repo.json.pushed_at) / 1000) : 0;
      githubDescription = String(repo.json?.description || "").slice(0, 240);
      if (repo.json?.html_url) githubReceipt = repo.json.html_url;
      const commitsUrl = `https://api.github.com/repos/${gh.owner}/${gh.repo}/commits?per_page=5`;
      const commits = await cacheWrap(
        `ghcommits:${gh.owner}/${gh.repo}`,
        30 * 60_000,
        () => fetchJson(commitsUrl, { headers: { accept: "application/vnd.github+json" } }),
        (v) => v.ok && Array.isArray(v.json),
        6 * 3600_000,
      );
      githubCommits = Array.isArray(commits.json) ? commits.json.length : 0;
    }
    const narrative = site.html ? extractSiteNarrative(site.html) : null;
    return {
      site,
      domain,
      domainCreated,
      rdapReceipt,
      githubStars,
      githubPushed,
      githubReceipt,
      githubDescription,
      githubCommits,
      narrative,
    };
  })();

  const { pack, resolved } = await holdersPromise;
  let holders = baseHolders(resolved, pack.known || {}, pairs, pack.vaults || new Set());
  draft.holders = holders.map(({ skipTrace, ...rest }) => rest);
  const vaults = holders.filter((h) => h.kind === "lp" || h.kind === "burn" || h.kind === "amm").length;
  draft.telemetry = [...(draft.telemetry || []), vaults ? `${vaults} LP VAULT TAGGED` : "NO LP VAULT IN TOP SET"];
  draft.holder_source = pack.source;
  draft.holder_source_receipt = pack.receipt;
  draft.rpc_note = `${pack.note} Mint account ${mintAcc.ok ? "verified" : "unverified"} via public RPC.`;
  await onStage?.("holders", { ...draft, holders: draft.holders });

  const tracedPack = await traceTopHolders(holders, mint, { pairCreatedUnix, budget: 10 });
  const byOwner = new Map(tracedPack.traces.map((row) => [row.owner, row]));
  holders = holders.map((item) => {
    const trace = byOwner.get(item.owner);
    if (!trace) return item;
    return {
      ...item,
      traced: Boolean(trace.traced),
      rate_limited: Boolean(trace.rateLimited),
      funder: trace.funder || "",
      funder_receipt: trace.funder_receipt || trace.receipt || "",
      fee_payer: trace.fee_payer || "",
      acquisition_receipt: trace.receipt || "",
    };
  });
  const publicHolders = holders.map(({ skipTrace, ...rest }) => rest);
  draft.holders = publicHolders;
  draft.edges = tracedPack.edges;
  draft.holders_requested = tracedPack.requested;
  draft.holders_traced = tracedPack.traced;
  draft.holders_rate_limited = tracedPack.rateLimited;
  draft.trace_complete = tracedPack.complete;
  const linkCount = tracedPack.edges.length;
  const traceLabel = tracedPack.complete
    ? `${tracedPack.traced}/${tracedPack.requested} TRACED`
    : `TRACE INCOMPLETE (${tracedPack.traced}/${tracedPack.requested} traced)`;
  draft.telemetry = [...(draft.telemetry || []), traceLabel, linkCount ? `${linkCount} LINK EDGES` : "NO LINK EDGES YET"];
  await onStage?.("graph", { ...draft });

  const receipts = await receiptsPromise;
  draft.website = receipts.site.finalUrl || website;
  draft.website_status = receipts.site.status;
  draft.website_http_status = receipts.site.httpStatus || 0;
  draft.website_receipt = receipts.site.receipt || website;
  draft.domain = receipts.domain;
  draft.domain_created_unix = receipts.domainCreated;
  draft.rdap_receipt = receipts.rdapReceipt;
  draft.github_stars = receipts.githubStars;
  draft.github_pushed_unix = receipts.githubPushed;
  draft.github_receipt = receipts.githubReceipt || github;
  draft.github_description = receipts.githubDescription || "";
  draft.github_recent_commits = receipts.githubCommits || 0;
  if (receipts.narrative) {
    draft.site_title = receipts.narrative.title || "";
    draft.site_description = receipts.narrative.description || "";
    draft.site_chars = receipts.narrative.chars || 0;
    draft.site_generic = Boolean(receipts.narrative.generic);
    const quote = pitchQuote(receipts.narrative.quote, metadataPitch, receipts.githubDescription);
    draft.pitch_quote = quote;
    draft.pitch_source = receipts.narrative.quote ? "website" : metadataPitch ? "metadata" : quote ? "github" : "none";
    draft.site_pitch = normalizePitch(
      `${name} ${symbol} ${receipts.narrative.pitch} ${metadataPitch} ${receipts.githubDescription}`,
    );
  } else if (receipts.githubDescription) {
    draft.pitch_quote = pitchQuote(draft.pitch_quote, receipts.githubDescription);
    draft.site_pitch = normalizePitch(`${draft.site_pitch} ${receipts.githubDescription}`);
  }
  const rdap = receipts.domainCreated ? new Date(receipts.domainCreated * 1000).toISOString().slice(0, 7) : "UNVERIFIED";
  draft.telemetry = [...(draft.telemetry || []), `RDAP ${rdap}`, `SITE ${String(receipts.site.status || "unknown").toUpperCase()}`];
  await onStage?.("receipts", { ...draft });
  return draft;
}
