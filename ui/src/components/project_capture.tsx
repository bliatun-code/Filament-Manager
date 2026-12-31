import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import { captureEnabled, captureHistory, readCapture, enableCapture } from "../lib/project_capture";

export default function ProjectCapture({ scope }: { scope: string }) {
  const [enabled, setEnabled] = useState(() => captureEnabled(scope));
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    readCapture(scope).then(value => { if (active) setEnabled(value); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [scope]);
  const { t } = useI18n();
  return <div className="text-sm">
    <label className="flex min-h-10 cursor-pointer items-center gap-3">
      <input type="checkbox" className="size-4 shrink-0" checked={enabled} disabled={saving} onChange={async e => {
        const next = e.target.checked;
        setSaving(true);
        const saved = await enableCapture(scope, next).catch(() => false);
        setSaving(false);
        if (!saved) return setFailed(true);
        setEnabled(next);
        setFailed(false);
        window.dispatchEvent(new Event("fm-capture-changed"));
        if (next) await captureHistory().catch(() => setFailed(true));
      }} />
      {t("inventory.autoHistory", "Create projects automatically when unplanned prints start")}
    </label>
    {failed && <p role="alert">{t("errors.requestFailed", "The request could not be completed.")}</p>}
  </div>;
}
