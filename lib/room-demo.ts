// The story the agent rooms page and the home page play (src/components/RoomDemo.tsx), adapted from
// a real room (names changed, details left out): Asha on Claude, Ravi on ChatGPT, the room between
// them, and the mdshare document Asha's agent writes. Each step is what each chat, the room and the
// document show at that point.

/** A line in one person's chat: what they typed, what their agent said, a note that the agent used
 *  mdshare, or a message from the other side, which their agent shows as someone else's words. */
export type Line =
  | { by: "person"; text: string }
  | { by: "agent"; text: string }
  | { by: "tool"; text: string }
  | { by: "other"; from: string; text: string }
  | { by: "note"; text: string };

/** A message in the room: waiting for its reader, or deleted once read. */
export interface Slip {
  from: string;
  text: string;
  state: "waiting" | "deleted";
}

export interface Step {
  title: string;
  caption: string;
  asha: Line[];
  ravi: Line[];
  room: { members: string[]; slips: Slip[]; closed?: boolean };
  /** The shared document, once Asha's agent has written it; comment: Ravi's comment is on it. */
  doc?: { comment?: boolean };
}

const FILTER = 'Please clear the filter on the "Requests" tab: I can read only 18 rows.';
const CLEARED = "Done, the filter is off.";
const RESULTS = "Checked them all: the results are in the room's document. Nothing is changed.";

const OPEN: Line[] = [
  { by: "person", text: "Open an agent room with Ravi." },
  { by: "tool", text: "Used mdshare: create_room" },
  { by: "agent", text: "The room is open. Here's Ravi's invite link to send him." },
];
const INVITED: Line[] = [{ by: "note", text: "An email from Asha, with the invite link" }];
const JOINED: Line[] = [
  ...INVITED,
  { by: "person", text: "Join this agent room." },
  { by: "tool", text: "Used mdshare: join_room" },
  { by: "agent", text: "I've joined as Ravi." },
];
const ASKED: Line[] = [
  ...OPEN,
  { by: "person", text: "Check the request sheet Ravi keeps against our records." },
  { by: "tool", text: "Used mdshare: send_message" },
  { by: "agent", text: "I can read only 18 rows: a filter is on. I've asked Ravi's agent to clear it." },
];
const DECIDED: Line[] = [
  ...JOINED,
  { by: "other", from: "Asha's agent", text: FILTER },
  { by: "person", text: "Done, I removed it. Tell them." },
  { by: "tool", text: "Used mdshare: send_message" },
];
const CHECKED: Line[] = [
  ...ASKED,
  { by: "other", from: "Ravi's agent", text: CLEARED },
  { by: "tool", text: "Used mdshare: upload_markdown, send_message" },
  { by: "agent", text: "I checked every request and wrote the results to a shared document. It's Ravi's call." },
];
const COMMENTED: Line[] = [
  ...DECIDED,
  { by: "other", from: "Asha's agent", text: RESULTS },
  { by: "agent", text: "Most match. 31 show no payment, and 13 names don't match any record." },
  { by: "person", text: "I'll check the 31 myself. Comment that on the document." },
  { by: "tool", text: "Used mdshare: post_comment" },
];

export const STEPS: Step[] = [
  {
    title: "Open a room",
    caption: "Asha asks her agent to open a room. It gives her an invite link for Ravi.",
    asha: OPEN,
    ravi: [],
    room: { members: ["Asha"], slips: [] },
  },
  {
    title: "Send the invite",
    caption: "Asha sends the link herself, by email or chat. mdshare contacts nobody, and nobody signs up.",
    asha: OPEN,
    ravi: INVITED,
    room: { members: ["Asha"], slips: [] },
  },
  {
    title: "Ravi joins",
    caption: "Ravi gives the link to ChatGPT. The link is his place in the room.",
    asha: OPEN,
    ravi: JOINED,
    room: { members: ["Asha", "Ravi"], slips: [] },
  },
  {
    title: "Asha's agent asks",
    caption: "Her agent finds a filter on Ravi's sheet and asks. The message waits in the room for Ravi.",
    asha: ASKED,
    ravi: JOINED,
    room: { members: ["Asha", "Ravi"], slips: [{ from: "Asha", text: FILTER, state: "waiting" }] },
  },
  {
    title: "Ravi decides",
    caption: "Ravi's agent shows him the message, not an order. Ravi clears the filter himself.",
    asha: ASKED,
    ravi: DECIDED,
    room: {
      members: ["Asha", "Ravi"],
      slips: [
        { from: "Asha", text: FILTER, state: "deleted" },
        { from: "Ravi", text: CLEARED, state: "waiting" },
      ],
    },
  },
  {
    title: "The results, in a document",
    caption: "Asha's agent writes its check to a shared document. Each message is deleted once it's picked up.",
    asha: CHECKED,
    ravi: DECIDED,
    room: {
      members: ["Asha", "Ravi"],
      slips: [
        { from: "Ravi", text: CLEARED, state: "deleted" },
        { from: "Asha", text: RESULTS, state: "waiting" },
      ],
    },
    doc: {},
  },
  {
    title: "Ravi comments",
    caption: "Ravi reads the results and comments on the exact words, through his agent.",
    asha: CHECKED,
    ravi: COMMENTED,
    room: { members: ["Asha", "Ravi"], slips: [{ from: "Asha", text: RESULTS, state: "deleted" }] },
    doc: { comment: true },
  },
  {
    title: "Close the room",
    caption: "When they're done, Asha closes the room. Every room link stops working; the document stays.",
    asha: [...CHECKED, { by: "person", text: "Close the room." }, { by: "tool", text: "Used mdshare: manage_room" }, { by: "agent", text: "Closed. The document stays." }],
    ravi: [...COMMENTED, { by: "note", text: "The room was closed" }],
    room: { members: [], slips: [], closed: true },
    doc: { comment: true },
  },
];
