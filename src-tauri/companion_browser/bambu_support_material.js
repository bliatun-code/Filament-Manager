// Use whole profile names. PLA-Silk and the dual-material support are different products.
export function bambuSupportMaterial(value) {
  const key = String(value ?? "").toLowerCase()
    .replace(/[^a-z0-9+]/g, "").replace(/^bambu(?:lab)?/, "");
  switch (key) {
    case "plas":
    case "suppla":
    case "supportforpla":
    case "supportforplanewversion":
      return "supportforpla";
    case "supportforplapetg":
      return "supportforplapetg";
    default:
      return null;
  }
}
