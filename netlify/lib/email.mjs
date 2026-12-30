// The one email a buyer gets after paying. Sent through Brevo; the key lives in Netlify as BREVO_API_KEY.
export const FROM = { name: 'Eric at Density Labs', email: 'hello@densitylabs.net' };
export const SETUP = 'Set up the AI Video Editor from my Downloads folder. Unzip it if needed, then follow the setup steps in its CLAUDE.md.';

const esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// Buyers type their own name at checkout, so keep only the first word, and only if it looks like a name.
export function firstName(full) {
  const w = String(full || '').trim().split(/\s+/)[0].slice(0, 30);
  if (!/^\p{L}[\p{L}'’-]+$/u.test(w)) return '';
  return w === w.toUpperCase() || w === w.toLowerCase() ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w;
}

export function buyerEmail({ name, link }) {
  const first = firstName(name), hi = first ? `Hi ${first},` : 'Hi,';
  const p = (h) => `<p style="margin:0 0 18px">${h}</p>`, step = (h) => `<li style="margin:0 0 16px;padding-left:4px">${h}</li>`;
  const after = 'Your download link works for 7 days, so save the file somewhere safe.';
  const policy = new URL('/support/', link).href;
  return {
    subject: 'Your AI Video Editor download',
    htmlContent: `<!DOCTYPE html><html lang="en"><body style="margin:0;background:#f8f8f5"><div style="max-width:560px;margin:0 auto;padding:32px 20px;font:17px/1.6 Helvetica,Arial,sans-serif;color:#222">
${p(esc(hi))}${p('You’re 2 minutes away from using the AI Editor.')}${p('Follow these simple steps:')}
<ol style="margin:0 0 18px;padding-left:24px">
${step(`Download the editor and leave it in your <b>Downloads</b> folder.<br><a href="${esc(link)}" style="display:inline-block;margin-top:10px;background:#111;color:#fff;padding:13px 22px;border-radius:8px;font-weight:bold;text-decoration:none">Get my download</a>`)}
${step('Open the Claude desktop app on your Mac. You can get it at <a href="https://claude.com/download" style="color:#111">claude.com/download</a>, and you’ll need a paid Claude plan (Pro or higher).')}
${step('Click the <b>Code</b> tab and choose your <b>Downloads</b> folder.')}
${step(`Paste this message and send it:<br><span style="display:block;margin-top:10px;background:#fff;border:1px solid #d6d6cf;border-radius:8px;padding:13px 15px">${esc(SETUP)}</span>`)}
${step('Click <b>Allow</b> when asked.')}
${step('Let Claude guide you. A progress bar opens in your browser during setup. When it’s done, Claude helps you make your first reel.')}
</ol>
${p(after)}${p('Eric')}<p style="margin:28px 0 0;font-size:11px"><a href="${esc(policy)}" style="color:#666">Support and refund policy</a></p></div></body></html>`,
    textContent: `${hi}

You’re 2 minutes away from using the AI Editor.

Follow these simple steps:

1. Download the editor and leave it in your Downloads folder:
${link}

2. Open the Claude desktop app on your Mac. You can get it at https://claude.com/download, and you’ll need a paid Claude plan (Pro or higher).

3. Click the Code tab and choose your Downloads folder.

4. Paste this message and send it:
${SETUP}

5. Click Allow when asked.

6. Let Claude guide you. A progress bar opens in your browser during setup. When it’s done, Claude helps you make your first reel.

${after}

Eric

Support and refund policy: ${policy}
`,
  };
}

export async function sendBuyerEmail({ session, link, mode, brevoKey, fetch: send = fetch }) {
  // Test checkouts accept any address, so test emails only ever go to our own inbox.
  const to = mode === 'live' ? session.customer_details?.email : FROM.email;
  if (!to) throw new Error('order has no email address');
  const r = await send('https://api.brevo.com/v3/smtp/email', {
    method: 'POST', signal: AbortSignal.timeout(8000),
    headers: { 'api-key': brevoKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: FROM, replyTo: FROM, to: [{ email: to }], ...buyerEmail({ name: session.customer_details?.name, link }) }),
  });
  if (!r.ok) throw new Error(`Brevo refused the email (${r.status})`);
}

// Adds a buyer who left the "news and offers" box ticked to the Brevo list. updateEnabled only adds them to the
// list if Brevo already knows them; it does not undo an earlier unsubscribe.
export async function addToNewsList({ session, listId, brevoKey, fetch: send = fetch }) {
  const email = session.customer_details?.email;
  if (!email) throw new Error('order has no email address');
  const r = await send('https://api.brevo.com/v3/contacts', {
    method: 'POST', signal: AbortSignal.timeout(8000),
    headers: { 'api-key': brevoKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ email, listIds: [listId], updateEnabled: true }),
  });
  if (!r.ok) throw new Error(`Brevo refused the contact (${r.status})`);
}
