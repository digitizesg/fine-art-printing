/**
 * Page titles and meta descriptions sized for search results: Google shows
 * roughly 60-65 characters of a title and 155-160 of a description.
 */
const BRAND = "Fine Art Printing";
const TITLE_MAX = 65;
const DESC_MAX = 158;

/** Adds " · Fine Art Printing" only when it fits; drops a trailing "| Fine Art Printing" that makes it too long. */
export function seoTitle(title: string): string {
  const t = title.replace(/\s+/g, " ").trim();
  if (t.includes(BRAND)) {
    if (t.length <= TITLE_MAX) return t;
    const bare = t.replace(/\s*[|·–-]\s*Fine Art Printing\s*$/, "");
    return bare || t;
  }
  const withBrand = `${t} · ${BRAND}`;
  return withBrand.length <= TITLE_MAX ? withBrand : t;
}

/** Whole sentences that fit; failing that, whole words and an ellipsis. */
export function seoDescription(text: string): string {
  const d = text.replace(/\s+/g, " ").trim();
  if (d.length <= DESC_MAX) return d;
  const sentences = d.match(/[^.!?]+[.!?]+(?=\s|$)/g) ?? [];
  let out = "";
  for (const s of sentences) {
    const next = (out + " " + s.trim()).trim();
    if (next.length > DESC_MAX) break;
    out = next;
  }
  if (out.length >= 90) return out;
  const cut = d.slice(0, DESC_MAX - 1);
  return cut.slice(0, cut.lastIndexOf(" ")).replace(/[,;:\s]+$/, "") + "…";
}
