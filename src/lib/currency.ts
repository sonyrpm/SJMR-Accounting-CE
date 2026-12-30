/**
 * Currency catalog: decimals and the words used when an amount is written out.
 * A pack names its currency (PackMeta.currency); the words come from here. Unknown codes fall back to the code itself.
 */
export type CurrencyInfo = {
  code: string;
  decimals: 0 | 2 | 3;
  /** Formal name, e.g. "UAE Dirham" (shown next to the currency symbol list). */
  name: string;
  major: string;
  majorPlural: string;
  minor: string;
  minorPlural: string;
  /** Text symbols offered for this currency (the code itself is always offered too). */
  symbols: string[];
};

const row = (
  code: string,
  decimals: 0 | 2 | 3,
  name: string,
  major: string,
  majorPlural: string,
  minor: string,
  minorPlural: string,
  symbols: string[] = [],
): CurrencyInfo => ({ code, decimals, name, major, majorPlural, minor, minorPlural, symbols });

export const CURRENCIES: Record<string, CurrencyInfo> = {
  AED: row("AED", 2, "UAE Dirham", "Dirham", "Dirhams", "Fils", "Fils", ["Dh", "د.إ"]),
  INR: row("INR", 2, "Indian Rupee", "Rupee", "Rupees", "Paisa", "Paise", ["Rs"]),
  SAR: row("SAR", 2, "Saudi Riyal", "Riyal", "Riyals", "Halala", "Halalas", ["ر.س", "SR"]),
  QAR: row("QAR", 2, "Qatari Riyal", "Riyal", "Riyals", "Dirham", "Dirhams", ["ر.ق", "QR"]),
  USD: row("USD", 2, "US Dollar", "Dollar", "Dollars", "Cent", "Cents", ["$", "US$"]),
  OMR: row("OMR", 3, "Omani Rial", "Rial", "Rials", "Baisa", "Baisa", ["ر.ع.", "RO"]),
  BHD: row("BHD", 3, "Bahraini Dinar", "Dinar", "Dinars", "Fils", "Fils", ["د.ب", "BD"]),
  KWD: row("KWD", 3, "Kuwaiti Dinar", "Dinar", "Dinars", "Fils", "Fils", ["د.ك", "KD"]),
  EUR: row("EUR", 2, "Euro", "Euro", "Euros", "Cent", "Cents", ["€"]),
  GBP: row("GBP", 2, "Pound Sterling", "Pound", "Pounds", "Penny", "Pence", ["£"]),
  PKR: row("PKR", 2, "Pakistani Rupee", "Rupee", "Rupees", "Paisa", "Paise"),
  LKR: row("LKR", 2, "Sri Lankan Rupee", "Rupee", "Rupees", "Cent", "Cents"),
  NPR: row("NPR", 2, "Nepalese Rupee", "Rupee", "Rupees", "Paisa", "Paise", ["रु"]),
  BDT: row("BDT", 2, "Bangladeshi Taka", "Taka", "Taka", "Poisha", "Poisha", ["৳"]),
  AFN: row("AFN", 2, "Afghan Afghani", "Afghani", "Afghanis", "Pul", "Puls", ["؋"]),
  EGP: row("EGP", 2, "Egyptian Pound", "Pound", "Pounds", "Piastre", "Piastres", ["ج.م", "E£"]),
  JOD: row("JOD", 3, "Jordanian Dinar", "Dinar", "Dinars", "Fils", "Fils", ["د.أ"]),
  IQD: row("IQD", 3, "Iraqi Dinar", "Dinar", "Dinars", "Fils", "Fils", ["د.ع"]),
  LBP: row("LBP", 2, "Lebanese Pound", "Pound", "Pounds", "Piastre", "Piastres", ["ل.ل"]),
  MAD: row("MAD", 2, "Moroccan Dirham", "Dirham", "Dirhams", "Centime", "Centimes", ["د.م."]),
  TND: row("TND", 3, "Tunisian Dinar", "Dinar", "Dinars", "Millime", "Millimes", ["د.ت"]),
  JPY: row("JPY", 0, "Japanese Yen", "Yen", "Yen", "Sen", "Sen", ["¥"]),
  CNY: row("CNY", 2, "Chinese Yuan", "Yuan", "Yuan", "Fen", "Fen", ["元"]),
  KRW: row("KRW", 0, "South Korean Won", "Won", "Won", "Jeon", "Jeon", ["₩"]),
  CAD: row("CAD", 2, "Canadian Dollar", "Dollar", "Dollars", "Cent", "Cents", ["C$"]),
  AUD: row("AUD", 2, "Australian Dollar", "Dollar", "Dollars", "Cent", "Cents", ["A$"]),
  SGD: row("SGD", 2, "Singapore Dollar", "Dollar", "Dollars", "Cent", "Cents", ["S$"]),
  CHF: row("CHF", 2, "Swiss Franc", "Franc", "Francs", "Rappen", "Rappen"),
  MYR: row("MYR", 2, "Malaysian Ringgit", "Ringgit", "Ringgit", "Sen", "Sen", ["RM"]),
  THB: row("THB", 2, "Thai Baht", "Baht", "Baht", "Satang", "Satang", ["฿"]),
  PHP: row("PHP", 2, "Philippine Peso", "Peso", "Pesos", "Centavo", "Centavos", ["₱"]),
  IDR: row("IDR", 2, "Indonesian Rupiah", "Rupiah", "Rupiah", "Sen", "Sen", ["Rp"]),
  TRY: row("TRY", 2, "Turkish Lira", "Lira", "Lira", "Kurus", "Kurus", ["₺"]),
  RUB: row("RUB", 2, "Russian Ruble", "Ruble", "Rubles", "Kopeck", "Kopecks", ["₽"]),
  ZAR: row("ZAR", 2, "South African Rand", "Rand", "Rand", "Cent", "Cents", ["R"]),
  NGN: row("NGN", 2, "Nigerian Naira", "Naira", "Naira", "Kobo", "Kobo", ["₦"]),
  KES: row("KES", 2, "Kenyan Shilling", "Shilling", "Shillings", "Cent", "Cents", ["KSh"]),
  BRL: row("BRL", 2, "Brazilian Real", "Real", "Reais", "Centavo", "Centavos", ["R$"]),
  // Fix 644: more currencies for General companies (decimals as ISO 4217); the code itself is always offered as a text mark
  UGX: row("UGX", 0, "Ugandan Shilling", "Shilling", "Shillings", "Cent", "Cents", ["USh"]),
  TZS: row("TZS", 2, "Tanzanian Shilling", "Shilling", "Shillings", "Cent", "Cents", ["TSh"]),
  RWF: row("RWF", 0, "Rwandan Franc", "Franc", "Francs", "Centime", "Centimes"),
  BIF: row("BIF", 0, "Burundian Franc", "Franc", "Francs", "Centime", "Centimes"),
  ETB: row("ETB", 2, "Ethiopian Birr", "Birr", "Birr", "Santim", "Santim"),
  SOS: row("SOS", 2, "Somali Shilling", "Shilling", "Shillings", "Cent", "Cents"),
  DJF: row("DJF", 0, "Djiboutian Franc", "Franc", "Francs", "Centime", "Centimes"),
  SDG: row("SDG", 2, "Sudanese Pound", "Pound", "Pounds", "Piastre", "Piastres"),
  GHS: row("GHS", 2, "Ghanaian Cedi", "Cedi", "Cedis", "Pesewa", "Pesewas", ["GH₵"]),
  XOF: row("XOF", 0, "West African CFA Franc", "Franc", "Francs", "Centime", "Centimes", ["CFA"]),
  XAF: row("XAF", 0, "Central African CFA Franc", "Franc", "Francs", "Centime", "Centimes", ["FCFA"]),
  ZMW: row("ZMW", 2, "Zambian Kwacha", "Kwacha", "Kwacha", "Ngwee", "Ngwee", ["ZK"]),
  MWK: row("MWK", 2, "Malawian Kwacha", "Kwacha", "Kwacha", "Tambala", "Tambala", ["MK"]),
  MZN: row("MZN", 2, "Mozambican Metical", "Metical", "Meticais", "Centavo", "Centavos", ["MT"]),
  BWP: row("BWP", 2, "Botswana Pula", "Pula", "Pula", "Thebe", "Thebe", ["P"]),
  NAD: row("NAD", 2, "Namibian Dollar", "Dollar", "Dollars", "Cent", "Cents", ["N$"]),
  ZWG: row("ZWG", 2, "Zimbabwe Gold", "ZiG", "ZiG", "Cent", "Cents"),
  AOA: row("AOA", 2, "Angolan Kwanza", "Kwanza", "Kwanzas", "Centimo", "Centimos", ["Kz"]),
  MUR: row("MUR", 2, "Mauritian Rupee", "Rupee", "Rupees", "Cent", "Cents"),
  SCR: row("SCR", 2, "Seychellois Rupee", "Rupee", "Rupees", "Cent", "Cents"),
  MGA: row("MGA", 2, "Malagasy Ariary", "Ariary", "Ariary", "Iraimbilanja", "Iraimbilanja"),
  DZD: row("DZD", 2, "Algerian Dinar", "Dinar", "Dinars", "Centime", "Centimes", ["د.ج"]),
  LYD: row("LYD", 3, "Libyan Dinar", "Dinar", "Dinars", "Dirham", "Dirhams", ["ل.د"]),
  YER: row("YER", 2, "Yemeni Rial", "Rial", "Rials", "Fils", "Fils", ["﷼"]),
  SYP: row("SYP", 2, "Syrian Pound", "Pound", "Pounds", "Piastre", "Piastres", ["ل.س"]),
  ILS: row("ILS", 2, "Israeli New Shekel", "Shekel", "Shekels", "Agora", "Agorot", ["₪"]),
  IRR: row("IRR", 2, "Iranian Rial", "Rial", "Rials", "Dinar", "Dinars"),
  MVR: row("MVR", 2, "Maldivian Rufiyaa", "Rufiyaa", "Rufiyaa", "Laari", "Laari", ["Rf"]),
  BTN: row("BTN", 2, "Bhutanese Ngultrum", "Ngultrum", "Ngultrum", "Chhertum", "Chhertum", ["Nu."]),
  MMK: row("MMK", 2, "Myanmar Kyat", "Kyat", "Kyats", "Pya", "Pyas", ["K"]),
  KHR: row("KHR", 2, "Cambodian Riel", "Riel", "Riels", "Sen", "Sen", ["៛"]),
  LAK: row("LAK", 2, "Lao Kip", "Kip", "Kip", "Att", "Att", ["₭"]),
  VND: row("VND", 0, "Vietnamese Dong", "Dong", "Dong", "Hao", "Hao", ["₫"]),
  HKD: row("HKD", 2, "Hong Kong Dollar", "Dollar", "Dollars", "Cent", "Cents", ["HK$"]),
  MOP: row("MOP", 2, "Macanese Pataca", "Pataca", "Patacas", "Avo", "Avos", ["MOP$"]),
  TWD: row("TWD", 2, "New Taiwan Dollar", "Dollar", "Dollars", "Cent", "Cents", ["NT$"]),
  MNT: row("MNT", 2, "Mongolian Tugrik", "Tugrik", "Tugriks", "Mongo", "Mongo", ["₮"]),
  BND: row("BND", 2, "Brunei Dollar", "Dollar", "Dollars", "Cent", "Cents", ["B$"]),
  NZD: row("NZD", 2, "New Zealand Dollar", "Dollar", "Dollars", "Cent", "Cents", ["NZ$"]),
  FJD: row("FJD", 2, "Fijian Dollar", "Dollar", "Dollars", "Cent", "Cents", ["FJ$"]),
  PGK: row("PGK", 2, "Papua New Guinean Kina", "Kina", "Kina", "Toea", "Toea"),
  UZS: row("UZS", 2, "Uzbek Som", "Som", "Som", "Tiyin", "Tiyin"),
  KZT: row("KZT", 2, "Kazakhstani Tenge", "Tenge", "Tenge", "Tiyn", "Tiyn", ["₸"]),
  KGS: row("KGS", 2, "Kyrgyz Som", "Som", "Som", "Tyiyn", "Tyiyn"),
  TJS: row("TJS", 2, "Tajikistani Somoni", "Somoni", "Somoni", "Diram", "Dirams"),
  TMT: row("TMT", 2, "Turkmenistan Manat", "Manat", "Manat", "Tenge", "Tenge"),
  AZN: row("AZN", 2, "Azerbaijani Manat", "Manat", "Manat", "Qapik", "Qapik", ["₼"]),
  GEL: row("GEL", 2, "Georgian Lari", "Lari", "Lari", "Tetri", "Tetri", ["₾"]),
  AMD: row("AMD", 2, "Armenian Dram", "Dram", "Drams", "Luma", "Luma", ["֏"]),
  UAH: row("UAH", 2, "Ukrainian Hryvnia", "Hryvnia", "Hryvnias", "Kopiyka", "Kopiykas", ["₴"]),
  PLN: row("PLN", 2, "Polish Zloty", "Zloty", "Zlotys", "Grosz", "Groszy", ["zł"]),
  CZK: row("CZK", 2, "Czech Koruna", "Koruna", "Korunas", "Haler", "Halers", ["Kč"]),
  HUF: row("HUF", 2, "Hungarian Forint", "Forint", "Forints", "Filler", "Fillers", ["Ft"]),
  RON: row("RON", 2, "Romanian Leu", "Leu", "Lei", "Ban", "Bani"),
  RSD: row("RSD", 2, "Serbian Dinar", "Dinar", "Dinars", "Para", "Para"),
  SEK: row("SEK", 2, "Swedish Krona", "Krona", "Kronor", "Ore", "Ore", ["kr"]),
  NOK: row("NOK", 2, "Norwegian Krone", "Krone", "Kroner", "Ore", "Ore"),
  DKK: row("DKK", 2, "Danish Krone", "Krone", "Kroner", "Ore", "Ore"),
  ISK: row("ISK", 0, "Icelandic Krona", "Krona", "Kronur", "Eyrir", "Aurar"),
  MXN: row("MXN", 2, "Mexican Peso", "Peso", "Pesos", "Centavo", "Centavos", ["MX$"]),
  ARS: row("ARS", 2, "Argentine Peso", "Peso", "Pesos", "Centavo", "Centavos"),
  CLP: row("CLP", 0, "Chilean Peso", "Peso", "Pesos", "Centavo", "Centavos"),
  COP: row("COP", 2, "Colombian Peso", "Peso", "Pesos", "Centavo", "Centavos"),
  PEN: row("PEN", 2, "Peruvian Sol", "Sol", "Soles", "Centimo", "Centimos", ["S/"]),
  JMD: row("JMD", 2, "Jamaican Dollar", "Dollar", "Dollars", "Cent", "Cents", ["J$"]),
  TTD: row("TTD", 2, "Trinidad and Tobago Dollar", "Dollar", "Dollars", "Cent", "Cents", ["TT$"]),
  XCD: row("XCD", 2, "East Caribbean Dollar", "Dollar", "Dollars", "Cent", "Cents", ["EC$"]),
};

export const DEFAULT_CURRENCY = "AED";

/** The code when the catalog has this currency, else undefined (callers then keep the program's default). */
export function knownCurrency(code: unknown): string | undefined {
  const key = String(code ?? "").trim().toUpperCase();
  return CURRENCIES[key] ? key : undefined;
}

export function currencyInfo(code: unknown, fallbackDecimals: 0 | 2 | 3 = 2): CurrencyInfo {
  const key = String(code ?? "").trim().toUpperCase();
  return CURRENCIES[key] || row(key || DEFAULT_CURRENCY, fallbackDecimals, key || DEFAULT_CURRENCY, key || "Unit", key || "Units", "Sub-unit", "Sub-units");
}

/** Formal name of a currency code, or "" when the catalog does not know it. */
export function currencyName(code: unknown): string {
  return CURRENCIES[String(code ?? "").trim().toUpperCase()]?.name || "";
}

/**
 * The list of currency symbols offered in Settings, on the Companies screen and (read only) in Invoice Design.
 * `token` is what is stored in settings.currency_symbol: an image path (the new Dirham mark, the rupee mark), `none`,
 * or `text:<symbol>`. `code` is the currency the symbol belongs to; `none` keeps the company's own currency.
 */
export type SymbolOption = { token: string; label: string; code: string };

export const NO_SYMBOL = "none";
export const TEXT_SYMBOL = "text:";
export const DIRHAM_MARK = "/dirham.svg";
export const RUPEE_MARK = "/rupee.svg";

function buildSymbolOptions(): SymbolOption[] {
  const out: SymbolOption[] = [{ token: NO_SYMBOL, label: "--None--", code: "" }];
  for (const info of Object.values(CURRENCIES)) {
    if (info.code === "AED") out.push({ token: DIRHAM_MARK, label: "", code: "AED" });
    if (info.code === "INR") out.push({ token: RUPEE_MARK, label: "₹", code: "INR" });
    for (const text of [info.code, ...info.symbols]) out.push({ token: `${TEXT_SYMBOL}${text}`, label: text, code: info.code });
  }
  return out;
}

export const SYMBOL_OPTIONS: SymbolOption[] = buildSymbolOptions();

/** What a stored currency_symbol means for a currency: old books hold "", "AED" or the dirham path as "the default mark". */
export function symbolToken(stored: unknown, currency?: unknown): string {
  const s = String(stored ?? "").trim();
  const code = String(currency ?? "").trim().toUpperCase();
  if (!s || s === "AED" || s === DIRHAM_MARK) return code === "INR" ? RUPEE_MARK : DIRHAM_MARK;
  return s;
}

export function symbolOption(token: string): SymbolOption | undefined {
  return SYMBOL_OPTIONS.find((o) => o.token === token);
}
