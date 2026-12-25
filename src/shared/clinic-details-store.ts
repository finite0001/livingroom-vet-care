import { useSyncExternalStore } from "react";
import { builtInClinicDetails, publicClinicDetailsSchema, type ClinicDetails } from "./clinic-details";

export interface ClinicDetailsView {
  details: ClinicDetails;
  /** True until the saved details arrive, or while they cannot be read. */
  builtIn: boolean;
}

const builtInView: ClinicDetailsView = { details: builtInClinicDetails, builtIn: true };
const staleAfter = 5 * 60_000;
let view = builtInView;
let readAt = 0;
let latest = 0;
const listeners = new Set<() => void>();

/**
 * Read the saved details again. A failed read, or a database without Clinic
 * settings yet, leaves the page showing what it already had.
 * This stays free of the staff sign-in client, so private client links can use it.
 */
export async function reloadClinicDetails(): Promise<void> {
  const request = ++latest;
  readAt = Date.now();
  try {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/rest/v1/rpc/public_clinic_details`, {
      method: "POST",
      headers: { apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: "{}",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) return;
    const details = publicClinicDetailsSchema.parse(await response.json());
    // A slow earlier reply must not replace a newer one.
    if (request !== latest) return;
    view = { details, builtIn: false };
    listeners.forEach((listener) => listener());
  } catch {
    // The built-in or last saved details stay on screen.
  }
}

const reloadIfStale = () => { if (Date.now() - readAt > staleAfter) void reloadClinicDetails(); };

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener("focus", reloadIfStale);
  listeners.add(listener);
  reloadIfStale();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("focus", reloadIfStale);
  };
}

/** The clinic's current details for any page, signed in or not. A page always has something to show. */
export function useClinicDetails(): ClinicDetailsView {
  return useSyncExternalStore(subscribe, () => view, () => builtInView);
}

/** The details at this moment, for wording a person then edits, such as a draft email. */
export const currentClinicDetails = (): ClinicDetails => view.details;

/** Keeps the details loaded and fresh for every page inside the app. */
export function ClinicDetailsLoader() {
  useClinicDetails();
  return null;
}
