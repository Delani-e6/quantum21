import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

export const pool =
  globalForDb.__arenaNextJsPostgresqlPool ??
  new Pool({
    connectionString: databaseUrl,
    // Small, bounded pool: avoids connection storms from parallel market/agent
    // requests and lets idle clients exit instead of lingering.
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    maxUses: 7_500,
  });

// Never crash the server on an idle-client error; log once per process.
if (!(globalForDb.__arenaNextJsPostgresqlPool as unknown as { __talonErrHook?: boolean } | undefined)?.__talonErrHook) {
  (pool as unknown as { __talonErrHook?: boolean }).__talonErrHook = true;
  pool.on("error", (err) => console.error("[db] idle client error:", err.message));
}

if (process.env.NODE_ENV !== "production") {
  globalForDb.__arenaNextJsPostgresqlPool = pool;
}

export const db = drizzle(pool);
