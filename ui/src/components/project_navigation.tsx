import type { KeyboardEvent, ReactNode } from "react";
import { CalendarDays, FolderOpen, Images, Lightbulb, Palette, Settings2, SwatchBook } from "lucide-react";
import { useI18n } from "../lib/i18n";

const sections = ["library", "gallery", "ideas", "calendar"] as const;
export type ProjectView = typeof sections[number];
const icons = { library: FolderOpen, gallery: Images, ideas: Lightbulb, calendar: CalendarDays };

export default function ProjectNavigation({ view, change, studio, colors, settings, control, create, children }: {
  view: ProjectView; change: (view: ProjectView) => void; studio: () => void; settings: () => void;
  colors: () => void; control: string; create: ReactNode; children: ReactNode;
}) {
  const { t } = useI18n();
  const labels = {
    library: t("inventory.projectLibraryNav", "Library"), gallery: t("inventory.projectGalleryNav", "Gallery"),
    ideas: t("inventory.projectIdeas", "Inspiration"), calendar: t("inventory.projectCalendar", "Calendar"),
  };
  const options = t("inventory.projectSettings", "Project settings");
  const handleKey = (event: KeyboardEvent<HTMLButtonElement>, id: ProjectView) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = sections.indexOf(id);
    const next = event.key === "Home" ? 0 : event.key === "End" ? sections.length - 1 :
      event.key === "ArrowLeft" ? index - 1 : event.key === "ArrowRight" ? index + 1 : null;
    if (next == null) return;
    event.preventDefault();
    const selected = sections[(next + sections.length) % sections.length];
    change(selected);
    event.currentTarget.ownerDocument.getElementById("project-tab-" + selected)?.focus();
  };
  return <>
    <header className="project-navigation">
      <div role="tablist" aria-label={t("nav.projects", "Projects")} className="project-sections">
        {sections.map(id => {
          const Icon = icons[id];
          return <button key={id} id={"project-tab-" + id} type="button" role="tab" aria-selected={view === id}
            aria-controls={"project-view-" + id} tabIndex={view === id ? 0 : -1}
            data-testid={"open-" + (id === "ideas" ? "inspiration" : id)}
            className={"app-view-tab app-control-focus inline-flex min-h-11 items-center justify-center gap-2 px-3 py-2 " +
              (view === id ? "app-selected-control" : "")}
            onKeyDown={event => handleKey(event, id)} onClick={() => change(id)}>
            <Icon size={17} className="shrink-0" aria-hidden="true" /><span className="min-w-0">{labels[id]}</span>
          </button>;
        })}
      </div>
      {view === "library" && <div className="project-create">
        <button type="button" className={control} onClick={studio}>
          <Palette size={16} aria-hidden="true" />{t("inventory.amsStudio", "AMS Studio")}
        </button>
        <button type="button" className={control} aria-haspopup="dialog" onClick={colors}>
          <SwatchBook size={16} aria-hidden="true" />{t("studio.title", "Color Studio")}
        </button>
        {create}
        <button type="button" className={control + " w-10 shrink-0 !px-0"} aria-label={options} title={options}
          data-testid="project-settings" aria-haspopup="dialog" onClick={settings}><Settings2 size={18} aria-hidden="true" /></button>
      </div>}
    </header>
    {sections.map(id => <div role="tabpanel" key={id} id={"project-view-" + id} aria-labelledby={"project-tab-" + id}
      hidden={view !== id} className="project-view min-w-0 space-y-4">
      {view === id && children}
    </div>)}
  </>;
}
