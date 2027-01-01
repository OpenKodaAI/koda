import type { Migration } from './types';

export const skillsInit: Migration = {
  id: '20261222000300_skills_init',
  sql: `
CREATE TABLE skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 48),
  scope TEXT NOT NULL CHECK(scope IN ('built-in','global','agent')),
  agent_id TEXT REFERENCES agents(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK(source IN ('built-in','custom','imported')),
  current_version INTEGER NOT NULL DEFAULT 1 CHECK(current_version > 0),
  scripts_trusted INTEGER NOT NULL DEFAULT 0 CHECK(scripts_trusted IN (0,1)),
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','pending','deleted')),
  deleted_at INTEGER,
  origin TEXT CHECK(json_valid(origin)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK((scope='agent') = (agent_id IS NOT NULL)),
  CHECK((scope='built-in') = (source='built-in'))
) STRICT;
CREATE INDEX ix_skills_name ON skills(name,state);
CREATE INDEX ix_skills_agent ON skills(agent_id,state);
CREATE TABLE skill_versions (
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK(version > 0),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 80),
  description TEXT NOT NULL CHECK(length(description) BETWEEN 12 AND 1024),
  instructions TEXT NOT NULL CHECK(length(instructions) <= 100000),
  tools TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tools)),
  files TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(files)),
  frontmatter_extra TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(frontmatter_extra)),
  author TEXT NOT NULL CHECK(author IN ('user','agent','import','external','built-in')),
  run_id TEXT,
  tainted INTEGER NOT NULL DEFAULT 0 CHECK(tainted IN (0,1)),
  note TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(skill_id,version)
) STRICT;
CREATE TABLE agent_disabled_skills (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  PRIMARY KEY(agent_id,skill_id)
) STRICT;
CREATE TABLE skill_materializations (
  root TEXT NOT NULL,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  dir TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  tree_hash TEXT NOT NULL,
  ref_count INTEGER NOT NULL DEFAULT 0 CHECK(ref_count >= 0),
  written_at INTEGER NOT NULL,
  PRIMARY KEY(root,skill_id)
) STRICT;

CREATE VIRTUAL TABLE skills_fts USING fts5(
  skill_id UNINDEXED, title, description, name, tokenize='unicode61 remove_diacritics 2', prefix='2 3'
);
CREATE TRIGGER skills_fts_version AFTER INSERT ON skill_versions BEGIN
  INSERT INTO skills_fts(skill_id,title,description,name)
    SELECT id,new.title,new.description,name FROM skills
    WHERE id=new.skill_id AND current_version=new.version AND state='active';
END;
CREATE TRIGGER skills_fts_current AFTER UPDATE OF name,current_version,state ON skills BEGIN
  DELETE FROM skills_fts WHERE skill_id=old.id;
  INSERT INTO skills_fts(skill_id,title,description,name)
    SELECT new.id,title,description,new.name FROM skill_versions
    WHERE skill_id=new.id AND version=new.current_version AND new.state='active';
END;
CREATE TRIGGER skills_fts_delete AFTER DELETE ON skills BEGIN
  DELETE FROM skills_fts WHERE skill_id=old.id;
END;
`,
};
