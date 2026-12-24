import { download, handler } from '../lib/shop.mjs';
export default handler(download);
export const config = { path: '/api/download', method: 'GET' };
