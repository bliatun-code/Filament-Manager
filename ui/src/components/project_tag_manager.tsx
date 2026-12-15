import { useContext, useState } from "react";
import { createPortal } from "react-dom";
import { Merge, Pencil, Trash2 } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { repository } from "../lib/project_repository";
import { manageTag } from "../lib/project_tag_management";
import { TAG_LENGTH, tagKey } from "../lib/project_tags";
import { AppModal } from "./app_modal";
import { ModalHeader } from "./modal_chrome";
import { TagPalette, tagClass, tagStyle } from "./project_tag_style";

const control = "app-control-focus app-soft-control inline-flex min-h-10 min-w-0 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold disabled:opacity-50";
type Props = { scope: string; labels: string[]; counts: Map<string, number>; active: string;
  close: () => void; saved: (before: string, after: string) => void };

export default function ProjectTagManager({ scope, labels, counts, active, close, saved }: Props) {
  const { t } = useI18n();
  const palette = useContext(TagPalette);
  const [from, setFrom] = useState(labels.find(label => tagKey(label) === active) ?? labels[0]);
  const [name, setName] = useState(from);
  const [color, setColor] = useState(palette.get(tagKey(from)));
  const [mode, setMode] = useState<"edit" | "merge" | "delete">("edit");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const others = labels.filter(label => label !== from);
  const duplicate = others.find(label => tagKey(label) === tagKey(name));
  const to = mode === "delete" ? "" : name.trim();
  const merge = mode === "merge";
  const valid = mode === "delete" || (merge ? !!duplicate : to && !duplicate && (from !== to || color !== palette.get(tagKey(from))));
  const remove = t("inventory.deleteTag", "Delete tag");
  const combine = t("inventory.mergeTags", "Merge tags");
  const rename = t("common.rename", "Rename");
  function reset(label: string, action: typeof mode) {
    setFrom(label);
    setName(action === "merge" ? others[0] : label);
    setColor(palette.get(tagKey(label)));
    setMode(action);
  }
  async function apply() {
    if (!valid || busy || failed) return;
    setBusy(true);
    try {
      const db = await repository(scope);
      await db.refresh();
      await manageTag(db, scope, { from, to, color, merge }, counts.get(tagKey(from)));
      saved(tagKey(from), tagKey(to));
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return createPortal(<AppModal closeOnBackdrop={!busy} onBackdropClose={() => { if (!busy) close(); }}
    panelClassName="app-modal-panel max-h-[calc(100dvh-3rem)] w-full max-w-lg overflow-y-auto overscroll-contain rounded-2xl border [overflow-wrap:anywhere]">
    <ModalHeader title={t("inventory.manageTags", "Manage tags")} closeLabel={t("common.close", "Close")} onClose={() => { if (!busy) close(); }} />
    <div className="space-y-4 p-4">
      <fieldset disabled={busy || failed} className="min-w-0 space-y-4">
        <label className="grid gap-1 text-xs font-semibold">{t("inventory.projectTags", "Project tags")}
          <select className={control} value={from} onChange={e => reset(e.target.value, "edit")}>
            {labels.map(label => <option key={label} value={label}>{label} · {counts.get(tagKey(label))}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <span className={tagClass(from) + " py-2"} style={tagStyle(palette.get(tagKey(from)))}>{from}</span>
          <span className="text-xs">{t("nav.projects", "Projects")} · {counts.get(tagKey(from))}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {([["edit", rename, Pencil], ["merge", combine, Merge], ["delete", remove, Trash2]] as const).map(([action, title, Icon]) =>
            <button key={action} type="button" className={control + " aria-pressed:ring-2 aria-pressed:ring-sky-500"}
              disabled={action === "merge" && !others.length} aria-pressed={action === mode} onClick={() => { if (action !== mode) reset(from, action); }}>
              <Icon size={15} aria-hidden="true" />{title}</button>)}
        </div>
        {mode === "edit" && <>
          <label className="grid gap-1 text-xs font-semibold">{t("inventory.newProjectTag", "New tag")}
            <input className={control} maxLength={TAG_LENGTH} value={name} onChange={e => setName(e.target.value)} />
          </label>
          {duplicate && <button type="button" className={control} onClick={() => { setMode("merge"); setName(duplicate); }}>{combine} → {duplicate}</button>}
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs font-semibold">{t("inventory.tagColor", "Tag color")}
              <input type="color" className="app-control-focus size-10 cursor-pointer rounded-lg" value={color ?? "#0284c7"} onChange={e => setColor(e.target.value)} />
            </label>
            {color && <button className={control} type="button" onClick={() => setColor(undefined)}>{t("common.restore", "Restore")}</button>}
            {to && <span className={tagClass(to) + " py-2"} style={tagStyle(color)}>{to}</span>}
          </div>
        </>}
        {merge && <label className="grid gap-1 text-xs font-semibold">{combine}
          <select className={control} value={name} onChange={e => setName(e.target.value)}>
            {others.map(label => <option key={label}>{label}</option>)}
          </select>
        </label>}
        {mode !== "edit" && <p className="rounded-xl bg-amber-500/10 p-3 text-sm" role="status">
          {merge ? <strong>{from} → {to}</strong> : t("inventory.removeTagHint", "Remove this tag from all projects? The projects will be kept.")}
        </p>}
      </fieldset>
      {failed && <p role="alert">{t("inventory.paletteSaveError", "Could not save changes.")}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={control} disabled={busy} onClick={close}>{t("common.cancel", "Cancel")}</button>
        <button type="button" className={control + (to ? " app-primary-action" : " !bg-rose-700 !text-white")}
          disabled={!valid || busy || failed} onClick={apply}>
          {busy ? t("common.loading", "Loading...") : mode === "delete" ? t("common.remove", "Remove") : merge ? combine : t("common.save", "Save")}
        </button>
      </div>
    </div>
  </AppModal>, document.body);
}
