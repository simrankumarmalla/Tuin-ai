const net = require("net");
const tls = require("tls");

function getSmtpConfig() {
  const user = String(process.env.TUIN_SMTP_USER || process.env.SMTP_USER || "").trim();
  const pass = String(process.env.TUIN_SMTP_PASS || process.env.SMTP_PASS || "").trim();
  const host = String(
    process.env.TUIN_SMTP_HOST || process.env.SMTP_HOST || (user ? "smtp.gmail.com" : "")
  ).trim();
  const portRaw = String(process.env.TUIN_SMTP_PORT || process.env.SMTP_PORT || "465").trim();
  const port = parseInt(portRaw, 10) || 465;
  const from = String(process.env.TUIN_SMTP_FROM || process.env.SMTP_FROM || user).trim();
  const modeRaw = String(process.env.TUIN_SMTP_SECURE || "").trim().toLowerCase();
  const security =
    modeRaw === "plain" || modeRaw === "false"
      ? "plain"
      : modeRaw === "starttls"
        ? "starttls"
        : modeRaw === "true" || modeRaw === "tls"
          ? "tls"
          : port === 465
            ? "tls"
            : "starttls";

  return { host, port, user, pass, from, security };
}

function getSmsConfig() {
  const webhookUrl = String(process.env.TUIN_SMS_WEBHOOK_URL || "").trim();
  const apiKey = String(process.env.TUIN_SMS_API_KEY || "").trim();
  return { webhookUrl, apiKey };
}

function isEmailDeliveryConfigured() {
  const cfg = getSmtpConfig();
  return Boolean(cfg.host && cfg.user && cfg.pass && !cfg.pass.includes("your_16_char"));
}

function isSmsDeliveryConfigured() {
  const cfg = getSmsConfig();
  if (!cfg.webhookUrl) return false;
  try {
    const parsed = new URL(cfg.webhookUrl);
    const isLocal = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
    return parsed.protocol === "https:" || (parsed.protocol === "http:" && isLocal);
  } catch {
    return false;
  }
}

function formatSpacedCode(code) {
  const clean = String(code || "").trim();
  if (clean.length === 6) {
    return `${clean.slice(0, 3)} ${clean.slice(3)}`;
  }
  return clean;
}

function sanitizeHeaderValue(val) {
  return String(val || "").replace(/[\r\n]+/g, " ").trim();
}

function dotStuffSmtpBody(rawBody) {
  return String(rawBody || "")
    .replace(/\r?\n/g, "\r\n")
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
}

function createSmtpSession(socket) {
  let buffer = "";
  let settledWaiter = null;
  let closedErr = null;

  const failWaiter = (err) => {
    closedErr = err;
    if (settledWaiter) {
      const w = settledWaiter;
      settledWaiter = null;
      w.reject(err);
    }
  };

  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buffer += chunk;
    if (!settledWaiter) return;
    const result = tryReadSmtpResponse();
    if (result) {
      const w = settledWaiter;
      settledWaiter = null;
      w.resolve(result);
    }
  });
  socket.on("error", failWaiter);
  socket.on("close", () => failWaiter(new Error("SMTP connection closed unexpectedly")));

  function tryReadSmtpResponse() {
    const lines = buffer.split("\r\n");
    // Complete response ends on a line matching /^\d{3}( |$)/
    for (let i = 0; i < lines.length - 1; i++) {
      const line = lines[i];
      if (/^\d{3}( |$)/.test(line)) {
        const consumed = lines.slice(0, i + 1);
        buffer = lines.slice(i + 1).join("\r\n");
        const code = parseInt(line.slice(0, 3), 10);
        return { code, lines: consumed, text: consumed.join("\n") };
      }
    }
    return null;
  }

  function readResponse(timeoutMs = 12000) {
    const immediate = tryReadSmtpResponse();
    if (immediate) return Promise.resolve(immediate);
    if (closedErr) return Promise.reject(closedErr);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (settledWaiter) {
          settledWaiter = null;
          reject(new Error("SMTP response timed out"));
        }
      }, timeoutMs);
      settledWaiter = {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
    });
  }

  async function command(cmd, expectedCodes) {
    socket.write(`${cmd}\r\n`);
    const res = await readResponse();
    if (!expectedCodes.includes(res.code)) {
      throw new Error(`SMTP error on command (${res.code}): ${res.text}`);
    }
    return res;
  }

  return { readResponse, command, detach: () => socket.removeAllListeners("data") };
}

function connectSmtpSocket(cfg) {
  const isLocalHost = cfg.host === "127.0.0.1" || cfg.host === "localhost";
  const rejectUnauthorized = !(
    isLocalHost && process.env.TUIN_SMTP_ALLOW_INSECURE_LOCALHOST === "1"
  );

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("SMTP connection timed out")), 12000);
    const onDone = (sock) => {
      clearTimeout(timer);
      resolve(sock);
    };
    const onErr = (err) => {
      clearTimeout(timer);
      reject(err);
    };

    if (cfg.security === "tls") {
      const sock = tls.connect(
        {
          host: cfg.host,
          port: cfg.port,
          servername: cfg.host,
          rejectUnauthorized,
        },
        () => onDone(sock)
      );
      sock.once("error", onErr);
    } else {
      const sock = net.connect({ host: cfg.host, port: cfg.port }, () => onDone(sock));
      sock.once("error", onErr);
    }
  });
}

function upgradeToStartTls(plainSock, cfg) {
  const isLocalHost = cfg.host === "127.0.0.1" || cfg.host === "localhost";
  const rejectUnauthorized = !(
    isLocalHost && process.env.TUIN_SMTP_ALLOW_INSECURE_LOCALHOST === "1"
  );
  return new Promise((resolve, reject) => {
    const tlsSock = tls.connect(
      {
        socket: plainSock,
        servername: cfg.host,
        rejectUnauthorized,
      },
      () => resolve(tlsSock)
    );
    tlsSock.once("error", reject);
  });
}

async function sendOtpEmail({ to, code, expiresMinutes = 5 }) {
  const cfg = getSmtpConfig();
  if (!isEmailDeliveryConfigured()) {
    return {
      ok: false,
      gatewayNotConfigured: true,
      error: "Email SMTP gateway is not configured in %LOCALAPPDATA%\\TuinAI\\.env.",
    };
  }

  const spaced = formatSpacedCode(code);
  const plainBody =
    `Your Tuin password reset code is: ${spaced} (expires in ${expiresMinutes} minutes).\r\n\r\n` +
    `If you did not request this password reset, you can safely ignore this email.`;
  const htmlBody =
    `<div style="font-family:Arial,sans-serif;padding:18px;background:#1c0f19;color:#f9eff4;border-radius:12px;">` +
    `<h2 style="color:#f4b6d0;margin:0 0 10px;">Tuin Password Reset Code</h2>` +
    `<p style="margin:0 0 14px;">Your Tuin password reset code is:</p>` +
    `<div style="font-size:26px;font-weight:700;letter-spacing:4px;color:#ffffff;background:#d94682;display:inline-block;padding:10px 18px;border-radius:10px;">${spaced}</div>` +
    `<p style="margin:14px 0 0;color:#e9cada;font-size:13px;">Valid for ${expiresMinutes} minutes. Single-use only.</p>` +
    `</div>`;

  const boundary = `tuin-otp-${Date.now().toString(16)}`;
  const safeFrom = sanitizeHeaderValue(cfg.from);
  const safeTo = sanitizeHeaderValue(to);
  const rawMessage = [
    `From: Tuin Security <${safeFrom}>`,
    `To: <${safeTo}>`,
    `Subject: Your Tuin Password Reset Code`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset=UTF-8`,
    ``,
    plainBody,
    `--${boundary}`,
    `Content-Type: text/html; charset=UTF-8`,
    ``,
    htmlBody,
    `--${boundary}--`,
  ].join("\r\n");

  let socket = null;
  try {
    socket = await connectSmtpSocket(cfg);
    let session = createSmtpSession(socket);

    const greeting = await session.readResponse();
    if (greeting.code !== 220) {
      throw new Error(`Unexpected SMTP greeting (${greeting.code})`);
    }

    await session.command("EHLO localhost", [250]);

    if (cfg.security === "starttls") {
      await session.command("STARTTLS", [220]);
      session.detach();
      socket = await upgradeToStartTls(socket, cfg);
      session = createSmtpSession(socket);
      await session.command("EHLO localhost", [250]);
    }

    // AUTH LOGIN
    await session.command("AUTH LOGIN", [334]);
    await session.command(Buffer.from(cfg.user, "utf8").toString("base64"), [334]);
    await session.command(Buffer.from(cfg.pass, "utf8").toString("base64"), [235]);

    await session.command(`MAIL FROM:<${safeFrom}>`, [250]);
    await session.command(`RCPT TO:<${safeTo}>`, [250, 251]);
    await session.command("DATA", [354]);

    socket.write(`${dotStuffSmtpBody(rawMessage)}\r\n.\r\n`);
    const dataRes = await session.readResponse();
    if (dataRes.code !== 250) {
      throw new Error(`SMTP DATA rejected (${dataRes.code}): ${dataRes.text}`);
    }

    await session.command("QUIT", [221]).catch(() => {});
    return { ok: true, channel: "email" };
  } catch (err) {
    return {
      ok: false,
      deliveryFailed: true,
      error: `Email delivery unavailable (${err.message}).`,
    };
  } finally {
    if (socket) {
      try { socket.destroy(); } catch {}
    }
  }
}

async function sendOtpSms({ to, code, expiresMinutes = 5 }) {
  const cfg = getSmsConfig();
  if (!isSmsDeliveryConfigured()) {
    return {
      ok: false,
      gatewayNotConfigured: true,
      error: "SMS webhook gateway is not configured in %LOCALAPPDATA%\\TuinAI\\.env.",
    };
  }

  const cleanCode = String(code || "").trim();
  const message = `Your Tuin password reset code is: ${cleanCode} (expires in ${expiresMinutes} minutes).`;
  const headers = { "Content-Type": "application/json" };
  let isFast2Sms = false;
  try {
    isFast2Sms = new URL(cfg.webhookUrl).hostname.toLowerCase().includes("fast2sms");
  } catch {}

  if (cfg.apiKey) {
    const rawKey = cfg.apiKey.replace(/^Bearer\s+/i, "").trim();
    if (isFast2Sms) {
      headers.authorization = rawKey;
    } else {
      headers.Authorization = `Bearer ${rawKey}`;
      headers["X-API-Key"] = rawKey;
    }
  }

  try {
    const res = await fetch(cfg.webhookUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        phone: to,
        code: cleanCode,
        message,
      }),
      signal: AbortSignal.timeout(10000),
    });

    const rawBody = await res.text().catch(() => "");
    let parsedBody = null;
    try {
      parsedBody = rawBody ? JSON.parse(rawBody) : null;
    } catch {}

    if (res.status < 200 || res.status >= 300) {
      const remoteErr =
        (parsedBody && (parsedBody.error || parsedBody.message)) ||
        rawBody.slice(0, 140) ||
        res.statusText ||
        "Remote webhook error";
      throw new Error(`SMS webhook responded HTTP ${res.status}: ${remoteErr}`);
    }

    if (parsedBody && (parsedBody.return === false || parsedBody.ok === false)) {
      const remoteMsg = parsedBody.message || parsedBody.error || "SMS gateway rejected the request";
      throw new Error(String(remoteMsg));
    }

    return { ok: true, channel: "phone" };
  } catch (err) {
    return {
      ok: false,
      deliveryFailed: true,
      error: `SMS delivery unavailable (${err.message}).`,
    };
  }
}

module.exports = {
  getSmtpConfig,
  getSmsConfig,
  isEmailDeliveryConfigured,
  isSmsDeliveryConfigured,
  sendOtpEmail,
  sendOtpSms,
};
