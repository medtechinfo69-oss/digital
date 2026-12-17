import { startSendWorker } from "@/lib/sending/worker";
const worker = startSendWorker();
console.log("ProspectAssur send worker started.");
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, async () => { await worker.close(); process.exit(0); });
