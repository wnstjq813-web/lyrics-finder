# 가사 찾기

일본 노래 가사를 쉽게 찾고, 직접 한국어로 번역해 보는 공부용 페이지예요.

- 제목·가수·링크·스크린샷 아무거나 넣으면 곡을 알아내서 가사를 보여 줘요 (LRCLIB, iTunes 검색, 위키백과).
- 앨범 단위로도 찾을 수 있고, 수록곡마다 가사가 있는지 표시해요.
- 즐겨찾기와 내 번역은 각자의 브라우저에 저장돼요.
- DeepL 직역을 초안으로 넣고, 「✨ 어색한 곳 찾기」로 Claude가 어색한 표현을 최대 5군데까지 짧게 짚어 줘요. 최종 번역은 직접 써요.

## 쓰는 법

**웹 (GitHub Pages)** — 페이지를 열고 ⚙ API 키 설정에서 자기 DeepL·Claude 키를 넣으세요. 키는 그 브라우저에만 저장되고 DeepL·Anthropic에 요청할 때만 쓰여요. 공용 PC에서는 다 쓴 뒤 지워 주세요.

**내 PC** — Node.js를 설치하고 `npm install` 뒤 `start.vbs`(또는 `npm start`)로 실행하면 `http://127.0.0.1:47615`에서 열려요. 이때 키는 이 폴더의 `keys.json`에만 저장돼요 (저장소에는 올라가지 않음).

## 구성

| 파일 | 하는 일 |
|---|---|
| `index.html` | 페이지 전체 |
| `review-core.mjs` | DeepL 직역·Claude 리뷰 (PC 서버와 웹이 함께 씀) |
| `server.mjs`, `start.vbs` | 내 PC에서 돌리는 작은 서버 |
| `worker/` | DeepL 중계 Cloudflare Worker (DeepL은 브라우저에서 바로 부를 수 없어서). 키를 저장하지 않고, 허용한 사이트에서 온 요청만 받아요 |

### Worker 배포

```
cd worker
npx wrangler login
npx wrangler deploy
```

`wrangler.toml`의 `ALLOWED_ORIGINS`에 GitHub Pages 주소(`https://<아이디>.github.io`)를 넣고, 배포된 Worker 주소를 `index.html`의 `DEEPL_PROXY`에 넣으세요.

가사 저작권은 각 권리자에게 있어요. 개인 공부용으로만 써 주세요.
