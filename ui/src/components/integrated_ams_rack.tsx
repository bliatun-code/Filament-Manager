import type { IntegratedAms } from "../../../src-tauri/companion_browser/printer_ams_catalog.js";
import { useI18n } from "../lib/i18n";
import { FilamentSpoolVisual } from "./filament_spool_visual";

export type RackSlot = {
  id: string;
  index: number;
  title: string;
  empty: boolean;
  color?: string | null;
  material?: string;
  detail?: string;
  tool?: { status: string; compact: string } | null;
  feeding?: boolean;
  stale?: boolean;
  disabled?: boolean;
};

type Props = {
  rack: IntegratedAms;
  printerName?: string;
  slots: RackSlot[];
  onSelect?: (id: string) => void;
  selectedId?: string | null;
};

// The rear row starts half a spool to the right. Keep gaps at their actual positions.
function position(index: number) {
  return { gridColumn: `${index} / span 2`, gridRow: index % 2 + 1 };
}

function rearRowFirst(a: number, b: number) {
  return (a % 2) - (b % 2) || a - b;
}

export function IntegratedAmsPreview({ rack, count }: { rack: IntegratedAms; count: number }) {
  const { t } = useI18n();
  const slots = Array.from({ length: count }, (_, i) => i + 1).sort(rearRowFirst);
  return (
    <div className="ams-map ams-map-preview" data-capacity={rack.slots}>
      <div className="ams-map-heading">
        <strong>{rack.name}</strong>
        <span>{t("printers.slotCount", "{count, plural, one {# slot} other {# slots}}", { count })}</span>
      </div>
      <ol aria-label={rack.name}>
        {slots.map(index => <li key={index} style={position(index)}>{index}</li>)}
      </ol>
    </div>
  );
}

export function IntegratedAmsRack({ rack, slots, onSelect, selectedId, printerName }: Props) {
  const label = printerName ? `${printerName} · ${rack.name}` : rack.name;
  const items = slots.filter(s => s.index >= 1 && s.index <= rack.slots)
    .sort((a, b) => rearRowFirst(a.index, b.index));
  if (!items.length) return null;
  return (
    <div className="ams-map" data-capacity={rack.slots}>
      <div className="ams-map-heading">
        <strong>{label}</strong>
        <span>{items.filter(item => !item.empty).length} / {items.length}</span>
      </div>
      <ol aria-label={label}>
        {items.map(slot => {
          const body = <>
            <span className="ams-map-number">{slot.index}</span>
            {slot.empty
              ? <span className="ams-map-vacancy" aria-hidden="true" />
              : <FilamentSpoolVisual className="ams-map-spool" color={slot.color} />}
            <span className="ams-map-copy">
              <strong>{slot.material || "—"}</strong>
              {slot.detail && <span>{slot.detail}</span>}
              {slot.tool && <span className="ams-map-tool" data-tool={slot.tool.status}>{slot.tool.compact}</span>}
            </span>
          </>;
          return <li key={slot.id} data-ams-slot={slot.index}
            data-empty={slot.empty || undefined} data-feeding={slot.feeding || undefined}
            data-stale={slot.stale || undefined}
            style={position(slot.index)}>
            {onSelect
              ? <button type="button" className="ams-map-cell" disabled={slot.disabled}
                  aria-pressed={selectedId === undefined ? undefined : slot.id === selectedId}
                  title={slot.title} aria-label={slot.title} onClick={() => onSelect(slot.id)}>{body}</button>
              : <span className="ams-map-cell" title={slot.title} aria-label={slot.title} role="img">{body}</span>}
          </li>;
        })}
      </ol>
    </div>
  );
}
