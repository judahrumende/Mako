-- Version 11 conversation and base Job tables, before sender/Delegation and
-- Work sessions. These match the historical CREATE TABLEs in 4be5a25.
INSERT INTO schema_version(version) VALUES (11);
CREATE TABLE chief_conversations (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, updatedAt INTEGER NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))
);
CREATE TABLE chief_messages (
  id TEXT PRIMARY KEY, conversationId TEXT NOT NULL REFERENCES chief_conversations(id),
  text TEXT NOT NULL, prompt TEXT NOT NULL, createdAt INTEGER NOT NULL, dispatchError TEXT, modelSelection TEXT
);
CREATE INDEX chief_messages_conversation ON chief_messages(conversationId,createdAt);
CREATE TABLE agent_jobs (
  id TEXT PRIMARY KEY,
  trigger TEXT NOT NULL CHECK (trigger IN ('operator', 'message', 'followup')),
  prompt TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'succeeded', 'failed', 'needs_review')),
  attempts INTEGER NOT NULL DEFAULT 0,
  claim TEXT,
  lease_until INTEGER,
  effect_started INTEGER NOT NULL DEFAULT 0,
  inbox_id TEXT UNIQUE REFERENCES inbox_messages(id),
  parent_id TEXT UNIQUE REFERENCES agent_jobs(id),
  output TEXT,
  error TEXT,
  CHECK ((state = 'running') = (claim IS NOT NULL AND lease_until IS NOT NULL))
);

INSERT INTO chief_conversations(id,title,updatedAt,archived) VALUES
  ('00000000-0000-0000-0000-000000000001','Saved active chat',5000,0),
  ('00000000-0000-0000-0000-000000000002','Saved archived chat',100,1);
INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt) VALUES
  ('00000000-0000-0000-0001-000000000001','00000000-0000-0000-0000-000000000001','Original question','Saved prompt',10),
  ('00000000-0000-0000-0001-000000000002','00000000-0000-0000-0000-000000000002','Archived question','Archived prompt',20);
INSERT INTO agent_jobs(id,trigger,prompt,due_at,state,attempts,output,error) VALUES
  ('chief-chat-00000000-0000-0000-0001-000000000001','operator','Saved prompt',10,'succeeded',1,'Exact saved answer',NULL),
  ('chief-chat-00000000-0000-0000-0001-000000000002','operator','Archived prompt',20,'failed',1,NULL,'Exact saved failure');
