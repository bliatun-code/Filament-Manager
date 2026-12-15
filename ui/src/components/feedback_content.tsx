import { CircleAlert, CircleCheck, Inbox, Info, LoaderCircle, SearchX, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

const icons = {
  danger: CircleAlert,
  success: CircleCheck,
  warning: TriangleAlert,
  info: Info,
  neutral: Info,
  empty: Inbox,
  filtered: SearchX,
  loading: LoaderCircle,
};

type State = "empty" | "filtered" | "loading";

export function FeedbackIcon({ kind, compact }: { kind: keyof typeof icons; compact?: boolean }) {
  const Icon = icons[kind];
  return (
    <Icon
      aria-hidden="true"
      size={compact ? 16 : 19}
      className={`shrink-0 ${kind === "loading" ? "motion-safe:animate-spin" : ""}`}
    />
  );
}

export function FeedbackContent({ children, tone, compact }: {
  children: ReactNode;
  tone: Exclude<keyof typeof icons, State>;
  compact?: boolean;
}) {
  return (
    <div className="app-feedback-content flex items-center gap-2.5 [overflow-wrap:anywhere]" data-tone={tone} data-compact={compact}>
      <FeedbackIcon kind={tone} compact={compact} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function ContentState({ children, kind, action, className = "" }: {
  children: ReactNode;
  kind: State;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div data-state={kind} className={`app-content-state surface-subtle flex flex-wrap items-center gap-3 px-4 py-4 text-sm leading-5 text-slate-600 dark:text-slate-300 ${kind === "loading" ? "" : "border-dashed"} ${className}`}>
      <div className="flex min-w-0 flex-[1_1_14rem] items-center gap-3">
        <FeedbackIcon kind={kind} />
        <div className="min-w-0 [overflow-wrap:anywhere]" role="status">{children}</div>
      </div>
      {action}
    </div>
  );
}
