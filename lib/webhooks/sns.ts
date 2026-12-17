import { createVerify } from "node:crypto";
let cachedCert: { url: string; pem: string; expires: number } | null = null;
const allowedSnsHost = (host: string) => /^(sns\.[a-z0-9-]+\.amazonaws\.com|sns\.amazonaws\.com|sns\.[a-z0-9-]+\.amazonaws\.com\.cn)$/.test(host);
export async function validateSnsMessage(message: Record<string, unknown>) {
  const certUrl = new URL(String(message.SigningCertURL ?? ""));
  if (certUrl.protocol !== "https:" || !allowedSnsHost(certUrl.hostname) || certUrl.port || !/^\/SimpleNotificationService-[A-Za-z0-9_-]+\.pem$/.test(certUrl.pathname)) throw new Error("Untrusted SNS certificate URL");
  const version = String(message.SignatureVersion ?? "1");
  if (!["1", "2"].includes(version)) throw new Error("Unsupported SNS signature version");
  let pem: string;
  if (cachedCert?.url === certUrl.toString() && cachedCert.expires > Date.now()) pem = cachedCert.pem;
  else {
    const response = await fetch(certUrl, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error("Could not retrieve SNS signing certificate");
    pem = await response.text();
    if (!pem.includes("BEGIN CERTIFICATE") || pem.length > 20_000) throw new Error("Invalid SNS signing certificate");
    cachedCert = { url: certUrl.toString(), pem, expires: Date.now() + 3_600_000 };
  }
  const type = String(message.Type ?? "");
  const keys = type === "Notification" ? ["Message", "MessageId", ...(message.Subject ? ["Subject"] : []), "Timestamp", "TopicArn", "Type"] : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  const canonical = keys.map((key) => `${key}\n${String(message[key] ?? "")}\n`).join("");
  const verifier = createVerify(version === "1" ? "RSA-SHA1" : "RSA-SHA256");
  verifier.update(canonical); verifier.end();
  const signature = Buffer.from(String(message.Signature ?? ""), "base64");
  if (!signature.length || !verifier.verify(pem, signature)) throw new Error("SNS signature verification failed");
  return type;
}
