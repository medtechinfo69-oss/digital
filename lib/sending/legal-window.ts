const fixedHolidays = (year: number) => new Set([`${year}-01-01`, `${year}-05-01`, `${year}-05-08`, `${year}-07-14`, `${year}-08-15`, `${year}-11-01`, `${year}-11-11`, `${year}-12-25`]);
function easterSunday(year: number) { // Gregorian computus
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}
function publicHolidays(year: number) {
  const out = fixedHolidays(year); const easter = easterSunday(year);
  for (const offset of [1, 39, 50]) { const date = new Date(easter); date.setUTCDate(date.getUTCDate() + offset); out.add(date.toISOString().slice(0, 10)); }
  return out;
}
function partsInParis(date: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  return Object.fromEntries(parts.map((x) => [x.type, x.value]));
}
export function isLegalSmsTime(date = new Date()) {
  const p = partsInParis(date); const localDate = `${p.year}-${p.month}-${p.day}`;
  const hour = Number(p.hour); const minute = Number(p.minute);
  return p.weekday !== "Sun" && !publicHolidays(Number(p.year)).has(localDate) && ((hour > 8 || (hour === 8 && minute >= 0)) && hour < 20);
}
export function nextLegalSmsTime(date = new Date()) {
  const t = new Date(date.getTime());
  if (isLegalSmsTime(t)) return t;
  // Search a bounded 14-day horizon; round to the next minute.
  t.setSeconds(0, 0); t.setMinutes(t.getMinutes() + 1);
  for (let i = 0; i < 14 * 24 * 60; i++, t.setMinutes(t.getMinutes() + 1)) if (isLegalSmsTime(t)) return new Date(t);
  throw new Error("Unable to find a legal SMS delivery time in the next two weeks.");
}
