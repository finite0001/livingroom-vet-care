interface ConversationChoice {
  id: string;
  status: string;
}

/** The household's conversation when exactly one is active, otherwise "" so staff choose. */
export function onlyActiveConversation(rows: ConversationChoice[] | undefined): string {
  const active = rows?.filter((row) => row.status === "ACTIVE") ?? [];
  return active.length === 1 ? active[0].id : "";
}
