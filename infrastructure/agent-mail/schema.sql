CREATE TABLE IF NOT EXISTS inboxes (
  username TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS routing_probe (
  id INTEGER PRIMARY KEY CHECK(id=1),
  domain TEXT NOT NULL,
  received INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL,
  username TEXT NOT NULL REFERENCES inboxes(username),
  recipient TEXT NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  day TEXT NOT NULL,
  UNIQUE(username,id)
);
CREATE INDEX IF NOT EXISTS messages_inbox_sequence ON messages(username,sequence);
CREATE INDEX IF NOT EXISTS messages_day ON messages(day);

CREATE TABLE IF NOT EXISTS sends (
  id TEXT PRIMARY KEY, username TEXT NOT NULL, digest TEXT NOT NULL, day TEXT NOT NULL,
  state TEXT NOT NULL, receipt TEXT
);
