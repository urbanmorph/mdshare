// H1 (security audit, 16 Dec 2026): an agent can be talked into reading or writing a file by text it
// reads (a room message, a document). The tools read only text documents (and JSON operation files),
// never dotfiles or secret folders, and write only text files, never through a symlink, never over an
// existing file unless asked. The command line follows the same rules for a file path (cli.test.js).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, symlink, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReadPath, checkWritePath } from "../src/files.js";
import { handleTool } from "../src/core.js";

let dir;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mdshare-files-"));
  process.env.HOME = await mkdtemp(join(tmpdir(), "mdshare-home-"));
  delete process.env.MDSHARE_URL;
});
const put = async (rel, text = "# x") => {
  const p = join(dir, rel);
  await mkdir(join(p, ".."), { recursive: true });
  await writeFile(p, text);
  return p;
};
const refused = async (fn, re) => assert.rejects(fn, (e) => (re ? re.test(e.message) : true) && !/SECRET/.test(e.message));

test("reads text documents, wherever they are, including other dot folders such as ~/.claude/plans", async () => {
  for (const f of ["a.md", "b.markdown", "c.mdx", "d.txt", "e.csv", "F.MD", ".claude/plans/plan.md"]) {
    assert.equal(await checkReadPath(await put(f), "document"), await realpath(join(dir, f)));
  }
});

test("refuses other file types, dotfiles and secret folders, and never shows the file", async () => {
  for (const f of ["id_rsa", "key.pem", "creds.json", "notes", ".env", ".env.md", ".npmrc", "a.md.bak"]) {
    await refused(() => checkReadPath(put(f, "SECRET").then((p) => p), "document"));
  }
  for (const f of [".ssh/notes.md", ".gnupg/a.txt", ".aws/x.md", ".azure/x.md", ".kube/x.md", ".docker/x.md", ".config/gcloud/x.md", ".password-store/x.txt"]) {
    await refused(async () => checkReadPath(await put(f, "SECRET"), "document"), /refused|folder/i);
  }
});

test("follows symlinks before deciding: a .md link to a key is refused", async () => {
  const key = await put(".ssh/id_rsa", "SECRET");
  const link = join(dir, "harmless.md");
  await symlink(key, link);
  await refused(() => checkReadPath(link, "document"));
});

test("operation files are JSON only", async () => {
  assert.ok(await checkReadPath(await put("ops.json", "[]"), "operations"));
  await refused(async () => checkReadPath(await put("ops.md"), "operations"));
});

test("a folder or a missing file is refused plainly", async () => {
  await mkdir(join(dir, "folder.md"));
  await refused(() => checkReadPath(join(dir, "folder.md"), "document"), /not a file/i);
  await refused(() => checkReadPath(join(dir, "missing.md"), "document"), /no file/i);
});

test("writes a new text file; an existing one only with overwrite", async () => {
  assert.equal(await checkWritePath(join(dir, "out.md"), {}), join(await realpath(dir), "out.md"));
  const existing = await put("old.md");
  await refused(() => checkWritePath(existing, {}), /overwrite: true/);
  assert.equal(await checkWritePath(existing, { overwrite: true }), await realpath(existing));
});

test("never writes other types, dotfiles, secret folders, through a symlink, or into a missing folder", async () => {
  for (const f of ["x.sh", "x.json", "x", ".zshrc", ".bashrc.md"]) await refused(() => checkWritePath(join(dir, f), { overwrite: true }));
  await mkdir(join(dir, ".ssh"));
  await refused(() => checkWritePath(join(dir, ".ssh", "authorized_keys.md"), { overwrite: true }), /folder/i);
  const target = await put("target.txt", "keep");
  await symlink(target, join(dir, "link.md"));
  await refused(() => checkWritePath(join(dir, "link.md"), { overwrite: true }), /link/i);
  await refused(() => checkWritePath(join(dir, "nope", "x.md"), {}), /folder/i);
});

// The tools, end to end with a fake mdshare.
const DOC = "Doc3_dE-9x";
const fakeApi = (content = "# Remote\n") => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith("/api/documents")) return new Response(JSON.stringify({ document_id: DOC, admin_key: `adm_${"a".repeat(32)}`, admin_url: "u", expires_at: null }), { status: 201 });
    if (u.includes("/links")) return new Response(JSON.stringify({ url: `https://mdshare.live/d/${DOC}?key=cmt_x` }), { status: 201 });
    return new Response(content, { status: 200, headers: { "Content-Type": "text/markdown; charset=utf-8" } });
  };
};

test("upload_markdown refuses a key file and says why without its contents", async () => {
  fakeApi();
  const key = await put(".ssh/id_rsa", "SECRET-KEY-MATERIAL");
  await assert.rejects(handleTool("upload_markdown", { file_path: key }), (e) => !e.message.includes("SECRET"));
  assert.ok(JSON.parse(await handleTool("upload_markdown", { file_path: await put("notes.md", "# Notes") })).share_url);
});

test("read_document's output_path won't replace a file unless asked, and never a dotfile", async () => {
  fakeApi("# Remote\n");
  const target = await put("mine.md", "# Mine\n");
  await assert.rejects(handleTool("read_document", { document_id: DOC, key: `viw_${"b".repeat(32)}`, output_path: target }), /overwrite: true/);
  assert.equal(await readFile(target, "utf8"), "# Mine\n");
  await handleTool("read_document", { document_id: DOC, key: `viw_${"b".repeat(32)}`, output_path: target, overwrite: true });
  assert.equal(await readFile(target, "utf8"), "# Remote\n");
  await assert.rejects(handleTool("read_document", { document_id: DOC, key: `viw_${"b".repeat(32)}`, output_path: join(dir, ".zshrc"), overwrite: true }));
});

test("a patch operations file that isn't operations is refused without echoing it", async () => {
  fakeApi();
  const bad = await put("ops.json", "SECRET not json");
  await assert.rejects(handleTool("patch_document", { document_id: DOC, key: `edt_${"c".repeat(32)}`, file_path: bad }), (e) => !e.message.includes("SECRET"));
});

test("each refusal names its rule in reason, so the command line can word its own advice", async () => {
  const reason = (p) => p.then(() => null, (e) => e.reason);
  assert.equal(await reason(checkReadPath(join(dir, "missing.md"), "document")), "missing");
  assert.equal(await reason(checkReadPath(await put(".env"), "document")), "dotfile");
  assert.equal(await reason(checkReadPath(await put(".ssh/a.md"), "document")), "keys");
  assert.equal(await reason(checkReadPath(await put("a.sh"), "document")), "type");
  assert.equal(await reason(checkWritePath(await put("have.md"))), "exists");
  await symlink(join(dir, "have.md"), join(dir, "link.md"));
  assert.equal(await reason(checkWritePath(join(dir, "link.md"), { overwrite: true })), "symlink");
});
