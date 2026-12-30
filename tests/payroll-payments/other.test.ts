import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addBankingDays,
  amountToWords,
  bankingDay,
  buildAgencySiteInstruction,
  buildCheckPrintJob,
  buildTxp,
  checkAgencyPaymentRecord,
  formatCents,
  isValidRoutingNumber,
  last4,
  maskLast4,
  onOrBeforeBankingDay,
  periodLabel,
  routingCheckDigit,
  sha256Hex,
} from "../../supabase/functions/_shared/payroll/payments/index.ts";
import { agencyAch, agencySite, calendar, confirmed, liability, mustBuild, payrollInput, staff, SYNTHETIC_EIN, TODAY } from "./fixtures.ts";

const rule = { today: TODAY, confirmedOnOrAfter: "2027-01-01" };

test("routing check digits", () => {
  assert.equal(routingCheckDigit("99999999"), 2);
  assert.equal(routingCheckDigit("90000000"), 3);
  assert.equal(routingCheckDigit("91234567"), 5);
  assert.equal(routingCheckDigit("98765432"), 0);
  assert.equal(routingCheckDigit("00000000"), 0);
  assert.ok(isValidRoutingNumber("999999992"));
  for (const bad of ["999999993", "99999999", "9999999921", "99999999a", "", "900000030"]) assert.ok(!isValidRoutingNumber(bad));
  assert.ok(!isValidRoutingNumber("909000003"), "swapping two digits is caught");
  assert.throws(() => routingCheckDigit("1234567"));
});

test("masking shows the last four digits only", () => {
  assert.equal(maskLast4("9990000001"), "****0001");
  assert.equal(maskLast4("999 000 0001"), "****0001");
  assert.equal(maskLast4("1234"), "****", "a four-digit number is hidden completely");
  assert.equal(maskLast4(""), "****");
  assert.equal(last4("9990000001"), "0001");
  assert.equal(last4("123"), "");
});

test("SHA-256 matches the published test vectors", () => {
  assert.equal(sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  assert.equal(sha256Hex("a".repeat(1000)), "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3");
  assert.equal(sha256Hex(new Uint8Array([0x61, 0x62, 0x63])), sha256Hex("abc"));
});

test("banking days use only the supplied holiday list", () => {
  assert.equal(bankingDay("2027-01-15", calendar), "YES");
  assert.equal(bankingDay("2027-01-16", calendar), "NO");
  assert.equal(bankingDay("2027-01-18", calendar), "NO");
  assert.equal(bankingDay("2026-12-31", calendar), "UNKNOWN");
  assert.equal(bankingDay("2027-02-30", calendar), "UNKNOWN");
  assert.equal(addBankingDays("2027-01-15", 1, calendar), "2027-01-19", "skips the weekend and the holiday");
  assert.equal(addBankingDays("2027-01-19", -2, calendar), "2027-01-14");
  assert.equal(addBankingDays("2027-12-30", 2, calendar), null, "runs past the list");
  assert.equal(onOrBeforeBankingDay("2027-01-18", calendar), "2027-01-15");
  assert.equal(onOrBeforeBankingDay("2027-01-14", calendar), "2027-01-14");
});

test("amount in words", () => {
  const cases: [number, string][] = [
    [0, "Zero and 00/100 dollars"],
    [1, "Zero and 01/100 dollars"],
    [99, "Zero and 99/100 dollars"],
    [100, "One and 00/100 dollars"],
    [1000, "Ten and 00/100 dollars"],
    [1105, "Eleven and 05/100 dollars"],
    [1900, "Nineteen and 00/100 dollars"],
    [2000, "Twenty and 00/100 dollars"],
    [2100, "Twenty-one and 00/100 dollars"],
    [9999, "Ninety-nine and 99/100 dollars"],
    [10000, "One hundred and 00/100 dollars"],
    [10100, "One hundred one and 00/100 dollars"],
    [11000, "One hundred ten and 00/100 dollars"],
    [99999, "Nine hundred ninety-nine and 99/100 dollars"],
    [100000, "One thousand and 00/100 dollars"],
    [100100, "One thousand one and 00/100 dollars"],
    [123456, "One thousand two hundred thirty-four and 56/100 dollars"],
    [1000000, "Ten thousand and 00/100 dollars"],
    [10001000, "One hundred thousand ten and 00/100 dollars"],
    [100000000, "One million and 00/100 dollars"],
    [100000100, "One million one and 00/100 dollars"],
    [123456789012, "One billion two hundred thirty-four million five hundred sixty-seven thousand eight hundred ninety and 12/100 dollars"],
    [100000000000, "One billion and 00/100 dollars"],
  ];
  for (const [cents, words] of cases) assert.equal(amountToWords(cents), words);
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 100_000_000_000_000]) assert.throws(() => amountToWords(bad));
});

test("money text", () => {
  assert.equal(formatCents(0), "$0.00");
  assert.equal(formatCents(5), "$0.05");
  assert.equal(formatCents(123456789), "$1,234,567.89");
  assert.equal(formatCents(-1050), "-$10.50");
});

test("check print job: payee, digits, words, date, memo and stub lines", () => {
  const batch = mustBuild(payrollInput({ staff: [{ ...staff[0], method: "CHECK", destinations: [] }, staff[1]] }));
  const item = batch.items.find((i) => i.method === "CHECK")!;
  const job = buildCheckPrintJob({ item, date: "2027-01-15", checkNumber: "9001", payeeAddressLines: ["1 Synthetic Street", "Faketown, CO 00000"], stubLines: [{ label: "Gross pay", cents: 150000 }, { label: "Net pay", cents: 123456 }] });
  assert.equal(job.payeeName, "Synthetic Person A");
  assert.equal(job.amountDigits, "**1,234.56");
  assert.equal(job.amountWords, "One thousand two hundred thirty-four and 56/100 dollars");
  assert.equal(job.dateText, "January 15, 2027");
  assert.equal(job.memo, "Pay for 2026-12-27 to 2027-01-09");
  assert.equal(job.idempotencyKey, item.idempotencyKey);
  assert.equal(job.stubLines.length, 2);
  assert.throws(() => buildCheckPrintJob({ item: batch.items.find((i) => i.method === "ACH")!, date: "2027-01-15", checkNumber: null, payeeAddressLines: [], stubLines: [] }), /not set to be paid by check/);
  assert.throws(() => buildCheckPrintJob({ item, date: "2027-13-01", checkNumber: null, payeeAddressLines: [], stubLines: [] }), /not a valid date/);
});

const siteDeposit = { depositId: "synthetic-deposit-3", agency: "CO_DOR" as const, taxPeriodEnd: "2027-01-31", dueDate: "2027-02-16", effectiveDate: "2027-02-12", method: "AGENCY_SITE" as const, liabilities: [liability("CO_DOR", [{ code: "CO_SIT", cents: 41200 }])] };
const siteItem = () => mustBuild(payrollInput({ stubs: [], taxDeposits: [siteDeposit] })).items[0];

test("agency site instruction: exact steps, and what to record afterwards", () => {
  const result = buildAgencySiteInstruction(siteItem(), agencySite(), "0099", rule);
  assert.ok(result.ok);
  const i = result.instruction;
  assert.deepEqual(i.steps, [
    "Sign in to Synthetic Tax Portal.",
    "Choose Make a Payment, then Synthetic Wage Withholding.",
    "Choose the period January 2027.",
    "Enter $412.00 and pick account ending 0099.",
    "Set the payment date to February 12, 2027 (due February 16, 2027) and submit.",
  ]);
  assert.equal(i.siteUrl, "https://tax-portal.example");
  assert.equal(i.dateToChoose, "2027-02-12");
  assert.deepEqual(i.fieldsToRecord.filter((f) => f.required).map((f) => f.field), ["confirmationNumber", "submittedOn", "settlementDate", "amountCents"]);
  assert.equal(i.sources.length, 5);
  assert.ok(i.sources.every((s) => s.confirmedOn === "2027-01-04"));
});

test("agency site instruction is refused when the site details are missing or unconfirmed", () => {
  const item = siteItem();
  const codes = (r: ReturnType<typeof buildAgencySiteInstruction>) => (r.ok ? [] : r.problems.map((p) => p.code));
  assert.deepEqual(codes(buildAgencySiteInstruction(item, undefined, "0099", rule)), ["AGENCY_NOT_CONFIGURED"]);
  assert.deepEqual(codes(buildAgencySiteInstruction(item, agencySite("CO_UI"), "0099", rule)), ["AGENCY_NOT_CONFIGURED"]);
  assert.deepEqual(codes(buildAgencySiteInstruction(item, { ...agencySite(), siteUrl: confirmed("https://tax-portal.example", null) }, "0099", rule)), ["AGENCY_NOT_CONFIRMED"]);
  assert.deepEqual(codes(buildAgencySiteInstruction(item, { ...agencySite(), steps: confirmed(["Pay {amount} on {date}."], "2026-01-01") }, "0099", rule)), ["AGENCY_NOT_CONFIRMED"]);
  assert.deepEqual(codes(buildAgencySiteInstruction(item, { ...agencySite(), steps: confirmed([]) }, "0099", rule)), ["AGENCY_NOT_CONFIGURED"]);
  assert.deepEqual(codes(buildAgencySiteInstruction(item, { ...agencySite(), steps: confirmed(["Pay {amount} on {date}."]) }, "0099", rule)), ["INVALID_INPUT"], "steps must name the period and tax type");
  assert.deepEqual(codes(buildAgencySiteInstruction(item, { ...agencySite(), steps: confirmed(["Pay {amount} for {period} {taxType} on {date} with {pin}."]) }, "0099", rule)), ["INVALID_INPUT"]);
  assert.deepEqual(codes(buildAgencySiteInstruction(item, { ...agencySite(), siteUrl: confirmed("http://tax-portal.example") }, "0099", rule)), ["INVALID_INPUT"]);
  assert.deepEqual(codes(buildAgencySiteInstruction(item, agencySite(), "9990000099", rule)), ["INVALID_INPUT"], "only the last four digits are accepted");
  const achItem = mustBuild(payrollInput({ stubs: [], taxDeposits: [{ ...siteDeposit, method: "ACH" }] })).items[0];
  assert.deepEqual(codes(buildAgencySiteInstruction(achItem, agencySite(), "0099", rule)), ["INVALID_INPUT"]);
});

test("period wording", () => {
  assert.equal(periodLabel("2027-03-31", "QUARTER"), "Quarter 1 of 2027");
  assert.equal(periodLabel("2027-12-31", "QUARTER"), "Quarter 4 of 2027");
  assert.equal(periodLabel("2027-12-31", "YEAR"), "2027");
  assert.equal(periodLabel("2027-06-30", "MONTH"), "June 2027");
  assert.equal(periodLabel("2027-06-30", "PERIOD_END_DATE"), "period ending June 30, 2027");
});

test("the record typed after paying on a site is checked", () => {
  const result = buildAgencySiteInstruction(siteItem(), agencySite(), "0099", rule);
  assert.ok(result.ok);
  const good = { confirmationNumber: "SYNTHETIC-12345", submittedOn: "2027-02-10", settlementDate: "2027-02-12", amountCents: 41200 };
  assert.deepEqual(checkAgencyPaymentRecord(result.instruction, good), []);
  assert.match(checkAgencyPaymentRecord(result.instruction, { ...good, confirmationNumber: " " })[0], /confirmation number/);
  assert.match(checkAgencyPaymentRecord(result.instruction, { ...good, amountCents: 41000 })[0], /should be \$412\.00/);
  assert.match(checkAgencyPaymentRecord(result.instruction, { ...good, settlementDate: "2027-02-17" })[0], /after the due date/);
  assert.match(checkAgencyPaymentRecord(result.instruction, { ...good, settlementDate: "2027-02-09" })[0], /cannot be before/);
});

test("TXP addenda text follows the configured layout exactly", () => {
  const layout = agencyAch().txpLayout.value;
  const lines = [{ code: "FIT" as const, cents: 150000 }, { code: "SS_EE" as const, cents: 62000 }, { code: "SS_ER" as const, cents: 62000 }, { code: "MED_EE" as const, cents: 14500 }, { code: "MED_ER" as const, cents: 14500 }];
  const base = { layout, taxTypeCode: "99905", taxpayerIds: { EIN: SYNTHETIC_EIN }, taxPeriodEnd: "2027-06-30", amountCents: 303000, lines };
  assert.deepEqual(buildTxp(base), { ok: true, text: "TXP*000000001*99905*270601*1*124000*2*29000*3*150000\\" });

  const noWithholding = buildTxp({ ...base, amountCents: 153000, lines: lines.filter((l) => l.code !== "FIT") });
  assert.deepEqual(noWithholding, { ok: true, text: "TXP*000000001*99905*270601*1*124000*2*29000\\" }, "a zero subcategory is left out");

  const repeatType = { fields: [{ kind: "TAXPAYER_ID" as const, key: "EIN" }, { kind: "TAX_TYPE_CODE" as const }, { kind: "PERIOD_END" as const, format: "YYMM01" as const }, { kind: "TAX_TYPE_CODE" as const }, { kind: "AMOUNT_CENTS" as const }], subcategories: [], maxSubcategories: 0 };
  assert.deepEqual(buildTxp({ ...base, layout: repeatType, taxPeriodEnd: "2027-12-31", amountCents: 4200, lines: [{ code: "FUTA", cents: 4200 }] }), { ok: true, text: "TXP*000000001*99905*271201*99905*4200\\" });

  const fails = (input: Parameters<typeof buildTxp>[0], pattern: RegExp) => {
    const r = buildTxp(input);
    assert.ok(!r.ok);
    assert.match(r.errors.join(" "), pattern);
  };
  fails({ ...base, amountCents: 303001 }, /do not add up/);
  fails({ ...base, taxpayerIds: {} }, /"EIN" was not supplied/);
  fails({ ...base, layout: { ...layout, maxSubcategories: 2 } }, /more subcategories/);
  fails({ ...base, taxTypeCode: "99*05" }, /character that is not allowed/);
  fails({ ...base, taxTypeCode: "" }, /empty/);
  fails({ ...base, amountCents: 0 }, /more than zero/);
  fails({ ...base, layout: { ...layout, fields: [] } }, /no fields/);
  fails({ ...base, layout: { ...layout, fields: [...layout.fields, { kind: "LITERAL", value: "X".repeat(40) }] } }, /longer than 80/);
  fails({ ...base, layout: { ...layout, subcategories: [...layout.subcategories, { code: "4", taxCodes: ["FIT"] }] } }, /in two subcategories/);
});
