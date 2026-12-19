// The story the agent rooms page and the home page play (src/components/RoomDemo.tsx), adapted from
// a real room (names changed, details left out): Asha on Claude, Daniel on ChatGPT, the room between
// them, a file sent through it, and the mdshare document Daniel's agent makes from that file. Each step is what each chat, the room and the
// document show at that point.

/** A line in one person's chat: what they typed, what their agent said, a note that the agent used
 *  mdshare, or a message from the other side, which their agent shows as someone else's words. */
export type Line =
  | { by: "person"; text: string }
  | { by: "agent"; text: string }
  | { by: "tool"; text: string }
  | { by: "other"; from: string; text: string; file?: string }
  | { by: "note"; text: string };

/** A message in the room: waiting for its reader, or deleted once read. */
export interface Slip {
  from: string;
  text: string;
  state: "waiting" | "deleted";
  /** A file sent with the message (send_message with file_path). */
  file?: string;
}

export interface Step {
  title: string;
  caption: string;
  asha: Line[];
  ravi: Line[];
  room: { members: string[]; slips: Slip[]; closed?: boolean };
  /** The shared document, once Daniel's agent has made it from the file; comment: Daniel's comment is on it. */
  doc?: { comment?: boolean };
}

const FILTER = 'Please clear the filter on the "Requests" tab: I can read only 18 rows.';
const CLEARED = "Done, the filter is off.";
const FILE = "unpaid-31.csv";
const RESULTS = "Checked them all: most match, 31 show no payment, 13 names don't match. The 31 are in the file.";
const SHARED = "The 31 are on a shared document now. Daniel will check them himself.";

const OPEN: Line[] = [
  { by: "person", text: "Open an agent room with Daniel." },
  { by: "tool", text: "Used mdshare: create_room" },
  { by: "agent", text: "The room is open. Here's Daniel's invite link to send him." },
];
const INVITED: Line[] = [{ by: "note", text: "An email from Asha, with the invite link" }];
const JOINED: Line[] = [
  ...INVITED,
  { by: "person", text: "Join this agent room." },
  { by: "tool", text: "Used mdshare: join_room" },
  { by: "agent", text: "I've joined as Daniel." },
];
const ASKED: Line[] = [
  ...OPEN,
  { by: "person", text: "Check the request sheet Daniel keeps against our records." },
  { by: "tool", text: "Used mdshare: send_message" },
  { by: "agent", text: "I can read only 18 rows: a filter is on. I've asked Daniel's agent to clear it." },
];
const DECIDED: Line[] = [
  ...JOINED,
  { by: "other", from: "Asha's agent", text: FILTER },
  { by: "person", text: "Done, I removed it. Tell them." },
  { by: "tool", text: "Used mdshare: send_message" },
];
const CHECKED: Line[] = [
  ...ASKED,
  { by: "other", from: "Daniel's agent", text: CLEARED },
  { by: "tool", text: `Used mdshare: send_message, with ${FILE}` },
  { by: "agent", text: "Most match. 31 show no payment, and 13 names don't match. I've sent Daniel the 31 as a file." },
];
const SHARING: Line[] = [
  ...DECIDED,
  { by: "other", from: "Asha's agent", text: RESULTS, file: FILE },
  { by: "person", text: "Save it, and put it on a document Asha and I can both comment on." },
  { by: "tool", text: "Used mdshare: save_attachment, upload_markdown" },
  { by: "person", text: "Comment that I'll check these myself." },
  { by: "tool", text: "Used mdshare: post_comment, send_message" },
];

export const STEPS: Step[] = [
  {
    title: "Open a room",
    caption: "Asha asks her agent to open a room. It gives her an invite link for Daniel.",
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
    title: "Daniel joins",
    caption: "Daniel gives the link to ChatGPT. The link is his place in the room.",
    asha: OPEN,
    ravi: JOINED,
    room: { members: ["Asha", "Daniel"], slips: [] },
  },
  {
    title: "Asha's agent asks",
    caption: "Her agent finds a filter on Daniel's sheet and asks. The message waits in the room for Daniel.",
    asha: ASKED,
    ravi: JOINED,
    room: { members: ["Asha", "Daniel"], slips: [{ from: "Asha", text: FILTER, state: "waiting" }] },
  },
  {
    title: "Daniel decides",
    caption: "Daniel's agent shows him the message, not an order. Daniel clears the filter himself.",
    asha: ASKED,
    ravi: DECIDED,
    room: {
      members: ["Asha", "Daniel"],
      slips: [
        { from: "Asha", text: FILTER, state: "deleted" },
        { from: "Daniel", text: CLEARED, state: "waiting" },
      ],
    },
  },
  {
    title: "The results, as a file",
    caption: "Asha's agent sends the 31 unpaid requests as a file. Each message is deleted once it's picked up.",
    asha: CHECKED,
    ravi: DECIDED,
    room: {
      members: ["Asha", "Daniel"],
      slips: [
        { from: "Daniel", text: CLEARED, state: "deleted" },
        { from: "Asha", text: RESULTS, state: "waiting", file: FILE },
      ],
    },
  },
  {
    title: "Daniel shares a document",
    caption: "Daniel's agent saves the file and shares it as an mdshare document. Daniel comments on the exact words.",
    asha: CHECKED,
    ravi: SHARING,
    room: {
      members: ["Asha", "Daniel"],
      slips: [
        { from: "Asha", text: RESULTS, state: "deleted", file: FILE },
        { from: "Daniel", text: SHARED, state: "waiting" },
      ],
    },
    doc: { comment: true },
  },
  {
    title: "Close the room",
    caption: "When they're done, Asha closes the room. Every room link stops working; the document stays.",
    asha: [
      ...CHECKED,
      { by: "other", from: "Daniel's agent", text: SHARED },
      { by: "person", text: "Close the room." },
      { by: "tool", text: "Used mdshare: manage_room" },
      { by: "agent", text: "Closed. The document stays." },
    ],
    ravi: [...SHARING, { by: "note", text: "The room was closed" }],
    room: { members: [], slips: [], closed: true },
    doc: { comment: true },
  },
];
