import { webhook, handler } from '../lib/shop.mjs';
export default handler(webhook);
export const config = { path: '/api/stripe-webhook', method: 'POST' };
