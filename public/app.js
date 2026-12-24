const EXAMPLES_FALLBACK = [
  { symbol: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { symbol: "WIF", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  { symbol: "POPCAT", mint: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr" },
  { symbol: "BOME", mint: "ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82" },
];

const $ = (id) => document.getElementById(id);
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const state = {
  payload: null,
  source: null,
  finished: false,
  excludeLps: true,
  filter: "all",
  minBps: 0,
  diffMode: false,
  hover: null,
  selected: null,
  map: null,
};

function mintFromPath() {
  const m = location.pathname.match(/^\/scan\/([^/]+)/);
  return m ? decodeURIComponent(m[1]) : "";
}

function compareFromPath() {
  const m = location.pathname.match(/^\/compare\/([^/]+)\/([^/]+)/);
  if (!m) return null;
  return [decodeURIComponent(m[1]), decodeURIComponent(m[2])];
}

function short(addr) {
  if (!addr) return "—";
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function escapeHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function safeUrl(url) {
  try {
    const parsed = new URL(url, location.origin);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.href;
  } catch {}
  return "";
}

function receiptLink(url, label = "receipt") {
  const href = safeUrl(url);
  if (!href) return "";
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
}

function money(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}

function activeScan(payload = state.payload) {
  if (!payload) return null;
  if (!state.excludeLps && payload.scan_raw?.ok) return payload.scan_raw;
  return payload.scan;
}

function isVault(kind) {
  return kind === "lp" || kind === "burn" || kind === "amm" || kind === "program";
}

function watchlist() {
  try {
    return JSON.parse(localStorage.getItem("bloodclot.watchlist") || "[]");
  } catch {
    return [];
  }
}

function saveWatch(rows) {
  localStorage.setItem("bloodclot.watchlist", JSON.stringify(rows.slice(0, 12)));
  renderWatch();
}

function renderWatch() {
  const rows = watchlist();
  const el = $("watch");
  if (!rows.length) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.hidden = false;
  el.innerHTML =
    `<span>WATCHLIST</span>` +
    rows
      .map(
        (row) =>
          `<button data-mint="${escapeHtml(row.mint)}">${escapeHtml(row.symbol || short(row.mint))} <b>${escapeHtml(row.verdict || "—")}</b> ${escapeHtml(String(row.score ?? "—"))}</button>`,
      )
      .join("") +
    `<button data-compare="1">COMPARE PINNED</button>`;
}

function pinCurrent() {
  const scan = activeScan();
  if (!scan?.mint) return;
  const rows = watchlist().filter((row) => row.mint !== scan.mint);
  rows.unshift({ mint: scan.mint, symbol: scan.symbol, verdict: scan.verdict, score: scan.total_score });
  saveWatch(rows);
}

async function loadExamples() {
  let examples = EXAMPLES_FALLBACK;
  try {
    const res = await fetch("/api/examples");
    const json = await res.json();
    if (json.examples?.length) examples = json.examples;
  } catch {}
  $("examples").innerHTML =
    `<span>QUICK SCAN</span>` +
    examples.map((e) => `<button class="chip" data-mint="${escapeHtml(e.mint)}">${escapeHtml(e.symbol)}</button>`).join("");
  $("examples").onclick = (ev) => {
    const btn = ev.target.closest("[data-mint]");
    if (btn) startScan(btn.dataset.mint);
  };
}

function markChip(mint) {
  for (const chip of document.querySelectorAll(".chip")) chip.classList.toggle("on", chip.dataset.mint === mint);
}

function setTelemetry(parts, show = true) {
  const el = $("telemetry");
  el.classList.toggle("hidden", !show);
  el.classList.remove("collapse");
  el.textContent = (parts || []).filter(Boolean).join("  ·  ");
}

function collapseTelemetry() {
  const el = $("telemetry");
  el.classList.add("collapse");
  setTimeout(() => el.classList.add("hidden"), reduceMotion ? 0 : 460);
}

function setStatus(html, show = true) {
  $("status").classList.toggle("hidden", !show);
  $("status").innerHTML = html;
}

function showHero(show) {
  $("hero").classList.toggle("hidden", !show);
}

function startScan(mint) {
  const clean = mint.trim();
  $("mint").value = clean;
  history.pushState({}, "", `/scan/${clean}`);
  runScan(clean);
}

function runScan(mint) {
  markChip(mint);
  showHero(false);
  $("case").classList.add("hidden");
  $("compare").classList.add("hidden");
  state.payload = null;
  state.diffMode = false;
  setStatus("");
  setTelemetry([`OPENING ${short(mint)}`, "METADATA"]);
  if (state.source) state.source.close();
  const source = new EventSource(`/api/scan/${encodeURIComponent(mint)}/stream`);
  state.source = source;
  state.finished = false;
  source.addEventListener("stage", (ev) => {
    const data = JSON.parse(ev.data);
    const bits = data.telemetry || data.dossier?.collected?.telemetry || [];
    setTelemetry([String(data.label || data.stage || "").toUpperCase(), ...bits]);
    if (data.dossier?.scan?.ok) renderCase(data.dossier, true);
    else if (data.dossier?.collected) renderDossier(data.dossier);
  });
  source.addEventListener("done", (ev) => {
    const data = JSON.parse(ev.data);
    source.close();
    state.finished = true;
    if (data.scan?.ok === false) {
      setTelemetry(["SCAN FAILED"]);
      setStatus(`Scan failed: ${escapeHtml(data.scan.error || "engine error")}`);
      return;
    }
    state.payload = data;
    renderCase(data, false);
    collapseTelemetry();
    const scan = data.scan;
    const rows = watchlist();
    if (rows.some((row) => row.mint === scan.mint)) {
      saveWatch(rows.map((row) => (row.mint === scan.mint ? { ...row, symbol: scan.symbol, verdict: scan.verdict, score: scan.total_score } : row)));
    }
  });
  source.addEventListener("error", (ev) => {
    if (state.finished) return;
    if (ev.data) {
      const data = JSON.parse(ev.data);
      setStatus(`Scan failed: ${escapeHtml(data.error || "scan failed")}`);
    } else {
      setStatus("Scan failed: the live scan stream closed.");
    }
    source.close();
  });
}

function renderDossier(payload) {
  const c = payload.collected || {};
  $("case").classList.remove("hidden");
  $("case").innerHTML = `
    <div class="dossier">
      <div class="token-id">
        ${c.image ? `<img src="${escapeHtml(c.image)}" alt="" />` : ""}
        <div>
          <h2>${escapeHtml(c.symbol || "TOKEN")} <span class="muted">${escapeHtml(c.name || "")}</span></h2>
          <div class="addr"><span class="muted">${escapeHtml(short(c.mint))}</span></div>
          <p class="thesis">Reading the mint, market, and holder set.</p>
        </div>
      </div>
      <div>
        <div class="muted">STAMPED VERDICT</div>
        <div class="stamp">READING</div>
      </div>
      <div class="scores">
        <div><div class="muted">TOTAL</div><div class="score-xl">—</div></div>
        <div><div class="muted">COIN</div><div class="score-xl">—</div></div>
        <div><div class="muted">NARRATIVE</div><div class="score-xl">—</div></div>
      </div>
    </div>
  `;
}

function flagTag(flag, tone) {
  if (tone === "green") return "PASS";
  if (flag.severity === "high") return "RED";
  return "WARN";
}

function ledgerRows(scan) {
  const reds = (scan.red_flags || []).map((f) => ({ ...f, tone: flagTag(f, "red") }));
  const greens = (scan.green_flags || []).map((f) => ({ ...f, tone: "PASS" }));
  return [...reds, ...greens]
    .map((f) => {
      const cls = f.tone === "RED" ? "red" : f.tone === "WARN" ? "warn" : "pass";
      return `<div class="row"><span class="tag ${cls}">[${f.tone}]</span><span>${escapeHtml(f.detail || f.title)}</span>${receiptLink(f.receipt, receiptLabel(f.receipt))}</div>`;
    })
    .join("");
}

function receiptLabel(url) {
  const href = String(url || "");
  if (/solscan/i.test(href)) return "SOLSCAN";
  if (/rdap/i.test(href)) return "RDAP";
  if (/github/i.test(href)) return "GITHUB";
  if (/dexscreener/i.test(href)) return "DEXSCREENER";
  return "RECEIPT";
}

function clotMetric(scan) {
  if (scan?.trace_status === "incomplete" && !(scan.largest_cluster_bps > 0)) {
    return { text: "INCOMPLETE", incomplete: true };
  }
  return { text: `${((scan?.largest_cluster_bps || 0) / 100).toFixed(2)}%`, incomplete: false, value: (scan?.largest_cluster_bps || 0) / 100 };
}

function narrativeSection(scan) {
  if (!scan?.narrative_brief && !scan?.narrative_archetype) return "";
  const strong = (scan.narrative_strong || []).map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  const weak = (scan.narrative_weak || []).map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  return `
    <section class="narrative">
      <div class="narrative-head">
        <h3>NARRATIVE STRENGTH</h3>
        <span>${escapeHtml(scan.narrative_archetype || "UNVERIFIED / ANON")}</span>
      </div>
      <p class="narrative-brief">${escapeHtml(scan.narrative_brief || "")}</p>
      <div class="narrative-cols">
        <div>
          <h4>WHY IT'S STRONG</h4>
          <ul>${strong || "<li>No strength signal cleared the evidence bar.</li>"}</ul>
        </div>
        <div>
          <h4>WHY IT'S WEAK</h4>
          <ul>${weak || "<li>No weakness signal cleared the evidence bar.</li>"}</ul>
        </div>
      </div>
    </section>
  `;
}

function copycatBanner(copy) {
  if (!copy?.duplicate) return "";
  const lead = copy.lead || {};
  if (copy.copycat) {
    return `<p class="banner">COPYCAT RISK · ${copy.count} Solana tokens use ${escapeHtml(copy.symbol)} · this mint is neither the oldest nor the highest-liquidity pair. <a href="/scan/${escapeHtml(lead.mint)}">Inspect ${escapeHtml(short(lead.mint))}</a> · ${receiptLink(copy.receipt, "DEXSCREENER")}</p>`;
  }
  const why = copy.oldestMint ? "this mint is the oldest pair" : "this mint leads on visible liquidity";
  return `<p class="banner">TICKER SHARED · ${copy.count} Solana mints use ${escapeHtml(copy.symbol)} · ${why}. ${receiptLink(copy.receipt, "DEXSCREENER")}</p>`;
}

function renderCase(payload, partial) {
  state.payload = payload;
  const s = activeScan(payload);
  const c = payload.collected || {};
  if (!s?.ok) {
    renderDossier(payload);
    return;
  }
  const img = c.image ? `<img src="${escapeHtml(c.image)}" alt="" />` : "";
  const mintLive = s.mint_authority_live ? `<span class="hot">MINT LIVE</span>` : `<span>MINT REVOKED</span>`;
  const freezeLive = s.freeze_authority_live ? `<span class="hot">FREEZE LIVE</span>` : `<span>FREEZE REVOKED</span>`;
  const canDiff = Boolean(payload.prior?.holders?.length && payload.diff?.ok);
  $("case").classList.remove("hidden");
  $("case").innerHTML = `
    <div class="dossier">
      <div class="token-id">
        ${img}
        <div>
          <h2>${escapeHtml(s.symbol || c.symbol || "TOKEN")} <span class="muted">${escapeHtml(s.name || c.name || "")}</span></h2>
          <div class="addr">
            <span class="muted">${escapeHtml(short(s.mint))}</span>
            <button class="copy" data-copy="${escapeHtml(s.mint)}">COPY</button>
            ${receiptLink(s.mint_receipt, "SOLSCAN")}
          </div>
          <p class="thesis">${escapeHtml(s.thesis || "Findings are still settling.")}</p>
          <div class="facts">${mintLive}${freezeLive}<span>LIQ ${escapeHtml((s.liquidity_health || "").toUpperCase())}</span>${partial ? "<span>PROVISIONAL</span>" : ""}${payload.cached ? "<span>CACHED</span>" : ""}</div>
          <div class="actions">
            <button class="text-btn" id="export-case">EXPORT CASE FILE</button>
            <button class="text-btn" id="pin-case">PIN</button>
            <button class="text-btn" id="save-baseline">SAVE BASELINE</button>
            <button class="text-btn" id="open-holders">HOLDERS</button>
            ${canDiff ? `<button class="text-btn" id="diff-mode">DIFF MODE</button>` : ""}
          </div>
        </div>
      </div>
      <div>
        <div class="muted">STAMPED VERDICT</div>
        <div class="stamp ${partial ? "" : "press"}" id="verdict-stamp">${escapeHtml(s.verdict || "—")}</div>
      </div>
      <div class="scores">
        <div><div class="muted">TOTAL</div><div class="score-xl" data-count="${s.total_score ?? 0}">0</div></div>
        <div><div class="muted">COIN</div><div class="score-xl" data-count="${s.coin_score ?? 0}">0</div></div>
        <div><div class="muted">NARRATIVE</div><div class="score-xl" data-count="${s.narrative_score ?? 0}">0</div></div>
      </div>
    </div>
    ${copycatBanner(payload.copycat)}
    ${narrativeSection(s)}
    <section class="map-stage">
      <div class="map-head">
        <h3>BUBBLE MAP</h3>
        <div class="map-tools">
          <button class="pill on" data-filter="all">ALL</button>
          <button class="pill" data-filter="clots">CLOTS ONLY</button>
          <button class="pill" data-filter="top10">TOP 10</button>
          <button class="toggle" id="exclude-lps">EXCLUDE LPS: <b>ON</b></button>
        </div>
      </div>
      <canvas id="map"></canvas>
      <p class="map-empty hidden" id="map-empty">No bubbles match this filter.</p>
      <div class="legend">
        <span><i class="swatch ind"></i>Independent</span>
        <span><i class="swatch link"></i>Linked Clot</span>
        <span><i class="swatch amm"></i>LP / Burn / CEX</span>
      </div>
      <label class="slider-row">MIN % SUPPLY <input id="min-share" type="range" min="0" max="500" value="0" /> <span id="min-share-label">0.00%</span></label>
      <div class="metrics">
        <div>TOP 10<strong data-count="${((s.top10_bps || 0) / 100).toFixed(2)}" data-suffix="%">0%</strong></div>
        <div>TOP 1<strong data-count="${((s.top1_bps || 0) / 100).toFixed(2)}" data-suffix="%">0%</strong></div>
        <div>CLOT<strong ${clotMetric(s).incomplete ? "" : `data-count="${clotMetric(s).value}" data-suffix="%"`}>${escapeHtml(clotMetric(s).text)}</strong></div>
        <div>LIQUIDITY<strong data-count="${Number(s.liquidity_usd) || 0}" data-money="1">${money(0)}</strong></div>
      </div>
      <p class="diff-line" id="diff-line" hidden></p>
      <p class="note">${escapeHtml(s.trace_note || c.rpc_note || "")}</p>
    </section>
    <section class="ledger">
      <h3>EVIDENCE LEDGER</h3>
      ${ledgerRows(s) || "<p class='muted'>No receipts yet.</p>"}
    </section>
  `;
  countUp($("case"));
  bindCase(payload, partial);
  setupMap($("map"), s, payload);
}

function bindCase(payload, partial) {
  $("case").onclick = (ev) => {
    const copy = ev.target.closest("[data-copy]");
    if (copy) copyText(copy.dataset.copy, copy);
    const pill = ev.target.closest("[data-filter]");
    if (pill) {
      state.filter = pill.dataset.filter;
      for (const btn of $("case").querySelectorAll("[data-filter]")) btn.classList.toggle("on", btn === pill);
      state.map?.refresh();
    }
  };
  $("exclude-lps")?.addEventListener("click", () => {
    state.excludeLps = !state.excludeLps;
    $("exclude-lps").innerHTML = `EXCLUDE LPS: <b>${state.excludeLps ? "ON" : "OFF"}</b>`;
    refreshScores();
    state.map?.refresh();
  });
  $("min-share")?.addEventListener("input", (ev) => {
    state.minBps = Number(ev.target.value) || 0;
    $("min-share-label").textContent = `${(state.minBps / 100).toFixed(2)}%`;
    state.map?.refresh();
  });
  $("export-case")?.addEventListener("click", () => exportCaseFile(payload));
  $("pin-case")?.addEventListener("click", pinCurrent);
  $("open-holders")?.addEventListener("click", () => openHolderList(activeScan()));
  $("diff-mode")?.addEventListener("click", () => {
    state.diffMode = !state.diffMode;
    $("diff-mode").textContent = state.diffMode ? "DIFF MODE ON" : "DIFF MODE";
    const line = $("diff-line");
    if (state.diffMode && payload.diff?.summary) {
      line.hidden = false;
      line.textContent = payload.diff.summary;
    } else if (line) line.hidden = true;
    state.map?.refresh();
  });
  $("save-baseline")?.addEventListener("click", async () => {
    const btn = $("save-baseline");
    btn.textContent = "SAVING";
    try {
      const res = await fetch(`/api/snapshot/${encodeURIComponent(payload.scan.mint)}`, { method: "POST" });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "snapshot failed");
      state.payload = { ...state.payload, prior: json.prior, diff: json.diff };
      renderCase(state.payload, false);
      btn.textContent = "BASELINE SAVED";
    } catch {
      btn.textContent = "BASELINE FAILED";
    }
  });
  if (partial) $("verdict-stamp")?.classList.remove("press");
}

function refreshScores() {
  const s = activeScan();
  if (!s) return;
  const thesis = document.querySelector(".thesis");
  if (thesis) thesis.textContent = s.thesis || "";
  const stamp = $("verdict-stamp");
  if (stamp) stamp.textContent = s.verdict || "—";
  const scores = [...document.querySelectorAll(".scores .score-xl")];
  const values = [s.total_score, s.coin_score, s.narrative_score];
  scores.forEach((el, i) => {
    el.dataset.count = String(values[i] ?? 0);
  });
  const metrics = [...document.querySelectorAll(".metrics strong")];
  const clot = clotMetric(s);
  const metricVals = [(s.top10_bps || 0) / 100, (s.top1_bps || 0) / 100, clot.incomplete ? null : clot.value, Number(s.liquidity_usd) || 0];
  metrics.forEach((el, i) => {
    if (metricVals[i] == null) {
      delete el.dataset.count;
      delete el.dataset.suffix;
      el.textContent = "INCOMPLETE";
      return;
    }
    el.dataset.count = String(metricVals[i]);
    if (i < 3) el.dataset.suffix = "%";
  });
  const narrative = document.querySelector(".narrative");
  if (narrative) narrative.outerHTML = narrativeSection(s);
  countUp($("case"));
  const ledger = document.querySelector(".ledger");
  if (ledger) ledger.innerHTML = `<h3>EVIDENCE LEDGER</h3>${ledgerRows(s)}`;
}

function countUp(root) {
  const nodes = [...root.querySelectorAll("[data-count]")];
  if (reduceMotion) {
    for (const el of nodes) el.textContent = formatCount(el, Number(el.dataset.count));
    return;
  }
  const start = performance.now();
  const dur = 640;
  function frame(now) {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - (1 - t) ** 3;
    for (const el of nodes) el.textContent = formatCount(el, Number(el.dataset.count) * eased);
    if (t < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function formatCount(el, value) {
  if (el.dataset.money) return money(value);
  if (el.dataset.suffix === "%") return `${value.toFixed(2)}%`;
  return String(Math.round(value));
}

async function copyText(value, btn) {
  try {
    await navigator.clipboard.writeText(value);
    btn.textContent = "COPIED";
    setTimeout(() => {
      btn.textContent = "COPY";
    }, 1200);
  } catch {
    btn.textContent = "COPY FAILED";
  }
}

function visibleNode(node, scan) {
  if (state.excludeLps && isVault(node.kind)) return false;
  if ((node.bps || 0) < state.minBps) return false;
  if (state.filter === "clots" && !node.linked) return false;
  if (state.filter === "top10") {
    const ranked = (scan.nodes || []).filter((n) => !(state.excludeLps && isVault(n.kind))).slice(0, 10);
    if (!ranked.some((n) => n.owner === node.owner)) return false;
  }
  return true;
}

function deltaFor(owner, payload) {
  return (payload?.diff?.deltas || []).find((row) => row.owner === owner) || null;
}

function setupMap(canvas, scan, payload, mini = false) {
  if (!canvas) return null;
  const ctx = canvas.getContext("2d");
  const nodes = (scan.nodes || []).map((n, i) => ({
    ...n,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    r: 4,
    tr: Math.max(12, Math.sqrt((n.bps || 1) / 100) * (mini ? 7 : 12)),
    alpha: 1,
    i,
  }));
  const byId = new Map(nodes.map((n) => [n.owner, n]));
  const edges = (scan.edges || [])
    .map((e) => ({ ...e, a: byId.get(e.a), b: byId.get(e.b) }))
    .filter((e) => e.a && e.b);

  function resize() {
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.floor(rect.width * devicePixelRatio);
    canvas.height = Math.floor(rect.height * devicePixelRatio);
    ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  }
  resize();
  const w0 = canvas.clientWidth;
  const h0 = canvas.clientHeight;
  nodes.forEach((n, i) => {
    const ang = (i / Math.max(nodes.length, 1)) * Math.PI * 2;
    n.x = w0 / 2 + Math.cos(ang) * Math.min(w0, h0) * 0.12;
    n.y = h0 / 2 + Math.sin(ang) * Math.min(w0, h0) * 0.12;
  });

  function live() {
    return nodes.filter((n) => n.tr > 1);
  }

  function separate(gap = 8) {
    const shown = live();
    for (let i = 0; i < shown.length; i++) {
      for (let j = i + 1; j < shown.length; j++) {
        const a = shown[i];
        const b = shown[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d = Math.hypot(dx, dy) || 0.01;
        const minDist = a.r + b.r + gap;
        if (d >= minDist) continue;
        const push = (minDist - d) / 2;
        dx /= d;
        dy /= d;
        a.x += dx * push;
        a.y += dy * push;
        b.x -= dx * push;
        b.y -= dy * push;
      }
    }
  }

  function step() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const shown = live();
    for (let i = 0; i < shown.length; i++) {
      for (let j = i + 1; j < shown.length; j++) {
        const a = shown[i];
        const b = shown[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        const d2 = dx * dx + dy * dy || 0.01;
        const d = Math.sqrt(d2);
        dx /= d;
        dy /= d;
        const force = 1600 / d2;
        a.vx += dx * force;
        a.vy += dy * force;
        b.vx -= dx * force;
        b.vy -= dy * force;
      }
    }
    for (const e of edges) {
      if (e.a.tr < 1 || e.b.tr < 1) continue;
      const dx = e.b.x - e.a.x;
      const dy = e.b.y - e.a.y;
      e.a.vx += dx * 0.012;
      e.a.vy += dy * 0.012;
      e.b.vx -= dx * 0.012;
      e.b.vy -= dy * 0.012;
    }
    for (const n of nodes) {
      n.vx += (w / 2 - n.x) * (mini ? 0.03 : 0.016);
      n.vy += (h / 2 - n.y) * (mini ? 0.03 : 0.016);
      n.vx *= 0.82;
      n.vy *= 0.82;
      n.x += n.vx;
      n.y += n.vy;
      n.r += (n.tr - n.r) * 0.12;
    }
    separate(8);
    for (const n of shown) {
      n.x = Math.max(n.r + 12, Math.min(w - n.r - 12, n.x));
      n.y = Math.max(n.r + 12, Math.min(h - n.r - 12, n.y));
    }
  }

  function fitToCanvas() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const shown = live();
    if (!shown.length || !w || !h) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of shown) {
      const radius = n.base || n.tr;
      minX = Math.min(minX, n.x - radius);
      minY = Math.min(minY, n.y - radius);
      maxX = Math.max(maxX, n.x + radius);
      maxY = Math.max(maxY, n.y + radius);
    }
    const pad = 36;
    const scale = Math.min((w - pad * 2) / Math.max(1, maxX - minX), (h - pad * 2) / Math.max(1, maxY - minY));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    for (const n of shown) {
      n.x = w / 2 + (n.x - cx) * scale;
      n.y = h / 2 + (n.y - cy) * scale;
      n.tr = Math.max(mini ? 5 : 16, Math.min(mini ? 48 : 86, (n.base || n.tr) * scale));
      n.r = n.tr;
    }
    for (let i = 0; i < 12; i++) separate(mini ? 3 : 6);
    if (mini) {
      const lead = [...shown].sort((a, b) => b.tr - a.tr)[0];
      if (lead) {
        const dx = w / 2 - lead.x;
        const dy = h / 2 - lead.y;
        for (const n of shown) {
          n.x += dx;
          n.y += dy;
        }
      }
      for (let i = 0; i < 8; i++) separate(3);
      for (const n of shown) {
        n.x = Math.max(n.tr + 8, Math.min(w - n.tr - 8, n.x));
        n.y = Math.max(n.tr + 8, Math.min(h - n.tr - 8, n.y));
      }
    }
  }

  function seed(n, i) {
    const w = canvas.clientWidth || 640;
    const h = canvas.clientHeight || 420;
    const ang = (i / Math.max(nodes.length, 1)) * Math.PI * 2;
    n.x = w / 2 + Math.cos(ang) * Math.min(w, h) * 0.16;
    n.y = h / 2 + Math.sin(ang) * Math.min(w, h) * 0.16;
    n.vx = 0;
    n.vy = 0;
  }

  function applyVisibility() {
    const current = mini ? scan : activeScan() || scan;
    for (const n of nodes) {
      const fresh = (current.nodes || []).find((row) => row.owner === n.owner);
      if (fresh) {
        n.bps = fresh.bps;
        n.pct = fresh.pct;
        n.linked = fresh.linked;
        n.cluster_id = fresh.cluster_id;
        n.kind = fresh.kind;
      }
      const wasHidden = !n.base;
      const on = mini ? true : visibleNode(n, current);
      n.base = on ? Math.max(12, Math.sqrt((n.bps || 1) / 100) * (mini ? 7 : 12)) : 0;
      n.tr = n.base;
      if (on && wasHidden) seed(n, n.i);
    }
    const empty = $("map-empty");
    if (!mini && empty) empty.classList.toggle("hidden", nodes.some((n) => n.tr > 1));
  }

  let pulse = 0;
  function draw() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    const active = mini ? null : state.hover ?? state.selected;
    pulse += 0.035;
    ctx.lineWidth = 1.2;
    for (const e of edges) {
      if (e.a.r < 2 || e.b.r < 2) continue;
      const hot = active && (e.a.cluster_id === active.cluster_id || e.b.cluster_id === active.cluster_id);
      ctx.strokeStyle = hot ? "rgba(255,66,88,0.95)" : "rgba(255,66,88,0.18)";
      ctx.globalAlpha = active && !hot ? 0.15 : 1;
      ctx.beginPath();
      ctx.moveTo(e.a.x, e.a.y);
      ctx.lineTo(e.b.x, e.b.y);
      ctx.stroke();
      if (hot && !reduceMotion) {
        const t = (Math.sin(pulse) + 1) / 2;
        const x = e.a.x + (e.b.x - e.a.x) * t;
        const y = e.a.y + (e.b.y - e.a.y) * t;
        ctx.fillStyle = "#ff4258";
        ctx.beginPath();
        ctx.arc(x, y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    for (const n of nodes) {
      if (n.r < 1.5) continue;
      const dim = active && n.cluster_id !== active.cluster_id;
      const target = dim ? 0.15 : 1;
      n.alpha += (target - n.alpha) * 0.18;
      const delta = !mini && state.diffMode ? deltaFor(n.owner, payload) : null;
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      if (isVault(n.kind) || n.kind === "exchange") ctx.fillStyle = "#8f8c86";
      else if (n.linked) ctx.fillStyle = "#ff4258";
      else ctx.fillStyle = "#e3e1dd";
      ctx.globalAlpha = n.alpha;
      ctx.fill();
      if (delta && (delta.direction === "down" || delta.direction === "gone")) {
        ctx.strokeStyle = "#ff4258";
        ctx.lineWidth = 2;
        ctx.stroke();
      } else if (delta && (delta.direction === "up" || delta.direction === "new")) {
        ctx.strokeStyle = "#e4c48a";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (n.r >= 16) {
        ctx.fillStyle = "#090909";
        ctx.font = "10px JetBrains Mono";
        ctx.textAlign = "center";
        const label = delta && state.diffMode && delta.direction !== "flat"
          ? `${delta.direction === "down" || delta.direction === "gone" ? "-" : "+"}${delta.delta_pct}`
          : n.pct || "";
        ctx.fillText(label, n.x, n.y + 3);
      }
    }
  }

  function packMini() {
    const shown = [...nodes].sort((a, b) => (b.base || 0) - (a.base || 0));
    const w = canvas.clientWidth || 420;
    const h = canvas.clientHeight || 280;
    shown.forEach((n, i) => {
      const ang = i * 2.399;
      const rad = i === 0 ? 0 : 8 + i * 5;
      n.x = w / 2 + Math.cos(ang) * rad;
      n.y = h / 2 + Math.sin(ang) * rad;
      n.r = Math.max(7, n.base || 8);
      n.tr = n.r;
    });
    for (let i = 0; i < 90; i++) {
      separate(3);
      for (const n of shown) {
        n.x += (w / 2 - n.x) * 0.08;
        n.y += (h / 2 - n.y) * 0.08;
      }
    }
  }

  applyVisibility();
  nodes.forEach((n, i) => seed(n, i));
  if (mini) packMini();
  else for (let i = 0; i < 160; i++) step();
  fitToCanvas();
  let frames = reduceMotion || mini ? 0 : 70;
  let alive = true;
  function loop() {
    if (!alive || !canvas.isConnected) return;
    if (frames > 0) {
      step();
      frames -= 1;
      if (frames === 0) fitToCanvas();
    } else if (!mini && !reduceMotion && (state.hover || state.selected || state.diffMode)) {
      step();
    }
    draw();
    requestAnimationFrame(loop);
  }
  loop();

  const api = {
    refresh() {
      applyVisibility();
      for (let i = 0; i < 90; i++) step();
      fitToCanvas();
      frames = reduceMotion ? 0 : 36;
      if (reduceMotion) {
        for (const n of nodes) n.r = n.tr;
        fitToCanvas();
      }
    },
    nodes,
    stop() {
      alive = false;
    },
  };
  if (!mini) state.map = api;

  canvas.onmousemove = (ev) => {
    if (mini) return;
    const hitNode = hit(ev);
    state.hover = hitNode;
    canvas.style.cursor = hitNode ? "pointer" : "default";
    const tip = $("tip");
    if (!hitNode) {
      tip.classList.add("hidden");
      return;
    }
    tip.classList.remove("hidden");
    tip.style.left = `${ev.clientX + 14}px`;
    tip.style.top = `${ev.clientY + 14}px`;
    tip.textContent = `${hitNode.label || short(hitNode.owner)}  ${hitNode.pct}  ${hitNode.linked ? "CLOT" : hitNode.kind.toUpperCase()}`;
  };
  canvas.onmouseleave = () => {
    if (mini) return;
    state.hover = null;
    $("tip").classList.add("hidden");
  };
  canvas.onclick = (ev) => {
    if (mini) return;
    const n = hit(ev);
    state.selected = n;
    if (n) {
      $("tip").classList.add("hidden");
      openDrawer(n, activeScan() || scan);
    }
  };

  function hit(ev) {
    const box = canvas.getBoundingClientRect();
    const x = ev.clientX - box.left;
    const y = ev.clientY - box.top;
    return nodes.find((n) => n.r > 2 && (n.x - x) ** 2 + (n.y - y) ** 2 <= (n.r + 3) ** 2) || null;
  }

  window.addEventListener("resize", () => {
    const had = canvas.clientWidth;
    resize();
    if (!had && canvas.clientWidth) {
      if (mini) packMini();
      else {
        nodes.forEach((n, i) => seed(n, i));
        for (let i = 0; i < 120; i++) step();
      }
    }
    fitToCanvas();
  });
  return api;
}

function openDrawer(node, scan) {
  const cluster = (scan.clusters || []).find((c) => c.id === node.cluster_id);
  const drawer = $("drawer");
  drawer.hidden = false;
  drawer.innerHTML = `
    <button class="text-btn" id="close-drawer">CLOSE</button>
    <h3>${escapeHtml(node.label || (node.linked ? "LINKED WALLET" : "HOLDER"))}</h3>
    <div class="kv"><span>OWNER</span><div>${escapeHtml(short(node.owner))} <button class="copy" data-copy="${escapeHtml(node.owner)}">COPY</button> ${receiptLink(node.owner_receipt, "SOLSCAN")}</div></div>
    <div class="kv"><span>TOKEN ACCOUNT</span><div>${escapeHtml(short(node.token_account))} <button class="copy" data-copy="${escapeHtml(node.token_account)}">COPY</button> ${receiptLink(node.token_receipt, "SOLSCAN")}</div></div>
    <div class="kv"><span>SHARE</span><div>${escapeHtml(node.pct)} · rank ${node.rank}</div></div>
    <div class="kv"><span>KIND</span><div>${escapeHtml(node.kind || "wallet")}</div></div>
    <div class="kv"><span>CLUSTER</span><div>#${node.cluster_id} · ${cluster?.size || 1} wallets · ${escapeHtml(cluster?.pct || node.pct)}</div></div>
    <div class="kv"><span>FUNDER</span><div>${escapeHtml(node.funder ? short(node.funder) : "untraced")} ${node.funder ? `<button class="copy" data-copy="${escapeHtml(node.funder)}">COPY</button>` : ""}</div></div>
    <div class="kv"><span>TRACE</span><div>${node.rate_limited ? "rate-limited" : node.traced ? "traced" : "not traced"}</div></div>
    <p>${receiptLink(node.funder_receipt, "Funding receipt")}</p>
    <p>${receiptLink(cluster?.receipt, "Cluster receipt")}</p>
  `;
  requestAnimationFrame(() => drawer.classList.add("open"));
  $("close-drawer").onclick = closeDrawer;
  drawer.onclick = (ev) => {
    const btn = ev.target.closest("[data-copy]");
    if (btn) copyText(btn.dataset.copy, btn);
  };
}

function openHolderList(scan) {
  const drawer = $("drawer");
  drawer.hidden = false;
  drawer.innerHTML = `
    <button class="text-btn" id="close-drawer">CLOSE</button>
    <h3>HOLDERS</h3>
    ${(scan.nodes || [])
      .map(
        (n) =>
          `<div class="holder-line" data-owner="${escapeHtml(n.owner)}"><span>${n.rank}</span><span>${escapeHtml(n.label || short(n.owner))}</span><span>${escapeHtml(n.pct)}</span></div>`,
      )
      .join("")}
  `;
  requestAnimationFrame(() => drawer.classList.add("open"));
  $("close-drawer").onclick = closeDrawer;
  drawer.onclick = (ev) => {
    const row = ev.target.closest("[data-owner]");
    if (!row) return;
    const node = (scan.nodes || []).find((n) => n.owner === row.dataset.owner);
    if (node) openDrawer(node, scan);
  };
}

function closeDrawer() {
  const drawer = $("drawer");
  drawer.classList.remove("open");
  state.selected = null;
  state.hover = null;
  $("tip")?.classList.add("hidden");
  setTimeout(() => {
    drawer.hidden = true;
  }, 380);
}

async function exportCaseFile(payload) {
  const scan = activeScan(payload);
  if (!scan) return;
  await document.fonts.ready;
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 675;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#090909";
  ctx.fillRect(0, 0, 1200, 675);
  ctx.fillStyle = "#ff4258";
  ctx.fillRect(48, 42, 46, 46);
  ctx.fillStyle = "#090909";
  ctx.font = "28px Anton, sans-serif";
  ctx.fillText("BC", 56, 76);
  ctx.fillStyle = "#efede7";
  ctx.font = "42px Anton, sans-serif";
  ctx.fillText("BLOODCLOT", 110, 78);
  ctx.fillStyle = "#8f8c86";
  ctx.font = "16px JetBrains Mono, monospace";
  ctx.fillText(`${scan.symbol || "TOKEN"}  ${short(scan.mint)}`, 48, 128);
  ctx.fillText(new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC", 860, 78);

  ctx.save();
  ctx.translate(48, 168);
  ctx.rotate((-2 * Math.PI) / 180);
  ctx.fillStyle = "#ff4258";
  ctx.fillRect(0, 0, 280, 64);
  ctx.fillStyle = "#090909";
  ctx.font = "40px Anton, sans-serif";
  ctx.fillText(scan.verdict || "—", 16, 46);
  ctx.restore();

  const scores = [
    ["TOTAL", scan.total_score],
    ["COIN", scan.coin_score],
    ["NARRATIVE", scan.narrative_score],
  ];
  scores.forEach((row, i) => {
    const x = 380 + i * 150;
    ctx.fillStyle = "#8f8c86";
    ctx.font = "14px JetBrains Mono, monospace";
    ctx.fillText(row[0], x, 176);
    ctx.fillStyle = "#efede7";
    ctx.font = "48px Anton, sans-serif";
    ctx.fillText(String(row[1] ?? "—"), x, 226);
  });

  ctx.fillStyle = "#e3e1dd";
  ctx.font = "18px JetBrains Mono, monospace";
  wrapText(ctx, scan.thesis || "", 48, 280, 700, 26);

  const nodes = (scan.nodes || []).filter((n) => !(state.excludeLps && isVault(n.kind))).slice(0, 12);
  const placed = nodes.map((n, i) => ({
    n,
    r: Math.max(12, Math.sqrt((n.bps || 1) / 100) * 11),
    x: 980 + ((i % 4) - 1.5) * 46,
    y: 250 + (Math.floor(i / 4) - 1) * 46,
  }));
  for (let step = 0; step < 40; step++) {
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        const d = Math.hypot(dx, dy) || 0.01;
        const min = a.r + b.r + 6;
        if (d >= min) continue;
        const push = (min - d) / 2;
        dx /= d;
        dy /= d;
        a.x += dx * push;
        a.y += dy * push;
        b.x -= dx * push;
        b.y -= dy * push;
      }
    }
    for (const p of placed) {
      p.x += (980 - p.x) * 0.04;
      p.y += (250 - p.y) * 0.04;
    }
  }
  for (const p of placed) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fillStyle = p.n.linked ? "#ff4258" : isVault(p.n.kind) || p.n.kind === "exchange" ? "#8f8c86" : "#e3e1dd";
    ctx.fill();
  }

  const flags = [
    ...(scan.red_flags || []).map((f) => ({ ...f, tag: f.severity === "high" ? "[RED]" : "[WARN]", color: "#ff4258" })),
    ...(scan.green_flags || []).map((f) => ({ ...f, tag: "[PASS]", color: "#c8c2b4" })),
  ].slice(0, 3);
  ctx.font = "16px JetBrains Mono, monospace";
  flags.forEach((flag, i) => {
    const y = 392 + i * 62;
    ctx.fillStyle = flag.color;
    ctx.fillText(flag.tag, 48, y);
    ctx.fillStyle = "#e3e1dd";
    wrapText(ctx, flag.detail || flag.title, 130, y, 760, 22);
    ctx.fillStyle = "#8f8c86";
    ctx.font = "13px JetBrains Mono, monospace";
    ctx.fillText(receiptLabel(flag.receipt), 980, y);
    ctx.font = "16px JetBrains Mono, monospace";
  });
  ctx.fillStyle = "#8f8c86";
  ctx.font = "14px JetBrains Mono, monospace";
  ctx.fillText(`TOP 10 ${((scan.top10_bps || 0) / 100).toFixed(2)}%    LIQ ${money(scan.liquidity_usd)}    ${scan.exclude_vaults ? "LPS EXCLUDED" : "LPS INCLUDED"}`, 48, 640);

  const link = document.createElement("a");
  link.download = `bloodclot-${scan.symbol || "case"}-${scan.mint.slice(0, 6)}.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
  window.__bloodclotExport = link.href;
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  const words = String(text).split(/\s+/);
  let line = "";
  let yy = y;
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > maxWidth) {
      ctx.fillText(line, x, yy);
      line = word;
      yy += lineHeight;
    } else line = next;
  }
  if (line) ctx.fillText(line, x, yy);
}

function renderCompareShell(a = "", b = "") {
  showHero(false);
  $("case").classList.add("hidden");
  $("compare").classList.remove("hidden");
  $("compare").innerHTML = `
    <p class="kicker">HEAD TO HEAD</p>
    <h2>COMPARE</h2>
    <form class="compare-form" id="compare-form">
      <input id="mint-a" spellcheck="false" placeholder="Mint A" value="${escapeHtml(a)}" />
      <input id="mint-b" spellcheck="false" placeholder="Mint B" value="${escapeHtml(b)}" />
      <button class="text-btn" type="submit">COMPARE</button>
    </form>
    <div id="compare-body"><p class="muted">Paste two mints. Cached scans are reused, so a repeat compare does not burst RPC.</p></div>
  `;
  $("compare-form").onsubmit = (ev) => {
    ev.preventDefault();
    const left = $("mint-a").value.trim();
    const right = $("mint-b").value.trim();
    history.pushState({}, "", `/compare/${left}/${right}`);
    loadCompare(left, right);
  };
}

async function loadCompare(a, b) {
  renderCompareShell(a, b);
  setTelemetry(["COMPARE", short(a), short(b)]);
  $("compare-body").innerHTML = `<p class="muted">Reading both case files.</p>`;
  try {
    const res = await fetch(`/api/compare/${encodeURIComponent(a)}/${encodeURIComponent(b)}`);
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || "compare failed");
    paintCompare(json.left, json.right);
    collapseTelemetry();
  } catch (err) {
    $("compare-body").innerHTML = `<p class="banner">${escapeHtml(err.message || "compare failed")}</p>`;
  }
}

function metric(scan, key) {
  if (key === "top10") return `${((scan.top10_bps || 0) / 100).toFixed(2)}%`;
  if (key === "clusters") {
    if (scan.trace_status === "incomplete" && !(scan.linked_cluster_count > 0)) return "INCOMPLETE";
    return String(scan.linked_cluster_count || 0);
  }
  if (key === "liq") return money(scan.liquidity_usd);
  if (key === "mint") return scan.mint_authority_live ? "LIVE" : "REVOKED";
  if (key === "freeze") return scan.freeze_authority_live ? "LIVE" : "REVOKED";
  if (key === "domain") return scan.domain_age_days ? `${scan.domain_age_days}d` : "—";
  if (key === "total") return String(scan.total_score ?? "—");
  if (key === "coin") return String(scan.coin_score ?? "—");
  if (key === "narrative") return String(scan.narrative_score ?? "—");
  if (key === "verdict") return scan.verdict || "—";
  return "—";
}

function paintCompare(left, right) {
  const a = left.scan || {};
  const b = right.scan || {};
  const rows = [
    ["VERDICT", "verdict"],
    ["TOTAL", "total"],
    ["COIN", "coin"],
    ["NARRATIVE", "narrative"],
    ["TOP 10 EX-LP", "top10"],
    ["CLOTS", "clusters"],
    ["LIQUIDITY", "liq"],
    ["MINT AUTH", "mint"],
    ["FREEZE AUTH", "freeze"],
    ["DOMAIN AGE", "domain"],
  ];
  $("compare-body").innerHTML = `
    <div class="compare-grid">
      <div class="compare-col">
        <div class="stamp press">${escapeHtml(a.verdict || "—")}</div>
        <h3>${escapeHtml(a.symbol || short(a.mint))}</h3>
        <p class="thesis">${escapeHtml(a.thesis || "")}</p>
        <canvas class="mini-map" id="map-a"></canvas>
      </div>
      <div class="compare-col">
        <div class="stamp press">${escapeHtml(b.verdict || "—")}</div>
        <h3>${escapeHtml(b.symbol || short(b.mint))}</h3>
        <p class="thesis">${escapeHtml(b.thesis || "")}</p>
        <canvas class="mini-map" id="map-b"></canvas>
      </div>
    </div>
    <div class="versus">
      ${rows.map(([label, key]) => `<div><b>${escapeHtml(metric(a, key))}</b><span>${label}</span><b class="r">${escapeHtml(metric(b, key))}</b></div>`).join("")}
    </div>
  `;
  requestAnimationFrame(() => {
    setupMap($("map-a"), a, left, true);
    setupMap($("map-b"), b, right, true);
  });
}

function route() {
  const pair = compareFromPath();
  if (location.pathname === "/compare" || pair) {
    if (pair) loadCompare(pair[0], pair[1]);
    else renderCompareShell();
    return;
  }
  const mint = mintFromPath();
  if (mint) {
    $("mint").value = mint;
    runScan(mint);
    return;
  }
  showHero(true);
  $("case").classList.add("hidden");
  $("compare").classList.add("hidden");
}

$("scan-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  startScan($("mint").value);
});
$("watch").addEventListener("click", (ev) => {
  const compare = ev.target.closest("[data-compare]");
  if (compare) {
    const rows = watchlist();
    if (rows.length >= 2) {
      history.pushState({}, "", `/compare/${rows[0].mint}/${rows[1].mint}`);
      loadCompare(rows[0].mint, rows[1].mint);
    }
    return;
  }
  const btn = ev.target.closest("[data-mint]");
  if (btn) startScan(btn.dataset.mint);
});
window.addEventListener("popstate", route);

await loadExamples();
renderWatch();
route();
