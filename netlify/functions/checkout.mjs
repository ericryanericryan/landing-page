import { checkout, handler } from '../lib/shop.mjs';
export default handler(checkout);
export const config = { path: '/api/checkout', method: 'POST' };
