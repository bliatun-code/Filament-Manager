import { FileBox, History } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatDateTime } from "../lib/date_time";
import { useI18n } from "../lib/i18n";
import { readProductionLive } from "../lib/inventory_production_live";
import { formatDisplayGrams } from "../lib/number_display";
import { encodeSource } from "../lib/project_repository";
import type { LibraryReadTarget } from "../lib/tauri_library_sync_client";
import type { PrinterRow, ProjectRun } from "../lib/tauri_printer_client";
import { exchangeProjects, inspectProject, type ProjectPreview } from "../lib/tauri_project_client";
import { AppModal } from "./app_modal";
import { InventorySwatchChip } from "./inventory_swatch_chip";
import { ModalBody, ModalFormField, ModalHeader } from "./modal_chrome";
import { PageHeaderButton } from "./page_header_button";

type Props = { target: LibraryReadTarget; printers: PrinterRow[]; disabled: boolean; changed: () => void };
type Preview = { file: File; plate: ProjectPreview["plates"][number]; digest: string };
const control = "app-soft-control app-control-focus min-h-10 min-w-0 w-full rounded-lg border px-2 text-sm";

// Save and Refresh can remove the focused button. Keep Escape and Tab inside the modal.
function focusFeedback(node: HTMLElement | null) {
  node?.focus();
}

export function PrinterUsageRecovery(props: Props) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<string>();
  const [saving, setSaving] = useState(false);
  const title = t("printers.recordUsage", "Record missing usage");
  const printer = props.printers.find(p => p.id === selected);
  const close = () => { if (!saving) setSelected(undefined); };
  if (!props.printers.length) return null;
  return <>
    <PageHeaderButton responsive={false} disabled={props.disabled} aria-haspopup="dialog"
      onClick={() => setSelected(props.printers[0].id)}>
      <History size={16} aria-hidden="true" className="mr-2" />{title}
    </PageHeaderButton>
    {printer && createPortal(<AppModal closeOnBackdrop={!saving} onBackdropClose={close}
      panelClassName="app-modal-panel flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col overflow-hidden rounded-2xl border [overflow-wrap:anywhere]">
      <ModalHeader title={title} closeLabel={t("common.close", "Close")} onClose={saving ? undefined : close} />
      <ModalBody className="min-w-0 space-y-4 p-5 text-sm" overscrollContain>
        <ModalFormField label={t("settings.printerName", "Printer name")}>
          <select className={control} disabled={saving} value={printer.id} onChange={e => setSelected(e.target.value)}>
            {props.printers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </ModalFormField>
        <MissingUsage key={printer.id} printer={printer.id} target={props.target}
          saving={saving} setSaving={setSaving} changed={props.changed} />
      </ModalBody>
    </AppModal>, document.body)}
  </>;
}

// A new printer or library target remounts the form, including its selected file.
function MissingUsage({ printer, target, saving, setSaving, changed }: {
  printer: string; target: LibraryReadTarget; saving: boolean; setSaving: (busy: boolean) => void; changed: () => void;
}) {
  const { t, locale } = useI18n();
  const [runs, setRuns] = useState<ProjectRun[]>();
  const [selected, setSelected] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [message, setMessage] = useState<"ready" | "reading" | "mismatch" | "failed" | "unconfirmed" | "done">("ready");
  const [refresh, setRefresh] = useState(0);
  const active = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const run = runs?.find(item => item.id === selected);
  const { base_url, expected_library_id, target_generation } = target;
  useEffect(() => {
    let current = true;
    active.current = true;
    void readProductionLive({
      client: base_url != null, printerSourceLive: true, clientHostBaseUrl: base_url,
      clientLibraryId: expected_library_id, clientTargetGeneration: target_generation,
    }, printer, undefined, true).then(result => {
      if (!current) return;
      if (!Array.isArray(result?.runs)) throw new Error("Missing print history");
      const jobs = result.runs.filter(item => item.success && item.id && item.name && item.plate &&
        Number.isSafeInteger(item.recovery_layers) && (item.recovery_layers ?? 0) > 0);
      setRuns(jobs);
      setSelected(jobs[0]?.id ?? "");
      setMessage("ready");
    }).catch(() => { if (current) setMessage("failed"); });
    return () => { current = false; active.current = false; };
  }, [base_url, expected_library_id, target_generation, printer, refresh]);

  async function inspect(file: File) {
    setPreview(undefined);
    setMessage("reading");
    try {
      const base = (name: string) => name.replace(/(?:\.gcode)?\.3mf$/i, "");
      if (!run?.name || !/\.gcode\.3mf$/i.test(file.name) || base(file.name) !== base(run.name)) {
        throw new Error("Expected matching sliced export");
      }
      const source = await inspectProject(file);
      const plate = source.plates.find(item => item.index === run.plate);
      if (!source.digest || !plate?.grams || !Number.isFinite(plate.grams) || plate.grams <= 0) throw new Error("Mismatched file");
      setPreview({ file, plate, digest: source.digest });
      setMessage("ready");
    } catch { setMessage("mismatch"); }
  }

  async function save() {
    if (!run || !preview || saving) return;
    setSaving(true);
    try {
      const source = encodeSource(preview.file.name, await preview.file.arrayBuffer());
      if (!active.current) return;
      const receipt = await exchangeProjects<{ recorded_usage?: string }>(target, {
        op: "record_print_usage", printer, session: run.id, plate: run.plate, layers: run.recovery_layers,
        digest: preview.digest, source,
      });
      if (!active.current) return;
      if (receipt?.recorded_usage !== run.id) throw new Error("PROJECT_WRITE_UNCONFIRMED");
      setMessage("done");
    } catch (reason) {
      setMessage(String(reason).includes("PROJECT_WRITE_UNCONFIRMED") ? "unconfirmed" : "mismatch");
      return;
    } finally {
      setPreview(undefined);
      setSaving(false);
    }
    changed();
  }

  if (message === "done") return <p ref={focusFeedback} tabIndex={-1} role="status">{t("printers.usageRecovered", "Usage recorded. Spool balances are unchanged.")}</p>;
  if (message === "failed" || message === "unconfirmed") return <>
    <p ref={focusFeedback} tabIndex={-1} role="alert">{message === "failed" ? t("printers.error.load", "Failed to load printer overview.")
      : t("settings.backupUnconfirmed", "The host did not confirm the change. Refresh and check before trying again.")}</p>
    <PageHeaderButton onClick={() => { setRuns(undefined); setMessage("ready"); setRefresh(n => n + 1); }}>
      {t("common.refresh", "Refresh")}
    </PageHeaderButton>
  </>;
  if (!runs) return <p role="status">{t("common.loading", "Loading...")}</p>;
  if (!run) return <p ref={focusFeedback} tabIndex={-1} role="status">{t("printers.noMissingUsage", "No recent prints qualify for usage recovery.")}</p>;
  const busy = saving || message === "reading";
  const grams = (value: number) => formatDisplayGrams(value, locale, { maximumFractionDigits: 2 });
  return <>
    <ModalFormField label={t("printers.jobs", "Jobs")}>
      <select className={control} disabled={busy} value={run.id} onChange={event => {
        setSelected(event.target.value); setPreview(undefined); setMessage("ready");
      }}>
        {runs.map(item => <option key={item.id} value={item.id}>{formatDateTime(item.finished, locale)} · {item.name}</option>)}
      </select>
    </ModalFormField>
    <div className="surface-subtle flex min-w-0 items-center gap-3 p-3">
      {preview?.plate.image && <img alt="" className="size-20 shrink-0 rounded-lg object-contain" src={"data:image/png;base64," + preview.plate.image} />}
      <div className="min-w-0">
        <strong>{preview?.file.name ?? run.name}</strong>
        <p>{t("printers.jobPlate", "Build plate")} {run.plate} · {t("printers.jobTotalLayers", "Total layers")} {run.recovery_layers}</p>
        {preview && <p>{t("loans.estimatedUsedGrams", "Estimated used")} · <strong>{grams(preview.plate.grams!)}</strong></p>}
      </div>
    </div>
    {preview && preview.plate.materials.length > 1 && <ul className="flex flex-wrap gap-x-4 gap-y-2 tabular-nums">
      {preview.plate.materials.map(m => m.grams != null && m.grams > 0 && <li key={m.id} className="flex items-center gap-1.5">
        <InventorySwatchChip className="size-4 shrink-0 rounded-full border" swatchColor={m.color} title={m.color ?? undefined} />
        <span className="sr-only">{m.material} {m.color}</span>{grams(m.grams)}
      </li>)}
    </ul>}
    <p>{t("printers.recordUsageHint", "Choose the original .gcode.3mf file to fill in print history. Spool balances stay the same.")}
      {base_url && <> {t("printers.usageUpload", "Saving sends the file to the paired host for verification.")}</>}</p>
    {message === "mismatch" && <p ref={focusFeedback} tabIndex={-1} role="alert">{t("printers.usageMismatch", "Could not verify usage. Check the selected print and the original .gcode.3mf file.")}</p>}
    {/* Native pickers can filter by the final extension only. Check the full suffix in inspect. */}
    <input type="file" accept=".3mf" ref={input} hidden onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file && !busy) void inspect(file);
    }} />
    <div className="flex flex-wrap justify-end gap-2">
      <PageHeaderButton disabled={busy} onClick={() => input.current?.click()}>
        <FileBox size={16} className="mr-2" aria-hidden="true" />{t("printers.jobFile", "G-code file")}
      </PageHeaderButton>
      <PageHeaderButton variant="primary" disabled={busy || !preview} onClick={() => void save()}>
        {busy ? t("common.loading", "Loading...") : t("common.save", "Save")}
      </PageHeaderButton>
    </div>
  </>;
}
