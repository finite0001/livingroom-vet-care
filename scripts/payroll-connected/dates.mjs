// Every date the check uses, from one clock. `ahead` is how many days this run's clock is in front of the real one: 0 for today's run.
// Worked time is in the past, paydays are the next bank days that have tax tables (2027 on).
const DAY = 86_400_000;
export let ahead = Number(process.env.PAYROLL_CONNECTED_AHEAD_DAYS ?? 0);
if (!Number.isInteger(ahead) || ahead < 0) throw new Error("PAYROLL_CONNECTED_AHEAD_DAYS must be a whole number of days, 0 or more");
export const aheadMs = () => ahead * DAY;
const inDenver = (at) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver" }).format(new Date(at));
export const realToday = inDenver(Date.now());
export let today = inDenver(Date.now() + aheadMs());
export const plus = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
/** Only for this program's own idea of today. moveClock in stack.mjs moves the database and the functions with it. */
export function setAhead(days) { ahead = days; today = inDenver(Date.now() + aheadMs()); }

const HOLIDAYS = ["2027-01-01", "2027-01-18", "2027-02-15", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-10-11", "2027-11-11", "2027-11-25", "2027-12-24"];
export function bankDay(day) {
  while ([0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay()) || HOLIDAYS.includes(day)) day = plus(day, 1);
  return day;
}
// These stay as they were at the start of the run, also after the clock moves on.
const first = bankDay([plus(today, 2), "2027-01-04"].sort()[1]);
export const paydays = [first];
while (paydays.length < 9) paydays.push(bankDay(plus(paydays.at(-1), 1)));
export const YEAR = Number(first.slice(0, 4));
// The quarter of the first payday. The chosen clocks keep every payday inside one quarter.
export const QUARTER = Math.ceil(Number(first.slice(5, 7)) / 3);
export const quarterStart = `${YEAR}-${String(QUARTER * 3 - 2).padStart(2, "0")}-01`;
export const quarterEnd = `${YEAR}-${["03-31", "06-30", "09-30", "12-31"][QUARTER - 1]}`;
if (paydays.at(-1) > quarterEnd) throw new Error(`The paydays ${paydays[0]} to ${paydays.at(-1)} cross a quarter. Choose another clock`);
// Three closed periods. Colorado allows ten days from the end of a period to its payday.
export const periods = [
  { starts_on: plus(today, -14), ends_on: plus(today, -4) },
  { starts_on: plus(today, -3), ends_on: plus(today, -2) },
  { starts_on: plus(today, -1), ends_on: plus(today, -1) },
];
