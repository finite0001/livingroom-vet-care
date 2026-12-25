interface ReminderSource { value: string; label: string; mode?: string }

/** What a delivery policy sends reminders about. Visits also name the location the wording was checked for. */
export const reminderSources: ReminderSource[] = [
  { value: "appointment", label: "Clinic appointments", mode: "clinic visit" },
  { value: "housecall", label: "House calls", mode: "house call" },
  { value: "teleconsult", label: "Teleconsults", mode: "teleconsult" },
  { value: "vaccine", label: "Vaccines" },
  { value: "lab", label: "Lab work" },
];
