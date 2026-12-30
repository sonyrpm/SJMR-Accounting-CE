export function installerZone(timeZone = process.env.SJMR_BUILD_TZ || "Asia/Dubai") {
  return timeZone || "Asia/Dubai";
}

export function installerParts(date = new Date(), timeZone = installerZone()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value || "00";
  let hour = get("hour");
  if (hour === "24") hour = "00";
  return { year: get("year"), month: get("month"), day: get("day"), hour, minute: get("minute"), timeZone };
}

export function installerStamp(date = new Date(), timeZone = installerZone()) {
  const part = installerParts(date, timeZone);
  return `${part.year}-${part.month}-${part.day}_${part.hour}-${part.minute}`;
}

export function installerBuiltLabel(date = new Date(), timeZone = installerZone()) {
  const part = installerParts(date, timeZone);
  return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute} (${part.timeZone})`;
}

/**
 * Fix 827: the build number setup compares with the copy already installed. UTC, like the DisplayVersion date
 * (YYYY.MM.DD) older setups wrote, so an old install can still be compared by its date. Plain numbers (no leading
 * zero) so NSIS compares them as integers: date = YYYYMMDD, time = HHMM (02:19 -> 219).
 */
export function installerBuildNumber(date = new Date()) {
  const buildDate = date.getUTCFullYear() * 10000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
  const buildTime = date.getUTCHours() * 100 + date.getUTCMinutes();
  return { buildDate, buildTime };
}
