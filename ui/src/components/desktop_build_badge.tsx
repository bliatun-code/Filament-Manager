import type { BuildKind } from "../lib/desktop_build";

type Props = {
  kind: BuildKind;
  t: (key: string, fallback: string) => string;
};

export function DesktopBuildBadge({ kind, t }: Props) {
  const tone = kind === "test"
    ? "bg-amber-100 text-amber-900 dark:bg-amber-400/10 dark:text-amber-200"
    : kind === "release"
    ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-400/10 dark:text-emerald-200"
    : "bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200";
  const label = kind === "test" ? t("settings.buildTest", "Test build")
    : kind === "release" ? t("settings.buildRelease", "Official build")
    : kind === "local" ? t("settings.buildLocal", "Local build")
    : t("settings.buildUnknown", "Build type unknown");
  return <span data-build-kind={kind} className={`inline-block max-w-full rounded-md px-2 py-0.5 text-xs font-semibold [overflow-wrap:anywhere] ${tone}`}>{label}</span>;
}
