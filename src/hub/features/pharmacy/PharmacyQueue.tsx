import { pageName } from "@/hub/components/layout/nav-items";
import { useEffect, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronRight, PillBottle, RefreshCw, Search } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/hub/components/shared/EmptyState";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { formatDay } from "../patient-360/model";
import { listPharmacyWork } from "./api";
import { pharmacyPath, providerLabel, stageLabel, type PharmacyRow } from "./model";

interface PharmacyQueueProps { actor: string }
interface OrderRowProps { row: PharmacyRow }

const filters = [
  { value: "open", label: "Open", empty: "No open pharmacy orders. Choose All to review past orders." },
  { value: "follow_up", label: "Follow-up", empty: "No pharmacy orders need follow-up." },
  { value: "all", label: "All", empty: "Signed external prescriptions will appear here." },
] as const;

const orderState: Record<PharmacyRow["state"], string> = {
  active: "Active", future: "Starts later", expired: "Expired",
  replaced: "Replaced", cancelled: "Cancelled", inactive: "Inactive",
};

function OrderRow({ row }: OrderRowProps) {
  const destination = row.pharmacy_name || (row.provider ? providerLabel(row.provider) : "No pharmacy selected");
  return (
    <li className="grid min-w-0 gap-2 p-4 text-sm [overflow-wrap:anywhere] md:grid-cols-2 md:items-center md:gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto]">
      <div className="min-w-0 space-y-1">
        <h3 className="font-semibold">
          <span className="text-base">{row.pet_name}</span> · {row.client_name}
        </h3>
        <p>{row.medication} · {row.strength}</p>
        <p className="text-xs text-muted-foreground">Order reference {row.authorization_id.slice(0, 8)}</p>
        <p className="text-xs text-muted-foreground">
          Signed <time dateTime={row.signed_at}>{formatDay(row.signed_at)}</time> by {row.signer}
        </p>
      </div>
      <div className="min-w-0 space-y-1">
        <p className="font-medium">{destination}</p>
        <div className="flex flex-wrap items-center gap-2">
          <span>{row.state === "active" && row.recheck_destination && row.stage === "prepared"
            ? "Choose an available pharmacy" : stageLabel(row.stage, row.provider)}</span>
          {row.follow_up && <span className="status-chip tone-warning">Follow-up</span>}
        </div>
        {row.state === "active"
          ? <p className="text-xs text-muted-foreground">Expires <time dateTime={row.expires_on}>{formatDay(row.expires_on)}</time></p>
          : <p className="font-medium text-clinical-alert">Prescription · {orderState[row.state]}</p>}
      </div>
      <Button asChild variant="outline" className="md:col-span-2 lg:col-span-1">
        <Link to={pharmacyPath(row.authorization_id, row.pet_id, row.client_id)}>
          Review order
          <span className="sr-only"> for {row.pet_name}, {row.client_name}, {row.medication} {row.strength}</span>
          <ChevronRight aria-hidden="true" />
        </Link>
      </Button>
    </li>
  );
}

export function PharmacyQueue({ actor }: PharmacyQueueProps) {
  const [filter, setFilter] = useState<(typeof filters)[number]>(filters[0]);
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const trimmed = input.trim();
  const searching = trimmed !== search;
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(trimmed), 300);
    return () => window.clearTimeout(timer);
  }, [trimmed]);

  const queue = useInfiniteQuery({
    queryKey: ["pharmacy-work", actor, filter.value, search],
    enabled: !!actor && !searching,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => listPharmacyWork(actor, filter.value, search, pageParam),
    getNextPageParam: page => page.next_after ?? undefined,
    retry: false,
    gcTime: 0,
  });
  const rows = queue.data?.pages.flatMap(page => page.items) ?? [];
  const busy = searching || queue.isFetching || queue.isPaused;
  const failed = queue.isError && !queue.isFetchNextPageError;

  return (
    <section aria-labelledby="pharmacy-queue-heading" className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="pharmacy-queue-heading" className="font-display text-lg">Signed prescriptions</h2>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => void queue.refetch()}>
          <RefreshCw aria-hidden="true" /> Refresh
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Filter pharmacy orders" className="flex w-full gap-1 rounded-xl bg-muted p-1 md:w-auto">
          {filters.map(option =>
            <Button type="button" key={option.value} aria-pressed={filter === option}
              variant={filter === option ? "segmentActive" : "segment"} className="flex-1 px-3"
              onClick={() => setFilter(option)}>
              {option.label}
            </Button>)}
        </div>
        <div className="relative min-w-0 flex-[1_1_16rem]">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted-foreground" />
          <Input type="search" aria-label="Search pharmacy orders" placeholder="Order reference, pet, client, drug or pharmacy"
            autoComplete="off" maxLength={80} className="h-11 pl-9" value={input}
            onChange={event => setInput(event.target.value)} />
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        For a verification call, choose All to include cancelled orders. Search the first eight characters of the reference, then check the full order and its current status.
      </p>
      {queue.isPaused ? <p role="status">Reconnect to refresh pharmacy orders.</p>
        : searching || queue.isPending ? <LoadingState label="Loading pharmacy orders…" />
        : <>
          {failed && <LoadErrorState compact label={pageName("/hub/tools/pharmacies")} onRetry={() => void queue.refetch()} />}
          {!failed && !rows.length && <EmptyState compact icon={PillBottle}
            title={search ? "No matching orders in this view." : filter.empty}
            actionLabel={search ? "Clear search" : undefined} onAction={() => setInput("")} />}
          {!failed && rows.length > 0 && <>
            <p role="status" className="sr-only">{rows.length} {rows.length === 1 ? "order" : "orders"} shown</p>
            <ul className="divide-y rounded-xl border bg-card shadow-card">
              {rows.map(row => <OrderRow key={row.authorization_id} row={row} />)}
            </ul>
            {queue.isFetchNextPageError && <p role="alert">Couldn’t load more orders. The list is incomplete.</p>}
            {queue.hasNextPage &&
              <Button type="button" variant="outline" disabled={busy} onClick={() => void queue.fetchNextPage()}>
                {queue.isFetchingNextPage ? "Loading…" : queue.isFetchNextPageError ? "Retry loading more" : "Load more"}
              </Button>}
          </>}
        </>}
    </section>
  );
}
