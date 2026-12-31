// The one email a buyer gets after paying. Sent through Brevo; the key lives in Netlify as BREVO_API_KEY.
export const FROM = { name: 'Eric at Density Labs', email: 'hello@densitylabs.net' };
export const SETUP_CHATGPT = 'Set up the AI Video Editor for ChatGPT I just downloaded. Look for its zip or folder here first, then in Downloads, Documents and Desktop. Unzip it if needed, then follow the setup steps in its AGENTS.md.';
export const SETUP = 'Set up the AI Video Editor I just downloaded. Look for its zip or folder here first, then in Downloads, Documents and Desktop. Unzip it if needed, then follow the setup steps in its CLAUDE.md.';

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
  const policy = new URL('/support/', link).href, gpt = `${link}&for=chatgpt`;
  const button = (href, t) => `<a href="${esc(href)}" style="display:inline-block;margin:10px 8px 0 0;background:#111;color:#fff;padding:13px 22px;border-radius:8px;font-weight:bold;text-decoration:none">${t}</a>`;
  const paste = (t) => `<span style="display:block;margin-top:10px;background:#fff;border:1px solid #d6d6cf;border-radius:8px;padding:13px 15px">${esc(t)}</span>`;
  const app = (t) => `<h2 style="font-size:19px;margin:26px 0 14px;color:#111">${t}</h2>`, list = (h) => `<ol style="margin:0 0 18px;padding-left:24px">${h}</ol>`;
  const beta = 'The ChatGPT version is brand new, and you’re one of its first testers. If anything breaks or confuses you, reply to this email and tell me what happened.';
  return {
    subject: 'Your AI Video Editor download',
    htmlContent: `<!DOCTYPE html><html lang="en"><body style="margin:0;background:#f8f8f5"><div style="max-width:560px;margin:0 auto;padding:32px 20px;font:17px/1.6 Helvetica,Arial,sans-serif;color:#222">
${p(esc(hi))}${p('You’re 2 minutes away from using the AI Editor.')}
${p(`First, download the version for the app you use, and check which folder it goes to. It’s usually Downloads.<br>${button(link, 'Download for Claude')}${button(gpt, 'Download for ChatGPT')}`)}
${p('Then follow the steps for your app:')}
${app('If you use Claude')}
${list(`${step('Open the Claude desktop app on your Mac. You can get it at <a href="https://claude.com/download" style="color:#111">claude.com/download</a>, and you’ll need a paid Claude plan (Pro or higher).')}
${step('Click the <b>Code</b> tab and choose the folder your download went to.')}
${step(`Paste this message and send it:<br>${paste(SETUP)}`)}
${step('Click <b>Allow</b> when asked, then let Claude guide you.')}`)}
${app('If you use ChatGPT (test version)')}
${list(`${step('Open the ChatGPT desktop app on your Mac. You can get it at <a href="https://chatgpt.com/download" style="color:#111">chatgpt.com/download</a>. You’ll need a Mac with an Apple chip (M1 or newer), and a paid plan (Plus or higher) works best.')}
${step('Choose <b>Codex</b>, start a new chat, and open the folder your download went to.')}
${step(`Paste this message and send it:<br>${paste(SETUP_CHATGPT)}`)}
${step('Allow it when asked, then let ChatGPT guide you.')}`)}
${p(beta)}
${p('A progress bar opens in your browser during setup. When it’s done, you’ll make your first reel.')}
${p(after)}${p('Eric')}<p style="margin:28px 0 0;font-size:11px"><a href="${esc(policy)}" style="color:#666">Support and refund policy</a></p></div></body></html>`,
    textContent: `${hi}

You’re 2 minutes away from using the AI Editor.

First, download the version for the app you use, and check which folder it goes to. It’s usually Downloads.

For Claude:
${link}

For ChatGPT (test version):
${gpt}

IF YOU USE CLAUDE

1. Open the Claude desktop app on your Mac. You can get it at https://claude.com/download, and you’ll need a paid Claude plan (Pro or higher).

2. Click the Code tab and choose the folder your download went to.

3. Paste this message and send it:
${SETUP}

4. Click Allow when asked, then let Claude guide you.

IF YOU USE CHATGPT

1. Open the ChatGPT desktop app on your Mac. You can get it at https://chatgpt.com/download. You’ll need a Mac with an Apple chip (M1 or newer), and a paid plan (Plus or higher) works best.

2. Choose Codex, start a new chat, and open the folder your download went to.

3. Paste this message and send it:
${SETUP_CHATGPT}

4. Allow it when asked, then let ChatGPT guide you.

${beta}

A progress bar opens in your browser during setup. When it’s done, you’ll make your first reel.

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
