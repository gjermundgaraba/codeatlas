export const CHARTS = ["hotspots", "coupling", "clusters", "modules"] as const;
export type Chart = (typeof CHARTS)[number];
