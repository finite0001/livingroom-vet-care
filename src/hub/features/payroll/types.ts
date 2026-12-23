import type { PayrollAction, PayrollOverview } from "./model";

export type Act = (work: () => Promise<unknown>, done?: string) => Promise<boolean>;
export type Send = (action: PayrollAction, data: unknown, id: string, done?: string) => Promise<boolean>;
export interface SectionProps {
  data: PayrollOverview;
  pending: boolean;
  send: Send;
}
