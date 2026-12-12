/**
 * Minimal PDF → positioned text rows. Uses pdfjs-dist (legacy build) which
 * works in Node 20+ without a DOM. We reconstruct table rows from the text
 * item coordinates because regulator registries are published as tables.
 */
let pdfjsPromise;
async function getPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs");
  }
  return pdfjsPromise;
}

export async function pdfPages(buffer) {
  const pdfjs = await getPdfjs();
  const doc = await pdfjs.getDocument({ data: buffer, useSystemFonts: false, isEvalSupported: false, disableFontFace: true }).promise;
  const pages = [];
  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
    const page = await doc.getPage(pageNumber);
    const content = await page.getTextContent();
    const items = content.items
      .filter((item) => typeof item.str === "string" && item.str.trim())
      .map((item) => ({
        text: item.str.trim(),
        x: item.transform?.[4] ?? 0,
        y: item.transform?.[5] ?? 0
      }));
    pages.push(items);
  }
  await doc.destroy();
  return pages;
}

/** Group text items into visual rows (same y within tolerance), left to right. */
export function itemsToRows(items, tolerance = 2.5) {
  const rows = [];
  for (const item of items) {
    const row = rows.find((candidate) => Math.abs(candidate.y - item.y) <= tolerance);
    if (row) row.items.push(item);
    else rows.push({ y: item.y, items: [item] });
  }
  return rows
    .sort((a, b) => b.y - a.y)
    .map((row) => ({ y: row.y, cells: row.items.sort((a, b) => a.x - b.x).map((item) => item.text) }));
}
