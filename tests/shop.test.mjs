import test from 'node:test';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import { buyerEmail, firstName, SETUP, SETUP_CHATGPT } from '../netlify/lib/email.mjs';
import { readFileSync } from 'node:fs';
import { checkout, download, handler, liveDeps, order, SALE_ENDS, webhook } from '../netlify/lib/shop.mjs';

const real = new Stripe('rk_test_x'), WH = 'whsec_unit_test', ID = 'cs_test_abcdefghij1234567890', T = SALE_ENDS - 864e5;
const url = (p) => `https://shop.test${p}`;
function setup({ session = {}, mode = 'test', now = T, prices } = {}) {
  const m = new Map(), calls = [];
  const s = { id: ID, mode: 'payment', status: 'complete', payment_status: 'paid', payment_intent: 'pi_1', created: T / 1000, metadata: { product: 'reel-editor' }, ...session };
  const P = prices || { a: { unit_amount: 4900 }, b: { unit_amount: 2900 } };
  return { m, calls, mode, now: () => now, webhookSecret: WH, prices: Object.keys(P),
    store: { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v) },
    stripe: { webhooks: real.webhooks, prices: { retrieve: async (id) => ({ id, active: true, type: 'one_time', currency: 'usd', ...P[id] }) },
      checkout: { sessions: { create: async (a) => (calls.push(a), { url: 'https://checkout.stripe.com/x' }),
        retrieve: async (id) => { if (id !== ID) throw Object.assign(new Error('no'), { statusCode: 404 }); return s; } } } } };
}
const get = (id = ID) => new Request(url(`/api/x?session_id=${id}`));
const state = async (d, id) => (await (await order(get(id), d)).json()).state;
const signed = (type, object, { livemode = false, secret = WH, timestamp } = {}) => {
  const payload = JSON.stringify({ id: 'evt', object: 'event', type, livemode, created: 1, data: { object } });
  return new Request(url('/api/stripe-webhook'), { method: 'POST', body: payload, headers: { 'stripe-signature': real.webhooks.generateTestHeaderString({ payload, secret, timestamp }) } });
};

test('sale price before the deadline, regular after, whatever the browser sends', async () => {
  for (const [now, want] of [[SALE_ENDS - 1, 'b'], [SALE_ENDS, 'a']]) {
    const d = setup({ now });
    const r = await checkout(new Request(url('/api/checkout?price=1'), { method: 'POST', body: 'price=free&quantity=0' }), d);
    assert.equal(r.status, 303); assert.equal(r.headers.get('location'), 'https://checkout.stripe.com/x');
    assert.deepEqual(d.calls[0].line_items, [{ price: want, quantity: 1 }]);
    assert.deepEqual(d.calls[0].excluded_payment_method_types, ['us_bank_account']);
  }
});
test('checkout asks about promotional emails, but still opens if Stripe refuses that setting', async () => {
  const post = () => new Request(url('/api/checkout'), { method: 'POST' });
  const ok = setup(); await checkout(post(), ok);
  assert.equal(ok.calls.length, 1); assert.deepEqual(ok.calls[0].consent_collection, { promotions: 'auto' });
  const fail = (e) => { const d = setup(); d.stripe.checkout.sessions.create = async (a) => { d.calls.push(a); if (a.consent_collection) throw e; return { url: 'https://checkout.stripe.com/x' }; }; return d; };
  const refused = fail(Object.assign(new Error('not allowed'), { param: 'consent_collection[promotions]' }));
  assert.equal((await checkout(post(), refused)).headers.get('location'), 'https://checkout.stripe.com/x');
  assert.equal(refused.calls.length, 2); assert.equal(refused.calls[1].consent_collection, undefined);
  const down = fail(new Error('network')); assert.match((await checkout(post(), down)).headers.get('location'), /checkout=error/); assert.equal(down.calls.length, 1);
});
test('the order record keeps the buyer\'s promotional email choice', async () => {
  for (const [consent, want] of [[{ promotions: 'opt_in' }, 'opt_in'], [{ promotions: 'opt_out' }, 'opt_out'], [null, null]]) {
    const d = setup();
    await webhook(signed('checkout.session.completed', { id: ID, status: 'complete', payment_status: 'paid', amount_total: 2900, metadata: { product: 'reel-editor' }, consent }), d);
    assert.equal(JSON.parse(d.m.get(`test/orders/${ID}`)).promoEmails, want);
  }
});
test('no matching price means no checkout', async () => {
  for (const bad of [{ unit_amount: 100 }, { unit_amount: 2900, active: false }, { unit_amount: 2900, currency: 'jpy' }, { unit_amount: 2900, type: 'recurring' }]) {
    const d = setup({ prices: { a: bad } }), r = await checkout(new Request(url('/api/checkout'), { method: 'POST' }), d);
    assert.match(r.headers.get('location'), /checkout=error/); assert.equal(d.calls.length, 0);
  }
});
test('only paid, recent, matching orders can download', async () => {
  assert.equal(await state(setup()), 'ready');
  assert.equal(await state(setup({ session: { payment_status: 'unpaid' } })), 'processing');
  assert.equal(await state(setup({ session: { payment_status: 'unpaid', status: 'open' } })), 'missing');
  assert.equal(await state(setup({ session: { metadata: {} } })), 'missing');
  assert.equal(await state(setup({ now: T + 8 * 864e5 })), 'expired');
  for (const id of ['', '../x', 'cs_test_unknownunknown']) assert.equal(await state(setup(), id), 'missing');
  assert.equal((await download(get(), setup({ session: { payment_status: 'unpaid' } }))).status, 403);
});
test('a finished 100% off order downloads and is emailed; an unfinished one is not', async () => {
  const free = { payment_status: 'no_payment_required', payment_intent: null, amount_total: 0 };
  assert.equal(await state(setup({ session: free })), 'ready');
  const l = setup({ mode: 'live', session: free }); l.m.set('live/files/reel-editor.zip', 'ZIP');
  assert.equal(await (await download(get(), l)).text(), 'ZIP');
  const open = setup({ session: { ...free, status: 'open' } });
  assert.equal(await state(open), 'missing'); assert.equal((await download(get(), open)).status, 403);
  for (const [status, sends] of [['complete', 1], ['open', 0]]) {
    const mails = [], d = { ...setup({ mode: 'live' }), brevoKey: 'k', fetch: async (...a) => (mails.push(a), new Response('{}', { status: 201 })) };
    const o = { id: ID, status, ...free, metadata: { product: 'reel-editor' }, customer_details: { email: 'buyer@example.com', name: 'Sam' } };
    for (let i = 0; i < 2; i++) assert.equal((await webhook(signed('checkout.session.completed', o, { livemode: true }), d)).status, 200);
    assert.equal(mails.length, sends);
  }
});
test('test mode never hands out the product; live mode does', async () => {
  const d = setup(); d.m.set('live/files/reel-editor.zip', 'ZIP');
  assert.match(await (await download(get(), d)).text(), /Test download/);
  const l = setup({ mode: 'live' }); assert.equal((await download(get(), l)).status, 503);
  l.m.set('live/files/reel-editor.zip', 'ZIP');
  const r = await download(get(), l); assert.equal(await r.text(), 'ZIP'); assert.equal(r.headers.get('cache-control'), 'no-store');
});
test('each app gets its own file, and anything else gets the Claude one', async () => {
  const l = setup({ mode: 'live' }); l.m.set('live/files/reel-editor.zip', 'CLAUDE'); l.m.set('live/files/reel-editor-chatgpt.zip', 'GPT');
  for (const [q, body, name] of [['', 'CLAUDE', 'AI Video Editor.zip'], ['&for=chatgpt', 'GPT', 'AI Video Editor for ChatGPT.zip'], ['&for=claude', 'CLAUDE', 'AI Video Editor.zip'], ['&for=../x', 'CLAUDE', 'AI Video Editor.zip'], ['&for=toString', 'CLAUDE', 'AI Video Editor.zip']]) {
    const r = await download(new Request(url(`/api/download?session_id=${ID}${q}`)), l);
    assert.equal(await r.text(), body); assert.ok(r.headers.get('content-disposition').includes(`"${name}"`));
  }
  assert.equal((await download(new Request(url(`/api/download?session_id=${ID}&for=chatgpt`)), setup({ mode: 'live', session: { payment_status: 'unpaid' } }))).status, 403);
});
test('download limit', async () => {
  const d = setup(); for (let i = 0; i < 10; i++) assert.equal((await download(get(), d)).status, 200);
  assert.equal((await download(get(), d)).status, 403);
});
test('forged, stale, unsigned and wrong-mode webhooks are refused', async () => {
  const c = { refunded: true, payment_intent: 'pi_1' }, d = setup();
  assert.equal((await webhook(signed('charge.refunded', c, { secret: 'whsec_wrong' }), d)).status, 400);
  assert.equal((await webhook(signed('charge.refunded', c, { timestamp: 1000 }), d)).status, 400);
  assert.equal((await webhook(signed('charge.refunded', c, { livemode: true }), d)).status, 400);
  assert.equal((await webhook(new Request(url('/'), { method: 'POST', body: '{}' }), d)).status, 400);
  assert.equal(d.m.size, 0); assert.equal(await state(d), 'ready');
});
test('a full refund closes the link, a partial one does not, repeats are harmless', async () => {
  const d = setup();
  await webhook(signed('charge.refunded', { refunded: false, payment_intent: 'pi_1' }), d); assert.equal(await state(d), 'ready');
  for (let i = 0; i < 2; i++) assert.equal((await webhook(signed('charge.refunded', { refunded: true, payment_intent: 'pi_1' }), d)).status, 200);
  assert.equal(await state(d), 'refunded'); assert.equal((await download(get(), d)).status, 403);
});
test('keys only work in their own deploy context', async () => {
  const ctx = (c) => ({ deploy: { context: c } });
  for (const [k, c] of [['rk_test_x', 'production'], ['rk_live_x', 'branch-deploy'], ['rk_live_x', undefined], ['', 'production']]) {
    process.env.STRIPE_SECRET_KEY = k; assert.throws(() => liveDeps(ctx(c)));
    assert.match((await handler(checkout)(new Request(url('/api/checkout'), { method: 'POST' }), ctx(c))).headers.get('location'), /checkout=error/);
  }
});

const paid = { id: ID, metadata: { product: 'reel-editor' }, payment_status: 'paid', amount_total: 2900, customer_details: { email: 'buyer@example.com', name: 'SARAH JONES' } };
const mailer = (d, status = 201) => { const sent = []; d.brevoKey = 'k'; d.fetch = async (u, o) => (sent.push({ u, ...JSON.parse(o.body) }), new Response('{}', { status })); return sent; };
test('a live buyer gets one email with their own order link, even if Stripe repeats the event', async () => {
  const d = setup({ mode: 'live' }), sent = mailer(d);
  for (let i = 0; i < 2; i++) assert.equal((await webhook(signed('checkout.session.completed', paid, { livemode: true }), d)).status, 200);
  assert.equal(sent.length, 1); assert.deepEqual(sent[0].to, [{ email: 'buyer@example.com' }]);
  assert.match(sent[0].htmlContent, /Hi Sarah,/); assert.ok(sent[0].htmlContent.includes('href="https://shop.test/support/"')); assert.ok(sent[0].textContent.includes(`https://shop.test/reel-editor/thanks/?session_id=${ID}`));
});
test('only live buyers who agreed join the news list, once, and a failure never hurts the order', async () => {
  const run = async ({ mode = 'live', promotions = 'opt_in', newsList = 7, contactStatus = 201, times = 1 } = {}) => {
    const contacts = [], mails = [];
    const d = { ...setup({ mode }), brevoKey: 'k', newsList, fetch: async (u, o) => { const c = u.endsWith('/contacts'); (c ? contacts : mails).push(JSON.parse(o.body)); return new Response('{}', { status: c ? contactStatus : 201 }); } };
    for (let i = 0; i < times; i++) assert.equal((await webhook(signed('checkout.session.completed', { ...paid, consent: { promotions } }, { livemode: mode === 'live' }), d)).status, 200);
    assert.equal(mails.length, 1);
    return contacts;
  };
  assert.deepEqual(await run({ times: 2 }), [{ email: 'buyer@example.com', listIds: [7], updateEnabled: true }]);
  for (const no of [{ promotions: 'opt_out' }, { promotions: null }, { mode: 'test' }, { newsList: null }]) assert.equal((await run(no)).length, 0);
  assert.equal((await run({ contactStatus: 401 })).length, 1);
});
test('test orders only ever email our own inbox', async () => {
  const d = setup(), sent = mailer(d); await webhook(signed('checkout.session.completed', paid), d);
  assert.deepEqual(sent[0].to, [{ email: 'hello@densitylabs.net' }]);
});
test('unpaid, other products and a missing key send nothing; a failed email is retried', async () => {
  for (const o of [{ ...paid, payment_status: 'unpaid' }, { ...paid, metadata: {} }]) { const d = setup(), sent = mailer(d); await webhook(signed('checkout.session.completed', o), d); assert.equal(sent.length, 0); }
  const none = setup(); assert.equal((await webhook(signed('checkout.session.completed', paid), none)).status, 200);
  const d = setup(); mailer(d, 401); assert.equal((await webhook(signed('checkout.session.completed', paid), d)).status, 500);
  const again = mailer(d); assert.equal((await webhook(signed('checkout.session.completed', paid), d)).status, 200); assert.equal(again.length, 1);
});
test('names are safe, and page and email give the same setup message', () => {
  assert.equal(firstName('<b>x</b> y'), ''); assert.equal(firstName(null), ''); assert.equal(firstName('jean-luc Picard'), 'Jean-luc'); assert.equal(firstName('McKenna Lee'), 'McKenna');
  assert.match(buyerEmail({ name: '', link: 'https://x/' }).textContent, /^Hi,/);
  const page = readFileSync('reel-editor/thanks/index.html', 'utf8'), mail = buyerEmail({ name: '', link: 'https://x/?session_id=1' });
  for (const m of [SETUP, SETUP_CHATGPT]) { assert.ok(page.includes(m)); assert.ok(mail.textContent.includes(m)); assert.ok(mail.htmlContent.includes(m)); }
  assert.ok(mail.textContent.includes('https://x/?session_id=1&for=chatgpt')); assert.match(mail.htmlContent, /for=chatgpt"[^>]*>Download for ChatGPT</);
});
test('the page only mentions the email when emailing is set up', async () => {
  const d = setup(); assert.equal((await (await order(get(), d)).json()).emails, false);
  d.brevoKey = 'k'; assert.deepEqual(await (await order(get(), d)).json(), { state: 'ready', test: true, emails: true });
});
