/** A count as people read it on the site: 999, 1.2K, 12K. */
export const compactCount = (n: number): string => Intl.NumberFormat("en", { notation: "compact" }).format(n);
