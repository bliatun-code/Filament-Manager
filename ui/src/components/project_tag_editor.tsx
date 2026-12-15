import { Check, Plus } from "lucide-react";
import { useRef, useContext, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../lib/i18n";
import { TAG_LENGTH, TAG_LIMIT, tagKey, uniqueTags } from "../lib/project_tags";
import { AppModal } from "./app_modal";
import { ModalHeader } from "./modal_chrome";
import { TagPalette, tagClass, tagStyle } from "./project_tag_style";

const control = "app-control-focus app-soft-control inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-3 text-sm font-semibold disabled:opacity-50";

export default function ProjectTagEditor({ name, tags, options, save, close }: {
  name: string; tags: string[]; options: string[]; save: (tags: string[]) => boolean; close: () => void;
}) {
  const { t } = useI18n();
  const palette = useContext(TagPalette);
  const [selected, setSelected] = useState(tags);
  const [available, setAvailable] = useState(options);
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const has = (label: string) => selected.some(item => tagKey(item) === tagKey(label));
  const label = available.find(tag => tagKey(tag) === tagKey(draft)) ?? draft.trim();
  const full = selected.length >= TAG_LIMIT;
  const blocked = full && !!label && !has(label);
  const next = label ? uniqueTags([...selected, label]) : selected;
  return createPortal(<AppModal closeOnBackdrop onBackdropClose={close}
    panelClassName="app-modal-panel max-h-[calc(100dvh-3rem)] w-full max-w-lg overflow-y-auto overscroll-contain rounded-2xl border [overflow-wrap:anywhere]">
    <ModalHeader title={t("inventory.projectTags", "Project tags")} subtitle={name} closeLabel={t("common.close", "Close")} onClose={close} />
    <div className="space-y-4 p-4">
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        if (!label || blocked) return;
        setAvailable(uniqueTags([label, ...available]));
        setSelected(next);
        setDraft("");
        input.current?.focus();
      }}>
        <label className="grid min-w-0 flex-1 basis-40 gap-1 text-xs font-semibold">
          {t("inventory.newProjectTag", "New tag")}
          <input ref={input} className={control + " min-w-0 w-full"} value={draft} maxLength={TAG_LENGTH} onChange={e => setDraft(e.target.value)} />
        </label>
        <button type="submit" disabled={!label || blocked} className={control}><Plus size={15} />{t("common.add", "Add")}</button>
      </form>
      <div className="flex flex-wrap gap-2">
        {available.map(tag => <button key={tag} style={tagStyle(palette.get(tagKey(tag)))} type="button" aria-pressed={has(tag)} disabled={full && !has(tag)}
          className={tagClass(tag) + " app-control-focus min-h-9 disabled:opacity-50 aria-pressed:ring-2 aria-pressed:ring-current"}
          onClick={() => setSelected(has(tag) ? selected.filter(s => tagKey(s) !== tagKey(tag)) : [...selected, tag])}>
          {has(tag) && <Check size={14} className="shrink-0" aria-hidden="true" />}<span>{tag}</span>
        </button>)}
      </div>
      {failed && <p role="alert">{t("inventory.paletteSaveError", "Could not save changes.")}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-xs tabular-nums">{selected.length} / {TAG_LIMIT} · {t("inventory.perProject", "Per project")}</span>
        <button type="button" className={control} onClick={close}>{t("common.cancel", "Cancel")}</button>
        <button type="button" disabled={blocked} className="app-control-focus app-primary-action min-h-10 rounded-xl px-4 text-sm font-semibold disabled:opacity-50"
          onClick={() => { if (save(next)) close(); else setFailed(true); }}>{t("common.save", "Save")}</button>
      </div>
    </div>
  </AppModal>, document.body);
}
