import { formatDenverDateTime } from "../scheduling/time.ts";

interface BoulderTimeProps {
  /** Exact recorded instant. It stays in the element for reference. */
  readonly at: string;
}
/** A recorded instant in Boulder time. Text that is not an instant is shown unchanged. */
export function BoulderTime({ at }: BoulderTimeProps) {
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(at) || !Number.isFinite(Date.parse(at))) return <>{at}</>;
  return <time dateTime={at}>{formatDenverDateTime(at)}</time>;
}
