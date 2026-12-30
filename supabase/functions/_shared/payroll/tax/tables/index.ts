// Table lookup by payday. A payday with no table throws; it never borrows
// another year's numbers.

import type { ColoradoTables, DenverTables, FederalTables } from "./types.ts";
import { FEDERAL_2027 } from "./federal-2027.ts";
import { COLORADO_2027 } from "./colorado-2027.ts";
import { DENVER_2027 } from "./denver-2027.ts";
import { isRealDate } from "../money.ts";

const FEDERAL: FederalTables[] = [FEDERAL_2027];
const COLORADO: ColoradoTables[] = [COLORADO_2027];
const DENVER: DenverTables[] = [DENVER_2027];


interface Dated {
  effectiveFrom: string;
  effectiveTo: string;
}

function find<T extends Dated>(list: T[], payday: string, label: string): T {
  if (!isRealDate(payday)) {
    throw new Error(`Payday must be a real date like 2027-05-14. Got: ${String(payday)}`);
  }
  const hit = list.find((t) => t.effectiveFrom <= payday && payday <= t.effectiveTo);
  if (!hit) {
    throw new Error(
      `The ${label} tax tables for ${payday.slice(0, 4)} are not in the app yet, so payday ${payday} cannot be worked out. They must be added and checked first.`,
    );
  }
  return hit;
}

export function federalTablesFor(payday: string): FederalTables {
  return find(FEDERAL, payday, "federal");
}

export function coloradoTablesFor(payday: string): ColoradoTables {
  return find(COLORADO, payday, "Colorado");
}

export function denverTablesFor(payday: string): DenverTables {
  return find(DENVER, payday, "Denver");
}

/** For example "US-2027.1/CO-2027.1". */
export function tablesVersionFor(payday: string): string {
  return `${federalTablesFor(payday).version}/${coloradoTablesFor(payday).version}`;
}

/** Every tax table with a payday in a year, Denver's included, for the year's fingerprint. */
export function taxTablesIn(year: number): { federal: FederalTables[]; colorado: ColoradoTables[]; denver: DenverTables[] } {
  const of = <T extends { year: number }>(tables: T[]): T[] => tables.filter((t) => t.year === year);
  return { federal: of(FEDERAL), colorado: of(COLORADO), denver: of(DENVER) };
}

/** Payday years that have both federal and Colorado tables. */
export function supportedYears(): number[] {
  const co = new Set(COLORADO.map((t) => t.year));
  return [...new Set(FEDERAL.map((t) => t.year).filter((y) => co.has(y)))].sort((a, b) => a - b);
}
