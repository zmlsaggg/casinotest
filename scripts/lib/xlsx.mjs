import { inflateRawSync } from "node:zlib";

/** Minimal XLSX reader: central-directory zip + sheet1 shared/inline strings. */
function readZip(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 66_000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end === -1) throw new Error("Not a zip file (no end-of-central-directory record)");
  const entries = new Map();
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localHeader = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(buffer.subarray(offset + 46, offset + 46 + nameLength));
    entries.set(name, { method, compressedSize, localHeader });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  const read = (name) => {
    const entry = entries.get(name);
    if (!entry) return undefined;
    const localNameLength = view.getUint16(entry.localHeader + 26, true);
    const localExtraLength = view.getUint16(entry.localHeader + 28, true);
    const start = entry.localHeader + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(start, start + entry.compressedSize);
    if (entry.method === 0) return new TextDecoder().decode(compressed);
    return new TextDecoder().decode(inflateRawSync(compressed));
  };
  return { read, names: [...entries.keys()] };
}

const decodeXml = (value) => value
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&amp;/g, "&");

const columnIndex = (ref) => {
  const letters = /^([A-Z]+)/.exec(ref)?.[1] ?? "A";
  let index = 0;
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
};

/** Returns an array of row objects keyed by header cell text. */
export function readXlsxRows(buffer) {
  const zip = readZip(new Uint8Array(buffer));
  const sharedXml = zip.read("xl/sharedStrings.xml") ?? "";
  const shared = [...sharedXml.matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((match) =>
    [...match[1].matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((text) => decodeXml(text[1])).join("")
  );
  const sheetName = zip.names.find((name) => /^xl\/worksheets\/sheet1\.xml$/.test(name)) ?? zip.names.find((name) => /^xl\/worksheets\/.*\.xml$/.test(name));
  if (!sheetName) throw new Error("XLSX contains no worksheet");
  const sheet = zip.read(sheetName) ?? "";
  const rows = [];
  for (const rowMatch of sheet.matchAll(/<(?:\w+:)?row\b[^>]*\br="(\d+)"[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    const cells = [];
    for (const cellMatch of rowMatch[2].matchAll(/<(?:\w+:)?c\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?c>/g)) {
      const attrs = cellMatch[1];
      const body = cellMatch[2];
      const reference = /r="([A-Z]+\d+)"/.exec(attrs)?.[1] ?? "A1";
      const type = /t="([^"]+)"/.exec(attrs)?.[1];
      let value = "";
      if (type === "inlineStr") value = [...body.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((match) => decodeXml(match[1])).join("");
      else {
        const raw = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body)?.[1] ?? "";
        value = type === "s" ? (shared[Number(raw)] ?? "") : decodeXml(raw);
      }
      cells[columnIndex(reference)] = value.trim();
    }
    if (cells.some((cell) => cell && String(cell).trim())) rows.push(cells);
  }
  if (!rows.length) return [];
  const headers = rows[0].map((cell) => String(cell ?? "").toLowerCase().replace(/[^a-z0-9]/g, ""));
  return rows.slice(1).map((cells) => Object.fromEntries(headers.map((header, index) => [header, screen(cells[index] ?? "")])));
}

const screen = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

export function pickAlias(row, ...aliases) {
  for (const alias of aliases) {
    const key = String(alias).toLowerCase().replace(/[^a-z0-9]/g, "");
    if (row[key]) return row[key];
  }
  return "";
}
