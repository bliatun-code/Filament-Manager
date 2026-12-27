import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import { AppErrorBoundary } from "./components/app_error_boundary";
import { AppUpdateProvider } from "./lib/app_update_provider";
import { initThemeMode } from "./lib/theme_mode";
import { I18nProvider } from "./lib/i18n_provider";
import { startPackagedHostClientE2eBootstrap } from "./lib/packaged_host_client_e2e_bootstrap";
import { startPackagedDesktopE2eBootstrap } from "./lib/packaged_desktop_e2e_bootstrap";

startPackagedHostClientE2eBootstrap();
startPackagedDesktopE2eBootstrap();
initThemeMode();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <AppErrorBoundary>
        <AppUpdateProvider>
          <App />
        </AppUpdateProvider>
      </AppErrorBoundary>
    </I18nProvider>
  </StrictMode>,
);

if (window.__TAURI_INTERNALS__ || window.__TAURI__?.invoke) {
  void import("./lib/project_monitor").then(module => module.startProjectMonitor()).catch(() => {});
}
