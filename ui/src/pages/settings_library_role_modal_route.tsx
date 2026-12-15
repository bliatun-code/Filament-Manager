import { lazy, Suspense, type ComponentProps } from "react";

const SettingsLibraryRoleModal = lazy(() => import("../components/settings_library_role_modal")
  .then(module => ({ default: module.SettingsLibraryRoleModal })));

type SettingsLibraryRoleModalRouteProps = {
  modal: ComponentProps<typeof SettingsLibraryRoleModal>;
};

export function SettingsLibraryRoleModalRoute({ modal }: SettingsLibraryRoleModalRouteProps) {
  if (!modal.roleChangeState.target) return null;
  return <Suspense fallback={null}><SettingsLibraryRoleModal {...modal} /></Suspense>;
}
