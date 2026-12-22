import { AlertTriangle, ArrowRight, CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { backupProblem, rememberBackup, type BackupSummary } from "../lib/automatic_backup_health";
import { useI18n } from "../lib/i18n";
import { getLibraryOverview } from "../lib/tauri_library_sync_client";
import type { WishlistPurchaseTarget } from "../lib/tauri_wishlist_client";

export default function DashboardBackupNotice({ target, open }: {
  target: WishlistPurchaseTarget;
  open?: () => void;
}) {
  const { t } = useI18n();
  const [summary, setSummary] = useState<BackupSummary | null>(null);
  const { mode, library_id, host_base_url, target_generation } = target;
  useEffect(() => {
    const client = mode === "CLIENT";
    if (client && !host_base_url) return;
    const read = { base_url: client ? host_base_url : null, expected_library_id: library_id, target_generation };
    let active = true;
    let loading = false;
    async function refresh() {
      if (document.hidden || loading) return;
      loading = true;
      try {
        const result = await getLibraryOverview(read);
        if (!active) return;
        if (result?.library_id === library_id && result.mode === (client ? "HOST" : mode)) {
          rememberBackup(read, result.backup);
          setSummary(result.backup);
        } else setSummary(null);
      } catch {
        // An unavailable Host is handled separately by the connection banner.
        if (active) setSummary(null);
      } finally {
        loading = false;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 5 * 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [mode, library_id, host_base_url, target_generation]);

  const problem = backupProblem(summary, Date.now());
  if (!problem) return null;
  const failed = problem === "failed";
  const Icon = failed ? CircleAlert : AlertTriangle;
  return <div role={failed ? "alert" : "status"} className={`mt-3 flex min-w-0 flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm ${failed
    ? "border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-400/50 dark:bg-rose-500/10 dark:text-rose-200"
    : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-400/50 dark:bg-amber-500/10 dark:text-amber-200"}`}>
    <Icon size={17} className="shrink-0" aria-hidden="true" />
    <span className="min-w-0 flex-1 basis-52 font-medium">{failed
      ? t("settings.backupFailed", "Automatic backup failed. Check the destination and free space.")
      : t("settings.backupOverdue", "No automatic backup in the last 48 hours.")}</span>
    {open && <button type="button" className="app-control-focus inline-flex items-center gap-1 rounded font-semibold underline" onClick={open}>
      {t("settings.libraryStatus", "Library status")} <ArrowRight size={15} aria-hidden="true" />
    </button>}
  </div>;
}
