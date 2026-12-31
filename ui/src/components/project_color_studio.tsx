import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../lib/i18n";
import type { Project } from "../lib/inventory_ams_projects";
import { projectDemand } from "../lib/inventory_project_demand";
import { originalModel, type SavedModel } from "../lib/project_library";
import { planStudioProject } from "../lib/project_studio";
import type { SelectedProject } from "../lib/tauri_project_client";
import type { useProjectMaterials } from "../lib/use_project_materials";
import { AppModal } from "./app_modal";
import { ColorStudio, type StudioProps } from "./color_studio";
import { control } from "./project_controls";

type Props = {
  scope: string;
  client: boolean;
  selected?: SelectedProject;
  stock: ReturnType<typeof useProjectMaterials>["stock"];
  ams: Project[];
  onClose: () => void;
  onOpen: (row: SavedModel) => void;
  onAms: StudioProps["onAms"];
};

export default function ProjectColorStudio({ scope, client, selected, stock, ams, onClose, onOpen, onAms }: Props) {
  const { t } = useI18n();
  const digest = selected?.digest;
  const [copy, setCopy] = useState<File | "failed" | null>();
  useEffect(() => {
    if (!digest) return;
    let current = true;
    void originalModel(scope, digest).then(source => {
      if (current) setCopy(source ? new File([source.bytes], source.name) : null);
    }).catch(() => { if (current) setCopy("failed"); });
    return () => { current = false; };
  }, [scope, digest]);
  const rolls = useMemo(() => stock?.spools.filter(roll => !stock.loaned.has(roll.id)) ?? [], [stock]);
  const reservations = useMemo(() => stock ? projectDemand(ams, stock.colors).reservations : undefined, [stock, ams]);
  if (copy === "failed" || (digest && copy === undefined)) {
    return <AppModal ariaLabel={t("studio.title", "Color Studio")} onBackdropClose={onClose}>
      {copy === "failed" ? <p role="alert">{t("inventory.threeError", "Could not read this Bambu Studio project (max 64 MB).")}</p>
        : <p role="status">{t("common.loading", "Loading...")}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className={control} onClick={onClose}>{t("common.cancel", "Cancel")}</button>
        {copy === "failed" && <button type="button" className={control} onClick={() => setCopy(null)}>
          {t("inventory.threePreview", "Preview 3MF")}
        </button>}
      </div>
    </AppModal>;
  }
  return <ColorStudio scope={scope} client={client} rolls={rolls} reservations={reservations}
    initial={copy && selected ? { file: copy, project: selected } : undefined}
    onClose={onClose} onAms={stock ? onAms : undefined}
    onPlan={async (project, file) => onOpen(await planStudioProject(scope, project, file))} />;
}
