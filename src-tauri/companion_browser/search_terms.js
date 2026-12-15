// Search one row at a time, before pagination. An empty query keeps the original list.
export function filterBySearchTerms(rows, search, fieldsForRow, locale) {
  const query = (search ?? "").trim();
  if (!query) return rows;

  const lower = locale
    ? (text) => text.toLocaleLowerCase(locale)
    : (text) => text.toLowerCase();
  const terms = lower(query).split(/\s+/);
  return rows.filter((row) => {
    const text = lower(fieldsForRow(row).join(" "));
    return terms.every((term) => text.includes(term));
  });
}

// A swatch such as #12345A contains five digits but is not a Bambu box code.
export function catalogCodeQuery(query) {
  return query.replace(/(^|\s)#[a-f0-9]{6}(?=\s|$)/gi, " ").trim();
}

export function filterCatalogBySearchTerms(rows, query) {
  const includeColors = query.includes("#");
  return filterBySearchTerms(rows, query, master => [
    master.material, master.filament_name, master.color_name, master.vendor,
    includeColors ? master.hex_color : "",
  ]);
}
