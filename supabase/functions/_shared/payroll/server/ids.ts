// Record ids that come out the same every time for the same parts, so a retry
// writes the same rows. Laid out as a version 8 UUID (RFC 9562, custom data).
import { sha256Hex } from "../payments/util.ts";

export function stableId(kind: string, ...parts: string[]): string {
  const h = sha256Hex(JSON.stringify(["lrv-payroll-id", kind, ...parts]));
  const variant = "89ab"[parseInt(h[16], 16) % 4];
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
