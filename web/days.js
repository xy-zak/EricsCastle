// Days and months as numbers, shared by the date slider (range.js) and Progress's charts (views/progresskit.js):
// a day is a whole number of days since 1970-01-01 in UTC, a month is year * 12 + month (0-11). Nothing here has
// words: a month's name is the catalog's, and each view says it in its own form.
export const DAY = 86400000;

export const pad = (n) => String(n).padStart(2, "0");

// a day's date, at midnight UTC
export const dayDate = (d) => new Date(d * DAY);

// the day number of a date; m is the month as Date.UTC takes it (0-11)
export const dayOf = (y, m, d) => Math.round(Date.UTC(y, m, d) / DAY);

// a day number as "2026-12-12"
export const dayISO = (d) => { const x = dayDate(d); return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`; };

// the month a day is in
export const monthOfDay = (d) => { const x = dayDate(d); return x.getUTCFullYear() * 12 + x.getUTCMonth(); };
// the first day of a month
export const monthStartDay = (mo) => dayOf(Math.floor(mo / 12), mo % 12, 1);

// this month and today, where the user is
export const nowMonth = () => { const d = new Date(); return d.getFullYear() * 12 + d.getMonth(); };
export const nowDay = () => { const d = new Date(); return dayOf(d.getFullYear(), d.getMonth(), d.getDate()); };
