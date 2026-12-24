import { NavLink } from "react-router-dom";
import { cn } from "@/lib/utils";
import { myTimeName } from "./my-time";

const tabs = [
  { to: "/hub/time", label: "Clock" },
  { to: "/hub/timesheet", label: "Timesheet" },
];

/** Joins the clock and the timesheet into one page. Both addresses keep working. */
export function MyTimeTabs() {
  return (
    <nav aria-label={myTimeName} className="flex w-fit gap-1 rounded-xl bg-muted p-1">
      {tabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          className={({ isActive }) =>
            cn(
              "inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium",
              isActive ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )
          }
        >
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}
