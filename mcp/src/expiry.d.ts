// Types for expiry.js, which lib/hosted-mcp.ts and lib/expiry-notice.ts import.
export function daysLeft(expiresAt: string | null | undefined, now?: number): number | null;
export function inDays(days: number): string;
export function withDaysLeft(expiresAt: string, now?: number): string;
