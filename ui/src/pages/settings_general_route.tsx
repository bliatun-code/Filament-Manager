import {
  SettingsGeneralTab,
  type SettingsGeneralTabProps,
} from "../components/settings_general_tab";
import { useDesktopBuild } from "../lib/use_desktop_build";

export type SettingsGeneralRouteProps = {
  tab: Omit<SettingsGeneralTabProps, "build">;
};

export function SettingsGeneralRoute({ tab }: SettingsGeneralRouteProps) {
  const build = useDesktopBuild(tab.tauri);
  return <SettingsGeneralTab {...tab} build={build} />;
}
