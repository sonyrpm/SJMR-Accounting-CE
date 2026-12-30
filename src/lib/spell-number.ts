import { currencyInfo } from "./currency.ts";
import { activeRegime, packMeta } from "./tax/meta.ts";

function getDigit(digit: number): string {
  const digits = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
  return digits[digit] || "";
}

function getTens(tensText: string): string {
  const val = parseInt(tensText, 10);
  if (val >= 10 && val <= 19) {
    const teens = [
      "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen",
      "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen",
    ];
    return teens[val - 10];
  }
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const parts = [tens[Math.floor(val / 10)] || ""];
  if (val % 10 > 0) parts.push(getDigit(val % 10));
  return parts.filter(Boolean).join(" ");
}

function getHundreds(myNumber: string): string {
  const num = parseInt(myNumber, 10);
  if (num === 0) return "";
  const padded = myNumber.padStart(3, "0");
  let result = "";
  if (padded[0] !== "0") result += getDigit(parseInt(padded[0], 10)) + " Hundred ";
  if (padded[1] !== "0") result += getTens(padded.substring(1));
  else result += getDigit(parseInt(padded[2], 10));
  return result.trim();
}

/** Amount in English words. The currency defaults to the open company's (AED for every existing company). */
export function spellNumber(amount: number | string, currency?: string): string {
  const raw = typeof amount === "number" ? amount : Number(String(amount).replace(/,/g, "").trim());
  if (!Number.isFinite(raw)) return "";
  const cur = currencyInfo(currency ?? packMeta(activeRegime()).currency);
  const abs = Math.abs(raw);
  const whole = Math.floor(abs + 1e-9);
  const sub = cur.decimals ? Math.round((abs - whole) * 10 ** cur.decimals) : 0;
  let major = cur.code === "INR" ? spellIntIndian(whole) : spellInt(whole);
  if (!major) major = `Zero ${cur.majorPlural}`;
  else if (whole === 1) major = `One ${cur.major}`;
  else major = `${major} ${cur.majorPlural}`;
  let minor: string;
  if (!sub) minor = " Only";
  else if (sub === 1) minor = ` and One ${cur.minor} Only`;
  else minor = ` and ${cur.decimals === 3 ? getHundreds(String(sub)) : getTens(String(sub).padStart(2, "0"))} ${cur.minorPlural} Only`;
  return `${major}${minor}`.replace(/\s+/g, " ").trim();
}

/** Indian grouping: Crore (1,00,00,000), Lakh (1,00,000), Thousand, Hundred. Crores repeat above 99 crore. */
function spellIntIndian(n: number): string {
  if (n <= 0) return "";
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const rest = n % 1000;
  const part = (v: number, word: string) => (v ? `${getTens(String(v).padStart(2, "0"))} ${word}` : "");
  return [
    crore ? `${spellIntIndian(crore)} Crore` : "",
    part(lakh, "Lakh"),
    part(thousand, "Thousand"),
    rest ? getHundreds(String(rest)) : "",
  ].filter(Boolean).join(" ");
}

function spellInt(n: number): string {
  if (n <= 0) return "";
  const scales = ["", "Thousand", "Million", "Billion", "Trillion"];
  const parts: string[] = [];
  let x = n;
  let i = 0;
  while (x > 0 && i < scales.length) {
    const group = x % 1000;
    if (group) {
      const words = getHundreds(String(group));
      parts.unshift(scales[i] ? `${words} ${scales[i]}` : words);
    }
    x = Math.floor(x / 1000);
    i += 1;
  }
  return parts.join(" ");
}

const AR_ONES = ["", "واحد", "اثنان", "ثلاثة", "أربعة", "خمسة", "ستة", "سبعة", "ثمانية", "تسعة"];
const AR_TEENS = [
  "عشرة", "أحد عشر", "اثنا عشر", "ثلاثة عشر", "أربعة عشر",
  "خمسة عشر", "ستة عشر", "سبعة عشر", "ثمانية عشر", "تسعة عشر",
];
const AR_TENS = ["", "عشرة", "عشرون", "ثلاثون", "أربعون", "خمسون", "ستون", "سبعون", "ثمانون", "تسعون"];
const AR_HUNDREDS = [
  "", "مائة", "مائتان", "ثلاثمائة", "أربعمائة", "خمسمائة", "ستمائة", "سبعمائة", "ثمانمائة", "تسعمائة",
];

function arJoin(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return `${a} و${b}`;
}

function arUnder100(n: number): string {
  if (n <= 0) return "";
  if (n < 10) return AR_ONES[n];
  if (n < 20) return AR_TEENS[n - 10];
  const t = Math.floor(n / 10);
  const o = n % 10;
  if (!o) return AR_TENS[t];
  return `${AR_ONES[o]} و${AR_TENS[t]}`;
}

function arUnder1000(n: number): string {
  if (n <= 0) return "";
  const h = Math.floor(n / 100);
  const rest = n % 100;
  return arJoin(AR_HUNDREDS[h], arUnder100(rest));
}

function arScale(n: number, one: string, two: string, plural: string, acc: string): string {
  if (n <= 0) return "";
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${arUnder1000(n)} ${plural}`;
  return `${arUnder1000(n)} ${acc}`;
}

function arGroup(n: number): string {
  if (n === 0) return "صفر";
  const million = Math.floor(n / 1_000_000);
  const thousand = Math.floor((n % 1_000_000) / 1000);
  const rest = n % 1000;
  const parts: string[] = [];
  if (million) parts.push(arScale(million, "مليون", "مليونان", "ملايين", "مليون"));
  if (thousand) parts.push(arScale(thousand, "ألف", "ألفان", "آلاف", "ألف"));
  if (rest) parts.push(arUnder1000(rest));
  return parts.filter(Boolean).join(" و");
}

/** Arabic names of the main and the small unit. Currencies not listed use their code. */
const AR_NAMES: Record<string, [string, string]> = {
  SAR: ["ريال", "هللة"], QAR: ["ريال", "درهم"], OMR: ["ريال", "بيسة"], BHD: ["دينار", "فلس"],
  KWD: ["دينار", "فلس"], JOD: ["دينار", "فلس"], EGP: ["جنيه", "قرش"], USD: ["دولار", "سنت"],
  EUR: ["يورو", "سنت"], GBP: ["جنيه", "بنس"], INR: ["روبية", "بيسة"],
};

/** Amount in Arabic words. AED (the default, and every existing company) is worded exactly as before. */
export function spellNumberAr(amount: number | string, currency?: string): string {
  const num = Number(amount);
  if (!Number.isFinite(num)) return "";
  const cur = currencyInfo(currency ?? packMeta(activeRegime()).currency);
  const abs = Math.abs(num);
  const whole = Math.floor(abs + 1e-9);
  const sub = cur.decimals ? Math.round((abs - whole) * 10 ** cur.decimals) : 0;
  if (cur.code !== "AED") {
    const [major, minor] = AR_NAMES[cur.code] || [cur.code, ""];
    let out = `${arGroup(whole)} ${major}`;
    if (sub > 0) out += minor ? ` و${arGroup(sub)} ${minor}` : ` و${arGroup(sub)}`;
    return `${out} فقط`;
  }
  const dirhams = whole;
  const fils = sub;
  let result: string;
  if (dirhams === 0) result = "صفر درهم";
  else if (dirhams === 1) result = "درهم واحد";
  else if (dirhams === 2) result = "درهمان";
  else result = `${arGroup(dirhams)} دراهم`;
  if (fils === 1) result += " وفلس واحد";
  else if (fils === 2) result += " وفلسان";
  else if (fils > 0) result += ` و${arGroup(fils)} فلساً`;
  return `${result} فقط`;
}
