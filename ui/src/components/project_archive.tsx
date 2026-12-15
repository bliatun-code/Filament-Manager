import { Archive, RotateCcw, TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";
import { useI18n } from "../lib/i18n";

type Props = {
  archived: boolean; busy: boolean; printing: boolean; onChange: () => void;
  control: string; primary: string;
};

export default function ProjectArchive(props: Props) {
  return <ArchiveAction key={String(props.printing)} {...props} />;
}

function focusCancel(button: HTMLButtonElement | null) {
  button?.focus();
}

function ArchiveAction({ archived, busy, printing, onChange, control, primary }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  function cancel() {
    setConfirm(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  const { t } = useI18n();
  const [confirm, setConfirm] = useState(false);
  const move = t("inventory.moveProjectToArchive", "Move to archive");
  if (archived) return <button type="button" className={control} disabled={busy} onClick={onChange}>
    <RotateCcw size={16} aria-hidden="true" />{t("common.restore", "Restore")}
  </button>;
  if (!confirm) return <button ref={trigger} type="button" className={control} disabled={busy}
    onClick={() => printing ? setConfirm(true) : onChange()}>
    <Archive size={16} aria-hidden="true" />{move}
  </button>;
  return <div className="flex basis-full flex-wrap items-center gap-2 rounded-xl border border-amber-500/50 bg-amber-500/10 p-3"
    onKeyDown={event => { if (event.key === "Escape" && !busy) { event.stopPropagation(); cancel(); } }}>
    <p role="alert" className="flex min-w-0 flex-1 basis-72 items-center gap-2">
      <TriangleAlert className="shrink-0" size={18} aria-hidden="true" />
      {t("inventory.archiveDuringPrint", "Print in progress. Archiving stops project tracking. The printer will keep printing.")}
    </p>
    <button type="button" className={primary} disabled={busy} ref={focusCancel} onClick={cancel}>{t("common.cancel", "Cancel")}</button>
    <button type="button" className={control} disabled={busy} onClick={onChange}><Archive size={16} aria-hidden="true" />{move}</button>
  </div>;
}
