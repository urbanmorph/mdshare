// Types for room-format.js, which lib/hosted-mcp.ts imports.
type Json = Record<string, unknown>;
export const UNTRUSTED: string;
export const ROOM_PROPS: Record<"members" | "message_ttl_hours" | "doc_url" | "text" | "to" | "human" | "since" | "action" | "member", Json>;
export const MANAGE_DESCRIPTION: string;
export const ROOM_FEATURE_NAMES: string[];
export function parseRoomFeatures(value: string | null | undefined): Set<string>;
export const FEATURE_MISSING: string;
export function manageTool(features?: { has(name: string): boolean }): { description: string; props: Record<string, Json> };
export function isSwitchedAction(action: unknown): boolean;
export const LEAVE_DESCRIPTION: string;
export function formatLeave(): Json;
export function updatesHint(clientName?: string | null, room?: string, version?: string, opts?: { canWait?: boolean }): string;
export function formatSend(data: Json): Json;
export function formatReceive(data: Json & { messages: { seq: number; from: string; at: string; text: string; file?: Json; event?: string }[]; cursor: number }, opts?: { first?: boolean; clientName?: string | null; room?: string; version?: string; canWait?: boolean; fileTool?: "save_attachment" | "open_attachment" }): Json;
export const formatStatus: typeof formatSend;
export function formatManage(data: Json): Json;
export const ROOM_NOT_FOUND: string;
export const ROOM_GONE_WHY: string;
