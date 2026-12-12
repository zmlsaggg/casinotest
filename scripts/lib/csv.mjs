/** Tolerant CSV parser: quotes, escaped quotes, BOM, CRLF, embedded newlines. */
export function parseCsv(input) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const text = String(input).replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field.length === 0) quoted = true;
    else if (char === ",") { row.push(field.trim()); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(field.trim()); field = "";
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else field += char;
  }
  row.push(field.trim());
  if (row.some(Boolean)) rows.push(row);
  if (rows.length < 2) throw new Error("CSV contained no data rows.");
  const headers = rows[0].map((header) => header.replace(/^\uFEFF/, "").toLowerCase().replace(/[^a-z0-9]/g, ""));
  return rows.slice(1).map((cells) => Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ""])));
}

export const headerKey = (value) => String(value).replace(/^\uFEFF/, "").toLowerCase().replace(/[^a-z0-9]/g, "");

export function pick(row, ...aliases) {
  for (const alias of aliases) {
    const value = row[headerKey(alias)];
    if (value) return value;
  }
  return "";
}
