import { Bookmark, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useI18n } from "../lib/i18n";
import { applyTemplate, posterTemplate, readTemplates, writeTemplates, type PosterTemplate } from "../lib/poster_templates";
import type { PosterData, PosterOptions } from "../lib/year_poster";

export function PosterTemplates({ data, options, apply }: {
  data: PosterData; options: PosterOptions; apply: (value: PosterOptions) => void;
}) {
  const { t } = useI18n();
  const field = useRef<HTMLInputElement>(null);
  const [templates, setTemplates] = useState(() => readTemplates(data.scope));
  const [name, setName] = useState("");
  const [confirm, setConfirm] = useState<{ name: string; remove: boolean }>();
  const [error, setError] = useState(false);
  const label = t("inventory.posterTemplateName", "Template name");
  const save = t("common.save", "Save");
  const remove = t("common.remove", "Remove");
  const control = "app-control-focus app-soft-control min-h-9 rounded-lg border px-2 font-semibold";
  function persist(rows: PosterTemplate[]) {
    const ok = writeTemplates(data.scope, rows);
    setError(!ok);
    if (ok) {
      setTemplates(rows);
      setConfirm(undefined);
      setName("");
      requestAnimationFrame(() => field.current?.focus());
    }
  }
  function store() {
    const next = posterTemplate(name, options);
    const existing = templates.find(row => row.name === next.name);
    if (existing && !confirm) return setConfirm({ name: next.name, remove: false });
    persist([next, ...templates.filter(row => row !== existing)]);
  }
  return <details data-testid="poster-templates" className="rounded-xl border border-[var(--app-theme-subtle-border)] px-3 text-xs">
    <summary className="cursor-pointer py-3 text-sm font-semibold">
      {t("inventory.posterTemplates", "Poster templates")} · {templates.length}
    </summary>
    <div className="space-y-2 pb-3">
      {confirm ? <div className="flex flex-wrap items-center gap-2">
        <b>{confirm.name}</b>
        <button type="button" className={control} onClick={() => confirm.remove ?
          persist(templates.filter(row => row.name !== confirm.name)) : store()}>{confirm.remove ? remove : save}?</button>
        <button type="button" className={control} onClick={() => setConfirm(undefined)}>{t("common.cancel", "Cancel")}</button>
      </div> : <>
        <div className="flex flex-wrap gap-2">
          <input ref={field} className={control + " min-w-0 flex-1"} type="text" value={name} maxLength={48} aria-label={label}
            placeholder={label} onChange={e => setName(e.target.value)} />
          <button type="button" className={control} disabled={!name.trim() || (options.subset && !options.selected.length)}
            onClick={store}>{save}</button>
        </div>
        <ul className="max-h-40 overflow-y-auto">
          {templates.map(row => {
            const resolved = applyTemplate(row, data.tiles);
            return <li key={row.name} className="flex items-center gap-1">
              <button type="button" className="app-control-focus flex min-h-10 min-w-0 grow items-center gap-2 rounded-lg px-1 text-left hover:bg-teal-500/10"
                onClick={() => { apply(resolved); setName(row.name); setError(false); }}>
                <Bookmark size={15} aria-hidden="true" className="shrink-0" />
                <span className="grow">{row.name}</span>
                <span>{resolved.selected.length}/{row.digests.length}</span>
              </button>
              <button type="button" className="app-control-focus grid size-10 shrink-0 place-items-center rounded-lg hover:bg-red-500/10"
                aria-label={remove + " · " + row.name} onClick={() => setConfirm({ name: row.name, remove: true })}>
                <Trash2 size={16} aria-hidden="true" />
              </button>
            </li>;
          })}
        </ul>
      </>}
      {error && <p role="alert">{t("inventory.paletteSaveError", "Could not save changes.")}</p>}
    </div>
  </details>;
}
