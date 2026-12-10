// Reading and writing CSV without a package. CSV looks simple but has rules
// (RFC 4180): a cell in "double quotes" may contain commas, line breaks and
// "" (one quote). Spreadsheets also add a byte-order mark and \r\n endings.

// Splits text into rows of cells. Throws on a quote that is never closed.
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; // skip a byte-order mark
  // Excel in some countries uses ";" between cells: decide from the first line.
  const firstLine = text.slice(i, text.indexOf("\n") === -1 ? undefined : text.indexOf("\n"));
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") {
      quoted = true;
    } else if (ch === sep) {
      row.push(cell); cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      rows.push(row); row = [];
    } else cell += ch;
  }
  if (quoted) throw new Error("a quoted cell is never closed");
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  // Blank lines (often at the end) are not rows.
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

// One cell for a CSV file someone will open in a spreadsheet. A cell that
// starts with = + - @ (or a tab or return) could run as a formula there
// ("CSV injection"), so it gets a leading ' to stay plain text.
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows: unknown[][]): string {
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
