/** Arithmetic only. The text is tokenised. It is never executed as JavaScript. */

type Tok = { k: "n"; v: number } | { k: "+" | "-" | "*" | "/" | "(" | ")" };

export type CalcMode = "basic" | "standard";

export function formatCalcNumber(n: number, grouped = false) {
  if (!Number.isFinite(n)) return "";
  const rounded = Math.round(n * 10000) / 10000;
  if (!grouped) {
    const text = rounded.toFixed(4).replace(/\.?0+$/, "");
    return text === "-0" ? "0" : text;
  }
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(rounded);
}

export function evaluateExpr(raw: string, mode: CalcMode = "basic"): { ok: true; value: number; text: string } | { ok: false; error: string } {
  const src = String(raw || "").replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/\s+/g, "");
  if (!src) return { ok: false, error: "Invalid expression" };
  let i = 0;
  const tokens: Tok[] = [];
  while (i < src.length) {
    const c = src[i];
    if ((c >= "0" && c <= "9") || c === ".") {
      let j = i + 1;
      while (j < src.length && ((src[j] >= "0" && src[j] <= "9") || src[j] === ".")) j += 1;
      const slice = src.slice(i, j);
      if ((slice.match(/\./g) || []).length > 1) return { ok: false, error: "Invalid expression" };
      const value = Number(slice);
      if (!Number.isFinite(value)) return { ok: false, error: "Invalid expression" };
      tokens.push({ k: "n", v: value });
      i = j;
      continue;
    }
    if (c === "+" || c === "-" || c === "*" || c === "/" || c === "(" || c === ")") {
      tokens.push({ k: c });
      i += 1;
      continue;
    }
    return { ok: false, error: "Invalid expression" };
  }
  let p = 0;
  const peek = () => tokens[p];
  const eat = () => tokens[p++];
  function parseExpr(): number {
    if (mode === "basic") {
      let left = parseUnary();
      while (peek()?.k === "+" || peek()?.k === "-" || peek()?.k === "*" || peek()?.k === "/") {
        const op = eat().k;
        const right = parseUnary();
        if (op === "/" && right === 0) throw new Error("zero");
        if (op === "+") left += right;
        else if (op === "-") left -= right;
        else if (op === "*") left *= right;
        else left /= right;
      }
      return left;
    }
    let left = parseTerm();
    while (peek()?.k === "+" || peek()?.k === "-") {
      const op = eat().k;
      const right = parseTerm();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }
  function parseTerm(): number {
    let left = parseUnary();
    while (peek()?.k === "*" || peek()?.k === "/") {
      const op = eat().k;
      const right = parseUnary();
      if (op === "/" && right === 0) throw new Error("zero");
      left = op === "*" ? left * right : left / right;
    }
    return left;
  }
  function parseUnary(): number {
    if (peek()?.k === "-") {
      eat();
      return -parseUnary();
    }
    return parsePrimary();
  }
  function parsePrimary(): number {
    const tok = peek();
    if (!tok) throw new Error("bad");
    if (tok.k === "n") {
      eat();
      return tok.v;
    }
    if (tok.k === "(") {
      eat();
      const value = parseExpr();
      if (peek()?.k !== ")") throw new Error("bad");
      eat();
      return value;
    }
    throw new Error("bad");
  }
  try {
    const value = parseExpr();
    if (p !== tokens.length || !Number.isFinite(value)) return { ok: false, error: "Invalid expression" };
    return { ok: true, value, text: formatCalcNumber(value) };
  } catch (err) {
    if (err instanceof Error && err.message === "zero") return { ok: false, error: "Cannot divide by zero" };
    return { ok: false, error: "Invalid expression" };
  }
}

/** Enter on a finished number, or a second Enter in a row, clears the display only. */
export function calcEnterAction(expr: string, consecutive: number): "clear" | "eval" {
  if (consecutive >= 2) return "clear";
  if (/^\d+(\.\d+)?$/.test(String(expr || "").trim())) return "clear";
  return "eval";
}
