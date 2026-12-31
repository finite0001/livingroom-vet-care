// Run-time options for the tax engine. Everything that decides the amounts on
// a paycheck is part of the shared contract's `PayInput`, so it is stored
// with the paycheck. What is left here only chooses between two readings of
// the same table.

import type { ColoradoBracketReading } from "./tables/types.ts";

export interface CalculateOptions {
  /** Overrides the Colorado table's bracket reading. See colorado.ts. */
  coloradoBracketReading?: ColoradoBracketReading;
}
