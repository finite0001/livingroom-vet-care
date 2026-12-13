import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { PillBottle, RefreshCw } from "lucide-react";
import { useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { readPortals, setPortal } from "./api";
import { portals, providerLabel, type Portal } from "./model";

interface PharmacyPortalSettingsProps {
  actor: string;
  onDirtyChange: (dirty: boolean) => void;
}
interface Change {
  id: string;
  provider: Portal;
  enabled: boolean;
  revision: number;
  unconfirmed: boolean;
}

function watchConnection(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

export function PharmacyPortalSettings({ actor, onDirtyChange }: PharmacyPortalSettingsProps) {
  const { hash, key } = useLocation();
  const card = useRef<HTMLDivElement>(null);
  const active = useRef(true);
  const locked = useRef(false);
  const online = useSyncExternalStore(watchConnection, () => navigator.onLine);
  const [change, setPending] = useState<Change | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const settings = useQuery({
    queryKey: ["pharmacy-portals", actor],
    queryFn: () => readPortals(actor),
    enabled: online && !change,
    gcTime: 0, retry: false, networkMode: "always",
    staleTime: Infinity, refetchOnReconnect: "always", refetchOnWindowFocus: "always",
  });

  useEffect(() => {
    if (hash !== "#pharmacy-portals") return;
    card.current?.focus({ preventScroll: true });
    card.current?.scrollIntoView({ block: "start" });
  }, [hash, key]);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; onDirtyChange(false); };
  }, [onDirtyChange]);

  function setChange(next: Change | null) {
    setPending(next);
    onDirtyChange(Boolean(next));
  }

  function review(provider: Portal) {
    if (!settings.data || change || locked.current) return;
    const current = settings.data[provider];
    setError("");
    setNotice("");
    setChange({
      id: crypto.randomUUID(), provider, enabled: !current.enabled,
      revision: current.revision, unconfirmed: false,
    });
  }

  // A lost reply may have followed a commit. Read back both settings and keep
  // the original request until its revision advances or the server rejects it.
  async function update(action: "save" | "refresh") {
    if (locked.current || !navigator.onLine || settings.isFetching) return;
    locked.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      let result: "saved" | "conflict" | "rejected" | "unknown" = "unknown";
      if (action === "save" && change) {
        try {
          const revision = await setPortal(actor, change.id, change.provider, change.enabled, change.revision);
          if (revision === change.revision + 1) result = "saved";
        } catch (failure) {
          if (failure && typeof failure === "object") {
            const code = "code" in failure ? String(failure.code) : "";
            if (code === "PT409" || ("status" in failure && failure.status === 409)) result = "conflict";
            else if (["42501", "23514", "23505"].includes(code)) result = "rejected";
          }
        }
      }
      if (!active.current) return;
      const fresh = await settings.refetch();
      if (!active.current || !change) return;
      const current = fresh.isSuccess ? fresh.data[change.provider] : null;
      const label = providerLabel(change.provider);
      if (result === "conflict") {
        setError("Portal settings changed. Review the current setting before trying again.");
      } else if (result === "rejected") {
        setError("The change was rejected. Check your administrator access and refresh.");
      } else if (result === "unknown" && (!current || current.revision <= change.revision)) {
        setChange({ ...change, unconfirmed: true });
        setError(`Couldn’t confirm the change to ${label}. Refresh portals to check again.`);
        return;
      } else if (!current) {
        setNotice("Your change was saved. Refresh to check the latest settings.");
      } else if (current.enabled !== change.enabled || current.revision !== change.revision + 1) {
        setError(`${label} settings changed again. Review the current setting.`);
      } else {
        setNotice(`${label} setting confirmed.`);
      }
      setChange(null);
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  }

  const loading = busy || settings.isFetching;
  const reviewing = Boolean(change && !change.unconfirmed);
  return (
    <Card ref={card} id="pharmacy-portals" role="region" aria-labelledby="portal-title" tabIndex={-1}
      className="scroll-mt-16 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <CardHeader className="gap-1 p-4 pb-2 md:px-6">
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <h2 id="portal-title" className="flex items-center gap-2 font-heading text-base font-semibold">
            <PillBottle aria-hidden="true" className="size-4 text-primary" /> Pharmacy portals
          </h2>
          <Button type="button" variant="ghost" aria-label="Refresh portals" className="px-2"
            disabled={!online || loading || reviewing} onClick={() => void update("refresh")}>
            <RefreshCw aria-hidden="true" /> Refresh
          </Button>
        </div>
        <CardDescription>
          Enable a portal your practice already uses so the signing veterinarian can open it from pharmacy orders.
          Nothing is sent automatically.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 px-4 pb-4 text-sm md:px-6">
        {!online ? <p role="status">You’re offline. Reconnect to check portal settings.</p>
          : loading || settings.isPending ? <p role="status">{busy && change ? "Checking the change…" : "Loading portal settings…"}</p>
          : settings.isError && <p role="alert">Couldn’t load portal settings. Refresh to try again.</p>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {settings.data && !settings.isError && <div className="divide-y">
          {portals.map(provider => {
            const { enabled } = settings.data[provider];
            const label = providerLabel(provider);
            const selected = change?.provider === provider;
            return (
              <div role="group" aria-label={label} key={provider} className="space-y-2 py-3 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">{label}</span>
                    <span className={enabled ? "status-chip tone-success" : "status-chip tone-neutral"}>
                      {enabled ? "On" : "Off"}
                    </span>
                  </div>
                  {!selected &&
                    <Button type="button" variant="outline" disabled={!online || loading || !!change}
                      className="px-3" onClick={() => review(provider)}>
                      {enabled ? "Disable" : "Enable"} {label}
                    </Button>}
                </div>
                {selected && reviewing && <>
                  <p id="portal-confirmation" role="status">{change.enabled ? `Make ${label} available for pharmacy orders?`
                    : `Disable ${label}? Staff will need to review any orders prepared for this portal.`}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" aria-describedby="portal-confirmation" disabled={!online || loading}
                      onClick={() => void update("save")}>
                      {change.enabled ? "Confirm enable" : "Confirm disable"}
                    </Button>
                    <Button type="button" variant="ghost" disabled={loading} onClick={() => setChange(null)}>Cancel</Button>
                  </div>
                </>}
                {selected && change.unconfirmed && <Button type="button" variant="outline"
                  disabled={!online || loading} onClick={() => void update("save")}>Retry same change</Button>}
              </div>
            );
          })}
        </div>}
      </CardContent>
    </Card>
  );
}
