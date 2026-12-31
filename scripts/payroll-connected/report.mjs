// Keeps what each journey proved, and which steps the screen could not finish.
export const results = [];
let journey = "";
const line = (state, what, detail) => {
  results.push({ journey, state, what, detail: detail ? String(detail) : "" });
  console.log(`[${journey}] ${state} ${what}${detail ? `\n      ${String(detail).slice(0, 1800)}` : ""}`);
};
export const begin = (name) => { journey = name; console.log(`\n=== ${name}`); };
export const pass = (what) => line("PASS", what);
/** Something to know that is neither right nor wrong. */
export const note = (what, detail = "") => line("NOTE", what, detail);
export const defect = (what, detail) => line("DEFECT", what, detail);
export const stopped = (detail) => line("STOPPED", "The journey stopped", detail);
export const blocked = (detail) => line("BLOCKED", "Not run", detail);
/** A fact that has to hold. A wrong one is recorded and the journey goes on. */
export function check(what, ok, detail = "") { line(ok ? "PASS" : "DEFECT", what, ok ? "" : detail); return ok; }
export const same = (what, actual, expected) => check(what, JSON.stringify(actual) === JSON.stringify(expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
/** The main path is the screen. When it cannot finish, that is recorded, and `otherwise` lets the journey go on by a direct call. */
export async function onScreen(what, screen, otherwise = null) {
  try {
    const value = await screen();
    line("PASS", `${what} (screen)`);
    return value;
  } catch (error) {
    defect(`${what} (screen)`, error.message);
    if (!otherwise) throw new Error(`stopped at: ${what}`);
    const value = await otherwise();
    line("DIRECT", `${what} was finished by a direct call`);
    return value;
  }
}
/** A call that must be refused, for the reason given. */
export function refused(what, answer, reason = null) {
  const text = JSON.stringify(answer.data);
  return check(`${what} is refused`, answer.status >= 400 && (!reason || reason.test(text)), `status ${answer.status}: ${text}`);
}

/** One word for a journey, with its counts. */
function verdict(rows) {
  const of = (s) => rows.filter((r) => r.state === s).length;
  if (!rows.length) return "-";
  if (of("BLOCKED")) return "BLOCKED";
  const bad = of("DEFECT") + (of("STOPPED") && !of("DEFECT") ? 1 : 0);
  return bad ? `FAILED ${bad}, ${of("PASS")} ok${of("STOPPED") ? ", stopped" : ""}` : `PASSED ${of("PASS")}`;
}
/** `runs` is [{ clock, results }]. Prints one row for each journey and one column for each clock, then every problem once more. */
export function table(runs) {
  const names = [...new Set(runs.flatMap((r) => r.results.map((x) => x.journey)))];
  const rows = [["Journey", ...runs.map((r) => `clock: ${r.clock}`)], ...names.map((n) => [n, ...runs.map((r) => (r.crashed && !r.results.some((x) => x.journey === n) ? "NOT REACHED" : verdict(r.results.filter((x) => x.journey === n))))])];
  const wide = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const show = (r) => `| ${r.map((c, i) => c.padEnd(wide[i])).join(" | ")} |`;
  console.log(`\n=== Summary\n${show(rows[0])}\n|${wide.map((w) => "-".repeat(w + 2)).join("|")}|\n${rows.slice(1).map(show).join("\n")}`);
  for (const [title, states] of [["Problems", ["DEFECT", "STOPPED", "BLOCKED"]], ["Notes", ["NOTE", "DIRECT"]]]) {
    const list = runs.flatMap((r) => r.results.filter((x) => states.includes(x.state)).map((x) => `- (${r.clock}) ${x.state} ${x.journey}: ${x.what}${x.detail ? `. ${x.detail.replace(/\s+/g, " ").slice(0, 300)}` : ""}`));
    if (list.length) console.log(`\n${title}\n${list.join("\n")}`);
  }
  return runs.some((r) => r.crashed || !r.results.length || r.results.some((x) => ["DEFECT", "STOPPED", "BLOCKED"].includes(x.state))) ? 1 : 0;
}
