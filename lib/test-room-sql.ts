// The Durable Object SQL API (ctx.storage.sql.exec(...).toArray()) over real SQLite, for tests.
import { DatabaseSync } from "node:sqlite";
import type { Sql } from "./room.ts";

export function sqlite(d = new DatabaseSync(":memory:")): Sql {
  return {
    exec(query: string, ...b: unknown[]) {
      // exec() runs a script (the schema); prepare() runs one statement with bindings
      if (b.length === 0 && query.trim().split(";").filter((s) => s.trim()).length > 1) {
        d.exec(query);
        return { toArray: () => [] };
      }
      const rows = d.prepare(query).all(...(b as never[]));
      return { toArray: () => rows };
    },
  };
}
