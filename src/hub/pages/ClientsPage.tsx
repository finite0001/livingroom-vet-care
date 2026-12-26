import { displayPhone } from "@/lib/phone";
import { pageName } from "@/hub/components/layout/nav-items";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { Search, Users, PawPrint } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useClients, type ClientWithPets } from "@/hub/hooks/use-clients";
import { CreateClientSheet } from "@/hub/components/clients/CreateClientSheet";
import { EmptyState } from "@/hub/components/shared/EmptyState";
import { BrandAvatar } from "@/hub/components/conversations/BrandAvatar";

export default function ClientsPage() {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const { data: clients, isLoading, isError, refetch } = useClients(debouncedSearch);
  const filtered = clients ?? [];

  return (
    <PageShell>
      <PageHeader path="/hub/clients" actions={<CreateClientSheet />} />
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            aria-label="Search clients"
            maxLength={250}
            placeholder="Search name, phone, email, pet..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>

      <div>
        {filtered.length >= 250 && <p role="status" className="pb-2 text-sm text-muted-foreground">Showing the first 250 matches. Refine your search to find additional clients.</p>}
        {isLoading ? (
          <div className="space-y-1">
            {[...Array(8)].map((_, i) => (
              <Skeleton key={i} className="h-14 w-full rounded-lg" />
            ))}
          </div>
        ) : isError ? (
          <LoadErrorState label={pageName("/hub/clients")} onRetry={() => void refetch()} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={Users}
            title={search ? "No clients found" : "No clients yet"}
            description={search ? "Try a different search" : "Add your first client to get started"}
          />
        ) : (
          <div className="divide-y overflow-hidden rounded-xl border bg-card">
            {filtered.map((client) => (
              <ClientRow key={client.id} client={client} onClick={() => navigate(`/hub/client/${client.id}`)} />
            ))}
          </div>
        )}
      </div>
    </PageShell>
  );
}

interface ClientRowProps { client: ClientWithPets; onClick: () => void; }

function ClientRow({ client, onClick }: ClientRowProps) {
  return (
    <div
      onClick={onClick}
      className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-accent/40 transition-colors"
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } }}
    >
      <BrandAvatar name={client.full_name} email={client.primary_email} className="h-9 w-9 text-sm shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold truncate">{client.full_name}</p>
        <p className="text-xs text-muted-foreground truncate">
          {displayPhone(client.primary_phone) || client.primary_email || "No contact info"}
        </p>
      </div>
      {client.pets.length > 0 && (
        <div className="flex items-center gap-1 shrink-0">
          <PawPrint className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-xs text-muted-foreground">
            {client.pets.length === 1 ? client.pets[0].name : `${client.pets.length} pets`}
          </span>
        </div>
      )}
    </div>
  );
}
