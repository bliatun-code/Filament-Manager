import { useId } from "react";
import { CameraOff, HardDrive } from "lucide-react";
import { useI18n } from "../lib/i18n";
import { bambuMediaOptions } from "../lib/printer_profiles";

type Props = {
  model: string;
  checked: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
};

export function SettingsBambuLiveMedia({ model, checked, disabled, onChange }: Props) {
  const { t } = useI18n();
  const hintId = useId();
  const { camera, lanLiveview, externalStorage } = bambuMediaOptions(model);
  return (
    <div className="mt-3 space-y-2">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={checked} disabled={disabled}
          aria-describedby={camera ? undefined : hintId}
          onChange={event => onChange(event.target.checked)} />
        {camera ? t("settings.bambuLiveMediaEnabled", "Model and camera")
          : t("settings.bambuLiveModelImage", "Model image")}
      </label>
      {!camera && (
        <div id={hintId} className="max-w-2xl space-y-1.5 text-xs leading-5 text-slate-600 dark:text-slate-300">
          <p className="flex items-start gap-2">
            <CameraOff aria-hidden="true" size={15} className="mt-0.5 shrink-0" />
            <span>
              {t("settings.bambuLiveCameraUnavailable", "Filament Manager can’t show this printer’s camera feed yet.")}
              {lanLiveview && <> {t("settings.bambuLiveLocalVideo",
                "For local video in Home Assistant, enable “{liveview}” on the printer’s touchscreen. Cloud access can stay on.",
                { liveview: "LAN Only Liveview" })}</>}
            </span>
          </p>
          {externalStorage && (
            <p className="flex items-start gap-2">
              <HardDrive aria-hidden="true" size={15} className="mt-0.5 shrink-0" />
              <span>{t("settings.bambuLiveModelStorage",
                "Missing model image? Insert a compatible SD card or USB drive and enable “{storage}” if available.",
                { storage: "Print Options → Store Sent Files on External Storage" })}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
