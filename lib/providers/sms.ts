export type SmsPayload = { to: string; from: string; body: string };
export type SmsResult = { id: string };
export interface SmsProvider { send(payload: SmsPayload): Promise<SmsResult>; getStatus(id: string): Promise<string>; parseWebhook(body: unknown): { id: string; status: string; to?: string; body?: string } }

export class TwilioSmsProvider implements SmsProvider {
  async send(payload: SmsPayload): Promise<SmsResult> {
    const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN;
    if (!sid || !token) throw new Error("Twilio credentials are not configured.");
    const appUrl = process.env.APP_URL;
    if (!appUrl?.startsWith("https://")) throw new Error("APP_URL HTTPS is required for delivery receipts.");
    const form = new URLSearchParams({ To: payload.to, From: payload.from, Body: payload.body, StatusCallback: `${appUrl.replace(/\/$/, "")}/api/webhooks/sms?provider=twilio` });
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, { method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" }, body: form });
    const data = await response.json() as { sid?: string; message?: string };
    if (!response.ok || !data.sid) throw new Error(`Twilio send failed (${response.status}): ${data.message ?? "unknown error"}`);
    return { id: data.sid };
  }
  async getStatus(id: string) { return `Status lookup requires signed Twilio API access for ${id}`; }
  parseWebhook(body: unknown) { const data = body as Record<string, string>; return { id: data.MessageSid ?? "", status: data.MessageStatus ?? "unknown", to: data.To, body: data.Body }; }
}

export class BrevoSmsProvider implements SmsProvider {
  async send(payload: SmsPayload): Promise<SmsResult> {
    const key = process.env.BREVO_API_KEY;
    if (!key) throw new Error("Brevo SMS API key is not configured.");
    const response = await fetch("https://api.brevo.com/v3/transactionalSMS/sms", { method: "POST", headers: { "api-key": key, "Content-Type": "application/json", accept: "application/json" }, body: JSON.stringify({ recipient: payload.to, sender: payload.from, content: payload.body, type: "marketing", tag: "prospectassur" }) });
    const data = await response.json() as { messageId?: string; message?: string };
    if (!response.ok || !data.messageId) throw new Error(`Brevo SMS send failed (${response.status}): ${data.message ?? "unknown error"}`);
    return { id: data.messageId };
  }
  async getStatus(id: string) { return `Status lookup requires Brevo DLR integration for ${id}`; }
  parseWebhook(body: unknown) { const data = body as Record<string, string>; return { id: data.messageId ?? "", status: data.event ?? "unknown", to: data.phoneNumber, body: data.text }; }
}
export function getSmsProvider(name: string): SmsProvider { if (name.toLowerCase() === "twilio") return new TwilioSmsProvider(); if (name.toLowerCase() === "brevo") return new BrevoSmsProvider(); throw new Error("SMS provider must be Twilio or Brevo."); }
