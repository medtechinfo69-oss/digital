/* Client SMTP minimal (net/tls, STARTTLS implicite ou explicite, AUTH PLAIN/LOGIN).
   Volontairement sans dépendance : suffisant pour relayer sur un MTA / relais Brevo,
   SES, Postmark… Pour Gmail/Outlook (OAuth2) ou un vrai MTA, préférer nodemailer. */
import net from 'node:net';
import tls from 'node:tls';
import { randomUUID } from 'node:crypto';

class Session {
  constructor(socket, onLine) {
    this.socket = socket;
    this.buf = '';
    this.lines = [];
    this.waiters = [];
    this.onLine = onLine;
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      this.buf += chunk;
      let i;
      while ((i = this.buf.indexOf('\r\n')) !== -1) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 2);
        this.lines.push(line);
        this.onLine?.(line);
      }
    });
  }

  // Attend une réponse SMTP complète (gère les réponses multi-lignes "250-...")
  reply(timeout = 15000) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const tryResolve = () => {
        let idx = -1;
        for (let i = 0; i < this.lines.length; i++) {
          if (/^\d{3} /.test(this.lines[i])) { idx = i; break; }
        }
        if (idx !== -1) {
          const code = Number(this.lines[idx].slice(0, 3));
          const text = this.lines.slice(0, idx + 1).join('\n');
          this.lines = this.lines.slice(idx + 1);
          return resolve({ code, text });
        }
        if (Date.now() - started > timeout) reject(new Error('smtp_timeout'));
        else setTimeout(tryResolve, 20);
      };
      tryResolve();
    });
  }

  write(data) { this.socket.write(data); }

  async cmd(data, expect = [2]) {
    if (data !== null) this.write(data + '\r\n');
    const r = await this.reply();
    if (!expect.some((e) => String(r.code).startsWith(String(e)))) {
      throw new Error(`smtp_${r.code}: ${r.text.split('\n').pop()}`);
    }
    return r;
  }

  close() { try { this.socket.end(); } catch { /* noop */ } }
}

function b64(s) { return Buffer.from(s, 'utf8').toString('base64'); }

export async function smtpSendMail({ host, port = 587, user, pass, from, fromName, to, subject, html, text, headers = {}, messageId, egressIp }) {
  if (!host) throw new Error('SMTP_HOST manquant');
  const implicitTls = port === 465;
  const socket = implicitTls
    ? tls.connect({ host, port, servername: host })
    : net.connect({ host, port });

  await new Promise((res, rej) => {
    socket.once(implicitTls ? 'secureConnect' : 'connect', res);
    socket.once('error', rej);
  });

  let session = new Session(socket);
  await session.reply(); // 220
  let s = session;

  const greeting = await s.cmd('EHLO delivra.local');
  const caps = greeting.text.toUpperCase();

  if (!implicitTls && caps.includes('STARTTLS') && process.env.SMTP_TLS !== '0') {
    await s.cmd('STARTTLS');
    socket.removeAllListeners('data');
    const secured = await new Promise((res, rej) => {
      const t = tls.connect({ socket, servername: host }, () => res(t));
      t.once('error', rej);
    });
    s = new Session(secured);
    await s.cmd('EHLO delivra.local');
  }

  if (user && pass) {
    if (caps.includes('AUTH') && /LOGIN/.test(caps) && !/PLAIN/.test(caps)) {
      await s.cmd('AUTH LOGIN', [3]);
      await s.cmd(b64(user), [3]);
      await s.cmd(b64(pass), [2]);
    } else {
      await s.cmd(`AUTH PLAIN ${b64(`\0${user}\0${pass}`)}`, [2]);
    }
  }

  await s.cmd(`MAIL FROM:<${from}>`, [2]);
  await s.cmd(`RCPT TO:<${to}>`, [2, 25]);

  const id = messageId || randomUUID();
  const boundary = `--=_delivra_${randomUUID()}`;
  const date = new Date().toUTCString();
  const headerLines = [
    `From: ${fromName ? `"${fromName}" ` : ''}<${from}>`,
    `To: <${to}>`,
    `Subject: =?UTF-8?B?${b64(subject || '')}?=`,
    `Date: ${date}`,
    `Message-ID: <${id}@delivra.local>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ...Object.entries(headers || {}).map(([k, v]) => `${k}: ${v}`),
    egressIp ? `X-Egress-IP: ${egressIp}` : null,
  ].filter(Boolean);

  const bodyText = (text || '').replace(/\r?\n/g, '\r\n');
  const bodyHtml = (html || '').replace(/\r?\n/g, '\r\n');
  const payload = [
    ...headerLines,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    bodyText,
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    bodyHtml,
    `--${boundary}--`,
    '',
  ].join('\r\n');

  await s.cmd('DATA', [3]);
  s.write(payload.replace(/\r\n\./g, '\r\n..') + '\r\n.\r\n');
  const done = await s.reply();
  if (!String(done.code).startsWith('2')) throw new Error(`smtp_data_${done.code}`);
  await s.cmd('QUIT', [2]).catch(() => {});
  s.close();
  return { id };
}

/* Sink de test local : `node src/smtp.js --sink 2525` */
if (process.argv[2] === '--sink') {
  const p = Number(process.argv[3] || 2525);
  net.createServer((sock) => {
    sock.setEncoding('utf8');
    sock.write('220 sink.local ESMTP\r\n');
    let data = false;
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk;
      if (data) {
        if (buf.includes('\r\n.\r\n')) {
          console.log('--- message reçu ---\n' + buf.split('\r\n.\r\n')[0]);
          sock.write('250 2.0.0 OK queued\r\n');
          data = false; buf = '';
        }
        return;
      }
      const lines = buf.split('\r\n'); buf = lines.pop();
      for (const line of lines) {
        const c = line.slice(0, 4).toUpperCase();
        if (c === 'EHLO' || c === 'HELO') sock.write('250-sink.local\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE 10485760\r\n');
        else if (c === 'AUTH') { if (line.toUpperCase().startsWith('AUTH PLAIN')) sock.write('235 2.7.0 OK\r\n'); else sock.write('334 VXNlcm5hbWU6\r\n'); }
        else if (c === 'MAIL' || c === 'RCPT' || c === 'RSET' || c === 'NOOP') sock.write('250 2.1.0 OK\r\n');
        else if (c === 'DATA') { sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); data = true; }
        else if (c === 'QUIT') { sock.write('221 Bye\r\n'); sock.end(); }
        else sock.write('250 OK\r\n');
      }
    });
  }).listen(p, '127.0.0.1', () => console.log(`sink SMTP sur 127.0.0.1:${p}`));
}
