/** Shared overview typography and actions; keep the existing theme and brand colors. */
export const dashboardOverviewStyles = {
  "between": "flex flex-wrap items-center justify-between gap-3",
  "heading": "text-base font-semibold text-slate-950 dark:text-slate-50",
  "action": "app-control-focus inline-flex min-h-9 items-center gap-1.5 px-2 text-[13px] font-semibold text-[var(--app-theme-accent)] hover:bg-[var(--app-theme-control-hover-background)]",
  "muted": "text-slate-600 dark:text-slate-300",
  "subtle": "text-slate-500 dark:text-slate-400",
  "primary": "text-slate-950 dark:text-slate-50",
  "rows": "divide-y divide-slate-200/80 dark:divide-slate-700/70",
  "card": "surface-card min-w-0"
} as const;
