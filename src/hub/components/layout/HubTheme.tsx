import { useLayoutEffect } from "react";
import { useLocation } from "react-router-dom";

/**
 * Puts the staff hub theme on <html> for /hub routes and removes it everywhere
 * else. It lives on the root element because dialogs, menus and toasts render
 * outside the hub's own page tree.
 */
export function HubTheme() {
  const { pathname } = useLocation();
  const inHub = pathname === "/hub" || pathname.startsWith("/hub/");

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("hub-theme", inHub);
    return () => document.documentElement.classList.remove("hub-theme");
  }, [inHub]);

  return null;
}
