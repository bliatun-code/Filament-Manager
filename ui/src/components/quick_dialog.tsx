import { useEffect, useId, useRef, useState } from "react";
import type { QuickActionProps } from "./quick_actions";
import {
  Clock3, Star, ArrowLeftRight, CornerDownLeft, Heart, MapPin, PackageOpen, Plus, Search, Truck, X,
} from "lucide-react";
import type { InventoryNavigationIntent } from "../lib/app_navigation_model";
import { useI18n } from "../lib/i18n";
import { AppModal } from "./app_modal";

import { formatInventoryDisplayTitle, formatRollReference, type InventorySpool } from "../lib/inventory_list_model";
import { formatGrams } from "../lib/weight_display";
import { readQuickPreferences, saveQuickPreferences, type CommandId } from "../lib/quick_preferences";
import { useQuickSpools } from "../lib/use_quick_spools";
import { InventorySwatchChip } from "./inventory_swatch_chip";

type Action = QuickActionProps["pages"][number] & {
  command?: CommandId;
  spool?: InventorySpool;
  intent?: (seq: number) => InventoryNavigationIntent;
};

function normalize(value: string) {
  return value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

export default function QuickDialog({ pages, navigate, close }: QuickActionProps & { close: () => void }) {
  const { t, locale } = useI18n();
  const [initial] = useState(readQuickPreferences);
  const [favorites, setFavorites] = useState(initial.favorites);
  const favoriteLabel = t("inventory.quickFavorite", "Favorite");
  const recentLabel = t("inventory.quickRecent", "Recently used");
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const title = t("inventory.quickActions", "Quick actions");
  const inventory = t("nav.inventory", "Inventory");
  const term = query.trim();
  const matches = useQuickSpools(term);
  const words = normalize(term).split(/\s+/);
  const actions: Action[] = [
    { key: "inventory", command: "add", Icon: Plus, label: t("inventory.addFilament", "Add filament"), intent: seq => ({ kind: "ADD_SPOOL", seq }) },
    { key: "inventory", command: "low", Icon: PackageOpen, label: t("dashboard.lowStock", "Low Stock"), intent: seq => ({ kind: "LOW_STOCK", seq }) },
    { key: "loans", command: "loans", Icon: ArrowLeftRight, label: t("nav.loans", "Loans") },
    { key: "inventory", command: "locations", Icon: MapPin, label: t("inventory.locationsTitle", "Locations"), intent: seq => ({ kind: "LOCATIONS", seq }) },
    { key: "inventory", command: "wishlist", Icon: Heart, label: t("wishlist.statusWishlist", "Wishlist"), intent: seq => ({ kind: "PURCHASES", status: "WISHLIST", seq }) },
    { key: "inventory", command: "ordered", Icon: Truck, label: t("wishlist.statusOnOrder", "On order"), intent: seq => ({ kind: "PURCHASES", status: "ON_ORDER", seq }) },
    ...pages.map(page => page.key === "inventory"
      ? { ...page, command: page.key, intent: (seq: number) => ({ kind: "STOCK" as const, seq }) }
      : { ...page, command: page.key }),
  ];
  // Keep rows stationary while starring commands. Reorder on the next opening.
  const priority = [...new Set([...initial.favorites, ...initial.recent])];
  const rank = (action: Action) => {
    const position = action.command ? priority.indexOf(action.command) : -1;
    return position === -1 ? priority.length : position;
  };
  const results = actions.filter(action => words.every(word => normalize(action.label).includes(word)));
  if (!term) results.sort((a, b) => rank(a) - rank(b));
  if (term) results.push({ key: "inventory", Icon: Search, label: `${inventory} · «${term}»`,
    intent: seq => ({ kind: "SEARCH", query: term, seq }) });
  // Append matches so a late response cannot change what Enter activates.
  if (matches) for (const spool of matches.rows) {
    results.push({
      key: "inventory", Icon: Search, spool,
      label: formatInventoryDisplayTitle(spool.material, spool.filamentName, spool.colorName),
      intent: seq => ({ kind: "SPOOL_DETAIL", spoolId: spool.id, target: matches.target, seq }),
    });
  }

  function toggleFavorite(command: CommandId) {
    const next = favorites.includes(command) ? favorites.filter(id => id !== command) : [...favorites, command];
    setFavorites(next);
    saveQuickPreferences({ favorites: next, recent: initial.recent });
  }

  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index, query]);

  function run(position: number) {
    const action = results[position];
    if (!action) return;
    if (action.command) {
      saveQuickPreferences({ favorites, recent: [action.command, ...initial.recent] });
    }
    close();
    navigate(action.key, action.intent?.(Date.now()));
  }

  return (
    <AppModal ariaLabel={title} closeOnBackdrop onBackdropClose={close}
      overlayClassName="app-modal-overlay fixed inset-0 flex items-start justify-center px-4 pt-[clamp(1.5rem,10dvh,6rem)] backdrop-blur-md"
      panelClassName="app-modal-panel quick-dialog">
      <div className="quick-query">
        <Search size={20} aria-hidden="true" />
        <input role="combobox" aria-haspopup="grid" aria-label={title} aria-expanded="true" aria-controls={listId}
          aria-autocomplete="list" aria-activedescendant={`${listId}-${index}`}
          placeholder={t("inventory.quickPlaceholder", "Search rolls, pages and actions")} autoComplete="off" spellCheck={false}
          value={query} onChange={event => { setQuery(event.target.value); setIndex(0); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) { event.stopPropagation(); return; }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setIndex((index + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (event.repeat) return;
              const command = results[index]?.command;
              if (event.shiftKey && command) toggleFavorite(command);
              else run(index);
            }
          }} />
        <button type="button" className="app-control-focus" aria-label={t("common.close", "Close")} onClick={close}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <div ref={list} id={listId} role="grid" aria-label={title} className="quick-results">
        {results.map(({ Icon, label, command, spool }, i) => {
          const favorite = command && favorites.includes(command);
          const recent = command && initial.recent.includes(command);
          return (
            <div key={command ?? (spool ? "spool-" + spool.id : "search")} id={`${listId}-${i}`}
              role="row" aria-selected={i === index}
              data-section={spool ? "roll" : command && !term && priority.includes(command) ? "priority" : command && pages.some(page => page.key === command) ? "page" : "action"}>
              <div role="gridcell" className="min-w-0 flex-1">
                <button type="button" className="quick-run app-control-focus" tabIndex={-1}
                  onMouseDown={event => event.preventDefault()} onClick={() => run(i)}>
                  {spool ? <InventorySwatchChip className="h-6 w-6 shrink-0 rounded-md" swatchColor={spool.hexColor} /> :
                    <Icon size={18} aria-hidden="true" />}
                  <span className="quick-name">{label}
                    {spool && <small>{spool.vendor} · {formatRollReference(spool)}</small>}
                  </span>
                  {spool && <strong>{formatGrams(spool.remainingGrams, "dash", locale)}</strong>}
                  {recent && !favorite && <Clock3 size={15} aria-label={recentLabel} role="img" />}
                  {i === index && <CornerDownLeft size={16} aria-hidden="true" />}
                </button>
              </div>
              <div role="gridcell">
                {command && <button type="button" className="quick-star app-control-focus"
                  aria-label={`${favoriteLabel} · ${label}`} aria-pressed={favorite}
                  title={`${favoriteLabel} · ⇧↵`} aria-keyshortcuts="Shift+Enter"
                  onMouseDown={event => event.preventDefault()} onClick={() => toggleFavorite(command)}>
                  <Star size={16} aria-hidden="true" fill={favorite ? "currentColor" : "none"} />
                </button>}
              </div>
            </div>
          );
        })}
      </div>
    </AppModal>
  );
}
