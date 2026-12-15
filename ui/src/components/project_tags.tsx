import { lazy, Suspense, useContext, useState } from "react";
import { Check, Tags, X } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { tagKey } from "../lib/project_tags";
import { TagPalette, tagClass, tagStyle } from "./project_tag_style";

export function ProjectTags({ tags }: { tags?: string[] }) {
  const palette = useContext(TagPalette);
  if (!tags?.length) return null;
  return <span className="flex w-full flex-wrap gap-1">
    {tags.map(label => <span key={label} style={tagStyle(palette.get(tagKey(label)))} className={tagClass(label) + " py-1"}>{label}</span>)}
  </span>;
}

export function TagFilter({ options, active, select }: {
  options: string[]; active: string; select: (key: string) => void;
}) {
  const { t } = useI18n();
  const palette = useContext(TagPalette);
  if (!options.length) return null;
  const title = t("inventory.projectTags", "Project tags");
  return <div role="group" aria-label={title} data-testid="tag-filter" className="flex min-w-0 items-center gap-2">
    <Tags size={17} className="shrink-0" aria-hidden="true" />
    <div className="flex min-w-0 gap-2 overflow-x-auto p-1">
      {options.map(label => {
        const key = tagKey(label);
        const pressed = active === key;
        return <button key={key} style={tagStyle(palette.get(key))} type="button" aria-pressed={pressed} onClick={() => select(pressed ? "" : key)}
          className={tagClass(label) + " app-control-focus min-h-9 shrink-0 aria-pressed:ring-2 aria-pressed:ring-current"}>
          {pressed && <Check size={14} aria-hidden="true" />}<span>{label}</span>
        </button>;
      })}
    </div>
    {active && <button type="button" aria-label={t("common.remove", "Remove") + " · " + title}
      className="app-control-focus grid size-10 shrink-0 place-items-center rounded-full" onClick={() => select("")}><X size={16} /></button>}
  </div>;
}

const Editor = lazy(() => import("./project_tag_editor"));

export function EditTags({ name, tags = [], options, save }: {
  name: string; tags?: string[]; options: string[]; save: (tags: string[]) => boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const title = t("inventory.projectTags", "Project tags") + " · " + name;
  return <>
    <button type="button" aria-label={title} title={title} aria-haspopup="dialog" onClick={() => setOpen(true)}
      className="app-control-focus absolute right-16 top-5 grid size-10 place-items-center rounded-full border border-white/30 bg-slate-950/80 text-white shadow-sm hover:bg-slate-950">
      <Tags size={18} aria-hidden="true" />
    </button>
    {open && <Suspense fallback={null}>
      <Editor name={name} tags={tags} options={options} save={save} close={() => setOpen(false)} />
    </Suspense>}
  </>;
}
