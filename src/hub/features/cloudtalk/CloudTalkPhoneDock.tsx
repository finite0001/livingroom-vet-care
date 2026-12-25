import { hubDeviceStorage } from "../../lib/hub-storage.ts";
import { useCallback, useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { ExternalLink, Minus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { PhoneButton } from "./PhoneButton";
import { isConversationPath, phoneUrl, publishPhone, withdrawPhone } from "./phone-status";

// Remembers that this browser uses the embedded phone, so it reloads after a
// page refresh and incoming calls keep ringing. Never stores call data.
const activeKey = "cloudtalk-phone-active";

function readActive(): boolean {
  try { return hubDeviceStorage.getItem(activeKey) === "1"; } catch { return false; }
}

function writeActive(active: boolean) {
  try {
    if (active) hubDeviceStorage.setItem(activeKey, "1");
    else hubDeviceStorage.removeItem(activeKey);
  } catch { /* Storage can be blocked; the phone still works for this page load. */ }
}

export function CloudTalkPhoneDock() {
  const { pathname } = useLocation();
  const { user, profile, roles } = useAuth();
  const inHub = pathname.startsWith("/hub/") || pathname === "/hub";
  const allowed = inHub && !!user && !!profile?.is_active && roles.length > 0;
  const [mounted, setMounted] = useState(() => pathname === "/hub/call" || readActive());
  const [open, setOpen] = useState(pathname === "/hub/call");
  const [ringing, setRinging] = useState(false);
  const [onCall, setOnCall] = useState(false);

  // The Phone page always opens the panel; other pages leave it as the agent set it.
  useEffect(() => {
    if (pathname === "/hub/call") {
      setMounted(true);
      setOpen(true);
    }
  }, [pathname]);
  useEffect(() => {
    if (!allowed) {
      setOpen(false);
      setRinging(false);
      setOnCall(false);
    }
  }, [allowed]);
  useEffect(() => { if (mounted) writeActive(true); }, [mounted]);
  useEffect(() => {
    if (!mounted) return;
    const onMessage = (message: MessageEvent) => {
      if (message.origin !== "https://phone.cloudtalk.io") return;
      try {
        const payload = typeof message.data === "string" ? JSON.parse(message.data) : message.data;
        if (payload?.event === "ringing") { setRinging(true); setOnCall(true); }
        if (payload?.event === "calling" || payload?.event === "dialing") setOnCall(true);
        if (payload?.event === "ended") { setRinging(false); setOnCall(false); }
      } catch { /* Ignore unrelated cross-window messages. */ }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [mounted]);

  const openPhone = useCallback(() => { setMounted(true); setOpen(true); setRinging(false); }, []);
  const floating = allowed && !open && !isConversationPath(pathname);
  useEffect(() => {
    publishPhone({ available: allowed, floating, ringing, onCall }, openPhone);
    return withdrawPhone;
  }, [allowed, floating, ringing, onCall, openPhone]);

  if (!allowed) return null;

  const popOut = () => {
    const popup = window.open(phoneUrl, "cloudtalk-phone", "popup,width=400,height=720");
    if (!popup) return;
    // One phone per browser: the pop-out window takes over from the embedded one.
    writeActive(false);
    setOpen(false);
    setMounted(false);
  };

  return (
    <>
      {floating && (
        <PhoneButton
          ringing={ringing}
          onCall={onCall}
          onOpen={openPhone}
          className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-40 shadow-lg md:bottom-4"
        />
      )}
      {mounted && (
        <aside
          aria-label="CloudTalk phone"
          aria-hidden={!open}
          style={open ? undefined : { visibility: "hidden" }}
          className={open
            ? "fixed bottom-20 right-4 z-50 hidden h-[min(720px,calc(100vh-6rem))] w-[400px] flex-col overflow-hidden rounded-lg border border-border bg-background shadow-xl min-[440px]:flex md:bottom-4 md:h-[min(720px,calc(100vh-2rem))]"
            : "fixed -left-[10000px] top-0 flex h-[700px] w-[400px] flex-col overflow-hidden"}
        >
          <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-3">
            <span className="text-sm font-semibold">{onCall ? "CloudTalk phone · on call" : "CloudTalk phone"}</span>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                onClick={popOut}
                disabled={onCall}
                aria-label={onCall ? "Pop out is unavailable during a call" : "Pop out phone into its own window"}
                title={onCall ? "Finish the call before popping out" : "Pop out into its own window (ends any call in this panel)"}
              >
                <ExternalLink className="h-4 w-4" />
              </Button>
              <Button type="button" size="icon" variant="ghost" onClick={() => setOpen(false)} aria-label="Minimize phone" title="Minimize (calls keep going)">
                <Minus className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <iframe title="CloudTalk phone" src={phoneUrl} allow="microphone *" className="min-h-0 w-full flex-1 border-0" />
        </aside>
      )}
    </>
  );
}
