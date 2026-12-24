import dns from "node:dns/promises";
import net from "node:net";

function isPrivateIp(ip) {
  if (!ip) return true;
  const mapped = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  if (mapped === "127.0.0.1" || mapped === "::1" || mapped === "0.0.0.0" || mapped === "::") return true;
  if (mapped.startsWith("10.") || mapped.startsWith("192.168.") || mapped.startsWith("169.254.") || mapped.startsWith("127.")) return true;
  if (mapped.startsWith("100.")) {
    const n = Number(mapped.split(".")[1]);
    if (n >= 64 && n <= 127) return true;
  }
  if (mapped.startsWith("172.")) {
    const n = Number(mapped.split(".")[1]);
    if (n >= 16 && n <= 31) return true;
  }
  if (mapped.startsWith("fc") || mapped.startsWith("fd") || mapped.startsWith("fe80")) return true;
  return false;
}

async function assertPublicHttpUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  try {
    const lookup = await dns.lookup(parsed.hostname, { all: true });
    if (!lookup.length || lookup.some((r) => isPrivateIp(r.address) || net.isIP(r.address) === 0)) return null;
  } catch {
    return null;
  }
  return parsed;
}

export function domainOf(url) {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

const SITE_UA = "Bloodclot/0.1 (receipt-backed research; free public endpoints)";
const FALLBACK_UA = "curl/8.5.0";

async function fetchPublic(url, ua) {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    const parsed = await assertPublicHttpUrl(current);
    if (!parsed) return { ok: false, status: 0, text: "", finalUrl: current, url: current };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    try {
      const res = await fetch(parsed.toString(), {
        method: "GET",
        headers: { "user-agent": ua, accept: "text/html,application/xhtml+xml,*/*" },
        signal: ctrl.signal,
        redirect: "manual",
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return { ok: false, status: res.status, text: "", finalUrl: parsed.toString(), url };
        current = new URL(loc, parsed).toString();
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const text = buf.subarray(0, 180_000).toString("utf8");
      return { ok: res.ok, status: res.status, text, finalUrl: parsed.toString(), url };
    } catch {
      return { ok: false, status: 0, text: "", finalUrl: parsed.toString(), url };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, status: 0, text: "", finalUrl: current, url };
}

async function probeSite(url) {
  let res = await fetchPublic(url, SITE_UA);
  const blocked = !res.status || res.status === 401 || res.status === 403 || res.status === 429;
  if (blocked) {
    const retry = await fetchPublic(url, FALLBACK_UA);
    if (retry.status >= 200 && retry.status < 400) return retry;
    if (retry.status) res = retry;
  }
  return res;
}

export async function checkWebsite(url) {
  if (!url) return { status: "missing", httpStatus: 0, receipt: "", finalUrl: "" };
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { status: "unreachable", httpStatus: 0, receipt: url, finalUrl: url };
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return { status: "unreachable", httpStatus: 0, receipt: url, finalUrl: url };
  }
  try {
    await dns.lookup(parsedUrl.hostname);
  } catch {
    return { status: "dead", httpStatus: 0, receipt: url, finalUrl: url };
  }
  const parsed = await assertPublicHttpUrl(url);
  if (!parsed) return { status: "unreachable", httpStatus: 0, receipt: url, finalUrl: url };

  const res = await probeSite(parsed.toString());
  const receipt = res.finalUrl || url;
  const html = String(res.text || "").slice(0, 180_000);
  if (!res.status) return { status: "dead", httpStatus: 0, receipt, finalUrl: receipt, html: "" };
  const body = html.toLowerCase();
  const parked =
    /buy this domain|domain is for sale|sedoparking|godaddy parking|this domain may be for sale|parked free|hugedomains/.test(
      body,
    );
  if (parked) return { status: "parked", httpStatus: res.status, receipt, finalUrl: receipt, html };
  if (res.status >= 200 && res.status < 400) return { status: "live", httpStatus: res.status, receipt, finalUrl: receipt, html };
  if (res.status === 401 || res.status === 403 || res.status === 429) {
    return { status: "blocked", httpStatus: res.status, receipt, finalUrl: receipt, html };
  }
  return { status: "dead", httpStatus: res.status, receipt, finalUrl: receipt, html };
}
