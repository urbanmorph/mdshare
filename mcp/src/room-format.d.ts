// Types for room-format.js, which lib/hosted-mcp.ts imports.
type Json = Record<string, unknown>;
export const UNTRUSTED: string;
export const ROOM_PROPS: Record<"members" | "message_ttl_hours" | "doc_url" | "text" | "to" | "human" | "since" | "action" | "member", Json>;
export const MANAGE_DESCRIPTION: string;
export function updatesHint(clientName?: string | null, room?: string, version?: string): string;
export function formatSend(data: Json): Json;
export function formatReceive(data: Json & { messages: { seq: number; from: string; at: string; text: string }[]; cursor: number }, opts?: { first?: boolean; clientName?: string | null; room?: string; version?: string }): Json;
export function formatStatus(data: Json): Json;
export function formatManage(data: Json): Json;
