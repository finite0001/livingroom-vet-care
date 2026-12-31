// Public surface of the payroll tax engine.

export { calculatePay } from "./calculate-pay.ts";
export { exemptW4RenewBy, movedRenewalDay } from "./exempt-w4.ts";
export { mulDivRound } from "./money.ts";
export { splitOvertime } from "./overtime.ts";
export type { OvertimeSplit, OvertimeSplitInput } from "./overtime.ts";
export { supportedYears, tablesVersionFor } from "./tables/index.ts";
export type { ColoradoBracketReading } from "./tables/types.ts";
export type { CalculateOptions } from "./types.ts";
