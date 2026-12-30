// AI Video Editor shop. Keys live in Netlify environment variables, never in this file.
import Stripe from 'stripe';
import { getStore } from '@netlify/blobs';
import { sendBuyerEmail, addToNewsList } from './email.mjs';

// Brevo list "AI Video Editor: news and offers", for buyers who agree to them. null = nobody is added.
export const NEWS_LIST = 3;

export const SALE_ENDS = Date.parse('2027-01-01T00:00:00-08:00');
export const PRODUCT = 'reel-editor';
const SALE = 2900, REGULAR = 4900;            // US cents
const DAYS = 7, MAX_DOWNLOADS = 10;
const PRICES = {                               // price IDs are not secret
  test: ['price_1Uq0F7AKtc2KGJFrRV5HGRz3', 'price_1Uq0GBAKtc2KGJFrNpAPKeMg'],
  live: ['price_1Uq1rxAKtc2KGJFru1swT6SF', 'price_1Uq1rUAKtc2KGJFrXWJkNX72'],
};
const PAGE = '/reel-editor/';
// One order can download either version. Anything unknown gets the Claude one.
const APPS = {
  __proto__: null,
  claude: { file: 'live/files/reel-editor.zip', name: 'AI Video Editor.zip' },
  chatgpt: { file: 'live/files/reel-editor-chatgpt.zip', name: 'AI Video Editor for ChatGPT.zip' },
};

const secure = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' };
const text = (body, status = 200) => new Response(body, { status, headers: { ...secure, 'Content-Type': 'text/plain; charset=utf-8' } });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...secure, 'Content-Type': 'application/json' } });
const go = (url) => new Response(null, { status: 303, headers: { ...secure, Location: url } });

export function liveDeps(context) {
  const key = process.env.STRIPE_SECRET_KEY || '';
  const mode = /^(rk|sk)_live_/.test(key) ? 'live' : /^(rk|sk)_test_/.test(key) ? 'test' : null;
  if (!mode) throw new Error('STRIPE_SECRET_KEY is missing or malformed');
  // Test cards must never work on the public site, and preview sites must never charge real cards.
  if ((mode === 'live') !== (context?.deploy?.context === 'production')) throw new Error(`Refusing a ${mode} key in the "${context?.deploy?.context}" deploy context`);
  return {
    mode, stripe: new Stripe(key), prices: PRICES[mode], webhookSecret: process.env.STRIPE_WEBHOOK_SECRET, brevoKey: process.env.BREVO_API_KEY,
    store: getStore({ name: 'shop', consistency: 'strong' }), now: Date.now, newsList: NEWS_LIST,
  };
}

export async function checkout(req, { stripe, prices, now, mode }) {
  const origin = new URL(req.url).origin;
  try {
    // The browser sends nothing we use: the server alone decides product, quantity and amount.
    const amount = now() < SALE_ENDS ? SALE : REGULAR;
    const found = await Promise.all(prices.map((id) => stripe.prices.retrieve(id)));
    const price = found.find((p) => p.active && p.type === 'one_time' && p.currency === 'usd' && p.unit_amount === amount);
    if (!price) throw Object.assign(new Error(`No active one-time USD price of ${amount} cents`), { code: 'no_matching_price.' + found.map((p) => [p.unit_amount, p.currency, p.type, p.active ? 'active' : 'archived'].join('-')).join('.') });
    const params = {
      mode: 'payment',
      allow_promotion_codes: true,
      line_items: [{ price: price.id, quantity: 1 }],
      metadata: { product: PRODUCT },
      // Bank payments take days to clear, so no instant download. Still on in Stripe for consulting.
      excluded_payment_method_types: ['us_bank_account'],
      expires_at: Math.floor(now() / 1000) + 3600,
      success_url: `${origin}${PAGE}thanks/?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}${PAGE}`,
    };
    // Stripe's own "send me promotional emails" checkbox (US buyers only). It must never cost a sale:
    // if Stripe refuses the setting, open checkout without it.
    const session = await stripe.checkout.sessions.create({ ...params, consent_collection: { promotions: 'auto' } }).catch((e) => {
      if (!/consent_collection|promotion(s|al)/i.test(`${e.param} ${e.message}`)) throw e;
      console.error('checkout opened without the email checkbox:', e.message);
      return stripe.checkout.sessions.create(params);
    });
    return go(session.url);
  } catch (e) {
    console.error('checkout failed:', e.message);
    // Test site only: a short reason code (never the message, which can quote part of a key).
    const why = mode === 'test' ? `&why=${encodeURIComponent([e.type, e.code, e.param, e.statusCode].filter(Boolean).join('.'))}` : '';
    return go(`${origin}${PAGE}?checkout=error${why}#buy`);
  }
}

// Paid in full, or finished with a 100% off code. An unfinished free checkout must not count:
// Stripe can say "no_payment_required" before the buyer completes the order.
const settled = (s) => s.payment_status === 'paid' || (s.payment_status === 'no_payment_required' && s.status === 'complete');

// Asks Stripe about the order every time, so nothing in the link itself is trusted.
async function findOrder(req, { stripe, store, now, mode }) {
  const id = new URL(req.url).searchParams.get('session_id') || '';
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(id)) return { state: 'missing' };
  let s;
  try { s = await stripe.checkout.sessions.retrieve(id); }
  catch (e) { if (e.statusCode === 404) return { state: 'missing' }; throw e; }
  if (s.metadata?.product !== PRODUCT || s.mode !== 'payment') return { state: 'missing' };
  if (!settled(s)) return { state: s.status === 'complete' ? 'processing' : 'missing' };
  if (s.payment_intent && await store.get(`${mode}/refunded/${s.payment_intent}`)) return { state: 'refunded' };
  if (now() > s.created * 1000 + DAYS * 864e5) return { state: 'expired' };
  return { state: 'ready', id };
}

export async function order(req, deps) {
  const { state } = await findOrder(req, deps);
  // The page only says "we emailed you" when emailing is set up.
  return json({ state, test: deps.mode === 'test', emails: !!deps.brevoKey });
}

export async function download(req, deps) {
  const { state, id } = await findOrder(req, deps);
  if (state !== 'ready') return text('This download link isn’t available. Please go back to your order page.', 403);
  const counter = `${deps.mode}/downloads/${id}`;
  const used = Number(await deps.store.get(counter)) || 0;
  if (used >= MAX_DOWNLOADS) return text('This link has reached its download limit.', 403);
  // Test purchases get a harmless stand-in: anyone can type in Stripe's public test card.
  const app = APPS[new URL(req.url).searchParams.get('for')] || APPS.claude;
  const file = deps.mode === 'live'
    ? await deps.store.get(app.file, { type: 'arrayBuffer' })
    : new TextEncoder().encode('Test download worked. The real product is only sent for real payments.\n');
  if (!file) { console.error('product file is not uploaded'); return text('The download isn’t ready. Please try again shortly.', 503); }
  await deps.store.set(counter, String(used + 1));
  const [name, type] = deps.mode === 'live' ? [app.name, 'application/zip'] : ['test-download.txt', 'text/plain'];
  return new Response(file, { headers: { ...secure, 'Content-Type': type, 'Content-Disposition': `attachment; filename="${name}"` } });
}

export async function webhook(req, { stripe, store, webhookSecret, mode, brevoKey, newsList, fetch }) {
  if (!webhookSecret) { console.error('STRIPE_WEBHOOK_SECRET is missing'); return text('Not configured', 500); }
  let event;
  try { event = await stripe.webhooks.constructEventAsync(await req.text(), req.headers.get('stripe-signature') || '', webhookSecret); }
  catch { return text('Bad signature', 400); }
  if (event.livemode !== (mode === 'live')) return text('Wrong mode', 400);
  const o = event.data.object;
  // Writes are safe to repeat, because Stripe can deliver the same event more than once.
  if (event.type === 'charge.refunded' && o.refunded && o.payment_intent) await store.set(`${mode}/refunded/${o.payment_intent}`, '1');
  if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)
      && o.metadata?.product === PRODUCT && settled(o)) {
    await store.set(`${mode}/orders/${o.id}`, JSON.stringify({ paid: event.created, amount: o.amount_total, promoEmails: o.consent?.promotions ?? null }));
    const sent = `${mode}/emailed/${o.id}`;
    if (!brevoKey) console.error('BREVO_API_KEY is missing: buyer was not emailed');
    else if (!(await store.get(sent))) {
      // An error here makes Stripe deliver the event again later, which retries the email.
      try { await sendBuyerEmail({ session: o, link: `${new URL(req.url).origin}${PAGE}thanks/?session_id=${o.id}`, mode, brevoKey, fetch }); }
      catch (e) { console.error('buyer email failed:', e.message); return text('Email failed', 500); }
      await store.set(sent, '1');
    }
    // Live buyers who agreed only. A failure here never blocks the order email or makes Stripe retry;
    // the choice is saved on the order above, so anyone missed can be added by hand.
    const listed = `${mode}/listed/${o.id}`;
    if (mode === 'live' && brevoKey && newsList && o.consent?.promotions === 'opt_in' && !(await store.get(listed))) {
      try { await addToNewsList({ session: o, listId: newsList, brevoKey, fetch }); await store.set(listed, '1'); }
      catch (e) { console.error(`order ${o.id} was not added to the news list:`, e.message); }
    }
  }
  return text('ok');
}

export const handler = (fn) => async (req, context) => {
  try { return await fn(req, liveDeps(context)); }
  catch (e) {
    console.error(e.message);
    return fn === checkout ? go(`${new URL(req.url).origin}${PAGE}?checkout=error#buy`) : text('Something went wrong. Please try again.', 500);
  }
};
