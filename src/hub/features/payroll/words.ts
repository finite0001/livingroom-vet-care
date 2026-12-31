// Sentences from the shared planners, in the words the screens use.
const WORDS: [RegExp, string][] = [
  [/^Semiweekly over (\$[\d,.]+)/, "Tax is due within days of each payday when last year's total was over $1"],
  [/\bsemi-?weekly\b/gi, "within days of each payday"],
  [/\bsolvency surcharge\b/gi, "extra unemployment rate"],
  [/\bwatcher\b/gi, "automatic check"],
  [/\b(tax )?tables\b/gi, "tax numbers"],
  [/\ban off-cycle (payroll|run|pay run)\b/gi, "an extra payday"],
  [/\boff-cycle (payroll|run|pay)\b/gi, "extra payday"],
  [/\boff-cycle\b/gi, "extra payday"],
  [/\bfreeze and review\b/gi, "save and review"],
  [/\bfreeze\b/gi, "save"],
  [/\bfrozen\b/gi, "saved"],
  [/\block(ed)? (the )?pay ?stubs\b/gi, "make the paystubs"],
  [/\b(ACH|bank) file\b/g, "direct deposit file"],
  [/\bACH\b/g, "direct deposit"],
  [/\bFAMLI\b/g, "Colorado family leave"],
];
export const plain = (text: string) =>
  WORDS.reduce((out, [from, to]) => out.replace(from, to), text).replace(/^\p{Ll}/u, (c) => c.toUpperCase());
