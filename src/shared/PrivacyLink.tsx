/** Opens a new tab, so a private page keeps its one-time access. */
export function PrivacyLink() {
  return (
    <a href="/privacy" target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline underline-offset-4">
      Privacy Policy
    </a>
  );
}
