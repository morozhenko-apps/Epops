ALTER TABLE real_messages ADD COLUMN album INTEGER NOT NULL DEFAULT 0
  CHECK(album IN (0,1) AND (album=0 OR kind='message'));
CREATE TABLE real_album_groups (
  group_id TEXT PRIMARY KEY NOT NULL CHECK(length(group_id)=36),
  event_id TEXT NOT NULL UNIQUE CHECK(length(event_id)=36),
  group_tag TEXT NOT NULL CHECK(length(group_tag)=64),
  bot_id INTEGER NOT NULL CHECK(bot_id BETWEEN 1 AND 9007199254740991),
  part INTEGER NOT NULL CHECK(part BETWEEN 1 AND 10),
  accepted_at_ms INTEGER NOT NULL,
  due_at_ms INTEGER NOT NULL CHECK(due_at_ms>=accepted_at_ms AND due_at_ms<=accepted_at_ms+8000),
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms=accepted_at_ms+86400000),
  purge_at_ms INTEGER NOT NULL CHECK(purge_at_ms BETWEEN accepted_at_ms+604800000 AND accepted_at_ms+604808000),
  member_count INTEGER NOT NULL DEFAULT 0 CHECK(member_count BETWEEN 0 AND 10),
  state TEXT NOT NULL DEFAULT 'collecting' CHECK(state IN ('collecting','closed','expired')),
  UNIQUE(group_tag,part)
);
CREATE INDEX real_album_groups_due ON real_album_groups(state,due_at_ms);
CREATE INDEX real_album_groups_expiry ON real_album_groups(state,expires_at_ms);
CREATE INDEX real_album_groups_purge ON real_album_groups(purge_at_ms);
CREATE TABLE real_album_members (
  member_id TEXT PRIMARY KEY NOT NULL CHECK(length(member_id)=36),
  group_id TEXT NOT NULL REFERENCES real_album_groups(group_id) ON DELETE CASCADE,
  group_tag TEXT NOT NULL CHECK(length(group_tag)=64),
  bot_id INTEGER NOT NULL,
  update_id INTEGER NOT NULL CHECK(update_id BETWEEN 0 AND 9007199254740991),
  member_tag TEXT NOT NULL CHECK(length(member_tag)=64),
  sealed TEXT,
  UNIQUE(bot_id,update_id),
  UNIQUE(member_tag)
);
CREATE INDEX real_album_members_group ON real_album_members(group_id);
CREATE INDEX real_album_members_tag ON real_album_members(group_tag);
