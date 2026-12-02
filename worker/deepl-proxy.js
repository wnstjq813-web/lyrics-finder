// DeepL 중계 Cloudflare Worker
// DeepL은 브라우저에서 바로 부르는 걸 막아 두어서(CORS), GitHub Pages 페이지가 이 Worker를 거쳐 부릅니다.
// - 키는 저장하지 않음: 사용자가 자기 브라우저에 넣은 키를 요청마다 그대로 DeepL에 넘김
// - ALLOWED_ORIGINS(wrangler.toml)에 있는 사이트에서 온 요청만 받음
// - /v2/translate 한 경로만, 일본어→한국어만, 한 번에 50줄·글자 수 제한

const MAX_LINES = 50;
const MAX_CHARS = 20000;

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!allowed.includes(origin)) return new Response('forbidden origin', { status: 403 });

    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    };
    const reply = (body, status) => new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' },
    });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/v2/translate') return reply({ error: 'not found' }, 404);

    const auth = request.headers.get('Authorization') || '';
    const m = auth.match(/^DeepL-Auth-Key ([\w:-]{20,80})$/);
    if (!m) return reply({ error: 'missing key' }, 403);
    const key = m[1];

    let body;
    try { body = await request.json(); } catch { return reply({ error: 'bad json' }, 400); }
    const text = Array.isArray(body.text) ? body.text.map(String) : [];
    if (!text.length || text.length > MAX_LINES || text.join('').length > MAX_CHARS) return reply({ error: 'too large' }, 413);

    const upstream = key.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
    const r = await fetch(`${upstream}/v2/translate`, {
      method: 'POST',
      headers: { 'Authorization': `DeepL-Auth-Key ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, source_lang: 'JA', target_lang: 'KO' }),
    });
    return reply(await r.text(), r.status);
  },
};
