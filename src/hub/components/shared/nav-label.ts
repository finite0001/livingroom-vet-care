import { navItems } from "@/hub/components/layout/nav-items";

/** A page's name, read from the menu so titles and links cannot drift from it. */
export function navLabel(path: string): string {
  const item = navItems.find((entry) => entry.path === path);
  if (!item) throw new Error(`No menu item for ${path}`);
  return item.label;
}
