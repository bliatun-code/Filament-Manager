import { Pencil } from "lucide-react";
import { useRef, useState } from "react";
import { useI18n } from "../lib/i18n";
import { PROJECT_NAME_LIMIT, projectTitle, saveProjectName } from "../lib/project_name";

const button = "app-control-focus app-soft-control min-h-10 rounded-xl border px-3 text-sm font-semibold";

export function ProjectName({ planId, filename, displayName, onSaved }: {
  planId: string; filename: string; displayName: string; onSaved: () => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<string>();
  const [failed, setFailed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const rename = t("common.rename", "Rename");
  const label = t("inventory.projectName", "Project name");
  function close() {
    setDraft(undefined);
    setFailed(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  function save(name: string) {
    if (!saveProjectName(planId, name)) return setFailed(true);
    onSaved();
    close();
  }
  if (draft === undefined) return <>
    <div className="flex items-center gap-2">
      <h2 className="min-w-0 text-lg font-semibold" title={filename}>{projectTitle(filename, displayName)}</h2>
      <button type="button" className={button + " shrink-0"} aria-label={rename} title={rename} ref={trigger}
        onClick={() => setDraft(projectTitle(filename, displayName).slice(0, PROJECT_NAME_LIMIT))}>
        <Pencil size={16} aria-hidden="true" />
      </button>
    </div>
    {displayName && <p className="text-xs">{filename}</p>}
  </>;
  return <form className="space-y-2" onSubmit={event => {
    event.preventDefault();
    if (draft.trim()) save(draft.trim());
  }} onKeyDown={event => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      close();
    }
  }}>
    <label className="grid gap-1 font-semibold">{label}
      <input className={button + " min-w-0 w-full"} value={draft} maxLength={PROJECT_NAME_LIMIT}
        ref={focusName} onChange={e => setDraft(e.target.value)} />
    </label>
    <p className="text-xs">{filename}</p>
    <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={!draft.trim()} className="app-control-focus app-primary-action min-h-10 rounded-xl px-4 text-sm font-semibold disabled:opacity-50">
        {t("common.save", "Save")}
      </button>
      <button type="button" className={button} onClick={close}>{t("common.cancel", "Cancel")}</button>
      {displayName && <button type="button" className={button} onClick={() => save("")}>{t("common.restore", "Restore") + " · 3MF"}</button>}
    </div>
    {failed && <p role="alert">{t("inventory.paletteSaveError", "Could not save changes.")}</p>}
  </form>;
}

function focusName(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}
