/**
 * Fix 61 — custom style for one invoice layout (the "template" part of a layout file).
 *
 * A layout file already carries fonts, columns, widths, colours and fields (Fix 55). It can now also carry
 * a small stylesheet. The stylesheet is checked here before it is saved and again before it is drawn:
 *   - every rule is scoped to the invoice sheet of that one layout (it cannot touch the rest of the program);
 *   - no @import, @font-face, @page (print size stays as the program sets it), no url() except small inline images,
 *     no backslash escapes, expression(), behavior, -moz-binding, javascript:, position: fixed;
 *   - only @media print / @media screen blocks are allowed.
 * Pure text in, text out. Nothing here runs a script or reads a file.
 */
import { INVOICE_LAYOUTS, type InvoiceLayout } from "@/lib/invoice-theme";

export const CUSTOM_CSS_MAX = 60_000;
const MAX_RULES = 1500;

export type ScopedCss = { ok: true; css: string; rules: number } | { ok: false; error: string };

const VALID_LAYOUTS = new Set<string>(INVOICE_LAYOUTS.map((l) => l.id));

function stripComments(css: string) {
  return css.replace(/\/\*[\s\S]*?\*\//g, " ");
}

/** The first thing wrong with the text as a whole, or "". */
function textProblem(css: string): string {
  if (/\\/.test(css)) return "A backslash is not allowed in the style (escapes can hide code).";
  if (/</.test(css)) return "The character < is not allowed in the style.";
  const lower = css.toLowerCase();
  if (/@import/.test(lower)) return "@import is not allowed.";
  if (/@font-face/.test(lower)) return "@font-face is not allowed. Use the fonts already in the program.";
  if (/@page/.test(lower)) return "@page is not allowed. The paper size and margins are set by the program.";
  if (/expression\s*\(/.test(lower)) return "expression() is not allowed.";
  if (/javascript\s*:/.test(lower) || /vbscript\s*:/.test(lower)) return "Script addresses are not allowed.";
  if (/-moz-binding|behavior\s*:/.test(lower)) return "binding / behavior is not allowed.";
  if (/position\s*:\s*fixed/.test(lower)) return "position: fixed is not allowed (it can cover the screen).";
  const urls = lower.match(/url\s*\([^)]*\)?/g) || [];
  for (const u of urls) {
    if (!/^url\s*\(\s*["']?data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]*["']?\s*\)$/.test(u)) {
      return "url() may only hold a small inline png / jpg / gif / webp image (data:image/…;base64,…).";
    }
  }
  if (/image-set\s*\(|element\s*\(|cross-fade\s*\(/.test(lower)) return "image-set / element / cross-fade are not allowed.";
  return "";
}

/** Split a block of CSS into top-level { prelude, body } pieces; null when braces do not match. */
function topLevelRules(css: string): { prelude: string; body: string }[] | null {
  const out: { prelude: string; body: string }[] = [];
  let i = 0;
  const n = css.length;
  while (i < n) {
    while (i < n && /\s|;/.test(css[i])) i += 1;
    if (i >= n) break;
    let j = i;
    let quote = "";
    let paren = 0;
    while (j < n && (quote || css[j] !== "{")) {
      const ch = css[j];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "(") paren += 1;
      else if (ch === ")") paren -= 1;
      else if (ch === "}" && paren <= 0) return null;
      j += 1;
    }
    if (j >= n) return null;
    const prelude = css.slice(i, j).trim();
    let depth = 1;
    let k = j + 1;
    quote = "";
    while (k < n && depth > 0) {
      const ch = css[k];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      k += 1;
    }
    if (depth !== 0) return null;
    out.push({ prelude, body: css.slice(j + 1, k - 1) });
    i = k;
  }
  return out;
}

function splitSelectors(prelude: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (const ch of prelude) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "(" || ch === "[") {
      depth += 1;
      cur += ch;
    } else if (ch === ")" || ch === "]") {
      depth -= 1;
      cur += ch;
    } else if (ch === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function scopeSelector(selector: string, scope: string): string | { error: string } {
  const s = selector.trim();
  if (!s) return { error: "An empty selector." };
  if (/^(html|body|head)\b/i.test(s) || /(^|[\s>+~])(html|body)\b/i.test(s)) return { error: `The selector "${s}" reaches outside the invoice. Start from an invoice class.` };
  if (/^:root\b/.test(s) || /^\*$/.test(s)) return { error: `The selector "${s}" reaches outside the invoice.` };
  if (s === "&" || s === ":scope" || s === ".invoice-a4") return scope;
  if (s.startsWith("&")) return scope + s.slice(1);
  return `${scope} ${s}`;
}

type Ctx = { scope: string; rules: number; error: string };

function scopeBlock(css: string, ctx: Ctx, inMedia: boolean): string {
  const rules = topLevelRules(css);
  if (!rules) {
    ctx.error = ctx.error || "The style has a missing { or }.";
    return "";
  }
  let out = "";
  for (const { prelude, body } of rules) {
    if (ctx.error) return "";
    if (prelude.startsWith("@")) {
      if (!/^@media\s+(print|screen)$/i.test(prelude) || inMedia) {
        ctx.error = `Only "@media print" and "@media screen" blocks are allowed (found "${prelude.slice(0, 40)}").`;
        return "";
      }
      out += `${prelude.replace(/\s+/g, " ")}{${scopeBlock(body, ctx, true)}}\n`;
      continue;
    }
    ctx.rules += 1;
    if (ctx.rules > MAX_RULES) {
      ctx.error = `Too many rules (more than ${MAX_RULES}).`;
      return "";
    }
    if (/[{}]/.test(body)) {
      ctx.error = "Nested rules are not supported. Write each rule on its own.";
      return "";
    }
    const scoped: string[] = [];
    for (const sel of splitSelectors(prelude)) {
      const r = scopeSelector(sel, ctx.scope);
      if (typeof r !== "string") {
        ctx.error = r.error;
        return "";
      }
      scoped.push(r);
    }
    out += `${scoped.join(",\n")}{${body.trim()}}\n`;
  }
  return out;
}

/** Check one layout's custom style and return it scoped to that layout's invoice sheet. Empty text is fine. */
export function scopeInvoiceCss(raw: unknown, layout: InvoiceLayout | string): ScopedCss {
  const text = typeof raw === "string" ? raw : "";
  if (!text.trim()) return { ok: true, css: "", rules: 0 };
  if (!VALID_LAYOUTS.has(String(layout))) return { ok: false, error: "Unknown invoice layout." };
  if (text.length > CUSTOM_CSS_MAX) return { ok: false, error: `The style is too long (limit ${CUSTOM_CSS_MAX} characters).` };
  const clean = stripComments(text);
  const problem = textProblem(clean);
  if (problem) return { ok: false, error: problem };
  const ctx: Ctx = { scope: `.invoice-a4.layout-${layout}`, rules: 0, error: "" };
  const css = scopeBlock(clean, ctx, false);
  if (ctx.error) return { ok: false, error: ctx.error };
  return { ok: true, css, rules: ctx.rules };
}
