export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c as "&"]);

const reEsc = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
export function globBody(g: string, star = "[^/]*") {
  let s = "";
  for (let i = 0; i < g.length; i++) {
    if (g.startsWith("**/", i)) { s += "(?:.*/)?"; i += 2; }
    else if (g.startsWith("**", i)) { s += ".*"; i += 1; }
    else if (g[i] === "*") s += star;
    else if (g[i] === "?") s += "[^/]";
    else s += reEsc(g[i]);
  }
  return s;
}
export const globRe = (g: string, star?: string) => (/[*?]/.test(g) ? new RegExp(`^${globBody(g, star)}$`) : new RegExp(`^${reEsc(g.replace(/\/$/, ""))}(?:/.*)?$`));

export const pluralWord = (n: number, word: string, many = word + "s") => (n === 1 ? word : many);
export const plural = (n: number, word: string, many?: string) => `${n} ${pluralWord(n, word, many)}`;
export const sample = (xs: readonly unknown[], n: number) => {
  const shown = xs.length > n ? [...xs.slice(0, n), `${xs.length - n} more`] : xs;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown.join("");
};
export const q = (s: unknown) => String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
