import { CheckCircle2 } from "lucide-react";
import type { ProjectRepository } from "../lib/project_repository";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useI18n } from "../lib/i18n";

function subscribe(notify: () => void) {
  window.addEventListener("fm-project-storage", notify);
  return () => window.removeEventListener("fm-project-storage", notify);
}

export function ProjectSaveState({ db }: { db: ProjectRepository }) {
  const { t } = useI18n();
  const state = useSyncExternalStore(subscribe, () => db.saveState);
  if (state === "unconfirmed") return null;
  return <span role="status" className="inline-flex items-center gap-1.5 text-xs font-medium">
    {state === "saving" ? t("settings.librarySyncSaving", "Saving...") : <>
      <CheckCircle2 className="text-emerald-700 dark:text-emerald-300" size={15} aria-hidden="true" />
      {t("inventory.projectAutoSaved", "Saved automatically")}
    </>}
  </span>;
}

export function ProjectStorageNotice() {
  const { t } = useI18n();
  const [state, setState] = useState("");
  useEffect(() => {
    function changed(event: Event) {
      const next = (event as CustomEvent<{ state: string }>).detail.state;
      setState(old => old === "unconfirmed" ? old : next);
    }
    window.addEventListener("fm-project-storage", changed);
    return () => window.removeEventListener("fm-project-storage", changed);
  }, []);
  if (state === "saving") return <span className="sr-only" role="status">{t("settings.librarySyncSaving", "Saving...")}</span>;
  if (state !== "unconfirmed") return null;
  return <div role="alert" className="mx-4 my-2 flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/60 bg-amber-500/10 px-4 py-2 text-sm">
    <strong>{t("nav.projects", "Projects")}</strong>
    <span className="min-w-40 flex-1">{t("inventory.projectSyncUnconfirmed", "Project changes are unconfirmed. Refresh the library and check before editing again.")}</span>
    <button type="button" className="app-control-focus app-soft-control min-h-10 rounded-lg border px-3"
      onClick={() => window.location.reload()}>{t("common.refresh", "Refresh")}</button>
  </div>;
}
