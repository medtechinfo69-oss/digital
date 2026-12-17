import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";

export type EmailPayload = { to: string; from: string; replyTo?: string; subject: string; html: string; text: string; unsubscribeUrl: string; campaignId: string; recipientId: string };
export type ProviderResult = { id: string };
export interface EmailProvider { send(payload: EmailPayload): Promise<ProviderResult> }

export class SesEmailProvider implements EmailProvider {
  private client: SESv2Client;
  constructor() {
    if (!process.env.AWS_REGION) throw new Error("AWS_REGION is required for SES v2.");
    this.client = new SESv2Client({ region: process.env.AWS_REGION });
  }
  async send(payload: EmailPayload): Promise<ProviderResult> {
    if (!payload.text.trim()) throw new Error("Plain-text email content is mandatory.");
    const result = await this.client.send(new SendEmailCommand({
      FromEmailAddress: payload.from,
      ReplyToAddresses: payload.replyTo ? [payload.replyTo] : undefined,
      Destination: { ToAddresses: [payload.to] },
      Content: { Simple: {
        Subject: { Data: payload.subject, Charset: "UTF-8" },
        Body: { Html: { Data: payload.html, Charset: "UTF-8" }, Text: { Data: payload.text, Charset: "UTF-8" } },
        Headers: [
          { Name: "List-Unsubscribe", Value: `<${payload.unsubscribeUrl}>` },
          { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
        ],
      } },
      ConfigurationSetName: process.env.SES_CONFIGURATION_SET,
      EmailTags: [{ Name: "source", Value: "prospectassur" }, { Name: "campaign_id", Value: payload.campaignId }, { Name: "recipient_id", Value: payload.recipientId }],
    }));
    if (!result.MessageId) throw new Error("SES accepted no message ID.");
    return { id: result.MessageId };
  }
}
export function getEmailProvider(): EmailProvider {
  if ((process.env.EMAIL_PROVIDER || "ses").toLowerCase() !== "ses") throw new Error("Unsupported e-mail provider. Configure the SES adapter.");
  return new SesEmailProvider();
}
