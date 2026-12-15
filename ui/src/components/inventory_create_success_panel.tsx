import { FeedbackContent } from "./feedback_content";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../lib/i18n";
import type { InventoryCreateSuccess } from "../lib/inventory_create_success";
import { ModalActionButton } from "./modal_action_button";
import { ModalNotice } from "./modal_chrome";

export function InventoryCreateSuccessPanel({
  busy,
  receipt,
  onOpenRoll,
  onRegisterAnother,
}: {
  busy: boolean;
  receipt: InventoryCreateSuccess;
  onOpenRoll: (spoolId: string) => void;
  onRegisterAnother: (reuseLocation: boolean) => void;
}) {
  const { t } = useI18n();
  const [reuseLocation, setReuseLocation] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = busy ? panel.current : panel.current?.querySelector<HTMLButtonElement>("button");
    target?.focus();
  }, [busy, receipt.spoolId]);

  return (
    <div ref={panel} tabIndex={-1} className="mx-auto w-full max-w-xl space-y-5 outline-none">
      <ModalNotice tone="success" role="status" aria-live="polite">
        <FeedbackContent tone="success">{receipt.message}</FeedbackContent>
      </ModalNotice>
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <ModalActionButton size="roomy" variant="solid" disabled={busy}
          onClick={() => onOpenRoll(receipt.spoolId)}>
          {t("inventory.openCreatedRoll", "Open roll")}
        </ModalActionButton>
        <div className="grid min-w-0 gap-2">
          <ModalActionButton size="roomy" variant="secondary" disabled={busy}
            onClick={() => onRegisterAnother(reuseLocation)}>
            {t("inventory.registerAnotherRoll", "Register another roll")}
          </ModalActionButton>
          {receipt.reusableLocation && (
            <label className="surface-subtle flex min-h-11 cursor-pointer items-center gap-2 px-3 py-2 text-sm">
              <input type="checkbox" className="size-4 shrink-0 accent-[var(--app-theme-accent)]"
                checked={reuseLocation} disabled={busy} onChange={event => setReuseLocation(event.target.checked)} />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="block text-xs">{t("inventory.location", "Location")}</span>
                <strong>{receipt.reusableLocation}</strong>
              </span>
            </label>
          )}
        </div>
      </div>
    </div>
  );
}
