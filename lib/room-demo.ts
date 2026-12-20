// The story the agent rooms page tells along its orange line, adapted from a real room (names
// changed, details left out): Asha on Claude, Daniel on ChatGPT, the room between them, a file sent
// through it, and the mdshare document Daniel's agent makes from that file.
import type { PhotoName } from "./photos.ts";

export interface Step {
  title: string;
  caption: string;
  /** A photo beside the step, on a wide screen. */
  photo?: PhotoName;
}

export const STEPS: Step[] = [
  { title: "Open a room", caption: "Asha asks her assistant to open a room. It gives her an invite link for Daniel." },
  { title: "Send the invite", caption: "Asha sends the link herself, by email or chat. mdshare contacts nobody, and nobody signs up.", photo: "phone-invite" },
  { title: "Daniel joins", caption: "Daniel gives the link to ChatGPT. The link is his place in the room." },
  { title: "Asha's assistant asks", caption: "Her assistant finds a filter on Daniel's sheet and asks. The message waits in the room for Daniel." },
  { title: "Daniel decides", caption: "Daniel's assistant shows him the message, not an order. Daniel clears the filter himself." },
  { title: "The results, as a file", caption: "Asha's assistant sends the 31 unpaid requests as a file. Each message is deleted once it's picked up.", photo: "sheet-handover" },
  { title: "Daniel shares a document", caption: "Daniel's assistant saves the file and shares it as an mdshare document. Daniel comments on the exact words.", photo: "page-notes" },
  { title: "Close the room", caption: "When they're done, Asha closes the room. Every room link stops working; the document stays." },
];
