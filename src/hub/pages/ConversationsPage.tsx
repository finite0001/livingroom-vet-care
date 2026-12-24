import { PageTitle } from "@/hub/components/shared/PageTitle";
import { InquiryNavigationLink } from "@/hub/features/inquiries/WebsiteInquiriesPage";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Archive, CheckCheck, Inbox, MoreHorizontal, Plus, RefreshCw, SlidersHorizontal } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { ConversationListItem } from "@/hub/components/conversations/ConversationListItem";
import { ConversationActionSheet } from "@/hub/components/conversations/ConversationActionSheet";
import { NewMessageSheet } from "@/hub/components/conversations/NewMessageSheet";
import {
  useConversations,
  useToggleRead,
  useUpdateConversationMetadata,
  useMarkAllRead,
  useUnreadCount,
  type ConversationWithClient,
  type InboxFilters,
} from "@/hub/hooks/use-conversations";
import { useProfiles } from "@/hub/hooks/use-profiles";
import { useAuth } from "@/hub/contexts/auth-context";
import { navLabel } from "@/hub/components/shared/nav-label";
import { UnknownSendersLink } from "@/hub/features/inbound-review/UnknownSendersLink";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { usePageTitle } from "@/hooks/use-page-title";

const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";
export default function ConversationsPage() {
  usePageTitle(navLabel("/hub/chats"));
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [filters, setFilters] = useState<InboxFilters>({ status: "ACTIVE" });
  const [tag, setTag] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [confirmReadAll, setConfirmReadAll] = useState(false);
  const [newMsgOpen, setNewMsgOpen] = useState(false);
  const [actionConv, setActionConv] = useState<ConversationWithClient | null>(
    null,
  );
  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(search), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const list = useConversations({
    ...filters,
    search: searchTerm,
    tags: tag.trim() ? [tag.trim()] : [],
  });
  const count = useUnreadCount();
  const toggle = useToggleRead();
  const metadata = useUpdateConversationMetadata();
  const markAll = useMarkAllRead();
  const profiles = useProfiles();
  const busy = toggle.isPending || metadata.isPending || markAll.isPending;
  const { session, hasRole } = useAuth();
  const me = session?.user.id;
  const unreadOnly = filters.read === "unread";
  const mineOnly = !!me && filters.assignment === me;
  const chips: { label: string; on: boolean; change: Partial<InboxFilters> }[] = [
    { label: "All", on: !unreadOnly && (filters.assignment ?? "all") === "all", change: { read: "all", assignment: "all" } },
    { label: "Unread", on: unreadOnly, change: { read: unreadOnly ? "all" : "unread" } },
    { label: "Mine", on: mineOnly, change: { assignment: mineOnly ? "all" : me } },
  ];
  // Filters set inside the panel, so a closed panel never hides why the list is short.
  const panelFilters = [
    filters.status !== "ACTIVE",
    (filters.assignment ?? "all") !== "all" && !mineOnly,
    !!filters.priority,
    !!filters.channel,
    !!tag.trim(),
  ].filter(Boolean).length;
  const set = (change: Partial<InboxFilters>) =>
    setFilters((old) => ({ ...old, ...change }));
  const archive = (conversation: ConversationWithClient) =>
    metadata.mutateAsync({
      conversation,
      status: conversation.status === "ARCHIVED" ? "ACTIVE" : "ARCHIVED",
    });
  const reloadSelected = async () => {
    const result = await list.refetch();
    const row = result.data?.pages.flat().find((c) => c.id === actionConv?.id);
    if (row) setActionConv(row);
    else if (!result.isError) setActionConv(null);
  };
  return (
    <div className="flex h-full flex-col">
      <div className="space-y-3 border-b px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <PageTitle>{navLabel("/hub/chats")}</PageTitle>
          <div className="flex shrink-0 gap-2">
            <Button onClick={() => setNewMsgOpen(true)}>
              <Plus className="mr-1 h-4 w-4" aria-hidden="true" /> New
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" aria-label="More message actions">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={list.isFetching}
                  onSelect={() => void list.refetch()}
                >
                  <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" /> Refresh
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={busy || count.isError || !count.data}
                  onSelect={() => setConfirmReadAll(true)}
                >
                  <CheckCheck className="mr-2 h-4 w-4" aria-hidden="true" /> Mark all as read
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4">
          <InquiryNavigationLink />
          <UnknownSendersLink />
          {hasRole("ADMIN") && (
            <Link to="/hub/inbox/processing" className="inline-flex min-h-11 items-center text-sm text-primary underline md:min-h-0">
              Message import problems
            </Link>
          )}
        </div>
        <Input
          aria-label="Search household, pet or message"
          value={search}
          maxLength={200}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name, phone, email or message"
        />
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show conversations">
          {chips.map((chip) => (
            <Button
              key={chip.label}
              size="sm"
              variant={chip.on ? "segmentActive" : "outline"}
              aria-pressed={chip.on}
              onClick={() => set(chip.change)}
            >
              {chip.label}
            </Button>
          ))}
          <Button
            size="sm"
            variant="outline"
            aria-expanded={filtersOpen}
            aria-controls="inbox-filters"
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <SlidersHorizontal className="mr-1 h-4 w-4" aria-hidden="true" />
            Filters{panelFilters ? ` (${panelFilters})` : ""}
          </Button>
        </div>
        {filtersOpen && (
          <div id="inbox-filters" className="space-y-2">
            <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
              <div>
                <Label htmlFor="inbox-status">Status</Label>
                <select
                  id="inbox-status"
                  className={selectClass}
                  value={filters.status}
                  onChange={(e) =>
                    set({ status: e.target.value as InboxFilters["status"] })
                  }
                >
                  <option value="ACTIVE">Active</option>
                  <option value="PENDING">Pending</option>
                  <option value="ARCHIVED">Archived</option>
                </select>
              </div>
              <div>
                <Label htmlFor="inbox-assignment">Assigned staff</Label>
                <select
                  id="inbox-assignment"
                  className={selectClass}
                  value={filters.assignment ?? "all"}
                  onChange={(e) => set({ assignment: e.target.value })}
                >
                  <option value="all">Anyone</option>
                  <option value="unassigned">Unassigned</option>
                  {profiles.data?.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name}
                    </option>
                  ))}
                </select>
                {profiles.isError && (
                  <p className="text-xs text-destructive">Staff list unavailable</p>
                )}
              </div>
              <div>
                <Label htmlFor="inbox-priority">Priority</Label>
                <select
                  id="inbox-priority"
                  className={selectClass}
                  value={filters.priority ?? ""}
                  onChange={(e) =>
                    set({
                      priority:
                        (e.target.value as InboxFilters["priority"]) || null,
                    })
                  }
                >
                  <option value="">Any priority</option>
                  <option value="URGENT">Urgent</option>
                  <option value="NORMAL">Normal</option>
                  <option value="LOW">Low</option>
                </select>
              </div>
              <div>
                <Label htmlFor="inbox-channel">Channel</Label>
                <select
                  id="inbox-channel"
                  className={selectClass}
                  value={filters.channel ?? ""}
                  onChange={(e) =>
                    set({
                      channel: (e.target.value as InboxFilters["channel"]) || null,
                    })
                  }
                >
                  <option value="">Any channel</option>
                  <option value="EMAIL">Email</option>
                  <option value="SMS">SMS</option>
                  <option value="CALL_INBOUND">Incoming call</option>
                  <option value="CALL_OUTBOUND">Outgoing call</option>
                  <option value="VOICEMAIL">Voicemail</option>
                  <option value="NOTE">Note</option>
                </select>
              </div>
              <div>
                <Label htmlFor="inbox-tag">Tag</Label>
                <Input
                  id="inbox-tag"
                  className="h-9"
                  maxLength={40}
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  placeholder="Exact tag"
                />
              </div>
            </div>
            <Button
              variant="link"
              size="sm"
              className="px-0"
              onClick={() => {
                setFilters({ status: "ACTIVE" });
                setSearch("");
                setTag("");
              }}
            >
              Clear filters
            </Button>
          </div>
        )}
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {count.isError
            ? "Your unread count is unavailable"
            : count.isLoading
              ? "Loading your unread count…"
              : `${count.data ?? 0} active conversations unread for you`}
        </p>
      </div>
      <div className="flex-1 overflow-y-auto" aria-busy={list.isFetching}>
        {list.isError && (
          <div className="p-4 text-sm text-destructive" role="alert">
            Unable to refresh conversations. Displayed details may be stale.
            Refresh before editing.
          </div>
        )}
        {list.isLoading ? (
          <p className="p-6 text-muted-foreground">Loading conversations…</p>
        ) : list.data.length === 0 && !list.isError ? (
          <div className="space-y-2 p-8 text-center text-muted-foreground">
            {filters.status === "ARCHIVED" ? (
              <Archive className="mx-auto h-6 w-6" />
            ) : (
              <Inbox className="mx-auto h-6 w-6" />
            )}
            <p>No conversations match these filters.</p>
          </div>
        ) : (
          list.data.map((conversation) => (
            <ConversationListItem
              key={conversation.id}
              conversation={conversation}
              disabled={busy || list.isError}
              onSelect={(id) => navigate(`/hub/conversation/${id}`)}
              onLongPress={(selected) => {
                metadata.reset();
                toggle.reset();
                setActionConv(selected);
              }}
              onArchive={() => {
                void archive(conversation).catch(() => undefined);
              }}
              onToggleRead={() =>
                toggle.mutate({ conversation, isRead: !conversation.is_read })
              }
            />
          ))
        )}
        {list.hasNextPage && (
          <div className="p-4 text-center">
            <Button
              variant="outline"
              disabled={list.isFetching}
              onClick={() => void list.fetchNextPage()}
            >
              {list.isFetchingNextPage ? "Loading…" : "Load more conversations"}
            </Button>
          </div>
        )}
      </div>
      <AlertDialog open={confirmReadAll} onOpenChange={setConfirmReadAll}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Mark every conversation as read?</AlertDialogTitle>
            <AlertDialogDescription>
              This clears your unread mark on {count.data ?? 0} active conversations. It cannot be
              undone. Other staff keep their own marks.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => markAll.mutate()}>Mark all as read</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <NewMessageSheet open={newMsgOpen} onOpenChange={setNewMsgOpen} />
      <ConversationActionSheet
        key={actionConv?.id}
        conversation={actionConv}
        open={!!actionConv}
        onOpenChange={(open) => {
          if (!open) setActionConv(null);
        }}
        busy={busy}
        hasError={metadata.isError || toggle.isError}
        onReload={reloadSelected}
        onToggleRead={(c) =>
          toggle.mutateAsync({ conversation: c, isRead: !c.is_read })
        }
        onArchive={archive}
        onMetadata={(c, changes) =>
          metadata.mutateAsync({ conversation: c, ...changes })
        }
      />
    </div>
  );
}
