import type { ComponentProps } from "react";
import type { SettingsTrustedLanBrowsersPanel } from "../components/settings_trusted_lan_browsers_panel";

type SettingsLibraryBrowsersPanelProps = ComponentProps<typeof SettingsTrustedLanBrowsersPanel>;

type AsyncBrowserActionKeys = "onRevokeAllBrowsers" | "onRevokeBrowser" | "onSetBrowserReadOnly";

type BuildSettingsLibraryBrowsersPanelPropsInput = Omit<
  SettingsLibraryBrowsersPanelProps,
  AsyncBrowserActionKeys
> & {
  onRevokeAllBrowsers: () => Promise<void> | void;
  onRevokeBrowser: (
    ...args: Parameters<SettingsLibraryBrowsersPanelProps["onRevokeBrowser"]>
  ) => Promise<void> | void;
  onSetBrowserReadOnly: (
    ...args: Parameters<SettingsLibraryBrowsersPanelProps["onSetBrowserReadOnly"]>
  ) => Promise<void> | void;
};

export function buildSettingsLibraryBrowsersPanelProps({
  onRevokeAllBrowsers,
  onRevokeBrowser,
  onSetBrowserReadOnly,
  ...props
}: BuildSettingsLibraryBrowsersPanelPropsInput): SettingsLibraryBrowsersPanelProps {
  return {
    ...props,
    onRevokeAllBrowsers: () => void onRevokeAllBrowsers(),
    onRevokeBrowser: (...args) => void onRevokeBrowser(...args),
    onSetBrowserReadOnly: (...args) => void onSetBrowserReadOnly(...args),
  };
}
