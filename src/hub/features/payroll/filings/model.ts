// Which upload file goes with a return. The figures themselves come from the server.
import { quarterOf } from "../../../../../supabase/functions/_shared/payroll/schedule/dates.ts";

export function fileRequest(task: { taskId: string; periodEnd: string }) {
  const year = Number(task.periodEnd.slice(0, 4));
  switch (task.taskId.slice(0, task.taskId.indexOf(":"))) {
    case "W2_SSA": return { kind: "W2_EFW2", year, practice: true } as const;
    case "W2_COLORADO": return { kind: "CO_W2", year, practice: true } as const;
    case "CO_UI_REPORT": return { kind: "CO_UI_WAGES", year, quarter: quarterOf(task.periodEnd), practice: false } as const;
    case "CO_FAMLI_REPORT": return { kind: "CO_FAMLI_WAGES", year, quarter: quarterOf(task.periodEnd), practice: false } as const;
    default: return null;
  }
}
