export function filterBySearchTerms<Row>(
  rows: Row[],
  search: string,
  fieldsForRow: (row: Row) => readonly (string | null | undefined)[],
  locale?: string,
): Row[];

export function catalogCodeQuery(query: string): string;
export function filterCatalogBySearchTerms<Row extends {
  material: string;
  filament_name: string;
  color_name: string;
  vendor: string;
  hex_color?: string | null;
}>(rows: Row[], query: string): Row[];
