/**
 * Status a scheduled worker answers with when its own switch is off.
 * The scheduler stores only the status, so a plain 200 would be recorded as work
 * that ran. 203 is still a success to the scheduler and is used for nothing else.
 */
export const SWITCHED_OFF_STATUS = 203;
