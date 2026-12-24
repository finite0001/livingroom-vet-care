import { useSyncExternalStore } from "react";

export const phoneUrl = "https://phone.cloudtalk.io?partner=livingroom-vet-care";

/** What the embedded phone is doing, shared with the page around it. */
export interface PhoneStatus {
  /** Staff can open the phone from this page. */
  available: boolean;
  /** The floating phone button is on screen, so the page needs room below it. */
  floating: boolean;
  ringing: boolean;
  onCall: boolean;
}

const off: PhoneStatus = { available: false, floating: false, ringing: false, onCall: false };
let status = off;
const listeners = new Set<() => void>();
let open: (() => void) | null = null;

export function publishPhone(next: PhoneStatus, openPhone: () => void) {
  status = next;
  open = openPhone;
  listeners.forEach((listener) => listener());
}

export function withdrawPhone() {
  status = off;
  open = null;
  listeners.forEach((listener) => listener());
}

export const openPhone = () => open?.();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const usePhoneStatus = () => useSyncExternalStore(subscribe, () => status);

export const phoneLabel = ({ ringing, onCall }: Pick<PhoneStatus, "ringing" | "onCall">) =>
  ringing ? "Incoming call" : onCall ? "On call" : "Open phone";

/** Conversation pages keep the phone in their header, clear of the Send button. */
export const isConversationPath = (pathname: string) => /^\/hub\/conversation\/[^/]+\/?$/.test(pathname);
