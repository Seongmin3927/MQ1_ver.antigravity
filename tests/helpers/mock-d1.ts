import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { D1Database, D1PreparedStatement, D1Result } from "@cloudflare/workers-types";

interface BoundStmt {
  sql: string;
  params: unknown[];
}

export interface MockD1Handle {
  d1: D1Database;
  raw: DatabaseSync;
  close: () => void;
}

function toSqlParams(params: unknown[]): Array<null | number | bigint | string | Uint8Array> {
  return params.map((v) => {
    if (v === undefined || v === null) return null;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v === "number" || typeof v === "bigint" || typeof v === "string") return v;
    if (v instanceof Uint8Array) return v;
    return String(v);
  });
}

function createPrepared(raw: DatabaseSync, sql: string, params: unknown[] = []): D1PreparedStatement & { _meta: BoundStmt } {
  const bound: BoundStmt = { sql, params };

  const stmtObj = {
    _meta: bound,
    bind(...values: unknown[]) {
      return createPrepared(raw, sql, values);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const stmt = raw.prepare(sql);
      const row = stmt.get(...toSqlParams(params)) as Record<string, unknown> | undefined;
      if (!row) return null;
      const cloned = { ...row };
      if (colName !== undefined) {
        return (colName in cloned ? cloned[colName] : null) as T | null;
      }
      return cloned as T;
    },
    async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      const stmt = raw.prepare(sql);
      const info = stmt.run(...toSqlParams(params));
      return {
        results: [] as T[],
        success: true,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: 0,
          rows_written: Number(info.changes ?? 0),
          last_row_id: Number(info.lastInsertRowid ?? 0),
          changed_db: Number(info.changes ?? 0) > 0,
          changes: Number(info.changes ?? 0),
        },
      };
    },
    async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      const stmt = raw.prepare(sql);
      const rows = (stmt.all(...toSqlParams(params)) as Array<Record<string, unknown>>).map((r) => ({ ...r }));
      return {
        results: rows as T[],
        success: true,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: rows.length,
          rows_written: 0,
          last_row_id: 0,
          changed_db: false,
          changes: 0,
        },
      };
    },
    async raw<T = unknown[]>(): Promise<T[]> {
      const stmt = raw.prepare(sql);
      const rows = stmt.all(...toSqlParams(params)) as Array<Record<string, unknown>>;
      return rows.map((r) => Object.values(r)) as T[];
    },
  };

  return stmtObj as unknown as D1PreparedStatement & { _meta: BoundStmt };
}

export function createMockD1(dbPath: string = ":memory:"): MockD1Handle {
  const raw = new DatabaseSync(dbPath);
  raw.exec("PRAGMA foreign_keys = ON;");

  const schemaPath = path.resolve(process.cwd(), "DB", "schema.sql");
  const schemaSql = fs.readFileSync(schemaPath, "utf8");
  raw.exec(schemaSql);

  const d1 = {
    prepare(query: string) {
      return createPrepared(raw, query, []);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<Array<D1Result<T>>> {
      raw.exec("BEGIN");
      try {
        const results: Array<D1Result<T>> = [];
        for (const s of statements) {
          const meta = (s as unknown as { _meta?: BoundStmt })._meta;
          if (!meta) {
            throw new Error("MockD1 batch statement missing bound metadata");
          }
          const isSelect = /^\s*(SELECT|WITH|PRAGMA)\b/i.test(meta.sql);
          if (isSelect) {
            results.push(await createPrepared(raw, meta.sql, meta.params).all<T>());
          } else {
            results.push(await createPrepared(raw, meta.sql, meta.params).run<T>());
          }
        }
        raw.exec("COMMIT");
        return results;
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(query: string) {
      raw.exec(query);
      return { count: 1, duration: 0 };
    },
    async dump(): Promise<ArrayBuffer> {
      return new ArrayBuffer(0);
    },
    withSession() {
      return d1;
    },
  } as unknown as D1Database;

  return {
    d1,
    raw,
    close: () => raw.close(),
  };
}
