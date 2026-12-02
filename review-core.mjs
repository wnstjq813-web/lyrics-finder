// 직역(DeepL)과 「어색한 곳 찾기」(Claude) — 내 PC 서버(server.mjs)와 GitHub Pages 페이지가 함께 쓰는 부분
// Anthropic SDK는 부르는 쪽에서 넘겨 줌 (서버: npm 패키지, 페이지: jsDelivr)

export const MAX_SUGGESTIONS = 5;   // 한 번 검토에서
export const REVIEW_ROUNDS = 3;     // 한 번 누르면 이만큼 이어서 검토 (앞 검토의 제안을 반영한 초안으로)

export function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

/* ---------- DeepL 직역 ----------
   base: DeepL 주소, 또는 GitHub Pages에서는 중계 Worker 주소 (Worker가 키 모양을 보고 Free/Pro로 보냄) */
export async function deeplTranslate(key, lines, base) {
  key = (key || '').trim();
  if (!key) throw httpError(400, 'DeepL API 키가 없어요. ⚙ API 키 설정에서 넣어 주세요.');
  base = base || (key.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com');
  const idx = [], texts = [];
  lines.forEach((l, i) => { if (l.trim()) { idx.push(i); texts.push(l); } });
  const out = lines.map(() => '');
  for (let s = 0; s < texts.length; s += 50) {
    let r;
    try {
      r = await fetch(`${base}/v2/translate`, {
        method: 'POST',
        headers: { 'Authorization': `DeepL-Auth-Key ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: texts.slice(s, s + 50), source_lang: 'JA', target_lang: 'KO' }),
      });
    } catch { throw httpError(502, 'DeepL(또는 중계 서버)에 연결하지 못했어요.'); }
    if (r.status === 403) throw httpError(400, 'DeepL API 키가 올바르지 않아요.');
    if (r.status === 456) throw httpError(429, 'DeepL 이번 달 무료 사용량을 다 썼어요.');
    if (r.status === 429) throw httpError(429, 'DeepL 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
    if (!r.ok) throw httpError(502, `DeepL 오류 (${r.status})`);
    const j = await r.json();
    j.translations.forEach((t, k) => { out[idx[s + k]] = t.text; });
  }
  return out;
}

/* ---------- Claude: 어색한 곳 몇 군데만 찾아 짧게 제안 ---------- */
export const REVIEW_SYSTEM = `You are a Japanese→Korean translation tutor helping a learner polish their own Korean translation of Japanese song lyrics.

Your job is to point out only the few most awkward spots in the learner's draft and suggest short fixes. The learner writes the final translation themselves.

Rules:
- Return at most ${MAX_SUGGESTIONS} suggestions, choosing the spots that matter most: unnatural Korean (literal word order, stiff phrasing), mistranslations, lost nuance or tone. Fewer is fine; return none if the draft already reads naturally.
- Each suggestion targets one short phrase. "find" must be copied exactly, character for character, from that line of the draft, and be at most 20 characters. Never target a whole long line.
- "replacements" gives one or two alternatives that replace only the "find" phrase, of similar length.
- "reason" is one short Korean sentence explaining why (e.g. word order follows Japanese, nuance of a particle, tone mismatch).
- Never write out full lines, the full translation, or the original lyrics. Quote at most a few words of the Japanese in a reason.
- "overall" is one short Korean sentence about the draft's overall tone or consistency.
- Write reasons and overall in Korean.`;

export const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    suggestions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          line: { type: 'integer' },
          find: { type: 'string' },
          replacements: { type: 'array', items: { type: 'string' } },
          reason: { type: 'string' },
        },
        required: ['line', 'find', 'replacements', 'reason'],
        additionalProperties: false,
      },
    },
    overall: { type: 'string' },
  },
  required: ['suggestions', 'overall'],
  additionalProperties: false,
};

// 응답을 한 번 더 제한: 짧은 표현, 실제 초안에 있는 표현, 최대 5개
export function filterSuggestions(parsed, draft) {
  const suggestions = (parsed.suggestions || [])
    .filter((s) => Number.isInteger(s.line) && s.line >= 1 && s.line <= draft.length)
    .filter((s) => typeof s.find === 'string' && s.find.length > 0 && [...s.find].length <= 30)
    .filter((s) => (draft[s.line - 1] || '').includes(s.find))
    .map((s) => ({
      line: s.line,
      find: s.find,
      replacements: (s.replacements || [])
        .filter((r) => typeof r === 'string' && r.trim() && [...r].length <= [...s.find].length * 2 + 10)
        .slice(0, 2),
      reason: String(s.reason || '').slice(0, 200),
    }))
    .filter((s) => s.replacements.length)
    .slice(0, MAX_SUGGESTIONS);
  return { suggestions, overall: String(parsed.overall || '').slice(0, 200) };
}

// 한 번 누르면 여러 번 누른 것처럼: 앞 검토의 첫 번째 제안을 반영한 초안으로 다시 검토해서 남은 곳을 더 찾음.
// 돌려주는 제안은 모두 "내 원래 초안"에 그대로 있는 표현만 (적용 버튼이 원래 초안에 맞게 동작하도록)
export async function claudeReview(Anthropic, key, { title, artist, original, draft, mood }, clientOptions = {}, { rounds = REVIEW_ROUNDS, onProgress } = {}) {
  key = (key || '').trim();
  if (!key) throw httpError(400, 'Claude API 키가 없어요. ⚙ API 키 설정에서 넣어 주세요.');
  const client = new Anthropic({ apiKey: key, ...clientOptions });
  const working = [...draft];
  const all = [];
  let overall = '';
  for (let r = 0; r < rounds; r++) {
    onProgress?.(r + 1, rounds, all.length);
    const done = all.map((x) => `${x.line}번 줄 「${x.find}」`);
    let res;
    try {
      res = await reviewOnce(Anthropic, client, { title, artist, original, draft: working, done, mood });
    } catch (e) {
      if (r === 0) throw e;
      break;   // 앞에서 받은 제안은 살림
    }
    if (res.overall) overall = res.overall;
    const fresh = res.suggestions.filter((x) =>
      (draft[x.line - 1] || '').includes(x.find) &&   // 원래 초안에 그대로 있는 표현만
      !all.some((y) => y.line === x.line && (y.find.includes(x.find) || x.find.includes(y.find))));
    if (!fresh.length) break;   // 더 고칠 곳이 없으면 멈춤
    for (const x of fresh) {
      all.push(x);
      working[x.line - 1] = working[x.line - 1].replace(x.find, x.replacements[0]);
    }
  }
  return { suggestions: all, overall };
}

// 노래 분위기를 알면 그 말투·정서에 맞는지도 같이 봄
const moodText = (mood) => mood && mood.summary
  ? `\n\n노래 분위기: ${mood.summary}\n화자와 청자: ${mood.voice || '-'}\n어울리는 말투: ${mood.tone || '-'}\n(이 분위기·말투와 어긋나는 곳도 짚어 주세요.)`
  : '';

async function reviewOnce(Anthropic, client, { title, artist, original, draft, done, mood }) {
  const numbered = original
    .map((o, i) => (o.trim() ? `${i + 1}. 原文: ${o}\n   번역: ${draft[i] || '(비어 있음)'}` : null))
    .filter(Boolean)
    .join('\n');
  const parsed = await askClaude(Anthropic, client, {
    system: REVIEW_SYSTEM, schema: REVIEW_SCHEMA, maxTokens: 16000,
    content: `곡: ${title || '(제목 모름)'} / ${artist || '(가수 모름)'}${moodText(mood)}\n\n줄 번호별 원문과 내 번역 초안입니다. 가장 어색한 곳 몇 군데만 짚어 주세요.${done.length ? `\n\n이미 고친 곳(다시 짚지 마세요): ${done.join(', ')}` : ''}\n\n${numbered}`,
  });
  return filterSuggestions(parsed, draft);
}

// Claude 한 번 부르기 (JSON 형식으로 받음) + 오류를 알기 쉬운 말로
async function askClaude(Anthropic, client, { system, schema, content, maxTokens }) {
  let response;
  try {
    response = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: maxTokens,
      system,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{ role: 'user', content }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw httpError(400, 'Claude API 키가 올바르지 않아요.');
    if (e instanceof Anthropic.RateLimitError) throw httpError(429, 'Claude 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
    if (e instanceof Anthropic.BadRequestError) throw httpError(502, `Claude 요청 오류: ${e.message}`);
    if (e instanceof Anthropic.APIConnectionError) throw httpError(502, 'Claude에 연결하지 못했어요.');
    if (e instanceof Anthropic.APIError) throw httpError(502, `Claude 오류 (${e.status ?? '연결'})`);
    throw e;
  }
  if (response.stop_reason === 'refusal') throw httpError(422, 'Claude가 이번 요청은 처리하지 않았어요.');
  if (response.stop_reason === 'max_tokens') throw httpError(502, '가사가 너무 길어서 끝까지 받지 못했어요.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  try { return JSON.parse(text); } catch { throw httpError(502, 'Claude 응답을 읽지 못했어요. 다시 시도해 주세요.'); }
}

/* ---------- Claude: 노래 분위기를 먼저 읽고, 그 말투로 줄마다 직역 ---------- */
export const MOOD_SYSTEM = `You help a Korean learner study Japanese song lyrics. The learner will polish the Korean translation themselves; you give them a well-grounded starting point.

First read the whole song and work out its mood: the emotion and atmosphere, who is speaking to whom, and one consistent Korean register that fits (반말 or 해요체, monologue or address, plain or lyrical endings). Then translate every numbered line into Korean.

Translation rules:
- Stay faithful to each line's meaning: do not add, drop, or merge content, and keep one output per numbered line.
- Use natural Korean word order, but keep the original images and metaphors rather than replacing them.
- Keep the chosen register and sentence endings consistent across the whole song so it reads as one voice.
- Do not rhyme or freely adapt; this is a faithful translation with the right tone, not a singable lyric.

Mood fields, all written in Korean and short:
- "summary": one or two sentences on the song's overall emotion and atmosphere.
- "voice": who speaks to whom, in a few words.
- "tone": the Korean register you chose and why, in one sentence, with one or two example endings.
- "keywords": three to five short mood words.
- "notes": up to three expressions whose nuance is easy to miss. "expr" quotes at most 15 characters of the Japanese; "nuance" explains in one Korean sentence.`;

export const MOOD_SCHEMA = {
  type: 'object',
  properties: {
    mood: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        voice: { type: 'string' },
        tone: { type: 'string' },
        keywords: { type: 'array', items: { type: 'string' } },
        notes: {
          type: 'array',
          items: {
            type: 'object',
            properties: { expr: { type: 'string' }, nuance: { type: 'string' } },
            required: ['expr', 'nuance'],
            additionalProperties: false,
          },
        },
      },
      required: ['summary', 'voice', 'tone', 'keywords', 'notes'],
      additionalProperties: false,
    },
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { line: { type: 'integer' }, text: { type: 'string' } },
        required: ['line', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['mood', 'lines'],
  additionalProperties: false,
};

const clip = (v, n) => String(v ?? '').trim().slice(0, n);
export function cleanMood(m) {
  m = m || {};
  return {
    summary: clip(m.summary, 300),
    voice: clip(m.voice, 120),
    tone: clip(m.tone, 200),
    keywords: (Array.isArray(m.keywords) ? m.keywords : []).map((k) => clip(k, 20)).filter(Boolean).slice(0, 5),
    notes: (Array.isArray(m.notes) ? m.notes : [])
      .map((x) => ({ expr: clip(x?.expr, 20), nuance: clip(x?.nuance, 200) }))
      .filter((x) => x.expr && x.nuance).slice(0, 3),
  };
}

export async function claudeMoodTranslate(Anthropic, key, { title, artist, original }, clientOptions = {}) {
  key = (key || '').trim();
  if (!key) throw httpError(400, 'Claude API 키가 없어요. ⚙ API 키 설정에서 넣어 주세요.');
  const client = new Anthropic({ apiKey: key, ...clientOptions });
  const numbered = original.map((o, i) => (o.trim() ? `${i + 1}. ${o}` : null)).filter(Boolean).join('\n');
  const parsed = await askClaude(Anthropic, client, {
    system: MOOD_SYSTEM, schema: MOOD_SCHEMA, maxTokens: 20000,
    content: `곡: ${title || '(제목 모름)'} / ${artist || '(가수 모름)'}\n\n줄 번호가 붙은 가사 원문입니다. 노래 전체의 분위기를 먼저 정리하고, 그 말투로 모든 줄을 직역해 주세요.\n\n${numbered}`,
  });
  const lines = original.map(() => '');
  for (const l of Array.isArray(parsed.lines) ? parsed.lines : []) {
    const i = l?.line - 1;
    if (Number.isInteger(i) && i >= 0 && i < original.length && original[i].trim()) lines[i] = clip(l.text, 400);
  }
  const want = original.filter((o) => o.trim()).length, got = lines.filter(Boolean).length;
  if (got < want * 0.8) throw httpError(502, '직역을 다 받지 못했어요. 다시 시도해 주세요.');
  return { mood: cleanMood(parsed.mood), lines };
}
