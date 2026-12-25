import { Component, useState } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { AlertCircle } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { hasUnsentDrafts } from "@/hub/features/communications/message-drafts";
import { appWasUpdated } from "@/hub/lib/plain-error";

interface Props { children: ReactNode; }
interface State { hasError: boolean; error: Error | null; }

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary]", error, info.componentStack);
  }

  render() {
    if (this.state.hasError) return <Problem updated={appWasUpdated(this.state.error)} onRetry={() => this.setState({ hasError: false, error: null })} />;
    return this.props.children;
  }
}

interface ProblemProps {
  updated: boolean;
  onRetry: () => void;
}
function Problem({ updated, onRetry }: ProblemProps) {
  // Unsent messages live in this tab's memory only, so a reload loses them.
  const [unsent, setUnsent] = useState(false);
  // The same failure happens with no connection, when a reload would lose the page.
  const offline = updated && !navigator.onLine;
  const reload = () => {
    if (!unsent && hasUnsentDrafts()) setUnsent(true);
    else window.location.reload();
  };
  return (
    <div role="alert" className="flex min-h-[30vh] flex-col items-center justify-center gap-4 p-8 text-center">
      <AlertCircle className="h-10 w-10 text-destructive" aria-hidden="true" />
      <h2 className="text-base font-semibold">{offline ? "No connection" : updated ? "The app was updated. Reload." : "Something went wrong"}</h2>
      <p className="max-w-sm text-sm text-muted-foreground">
        {unsent
          ? "You have a message you haven't sent. Reloading loses it. Copy it from Messages first if you need it."
          : offline
            ? "This part could not load. Stay on this page until you are back online, then reload."
            : updated
            ? "This part needs the new version. Save anything open on this page first."
            : "This part of the page could not be shown. Try again. If it keeps happening, reload."}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        {!updated && <Button variant="outline" onClick={onRetry}>Try again</Button>}
        {unsent && <Button variant="outline" asChild><Link to="/hub/chats">Go to Messages</Link></Button>}
        <Button onClick={reload}>{unsent ? "Reload and lose it" : "Reload"}</Button>
      </div>
    </div>
  );
}
