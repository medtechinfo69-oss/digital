import { Queue, DelayedError, type Job } from "bullmq";
import IORedis from "ioredis";

const globalForQueue = globalThis as unknown as { redis?: IORedis; queue?: Queue; inlineRuns?: Map<string, number> };
export function getRedis() {
  if (!process.env.REDIS_URL) throw new Error("REDIS_URL is required for the Redis-backed queue.");
  if (!globalForQueue.redis) globalForQueue.redis = new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null, tls: process.env.REDIS_URL.startsWith("rediss:") ? {} : undefined });
  return globalForQueue.redis;
}

type SendJobData = { recipientId: string };
type AddOptions = { jobId?: string; delay?: number };

// Inline fallback: when REDIS_URL is not configured (e.g. single-instance or
// serverless deployments without a Redis add-on), each queued job is executed in
// process with the exact same eligibility, suppression and consent checks. The
// BullMQ path is used automatically as soon as REDIS_URL is set.
async function runInlineJob(data: SendJobData, attempt = 0): Promise<void> {
  const { processCampaignRecipient } = await import("@/lib/sending/worker");
  let deferredUntil = 0;
  const shimJob = {
    data,
    opts: { attempts: 3 },
    attemptsMade: attempt,
    moveToDelayed: async (timestamp: number) => { deferredUntil = timestamp; },
  } as unknown as Job<SendJobData>;
  try {
    await processCampaignRecipient(shimJob);
  } catch (error) {
    const deferred = error instanceof DelayedError || (error instanceof Error && error.name === "DelayedError");
    if (deferred) {
      const wait = Math.max(0, deferredUntil - Date.now());
      if (wait <= 65_000 && attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 65_000) + 250));
        return runInlineJob(data, attempt + 1);
      }
      // Longer deferrals stay QUEUED and are picked up by the send sweep
      // (app/api/cron/send) or an external worker once it is available.
      return;
    }
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 2_000 * (attempt + 1)));
      return runInlineJob(data, attempt + 1);
    }
    const { prisma } = await import("@/lib/prisma");
    await prisma.campaignRecipient.updateMany({ where: { id: data.recipientId, status: "QUEUED" }, data: { status: "FAILED", errorCode: (error instanceof Error ? error.message : "send failed").slice(0, 255) } }).catch(() => {});
    throw error;
  }
}

export function getSendQueue(): { add(name: string, data: SendJobData, options?: AddOptions): Promise<unknown>; addBulk(jobs: Array<{ name: string; data: SendJobData; opts?: AddOptions }>): Promise<unknown> } {
  if (!process.env.REDIS_URL) {
    return {
      async add(_name: string, data: SendJobData, options?: AddOptions) {
        const delay = options?.delay ?? 0;
        if (delay > 0 && delay <= 65_000) {
          setTimeout(() => void runInlineJob(data).catch(() => {}), delay);
        } else if (delay <= 0) {
          await runInlineJob(data);
        }
        // Larger delays: the recipient stays QUEUED for the next sweep.
        return { id: options?.jobId ?? `inline-${data.recipientId}` };
      },
      async addBulk(jobs: Array<{ name: string; data: SendJobData; opts?: AddOptions }>) {
        const results = [];
        for (const job of jobs) results.push(await this.add(job.name, job.data, job.opts));
        return results;
      },
    };
  }
  if (!globalForQueue.queue) globalForQueue.queue = new Queue("prospectassur-campaign-send", { connection: getRedis(), defaultJobOptions: { attempts: 5, backoff: { type: "exponential", delay: 30_000 }, removeOnComplete: 2_000, removeOnFail: 10_000 } });
  return globalForQueue.queue;
}
