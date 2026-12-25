/**
 * Status a scheduled worker answers with when its own switch is off.
 * The scheduler sees only the status, so a plain 200 would be recorded as work that
 * ran. scheduler_reconcile() stores 203 as "disabled". It is used for nothing else.
 */
export const SWITCHED_OFF_STATUS = 203;
