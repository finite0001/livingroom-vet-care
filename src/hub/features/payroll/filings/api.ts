import { z } from "zod";
import { invoke } from "../due/api";

const fileSchema = z.object({
  sha256: z.string(),
  draft: z.boolean(),
  layoutConfirmed: z.boolean(),
  people: z.number().int(),
  file: z.object({ name: z.string(), contentType: z.string(), base64: z.string() }),
  checks: z.array(z.object({ ok: z.boolean(), message: z.string() })),
  notes: z.array(z.string()),
});
export type MadeFile = z.infer<typeof fileSchema>;
export const makeFile = async (body: Record<string, unknown>) => fileSchema.parse(await invoke("payroll-files", body));
