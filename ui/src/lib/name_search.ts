const normalize = (text: string) => text.toLowerCase().replace(/[\s_]+/g, " ").trim();

/**
 * Search in a list of names. The text as typed wins, so "Box B" never brings up "Box A".
 * Only when it occurs nowhere in the list may the words match in any order.
 */
export function nameSearch(query: string, names: readonly string[]) {
  const typed = normalize(query);
  const terms = names.some(name => normalize(name).includes(typed)) ? [typed] : typed.split(" ");
  return (name: string) => {
    const text = normalize(name);
    return terms.every(term => text.includes(term));
  };
}
