import { Queue } from "bullmq";
import IORedis from "ioredis";

const globalForQueue = globalThis as unknown as { redis?: IORedis; queue?: Queue };
export function getRedis() {
  if (!process.env.REDIS_URL) throw new Error("REDIS_URL is required to queue campaign sends.");
  if (!globalForQueue.redis) globalForQueue.redis = new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null, tls: process.env.REDIS_URL.startsWith("rediss:") ? {} : undefined });
  return globalForQueue.redis;
}
export function getSendQueue() {
  if (!globalForQueue.queue) globalForQueue.queue = new Queue("prospectassur-campaign-send", { connection: getRedis(), defaultJobOptions: { attempts: 5, backoff: { type: "exponential", delay: 30_000 }, removeOnComplete: 2_000, removeOnFail: 10_000 } });
  return globalForQueue.queue;
}
