import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
export function rateKey(namespace:string, value:string) { return `${namespace}:${createHash("sha256").update(value).digest("hex")}`; }
export async function consumeRateLimit(key:string, limit:number, windowSeconds:number) {
  const result = await prisma.$queryRaw<Array<{allowed:boolean}>>`
    INSERT INTO "rate_limit_buckets" ("key", "windowStartedAt", "count", "updatedAt")
    VALUES (${key}, CURRENT_TIMESTAMP, 1, CURRENT_TIMESTAMP)
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "rate_limit_buckets"."windowStartedAt" <= CURRENT_TIMESTAMP - (${windowSeconds} * INTERVAL '1 second') THEN 1 ELSE "rate_limit_buckets"."count" + 1 END,
      "windowStartedAt" = CASE WHEN "rate_limit_buckets"."windowStartedAt" <= CURRENT_TIMESTAMP - (${windowSeconds} * INTERVAL '1 second') THEN CURRENT_TIMESTAMP ELSE "rate_limit_buckets"."windowStartedAt" END,
      "updatedAt" = CURRENT_TIMESTAMP
    RETURNING "count" <= ${limit} AS allowed
  `;
  return result[0]?.allowed === true;
}
