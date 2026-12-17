import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import type { PoolConfig } from "pg";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };
function getClient() {
  if (!globalForPrisma.prisma) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not configured.");
    // Serverless-safe pool (Supabase guidance): tiny pool, TLS without CA pinning,
    // no named prepared statements (works with the shared pooler in either mode).
    globalForPrisma.prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString, max: 2, connectionTimeoutMillis: 10_000, ssl: { rejectUnauthorized: false }, prepareThreshold: 0 } as PoolConfig),
    });
  }
  return globalForPrisma.prisma;
}
// Defer initialization until the first DB operation. This keeps public routes and
// build-time rendering independent from a running database connection.
export const prisma = new Proxy({} as PrismaClient, {
  get(_target, property) {
    const client = getClient();
    const value = Reflect.get(client, property, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
});
