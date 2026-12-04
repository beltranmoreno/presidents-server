// db/pool.js
// One shared Postgres pool. Accounts, stats and friends are only enabled when
// DATABASE_URL is set; without it the server still runs games as before.
const { Pool } = require("pg");

let pool = null;

function getPool() {
  if (!process.env.DATABASE_URL) return null;
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      // Railway's private network doesn't use TLS; its public URL does.
      ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined,
      max: Number(process.env.DATABASE_POOL_MAX) || 10,
    });
  }
  return pool;
}

module.exports = { getPool };
