---
name: kr-uni-assembly
description: 한국 324개 대학 학생총회 소집 요구 서명 오픈소스 키트(kr-uni-assembly)의 대학 프리셋 검색·적용, 학교별 컬러·로고·OG 세팅, Cloudflare(D1/Turnstile/WAF KR-only/Secrets) 멱등 자동 프로비저닝, 로컬·라이브 검증, 배포, 총대 인수인계 및 법률문서 제출을 단계별로 안내·수행한다. "OO대 학생총회 서명 사이트 만들어줘/배포해줘", "kr-uni-assembly 세팅" 요청 시 활성화한다.
---

# kr-uni-assembly 배포 · 운영 스킬

국내 어느 대학이든 324개 대학 프리셋에서 선택해 학교별 컬러·도메인·보안·해외 차단(KR-only)·실시간 보안 관제가 완비된 원페이지 서명 사이트를 Cloudflare Workers + D1에 재현 가능하게 배포한다.

## 사용자 친절 안내 원칙
- 사용자가 비개발자·학생 총대일 수 있으므로, Cloudflare·DNS·WAF·시크릿 같은 용어를 쉬운 말로 풀어 설명한다.
- 매 단계가 끝날 때 **① 지금 완료된 것, ② 사용자가 확인할 사항, ③ 다음 단계**를 2~3줄로 명확히 안내한다.
- Cloudflare 계정·도메인·메일 서비스(Resend/Brevo/SES)가 아직 준비되지 않았으면, 어디서 무료 계정을 만들고 어느 메뉴에서 값(`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, API 토큰, 메일 키)을 가져오는지 단계별로 안내한다.
- 단, **API 키·비밀번호는 절대 채팅으로 받지 말고** 로컬 터미널 비공개 프롬프트 또는 `chmod 0600 .secrets.local`에만 직접 입력하도록 안내한다.

## 5단계 결정론 배포 FSM (`.deploy-state.json`)

```text
INIT
  -> Phase 1: npm run preset:search -- "<대학명>" --json           [PRESET_SELECTED]
  -> Phase 2: 단일 배치 확인 -> site.config.json -> preset:apply   [PRESET_APPLIED]
  -> Phase 3: doctor -> verify:mail-dns -> cf:provision/cf:secrets [CF_PROVISIONED]
  -> Phase 4: 로컬 전수 검증 -> deploy -> verify:live              [VERIFIED_LIVE]
  -> Phase 5: handover:guide / doc:export / 승인 파기              [HANDOVER_READY]
```

### Phase 1 — 대학 프리셋 검색 (도메인 추론 금지)
1. `npm run preset:search -- "<대학명>" --json`을 실행한다.
2. 결과 1순위가 정확 일치(`score >= 0.98`, 2순위 `< 0.85`)이고 `verifiedLevel === "catalog_verified"`가 아니면 **자동 선택하지 않고** 상위 5개 후보 표(`presetId | 정식명 | 허용 이메일 도메인 | 학번 형식 | 검증상태`)를 제시해 확정받는다.
3. 홈페이지 도메인만으로 학생 웹메일 도메인을 추측하지 않는다.

### Phase 2 — 한 번에 확인 & 프리셋 적용 (핑퐁 최소화)
아래 항목을 이해하기 쉬운 체크리스트 한 메시지로 모아 확인받은 뒤 `site.config.json`을 작성하고 `npm run preset:apply -- --id <presetId> --json`을 실행한다(`public/brand/og.png`, `public/robots.txt`, `public/sitemap.xml` 자동 생성).
1. **대학·도메인**: 선택 대학(`presetId`), 허용 이메일 도메인(추가/제외 유무), 학번 형식
2. **로고**: 기본 이니셜 방패 SVG 유지 vs 사용 허가를 받은 `custom/logo.{svg,png,webp}`(1파일, 512KB 이하)
3. **공개 주소·Cloudflare**: 커스텀 도메인(`assembly.<도메인>`)과 `CLOUDFLARE_ZONE_ID`
4. **메일 발송**: 서비스 선택(`resend` 기본 / `brevo` / `ses`)과 운영자가 소유한 발신 주소 `mailFrom`(대학 `.ac.kr`/`.edu` 사칭 불가)
5. **안건·운영자**: 주최 단체명(`organizerName`), 총대 성명(`representative`), 개인정보 보호책임자(`privacyOfficer`), 수령 기구(`thirdPartyRecipient`), 중립적 안건 제목(`agendaTitle`)·요약(`agendaSummary`)·안건 목록(`agendaItems`)
6. **파기 승인 이메일·관제(시크릿)**:
   - `ADMIN_EMAIL` (**필수**): 나중에 서명 파기 시 6자리 승인번호를 받을 **총대 본인 학교 이메일**(해당 대학 허용 도메인)
   - `ALERT_WEBHOOK_URL` (**선택**): 관리자 로그인 실패·파기 요청 등 중요 보안 이벤트 발생 시 알림을 받을 Slack/Discord HTTPS 웹훅 URL

### Phase 3 — Cloudflare 멱등 자동 프로비저닝 & Zero-Leak 시크릿 주입
1. `npm run doctor -- --json`으로 Node(`>=22.19`), Wrangler, `.gitignore`, Cloudflare API 토큰 권한을 점검한다.
2. `npm run verify:mail-dns -- --json`으로 발신 도메인의 SPF·DKIM·DMARC·MX를 확인한다.
3. `npm run cf:provision -- --json`으로 D1(`apac`), `wrangler.jsonc`(`workers_dev: false`, `preview_urls: false`, `run_worker_first: true`), Turnstile 위젯, WAF KR-only 규칙 안전 병합, Edge Rate Limit, Custom Domain을 멱등 설정한다.
4. `npm run cf:secrets -- --json`은 로컬 터미널(에코-오프 TTY 또는 `chmod 0600 .secrets.local`)에서만 메일 키·`ADMIN_EMAIL`(학교 도메인 검증)·선택 `ALERT_WEBHOOK_URL`을 읽어 `wrangler secret bulk -` stdin으로 주입한다.

### Phase 4 — 로컬 해시 락 검증 · 배포 · 라이브 검증
1. 배포 전 아래 검증 게이트를 전수 통과한다:
   - `npm run skill:lint`
   - `npm run check:presets`
   - `npm run check:compliance`
   - `npm run typecheck`
   - `npm run test`
   - `npm run build`
2. `npm run deploy -- --record-verified --json`으로 트리 해시를 잠근 뒤 `npm run deploy -- --json`으로 마이그레이션과 배포를 실행한다.
3. `npm run verify:live -- --url https://<도메인> --json`을 실행한다:
   - 한국(`loc=KR`): `/`, `/robots.txt`, `/sitemap.xml`, `/api/health`, `/api/stats`, 무인증 `/api/admin/session`(`401`), 외부 도메인 거부(`403`/`422`)를 모두 검증한다.
   - 해외(`loc!=KR`): `/`와 `/api/stats`의 `403` + `X-Geo-Block: fail-closed` 응답을 정상 차단으로 기록하고, 한국 거주 운영자용 확인 명령을 안내한다.

### Phase 5 — 접수 마감 · 명부 문서화 · 총대 인수인계 · 승인 파기
1. **총대 이관**: `npm run handover:guide`를 확인하고 총대 터미널에서 `npm run handover:rotate`로 관리자 비밀번호·`ADMIN_EMAIL`·세션/OTP 페퍼·메일 키를 교체한 뒤 초기 구축자 권한을 회수한다.
2. **접수 마감**: Cloudflare 대시보드(`Workers & Pages → Settings → Variables`) 또는 `wrangler.jsonc`에서 `SIGNATURES_CLOSED`를 `"1"`로 변경한다.
3. **명부 내보내기 & 법률문서 생성**: 총대가 `/admin`에서 `signatures.csv`를 내려받은 뒤, `.agents/skills/kr-uni-legal-doc/SKILL.md`에 따라 `npm run doc:export`로 정통 흑백 법률문서 형식의 `.hwpx`·`.pdf` 제출본을 생성한다.
4. **승인 기반 영구 파기**: 서명·키·인프라 파기는 **절대 자동 실행하지 않는다**. 제출·요건 확인 종료 후 **총대의 명시적 허락**이 있을 때만 `/admin`에서 본인 학교 이메일(`ADMIN_EMAIL`) 6자리 승인번호 + 비밀번호 + `PURGE-ALL-SIGNATURES` + 승인 체크박스로 파기하고, 이후 `npm run handover:purge-infra`(`APPROVE` + 확인 문구)로 암호화 키·D1을 삭제한다.

## 절대 금지 가드레일
- **파기 자동 실행 금지**: `/admin` 영구 파기, `handover:purge-infra`, `cf:secrets --reset-data-keys`는 반드시 운영자(총대)의 명시적 사전 허락과 수동 승인을 거친다.
- **시크릿 Zero-Leak**: 채팅창에 API 키·토큰·비밀번호를 요구하거나 `.secrets.local`, `.handover.local.json`, `.dev.vars`, `.env`를 읽지 않는다.
- **생성 파일·우회 배포 금지**: `src/generated/*`, `wrangler.jsonc`를 수동 편집하거나 `npx wrangler deploy`를 직접 실행하지 않는다.
- **해외 차단 해제 금지**: 해외 환경에서 `verify:live`가 `403`을 반환해도 Geoblock이나 `workers_dev`를 완화하지 않는다.
- **중립성·무상한·무캠퍼스·상표권 준수**: 정족수·목표 상한 바, 캠퍼스 분리, 결론 선취 문구를 넣지 않고 대학 공식 로고를 Git에 커밋하지 않는다.
