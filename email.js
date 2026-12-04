// email.js
// Sends email through Resend's HTTP API. Without RESEND_API_KEY, development logs
// the email instead (so reset links can be tested locally) and production skips it.
const RESEND_URL = "https://api.resend.com/emails";

const emailEnabled = () => !!process.env.RESEND_API_KEY;

async function sendEmail({ to, subject, text, html }) {
  if (!emailEnabled()) {
    if (process.env.NODE_ENV === "production") {
      console.warn(`[email] RESEND_API_KEY is not set; not sending "${subject}".`);
    } else {
      console.log(`[email] to ${to}: ${subject}\n${text}`);
    }
    return;
  }
  const res = await fetch(RESEND_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM || "Presidents <onboarding@resend.dev>",
      to: [to],
      subject,
      text,
      html,
    }),
  });
  if (!res.ok) throw new Error(`Resend answered ${res.status}: ${await res.text()}`);
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function resetPasswordEmail({ name, url }) {
  const text = `Hi ${name},

Someone (hopefully you) asked to reset your Presidents password. Choose a new one here:

${url}

The link works for one hour. If you didn't ask for this, you can ignore this email.`;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111">
  <h1 style="font-size:20px;margin:0 0 16px">Reset your password</h1>
  <p>Hi ${escapeHtml(name)},</p>
  <p>Someone (hopefully you) asked to reset your Presidents password.</p>
  <p style="margin:24px 0"><a href="${escapeHtml(url)}" style="background:#2563eb;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">Choose a new password</a></p>
  <p style="color:#555;font-size:14px">The link works for one hour. If you didn't ask for this, you can ignore this email.</p>
</div>`;
  return { subject: "Reset your Presidents password", text, html };
}

module.exports = { sendEmail, emailEnabled, resetPasswordEmail };
