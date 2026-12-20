// Feature switches for agent rooms (supporting-docs spec, B10). Every new room feature is merged
// switched off and turned on later, so a deploy never changes how today's rooms behave.
//
// One setting: the Worker variable ROOM_FEATURES, a comma list of the names below. Staging and local
// development have all of them on; the live site all but `audio` (MP3 files). Only this file reads the value:
// the Durable Object gives the set to its Room, and the hosted MCP server gets it the same way.
//
// Off means "not there": the feature's actions answer as an unknown action does today, no reply
// carries its fields, and none of its events is created.
//
// The names live in mcp/src/room-format.js, which the npm package ships, so the two can't disagree.
import { ROOM_FEATURE_NAMES, parseRoomFeatures } from "../mcp/src/room-format.js";

export type RoomFeature = "managers" | "brief" | "recording" | "tasks" | "limits" | "away" | "names" | "audio";
export type RoomFeatures = ReadonlySet<RoomFeature>;

export const NO_FEATURES: RoomFeatures = new Set();
export const ALL_FEATURES: RoomFeatures = new Set(ROOM_FEATURE_NAMES as RoomFeature[]);

/** The switches that are on, from the ROOM_FEATURES value. Unknown names are ignored. */
export function roomFeatures(value: string | null | undefined): RoomFeatures {
  return parseRoomFeatures(value) as Set<RoomFeature>;
}
