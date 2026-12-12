const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", auml: "ä", ouml: "ö",
  uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß", aring: "å", Aring: "Å",
  eacute: "é", egrave: "è", aacute: "á", agrave: "à", oacute: "ó", iacute: "í",
  uacute: "ú", ccedil: "ç", ntilde: "ñ", hellip: "…", ndash: "–", mdash: "—",
  rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", times: "×", middot: "·"
};

export function decodeEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name] ?? match);
}

export function stripTags(html) {
  return decodeEntities(
    String(html)
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/td|\/th)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  ).replace(/[ \t\f\v]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}

export function lines(html) {
  return stripTags(html).split("\n").map((line) => line.trim()).filter(Boolean);
}

export function anchors(html, baseUrl) {
  const results = [];
  const pattern = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = pattern.exec(html))) {
    let url;
    try { url = new URL(decodeEntities(match[1]), baseUrl).toString(); } catch { continue; }
    results.push({ url, text: stripTags(match[2]).replace(/\s+/g, " ").trim() });
  }
  return results;
}

export function uniqueBy(items, key) {
  const seen = new Set();
  return items.filter((item) => {
    const value = key(item);
    if (!value || seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

export function cleanText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

/** Tiny regex DOM walker for server-side sync scripts (no browser needed). */
export function parseHtml(html) {
  const elements = [];
  const pattern = /<([a-z][a-z0-9-]*)\b([^>]*)>/gi;
  let match;
  while ((match = pattern.exec(html))) {
    const attributes = {};
    const attrPattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let attr;
    while ((attr = attrPattern.exec(match[2] ?? ""))) {
      attributes[attr[1].toLowerCase()] = decodeEntities(attr[3] ?? attr[4] ?? attr[5] ?? "");
    }
    elements.push({ tag: match[1].toLowerCase(), attrs: attributes, index: match.index });
  }
  const select = (tag, predicate) => elements.filter((element) => element.tag === tag && (!predicate || predicate(element.attrs, html, element.index)));
  return {
    elements,
    select,
    count: (tag, predicate) => select(tag, predicate).length,
    visibleText: () => stripTags(html),
    has: (pattern) => pattern.test(stripTags(html))
  };
}
