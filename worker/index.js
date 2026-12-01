// Cloudflare Workers entry. /api/* goes to the same Express app as on Vercel (server/app.js);
// pages and files in public/ are served by Workers static assets (wrangler.jsonc, public/_headers).
import { httpServerHandler } from 'cloudflare:node';
import { app } from '../server/app.js';

const PORT = 8080;
app.listen(PORT);
const api = httpServerHandler({ port: PORT });

const isApi = (path) => path === '/api' || path.startsWith('/api/');

export default {
  async fetch(request, env, ctx) {
    // One full set-up per deployed version, as on Vercel (see whenReady in server/app.js).
    if (!process.env.DEPLOY_ID && env.CF_VERSION_METADATA?.id) process.env.DEPLOY_ID = env.CF_VERSION_METADATA.id;
    const url = new URL(request.url);
    if (isApi(url.pathname)) return api.fetch(request, env, ctx);
    // Only /organizer/... reaches here (run_worker_first): the organizer page handles its own routes.
    return env.ASSETS.fetch(new Request(new URL('/organizer', url), request));
  },
};
