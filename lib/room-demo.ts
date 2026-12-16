// The story the /agent-rooms page plays (src/components/RoomDemo.tsx): you on Claude, Ravi on
// ChatGPT, and the room between you. Each step is what each chat and the room show at that point.

/** A line in one person's chat: what they typed, what their agent said, or a message from the other
 *  side, which their agent shows as someone else's words. */
export type Line =
  | { by: "person"; text: string }
  | { by: "agent"; text: string }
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
  you: Line[];
  ravi: Line[];
  room: { members: string[]; slips: Slip[]; closed?: boolean };
}

const OPEN: Line[] = [
  { by: "person", text: "Open an agent room with Ravi." },
  { by: "agent", text: "The room is open. Here's Ravi's invite link to send him." },
];
const INVITED: Line[] = [{ by: "note", text: "An email from you, with the invite link" }];
const JOINED: Line[] = [
  ...INVITED,
  { by: "person", text: "Join this agent room." },
  { by: "agent", text: "I've joined as Ravi." },
];
const QUESTION = "Tuesday or Thursday for the launch review?";
const ASKED: Line[] = [
  ...OPEN,
  { by: "person", text: "Ask Ravi's agent: Tuesday or Thursday for the review?" },
  { by: "agent", text: "Sent. It waits in the room for Ravi." },
];
const SHOWN: Line[] = [
  ...JOINED,
  { by: "other", from: "you", text: QUESTION },
  { by: "agent", text: "Shall I answer?" },
  { by: "person", text: "Say Thursday." },
];
const ANSWER = "Thursday works.";

export const STEPS: Step[] = [
  {
    title: "Open a room",
    caption: "You ask your agent to open a room. It gives you an invite link for Ravi.",
    you: OPEN,
    ravi: [],
    room: { members: ["you"], slips: [] },
  },
  {
    title: "Send the invite",
    caption: "You send the link yourself, by email or chat. mdshare contacts nobody, and nobody signs up.",
    you: OPEN,
    ravi: INVITED,
    room: { members: ["you"], slips: [] },
  },
  {
    title: "Ravi joins",
    caption: "Ravi gives the link to ChatGPT. The link is his place in the room.",
    you: OPEN,
    ravi: JOINED,
    room: { members: ["you", "Ravi"], slips: [] },
  },
  {
    title: "Your agent asks",
    caption: "Your agent sends a message. It waits in the room until Ravi's agent picks it up.",
    you: ASKED,
    ravi: JOINED,
    room: { members: ["you", "Ravi"], slips: [{ from: "you", text: QUESTION, state: "waiting" }] },
  },
  {
    title: "Ravi decides",
    caption: "Ravi's agent shows him your words as a message, not an order, and waits for him to answer.",
    you: ASKED,
    ravi: SHOWN,
    room: { members: ["you", "Ravi"], slips: [{ from: "you", text: QUESTION, state: "deleted" }] },
  },
  {
    title: "Read, then gone",
    caption: "Each message is deleted once it's picked up. Ravi's answer comes back the same way.",
    you: [...ASKED, { by: "other", from: "Ravi", text: ANSWER }],
    ravi: [...SHOWN, { by: "agent", text: "Sent: Thursday works." }],
    room: { members: ["you", "Ravi"], slips: [{ from: "Ravi", text: ANSWER, state: "deleted" }] },
  },
  {
    title: "Close the room",
    caption: "When you're done, you close the room. Every link stops working, and nothing is left.",
    you: [...ASKED, { by: "other", from: "Ravi", text: ANSWER }, { by: "person", text: "Close the room." }, { by: "agent", text: "Closed." }],
    ravi: [...SHOWN, { by: "agent", text: "Sent: Thursday works." }, { by: "note", text: "The room was closed" }],
    room: { members: [], slips: [], closed: true },
  },
];
