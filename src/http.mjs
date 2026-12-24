const UA = "Bloodclot/0.1 (receipt-backed research; free public endpoints)";

export async function fetchJson(url, { timeoutMs = 12000, headers = {}, method = "GET", body, retries = 2 } = {}) {
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    last = await fetchJsonOnce(url, { timeoutMs, headers, method, body });
    if (last.ok && last.json) return last;
    if (last.status === 429 || last.status === 0 || last.status >= 500) {
      await sleep(350 * (attempt + 1) * (attempt + 1));
      continue;
    }
    return last;
  }
  return last;
}

async function fetchJsonOnce(url, { timeoutMs = 12000, headers = {}, method = "GET", body } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: { accept: "application/json", "user-agent": UA, ...headers },
      body,
      signal: ctrl.signal,
      redirect: "follow",
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, json, text, url };
  } catch (err) {
    return { ok: false, status: 0, json: null, text: String(err?.name || err), url, error: true };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchText(url, { timeoutMs = 10000, headers = {}, maxBytes = 180_000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,*/*", ...headers },
      signal: ctrl.signal,
      redirect: "follow",
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.subarray(0, maxBytes).toString("utf8");
    return { ok: res.ok, status: res.status, text, finalUrl: res.url, url };
  } catch (err) {
    return { ok: false, status: 0, text: "", finalUrl: url, url, error: String(err?.name || err) };
  } finally {
    clearTimeout(timer);
  }
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
