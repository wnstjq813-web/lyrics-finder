// 가사 찾기 — 내 컴퓨터에서만 도는 작은 서버
// - 페이지(index.html)를 띄우고
// - DeepL 직역(/api/translate)과 Claude 「어색한 곳 찾기」(/api/review)를 중계합니다.
// - API 키는 이 폴더의 keys.json에만 저장되고 페이지 코드에는 들어가지 않습니다.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import Anthropic from '@anthropic-ai/sdk';
import { deeplTranslate, claudeReview, claudeMoodTranslate, httpError } from './review-core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOST = '127.0.0.1';
const PORT = 47615;
const ORIGIN = `http://${HOST}:${PORT}`;
const KEYS_FILE = path.join(here, 'keys.json');
const PAGE_FILE = path.join(here, 'index.html');
const IDLE_EXIT_MS = 20 * 60 * 1000; // 페이지가 닫히고 20분 지나면 서버도 꺼짐

/* ---------- API 키 ---------- */
function loadKeys() {
  try { return JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')); } catch { return {}; }
}
function saveKeys(k) { fs.writeFileSync(KEYS_FILE, JSON.stringify(k, null, 2), 'utf8'); }

/* ---------- 직역·리뷰는 review-core.mjs (GitHub Pages 버전과 공용) ---------- */

/* ---------- HTTP ---------- */
function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
function readJSON(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 300_000) { reject(httpError(413, '너무 커요')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(httpError(400, '잘못된 요청')); } });
    req.on('error', reject);
  });
}

let lastSeen = Date.now();
const server = http.createServer(async (req, res) => {
  lastSeen = Date.now();
  try {
    const url = new URL(req.url, ORIGIN);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      return send(res, 200, fs.readFileSync(PAGE_FILE, 'utf8'), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      const k = loadKeys();
      return send(res, 200, { app: 'lyrics-finder', deepl: !!k.deepl, claude: !!k.anthropic });
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      // 다른 웹사이트가 이 서버를 몰래 부르지 못하게: 우리 페이지에서 온 요청만 받음
      const origin = req.headers.origin;
      const okOrigins = [ORIGIN, `http://localhost:${PORT}`];
      if (req.headers['x-lyrics-app'] !== '1' || (origin && !okOrigins.includes(origin))) return send(res, 403, { error: '허용되지 않은 요청' });
      const body = await readJSON(req);
      if (url.pathname === '/api/keys') {
        const k = loadKeys();
        for (const name of ['deepl', 'anthropic']) {
          if (body[name] === null) delete k[name];
          else if (typeof body[name] === 'string' && body[name].trim()) k[name] = body[name].trim();
        }
        saveKeys(k);
        return send(res, 200, { deepl: !!k.deepl, claude: !!k.anthropic });
      }
      if (url.pathname === '/api/translate') {
        const lines = Array.isArray(body.lines) ? body.lines.map(String).slice(0, 400) : [];
        return send(res, 200, { lines: await deeplTranslate(loadKeys().deepl, lines) });
      }
      if (url.pathname === '/api/mood') {
        const original = Array.isArray(body.original) ? body.original.map(String).slice(0, 400) : [];
        return send(res, 200, await claudeMoodTranslate(Anthropic, loadKeys().anthropic, { title: String(body.title || ''), artist: String(body.artist || ''), original }));
      }
      if (url.pathname === '/api/review') {
        const original = Array.isArray(body.original) ? body.original.map(String).slice(0, 400) : [];
        const draft = Array.isArray(body.draft) ? body.draft.map(String).slice(0, 400) : [];
        return send(res, 200, await claudeReview(Anthropic, loadKeys().anthropic, { title: String(body.title || ''), artist: String(body.artist || ''), original, draft, mood: body.mood && typeof body.mood === 'object' ? body.mood : null }));
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, e.status || 500, { error: e.status ? e.message : '서버에서 문제가 생겼어요.' });
    if (!e.status) console.error(e);
  }
});

// 창 없이 켜지므로 문제가 생기면 server.log에 남김
const LOG_FILE = path.join(here, 'server.log');
function log(msg) { try { fs.appendFileSync(LOG_FILE, `[${new Date().toLocaleString()}] ${msg}\n`, 'utf8'); } catch { /* 무시 */ } }
process.on('uncaughtException', (e) => { log('오류: ' + (e.stack || e)); process.exit(1); });

// 기본 브라우저로 페이지 열기 (cmd를 거치지 않고 Windows의 URL 열기 기능을 직접 호출)
function openBrowser() {
  if (process.argv.includes('--no-open')) return Promise.resolve();
  return new Promise((resolve) => {
    const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', `${ORIGIN}/`], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', (e) => { log('브라우저 열기 실패: ' + e.message); resolve(); });
    child.on('spawn', () => { log('브라우저 열기 요청'); child.unref(); resolve(); });
  });
}

server.on('error', async (e) => {
  if (e.code === 'EADDRINUSE') {
    // 이미 켜져 있으면 브라우저만 열고 끝냄
    try {
      const j = await (await fetch(`${ORIGIN}/api/status`)).json();
      if (j.app === 'lyrics-finder') { log('이미 켜져 있어서 브라우저만 엶'); await openBrowser(); setTimeout(() => process.exit(0), 1500); return; }
    } catch { /* 다른 프로그램이 포트를 쓰는 중 */ }
    log(`포트 ${PORT}을(를) 다른 프로그램이 쓰고 있어요.`);
    process.exit(1);
  }
  log('서버 오류: ' + e.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  log(`서버 시작: ${ORIGIN}/`);
  openBrowser();
});

setInterval(() => { if (Date.now() - lastSeen > IDLE_EXIT_MS) { log('오래 안 써서 서버 종료'); process.exit(0); } }, 60_000);
