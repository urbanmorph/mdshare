-- Reports from readers (lib/report.ts). A reader with a view, comment or edit link reports a
-- document; after 3 different reporters who passed the Turnstile check, the document is hidden
-- from every link but its admin link until mdshare reviews it (scripts/reports.mjs).
--
-- reporter is a salted hash of the reporter's IP and the document's id: one person counts once
-- per document, and the same person can't be matched across documents. No IP is stored.
-- Reports go with their document (ON DELETE CASCADE): deleted, expired or restored after review.
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  reporter TEXT NOT NULL,
  reason TEXT NOT NULL,       -- spam | phishing | malware | illegal | other
  note TEXT,                  -- optional, up to 500 characters
  verified INTEGER NOT NULL,  -- 1 when the reporter passed the Turnstile check; only these hide
  created_at TEXT NOT NULL,   -- ISO time
  UNIQUE (document_id, reporter)
);
CREATE INDEX IF NOT EXISTS reports_document ON reports (document_id);

-- When readers' reports hid the document (ISO time); NULL while it is visible.
ALTER TABLE documents ADD COLUMN hidden_at TEXT;

-- For documents made in a browser: the Turnstile check's result ('pass', 'fail' or 'none').
-- NULL for documents made through the API, MCP server, command line or plugins.
ALTER TABLE documents ADD COLUMN bot_check TEXT;
