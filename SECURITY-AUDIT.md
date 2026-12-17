# kr-uni-assembly 보안 감사 보고서

**대상:** `kr-uni-assembly` (Cloudflare Workers + Hono + D1, `web_api` surface)
**일자:** 2026-12-18 (패치 및 재검증 완료)
**방법:** 전수 소스 리뷰, 위협 모델 기반 경계 분석, 저장소 자체 검증 게이트 및 `workerd` + Miniflare D1 적대적 테스트 실행

---

## 1. 요약

**발견된 취약점 없음.** 인증·인가, 입력 검증, 개인정보 암호화, 상태 전이, 요청 위조 방어, 오라클 완화, CI 공급망 핀 고정, 수동 승인 기반 파기 및 시크릿 관리 경계에서 설계 의도와 구현이 일치함을 확인했다.

| 구분 | 결과 |
| --- | --- |
| 치명적·높음·중간·낮음 취약점 | 0건 |
| 검토한 서버 라우트 | 전체 (`/api/*`, 공개·관리자) |
| 미들웨어 경계 | 전체 (geoblock, origin guard, security headers, admin auth, pre-gate) |
| 검증 게이트 | 전부 통과 (`skill:lint`, `check:presets`, `check:compliance`, `typecheck`, `build`) |
| 테스트 | 62/62 통과 |

---

## 2. 점검 범위

- **서버:** `src/server/index.ts`, `routes/{public,admin}.ts`, `middleware/{geoblock,origin-guard,security,admin-auth}.ts`, `lib/{crypto,rate-limit,email,turnstile,csv}.ts`, `env.ts`
- **공유 로직:** `src/shared/{schema,identity,color-engine}.ts`
- **클라이언트:** `src/client/{main,admin}.ts`, `modules/{api,sign-flow,stats,modals,inapp-escape}.ts`, HTML 템플릿
- **데이터 계층:** `migrations/0001_init.sql` (제약조건·트리거 포함)
- **운영 스크립트:** `scripts/*.ts` (프로비저닝, 시크릿 주입, 배포 게이트, 인수인계, 컴플라이언스 린트)
- **빌드/CI:** `vite.config.ts`, `wrangler.template.jsonc`, `.github/workflows/ci.yml`

---

## 3. 확인한 통제 — 문제없음

### 접근 통제·요청 위조
- **KR 전용 이중 차단:** Cloudflare WAF 룰과 Worker의 `geoblockMiddleware`가 각각 국가를 검사하며, `CF-IPCountry` 헤더가 아닌 `request.cf.country`만 신뢰한다. 국가 판별 불가 시 fail-closed(`403`, `X-Geo-Block: fail-closed`).
- **Origin·CSRF·Content-Type·메서드:** `originGuardMiddleware`가 `Sec-Fetch-Site`, `Sec-Fetch-Mode`, `Origin`을 `APP_ORIGIN`과 정확히 대조하고, `GET`·`HEAD`·`POST` 외 메서드를 `405`로 거부하며, JSON 외 요청을 `415`로 거부하고, 스트림 단위로 4096바이트 상한을 강제한다. JSON 파싱 후 루트 비객체·`__proto__`/`constructor`/`prototype` 키·깊이 8 초과 중첩을 `400`으로 거부한다.
- **관리자 인증·세션:** `__Host-` 접두사 + `HttpOnly`/`Secure`/`SameSite=Strict` 쿠키, 세션 토큰은 해시 저장(`id_hash`), 세션을 IP 해시(`ip_hmac`)에 바인딩, 새 로그인 시 기존 세션 일괄 폐기, `X-CSRF-Token` HMAC 상수시간 비교, 만료·폐기 세션 거부.

### 인증·상태 전이·오라클 완화
- **OTP 생명주기:** 6자리 CSPRNG 난수, 목적(`sign`/`withdraw`)·이메일 해시·챌린지 ID를 HMAC에 바인딩, 5분 만료, 5회 시도 제한(`attempts CHECK 0..5`), `UPDATE ... RETURNING` 기반 원자적 소비로 동시 요청 재사용을 차단(`409 OTP_ALREADY_USED`). 새 OTP 발급 시 같은 이메일·목적의 이전 활성 OTP를 즉시 `LOCKED` 처리.
- **Turnstile:** 토큰·hostname·action·challenge 시각(±5초 허용)을 모두 검증하고, 업스트림 오류 시 `503`으로 fail-closed.
- **열거·타이밍 오라클 완화:** 미가입 철회 요청과 실발송 철회 요청 모두 단조 시계(`performance.now()`) 기반 `450–600ms` 균일 하한 페이싱을 적용하고 동일한 형식의 챌린지 응답을 반환한다.
- **중복 방지·학번 오라클 제거:** `email_hmac`·`student_id_hmac` UNIQUE, `ON CONFLICT DO NOTHING`, Google 도트/공유 도메인 정규화 통일. 충돌 시 이메일·학번 구분 없이 단일 `409 ALREADY_SIGNED`만 반환한다. HMAC 도메인 분리(`email:`, `student:`, `ip:`, `limit:`) 적용.

### 입력 검증·출력·헤더
- 모든 요청이 strict `valibot` 스키마로 파싱되며, 이메일·학번·이름·학과는 NFKC 정규화, 제로폭·BiDi 제어 문자 제거 및 화이트리스트 정규식으로 검증. 이메일 로컬파트 `%`와 학과 선두 수식 문자 차단. 학번 정규식은 안전 패턴으로 별도 제한(`safeStudentIdPattern`).
- SQL은 전부 바인딩 파라미터 사용 — 문자열 보간 없음.
- 클라이언트 DOM 조작은 `textContent`/`createElement` 전용, `innerHTML`·`eval`·인라인 핸들러 부재. 인증 재개 데이터는 AES-GCM + AAD(`resume:challengeId:domain`)로 바인딩.
- CSV 내보내기는 수식 인젝션 문자(`= + - @ | %`, 탭/CR/LF)를 선행 `'`로 이스케이프하고, 명부에 개인 이메일을 포함하지 않는다.
- Strict CSP(`default-src 'none'`, `worker-src`/`manifest-src`/`media-src 'none'`, `unsafe-inline` 금지), HSTS preload, `X-Frame-Options: DENY`, `Server`/`X-Powered-By` 제거, `/api/*`·`/admin` `X-Robots-Tag: noindex, nofollow`.

### 개인정보·암호·수동 승인 파기
- PII는 **AES-256-GCM** + 필드별 AAD(`email_hmac:status:field`)로 암호화되어 필드 바꿔치기 복호화가 불가하다.
- 패스워드는 순수 WebCrypto **PBKDF2-SHA256(100,000회 고정)**, 16바이트 salt 검증, 상수시간 비교(`safeEqual`), `node:` 런타임 의존성 0건.
- 서명 명부는 자동 파기되지 않는다(정기 cron은 만료된 OTP·레이트리밋·세션·30일 경과 보안 이벤트만 정리). `/api/admin/purge`는 등록된 운영자 학교 이메일(`ADMIN_EMAIL`)로 발송된 6자리 파기 승인번호(`POST /api/admin/purge/request`, 5분 유효·단일 사용) + 명시적 승인(`approved: true`) + 사유 + 비밀번호 재입력 + 확인 문구(`PURGE-ALL-SIGNATURES`)를 모두 요구하며, CLI 파기(`handover:purge-infra`)와 키 초기화(`cf:secrets --reset-data-keys`)는 대화형 TTY 승인(`APPROVE`)과 확인 문구 없이는 실행되지 않는다.
- 보안 관제(`src/server/lib/monitor.ts`): 해외 차단·Origin/메서드 위조·레이트리밋·Turnstile 실패·OTP 잠금·관리자 로그인 실패·세션/CSRF 거부·내보내기·파기 요청/실패/실행을 무PII 구조화 로그(Cloudflare Workers Logs)와 D1 `security_events`에 기록하고 `/admin` 실시간 보안 관제 대시보드에 집계한다. 선택 시크릿 `ALERT_WEBHOOK_URL` 설정 시 `critical` 이벤트를 SSRF 차단 검증된 HTTPS 웹훅(Slack·Discord 호환)으로 즉시 발송한다.

### 메일·운영 스크립트·CI 공급망
- OTP 메일은 `.ac.kr` 발신 차단, 본문 링크 포함 거부, 루프 억제 헤더 적용, Resend `Idempotency-Key` 전달.
- 프로덕션 Wrangler 설정은 `workers_dev: false`, `preview_urls: false`, `run_worker_first: true`를 강제 검증하고, 배포 전 트리 해시 락(`verified_tree_sha256`)으로 검증한 트리와 배포 대상 불일치 시 중단한다.
- GitHub Actions(`.github/workflows/ci.yml`)는 `actions/checkout`, `actions/setup-node`, `gitleaks/gitleaks-action` 모두 40자리 전체 커밋 SHA로 핀 고정했다.
- 시크릿은 TTY 에코-오프 또는 소유자 `0600` 파일에서만 읽어 stdin으로 주입하며, 심볼릭 링크·권한과 `.gitignore` 규칙을 검증한다.

---

## 4. 검증 실행 결과

| 게이트 | 결과 |
| --- | --- |
| `npm run skill:lint` | 통과 |
| `npm run check:presets` | 통과 (324개 대학 프리셋) |
| `npm run check:compliance` | `COMPLIANT` |
| `npm run typecheck` | 통과 |
| `npm run build` | 통과 |
| `npm run test` | **62/62 통과** (adversarial T01–T13 + preset 검증) |
