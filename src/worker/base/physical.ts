import { revisionColumns } from "./history";

// Both normal schema edits and logical restores use these definitions. Never
// execute a CREATE statement supplied by an archive.
export function createPhysicalTable(sql: SqlStorage, name: string) {
  if (/^t_[1-9]\d*$/.test(name)) {
    sql.exec(`CREATE TABLE ${name} (id INTEGER PRIMARY KEY AUTOINCREMENT, ord TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT, updated_by TEXT, ${revisionColumns})`);
    sql.exec(`CREATE INDEX ${name}_ord ON ${name} (ord)`);
  } else if (/^l_[1-9]\d*$/.test(name)) {
    sql.exec(`CREATE TABLE ${name} (a INTEGER NOT NULL, b INTEGER NOT NULL, PRIMARY KEY (a, b)) WITHOUT ROWID`);
    sql.exec(`CREATE INDEX ${name}_b ON ${name} (b, a)`);
  } else if (/^k_[A-Za-z0-9_]{3,40}$/.test(name)) {
    sql.exec(`CREATE TABLE ${name} (v TEXT NOT NULL, id INTEGER NOT NULL)`);
    sql.exec(`CREATE INDEX ${name}_v ON ${name} (v, id)`);
    sql.exec(`CREATE INDEX ${name}_id ON ${name} (id)`);
  } else {
    throw new Error("Invalid physical table name");
  }
}
