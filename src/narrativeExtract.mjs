const ENTITY = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text) {
  return String(text || "")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => {
      const code = Number.parseInt(n, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    })
    .replace(/&([a-z]+);/gi, (_, name) => ENTITY[name.toLowerCase()] ?? " ");
}

function stripTags(html) {
  return decodeEntities(
    String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function attr(tag, name) {
  const re = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = String(tag || "").match(re);
  return decodeEntities(m?.[2] || m?.[3] || m?.[4] || "").trim();
}

function metaContent(html, key, value) {
  const re = new RegExp(`<meta\\b[^>]*(?:${key}\\s*=\\s*["']${value}["'][^>]*content\\s*=\\s*["']([^"']*)["']|content\\s*=\\s*["']([^"']*)["'][^>]*${key}\\s*=\\s*["']${value}["'])[^>]*>`, "i");
  const m = String(html || "").match(re);
  return decodeEntities(m?.[1] || m?.[2] || "").trim();
}

function headings(html) {
  const out = [];
  const re = /<h([12])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  let m;
  while ((m = re.exec(html)) && out.length < 8) {
    const text = stripTags(m[2]);
    if (text) out.push(text.slice(0, 160));
  }
  return out;
}

export function normalizePitch(text) {
  const cleaned = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? ` ${cleaned} ` : " ";
}

export function extractSiteNarrative(html) {
  const raw = String(html || "").slice(0, 180_000);
  const title = stripTags((raw.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "").slice(0, 180);
  const description = metaContent(raw, "name", "description").slice(0, 280);
  const og = metaContent(raw, "property", "og:description").slice(0, 280);
  const heads = headings(raw);
  const visible = stripTags(raw).slice(0, 1200);
  const quote = (description || og || heads[0] || title || visible).slice(0, 240);
  const blob = `${title} ${description} ${og} ${heads.join(" ")} ${visible}`.toLowerCase();
  const generic =
    visible.length < 80 ||
    /coming soon|under construction|lorem ipsum|buy this domain|domain is for sale|website is parked|default web site page|apache2 ubuntu default/.test(
      blob,
    );
  return {
    title,
    description: description || og,
    headings: heads,
    excerpt: visible.slice(0, 600),
    quote,
    chars: visible.length,
    generic,
    pitch: normalizePitch(`${title} ${description} ${og} ${heads.join(" ")} ${visible}`),
  };
}

export function pitchQuote(...parts) {
  for (const part of parts) {
    const text = String(part || "").replace(/\s+/g, " ").trim();
    if (text) return text.slice(0, 240);
  }
  return "";
}
