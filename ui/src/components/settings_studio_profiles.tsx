import { CircleCheck, RefreshCw, Share2 } from "lucide-react";
import { useState } from "react";
import type { Locale } from "../lib/i18n";
import { formatDisplayInteger } from "../lib/number_display";
import { settingsActionButtonClass } from "../lib/settings_ui_classes";
import {
  studioProfileSharing,
  type LibraryReadTarget,
  type LibrarySyncSettings,
  type StudioProfileRequest,
  type StudioProfileSharing,
} from "../lib/tauri_library_sync_client";
import { useSettingsMutationScope } from "../lib/use_settings_mutation_scope";

type Props = {
  settings: LibrarySyncSettings;
  busy: boolean;
  locale: Locale;
  t: (key: string, fallback: string) => string;
};

export function SettingsStudioProfiles(props: Props) {
  const { mode, host_base_url, library_id, target_generation, client_auth_paired } = props.settings;
  const client = mode === "CLIENT" && client_auth_paired && host_base_url;
  if ((!client && mode !== "HOST") || !library_id || target_generation == null || !Number.isSafeInteger(target_generation)) return null;
  const target = { base_url: client || null, expected_library_id: library_id, target_generation };
  return <StudioProfilePanel key={JSON.stringify(target)} target={target} {...props} />;
}

function StudioProfilePanel({ target, busy, locale, t, settings }: Props & { target: LibraryReadTarget }) {
  const scope = useSettingsMutationScope(JSON.stringify(target));
  const [view, setView] = useState<StudioProfileSharing | null>(null);
  const [error, setError] = useState("");
  const client = !!target.base_url;
  const disabled = scope.busy || busy;
  const receipt = view?.receipt;
  const count = receipt?.count ?? 0;
  const profiles = view?.profiles;
  const current = count > 0 && view?.digest === receipt?.digest;
  const conflicts = new Set(receipt?.conflicts);
  for (const entry of profiles ?? []) if (!entry.profile) conflicts.add(entry.id);

  async function exchange(request: StudioProfileRequest) {
    const operation = scope.begin();
    if (!operation) return;
    setError("");
    try {
      const result = await studioProfileSharing(target, request);
      if (!operation.isCurrent()) return;
      if (result.receipt.library !== target.expected_library_id) throw new Error("Unexpected library");
      setView(result);
    } catch (reason) {
      if (!operation.isCurrent()) return;
      // A lost receipt may mean the Host already applied this change. Read before another write.
      setView(null);
      const message = String(reason);
      if (message.includes("STUDIO_SHARE_UPGRADE")) setError(t("settings.studioUpgrade", "Update the host to share profiles."));
      else if (message.includes("STUDIO_SHARE_CHANGED")) setError(t("settings.studioChanged", "Profiles changed. Refresh to review them again."));
      else if (request.action !== "status") setError(t("settings.studioUnconfirmed", "Sharing could not be confirmed. Refresh to check the host."));
      else setError(t("errors.requestFailed", "The request could not be completed."));
    } finally {
      operation.finish();
    }
  }

  const refresh = () => void exchange({ action: "status" });
  const title = t("settings.studioProfiles", "Bambu Studio filament profiles");
  return <details className="settings-library-section settings-studio-profiles"
    onToggle={event => { if (event.currentTarget.open) refresh(); }}>
    <summary className="app-control-focus cursor-pointer rounded-lg py-1 font-semibold">
      {title}
    </summary>
    <div className="mt-3 space-y-3 text-sm [overflow-wrap:anywhere]" aria-busy={scope.busy}>
      {client && <p className="max-w-prose">
        {t("settings.studioShareHelp", "The host uses these profiles to identify rolls in the AMS. Only the ID, name, vendor and material are shared. Update the copy after changes in Bambu Studio.")}
      </p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="status" className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
          {client && profiles && <span>{t("settings.studioLocal", "On this device")} · <strong>{formatDisplayInteger(profiles.length, locale)}</strong></span>}
          {view && <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
            {current && <CircleCheck size={16} className="text-emerald-600 dark:text-emerald-400" aria-hidden="true" />}
            {client ? t("settings.studioShared", "Shared with host") : t("settings.studioClients", "Shared by clients")}
            {client && settings.host_device_name && <bdi>{settings.host_device_name}</bdi>}
            <strong>· {formatDisplayInteger(count, locale)}</strong>
          </span>}
          {scope.busy && t("common.loading", "Loading...")}
        </div>
        <button type="button" className={settingsActionButtonClass("neutral", "compact") + " gap-1.5"} onClick={refresh} disabled={disabled}>
          <RefreshCw size={15} aria-hidden="true" />{t("common.refresh", "Refresh")}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {client && view && !profiles && <p role="alert">{t("settings.studioScanFailed", "Could not read the local profiles.")}</p>}
      {conflicts.size > 0 && <p className="text-amber-800 dark:text-amber-300">
        {t("settings.studioDisputes", "These IDs are excluded from automatic selection")} · <bdi>{Array.from(conflicts).join(", ")}</bdi>
      </p>}
      {profiles && profiles.length > 0 && <ul tabIndex={0} aria-label={title}
        className="app-control-focus max-h-48 overflow-auto rounded-xl border border-slate-400/40 px-3">
        {profiles.map(({ id, profile }) => <li key={id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-slate-400/30 py-2 last:border-0">
          <div className="min-w-0">
            <strong><bdi>{profile?.name ?? t("common.unknown", "Unknown")}</bdi></strong>
            {profile && <div className="text-xs"><bdi>{profile.vendor}</bdi> · <bdi>{profile.material}</bdi></div>}
          </div>
          <code className="text-xs">{id}</code>
        </li>)}
      </ul>}
      {client && receipt && <div className="flex flex-wrap items-center gap-2">
        {profiles && profiles.length > 0 && view?.digest && <button type="button"
          className={settingsActionButtonClass(current ? "neutral" : "primary", "compact") + " gap-1.5"}
          disabled={disabled || current}
          onClick={() => view.digest && void exchange({ action: "publish", revision: receipt.revision, digest: view.digest })}>
          <Share2 size={15} aria-hidden="true" />
          {count ? t("settings.studioUpdate", "Update profiles") : t("settings.studioPublish", "Share profiles")}
        </button>}
        {count > 0 && receipt.revision && <button type="button" className={settingsActionButtonClass("warningQuiet", "compact")}
          disabled={disabled}
          onClick={() => receipt.revision && void exchange({ action: "withdraw", revision: receipt.revision })}>
          {t("settings.studioWithdraw", "Stop sharing")}
        </button>}
      </div>}
    </div>
  </details>;
}
