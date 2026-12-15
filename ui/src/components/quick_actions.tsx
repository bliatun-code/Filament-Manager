import { lazy, Suspense, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Search, type LucideIcon } from "lucide-react";
import type { InventoryNavigationIntent, PageKey } from "../lib/app_navigation_model";
import { useI18n } from "../lib/i18n";

const QuickDialog = lazy(() => import("./quick_dialog"));

type Destination = { key: PageKey; label: string; Icon: LucideIcon };
export type QuickActionProps = {
  pages: Destination[];
  navigate: (page: PageKey, intent?: InventoryNavigationIntent) => void;
};

export function QuickActions({ pages, navigate }: QuickActionProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const label = t("inventory.quickActions", "Quick actions");
  const shortcut = typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⇧⌘K" : "Ctrl ⇧ K";

  useEffect(() => {
    function onShortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.isComposing || event.repeat ||
          !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k" ||
          document.querySelector('[aria-modal="true"], dialog[open]')) return;
      // The inventory search handles plain Ctrl/Cmd+K on document first.
      if (!event.shiftKey && event.target instanceof Element &&
          event.target.closest("input,textarea,select,[contenteditable=true]")) return;
      event.preventDefault();
      setOpen(true);
    }
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  return (
    <>
      <button type="button" className="quick-trigger app-soft-control app-control-focus"
        aria-label={`${label} ${shortcut}`} title={`${label} (${shortcut})`} aria-haspopup="dialog"
        aria-keyshortcuts="Control+Shift+K Meta+Shift+K" onClick={() => setOpen(true)}>
        <Search size={17} aria-hidden="true" />
        <span>{label}</span> <kbd>{shortcut}</kbd>
      </button>
      {open && createPortal(
        <Suspense fallback={null}>
          <QuickDialog pages={pages} navigate={navigate} close={() => setOpen(false)} />
        </Suspense>,
        document.body,
      )}
    </>
  );
}
