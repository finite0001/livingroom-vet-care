interface PriceLockedNoteProps { id?: string; newItem?: boolean }

/** Shown beside a price that this person can read but not change. */
export function PriceLockedNote({ id, newItem = false }: PriceLockedNoteProps) {
  return (
    <p id={id} className="text-sm text-muted-foreground">
      Only an administrator, or someone they approve, can change prices and services.
      {newItem && " A new product starts at $0.00 until they set its price."}
    </p>
  );
}
