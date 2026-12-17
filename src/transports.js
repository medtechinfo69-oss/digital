/* ------------------------------------------------------------------ *
 *  Couche transport — un adaptateur par fournisseur.
 *  Par défaut : mode "mock" (aucun envoi réel, tout est simulé).
 *  Passer en réel via variables d'environnement, sans changer le moteur.
 * ------------------------------------------------------------------ */

const MODE = process.env.MAIL_TRANSPORT || 'mock';
const SMS_MODE = process.env.SMS_PROVIDER || 'mock';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function smtpSend(opts) {
  const { smtpSendMail } = await import('./smtp.js');
  return smtpSendMail({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: opts.sender.identity,
    fromName: process.env.MAIL_FROM_NAME || 'Comparatif Mutuelle',
    to: opts.to,
    subject: opts.subject,
    html: opts.html,
    text: opts.text,
    headers: opts.headers,
    messageId: opts.messageId,
    egressIp: opts.sender.egress_ip,
  });
}

export const transport = {
  mode: { email: MODE, sms: SMS_MODE },

  async sendEmail(opts) {
    if (MODE === 'smtp') {
      const r = await smtpSend(opts);
      return { ok: true, egressIp: opts.sender.egress_ip, providerMessageId: r.id };
    }
    await sleep(4 + Math.random() * 12); // latence réseau simulée
    if (process.env.LOG_MOCK === '1') {
      console.log(`[mail:mock] ${opts.sender.identity} → ${opts.to} (ip ${opts.sender.egress_ip})`);
    }
    return { ok: true, egressIp: opts.sender.egress_ip, providerMessageId: `mock-${opts.messageId}` };
  },

  async sendSms(opts) {
    if (SMS_MODE === 'twilio') {
      const sid = process.env.TWILIO_ACCOUNT_SID;
      const token = process.env.TWILIO_AUTH_TOKEN;
      const body = new URLSearchParams({ To: opts.to, From: opts.sender.identity, Body: opts.body });
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || `twilio_${res.status}`);
      return { ok: true, providerMessageId: data.sid };
    }
    if (SMS_MODE === 'http') {
      const res = await fetch(process.env.SMS_HTTP_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.SMS_HTTP_TOKEN || ''}`,
        },
        body: JSON.stringify({ from: opts.sender.identity, to: opts.to, text: opts.body }),
      });
      if (!res.ok) throw new Error(`gateway_http_${res.status}`);
      return { ok: true, providerMessageId: (await res.json().catch(() => ({}))).id || 'http' };
    }
    await sleep(3 + Math.random() * 10);
    return { ok: true, providerMessageId: `mock-sms-${Date.now()}` };
  },
};
