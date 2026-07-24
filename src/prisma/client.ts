import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import dotenv from "dotenv";

dotenv.config();

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is not set");
}

/**
 * Supabase direct host (db.<ref>.supabase.co) is often IPv6-only.
 * On IPv4-only networks use the Session pooler URL from Supabase → Connect.
 * SSL rejectUnauthorized:false is required for many Node + Supabase setups.
 */
const pool = new Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 30_000,
  idleTimeoutMillis: 30_000,
  max: 10,
});

pool.on("error", (err) => {
  console.error("Unexpected PostgreSQL pool error:", err.message);
});

const adapter = new PrismaPg(pool);

export const prisma = new PrismaClient({
  adapter,
});
