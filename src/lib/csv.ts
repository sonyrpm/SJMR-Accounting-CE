export function parseCsv(text: string): Record<string, string>[] {
  const raw = text.replace(/^\uFEFF/, "");
  const lines: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inQ) {
      if (ch === '"' && raw[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') inQ = false;
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === "\n") {
      lines.push(cur.replace(/\r$/, ""));
      cur = "";
    } else cur += ch;
  }
  if (cur) lines.push(cur.replace(/\r$/, ""));
  const nonempty = lines.filter((l) => l.trim());
  if (!nonempty.length) return [];
  const headers = splitLine(nonempty[0]).map((h) => h.trim());
  return nonempty.slice(1).map((line) => {
    const cols = splitLine(line);
    const row: Record<string, string> = {};
    headers.forEach((h, i) => {
      row[h] = (cols[i] || "").trim();
    });
    return row;
  });
}

function splitLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') inQ = false;
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}
