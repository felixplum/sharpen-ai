import { onRequestGet, onRequestPost } from '../functions/api/mistral.js';

function methodNotAllowed() {
  return new Response(JSON.stringify({ error: 'Method not allowed.' }), {
    status: 405,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    if (pathname !== '/api/mistral') return env.ASSETS.fetch(request);
    const context = { request, env };
    if (request.method === 'POST') return onRequestPost(context);
    if (request.method === 'GET') return onRequestGet(context);
    return methodNotAllowed();
  }
};
