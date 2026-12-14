// mdshare stores text: images show only as https links. The server says when an upload's images
// can't show (image_note); the tools pass that on and say so up front in their descriptions.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleTool, TOOLS, SERVER_INSTRUCTIONS } from "../src/core.js";

const NOTE = "1 image can't be shown: mdshare stores text...";

beforeEach(async () => {
  process.env.HOME = await mkdtemp(join(tmpdir(), "mdshare-img-"));
  delete process.env.MDSHARE_URL;
});

test("upload_markdown passes on the server's image_note", async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith("/api/documents"))
      return new Response(JSON.stringify({ document_id: "Doc3_dE-9x", admin_key: `adm_${"a".repeat(32)}`, admin_url: "https://mdshare.live/d/Doc3_dE-9x?key=x", expires_at: null, image_note: NOTE }), { status: 201 });
    return new Response(JSON.stringify({ url: "https://mdshare.live/d/Doc3_dE-9x?key=cmt_x" }), { status: 201 });
  };
  const out = JSON.parse(await handleTool("upload_markdown", { content: "# T\n\n![x](./a.png)" }));
  assert.equal(out.image_note, NOTE);
});

test("upload_markdown says nothing about images when they're fine", async () => {
  globalThis.fetch = async (url) =>
    String(url).endsWith("/api/documents")
      ? new Response(JSON.stringify({ document_id: "Doc3_dE-9x", admin_key: `adm_${"a".repeat(32)}`, admin_url: "u", expires_at: null }), { status: 201 })
      : new Response(JSON.stringify({ url: "s" }), { status: 201 });
  const out = JSON.parse(await handleTool("upload_markdown", { content: "# T" }));
  assert.equal("image_note" in out, false);
});

test("the tools tell agents up front: images only as https links", () => {
  for (const name of ["upload_markdown", "update_document"]) {
    assert.match(TOOLS.find((t) => t.name === name).description, /image.*https:\/\//i, name);
  }
  assert.match(SERVER_INSTRUCTIONS, /image.*https:\/\//i);
});
