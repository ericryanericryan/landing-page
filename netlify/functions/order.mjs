import { order, handler } from '../lib/shop.mjs';
export default handler(order);
export const config = { path: '/api/order', method: 'GET' };
