CREATE TABLE blackboard_revision (
  namespace TEXT PRIMARY KEY,
  revision TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE blackboard_files (
  namespace TEXT NOT NULL,
  filename TEXT NOT NULL,
  part INTEGER NOT NULL,
  contents TEXT NOT NULL,
  PRIMARY KEY (namespace, filename, part)
);
