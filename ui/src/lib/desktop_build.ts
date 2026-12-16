export type BuildKind = "release" | "test" | "local" | "unknown";

export type DesktopBuildInfo = {
  build_number: string;
  build_kind: BuildKind;
};

export function normalizeBuildKind(value: unknown): BuildKind {
  return value === "release" || value === "test" || value === "local" ? value : "unknown";
}

export function normalizeBuildNumber(raw: unknown): string | null {
  return typeof raw === "string" && /^[0-9]{1,16}$/.test(raw) ? raw : null;
}
