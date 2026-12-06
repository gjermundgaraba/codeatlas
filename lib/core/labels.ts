export const lineSpan = (start: number, end = start) => `${start}${end !== start ? `-${end}` : ""}`;
export const plainText = (text: string) => text.replace(/`/g, "");
export const nameParts = (text: string) => text.split(/(?<=[ /])|(?<=\w)(?=\.\w)/);
export const chipLabel = (file: string, start: number, end = start) => `${file.slice(file.lastIndexOf("/") + 1)}:${lineSpan(start, end)}`;

export function linker(repoUrl: string | undefined, head: string) {
  const base = (repoUrl || "").replace(/\.git$/, "").replace(/\/$/, "");
  return {
    file: (p: string, a?: number | string, b?: number | string) => (base ? `${base}/blob/${head}/${p}${a ? `#L${a}${b && b !== a ? `-L${b}` : ""}` : ""}` : "#"),
    commit: (sha: string) => (base ? `${base}/commit/${sha}` : "#"),
  };
}
export type CitedMap = Record<string, Cited>;

export interface Cited { path: string; start: number; end: number; lines: string[]; cut: number; gh: string; claims: string[]; sha: string; hl?: number }
