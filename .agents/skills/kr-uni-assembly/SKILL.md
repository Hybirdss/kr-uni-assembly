---
name: kr-uni-assembly
description: 한국 324개 대학 학생총회 소집 요구 서명 오픈소스 키트(kr-uni-assembly)의 대학 프리셋 검색·적용, 제출 현안(안건) 정리, 개설자 학교 학생 이메일 OTP 본인 확인(verify:organizer), 학교별 컬러·로고·OG 세팅, Cloudflare(D1/Turnstile/WAF KR-only/Secrets) 멱등 자동 프로비저닝, 로컬·라이브 검증, 배포, 총대 인수인계 및 법률문서 제출을 단계별로 안내·수행한다. "OO대 학생총회 서명 사이트 만들어줘/배포해줘", "kr-uni-assembly 세팅" 요청 시 활성화한다.
---

# kr-uni-assembly 배포 · 운영 스킬

국내 어느 대학이든 324개 대학 프리셋에서 선택해 학교별 컬러·도메인·보안·해외 차단(KR-only)·실시간 보안 관제가 완비된 원페이지 서명 사이트를 Cloudflare Workers + D1에 재현 가능하게 배포한다.

## 사용자 친절 안내 원칙
- 사용자가 비개발자·학생 총대일 수 있으므로, Cloudflare·DNS·WAF·시크릿 같은 용어를 쉬운 말로 풀어 설명한다.
- 매 단계가 끝날 때 **① 지금 완료된 것, ② 사용자가 확인할 사항, ③ 다음 단계**를 2~3줄로 명확히 안내한다.
- Cloudflare 계정·도메인·메일 서비스(Resend/Brevo/SES)가 아직 준비되지 않았으면, 어디서 무료 계정을 만들고 어느 메뉴에서 값(`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, API 토큰, 메일 키)을 가져오는지 단계별로 안내한다.
- 단, **API 키·비밀번호·인증번호(OTP)는 절대 채팅으로 받지 말고** 사용자가 로컬 터미널에서 `npm run setup`(대화형 설정·`0600 .secrets.local` 자동 생성) 또는 비공개 프롬프트에 직접 입력하도록 안내한다. `.secrets.local`에 저장된 값은 모든 CLI 명령(`doctor`, `verify:organizer`, `cf:provision`, `cf:secrets`, `deploy`, `launch`, `close`, `handover:*`)에서 자동 로드된다.
- 사용자가 직접 한 번에 진행하기를 원하면 `npm run setup` → `npm run launch` 2단계 원스톱 명령을 우선 안내할 수 있다.

## 5단계 결정론 배포 FSM (`.deploy-state.json`)

```text
INIT
  -> Phase 1: preset:search + 제출 현안(안건) 확인 + 학생 본인 확인 안내   [PRESET_SELECTED]
  -> Phase 2: 단일 배치 확인 -> site.config.json -> preset:apply          [PRESET_APPLIED]
  -> Phase 3: doctor -> verify:mail-dns -> verify:organizer               [ORGANIZER_VERIFIED]
              -> cf:provision -> cf:secrets                               [CF_PROVISIONED]
  -> Phase 4: 로컬 전수 검증 -> deploy -> verify:live                     [VERIFIED_LIVE]
  -> Phase 5: handover:guide / doc:export / 승인 파기                     [HANDOVER_READY]
```

### Phase 1 — 대학 확정 · 제출 현안 파악 · 학생 본인 확인 안내
1. `npm run preset:search -- "<대학명>" --json`을 실행한다.
2. 결과 1순위가 정확 일치(`score >= 0.98`, 2순위 `< 0.85`)이고 `verifiedLevel === "catalog_verified"`가 아니면 **자동 선택하지 않고** 상위 5개 후보 표(`presetId | 정식명 | 허용 이메일 도메인 | 학번 형식 | 검증상태`)를 제시해 확정받는다. 홈페이지 도메인만으로 학생 웹메일 도메인을 추측하지 않는다.
3. **제출하고 싶은 현안 질문(필수)**: 사용자에게 **어떤 현안으로 학생총회 소집을 요구하려는지** 먼저 묻는다(학내 사안, 제도·예산 개선, 특정 사안에 대한 입장 결의, 찬반 토론·표결 요구 등).
   - 사용자가 알려준 현안의 취지를 반영해 정식 학생총회 상정 안건 초안(`agendaTitle`, `agendaSummary`, `agendaItems`: 예 `제1호 <현안>에 관한 건`, 필요 시 `제2호 결의 안건의 결과에 따른 후속 행동 위임에 관한 건`)을 제시하고 **사용자가 직접 문구를 확정**하도록 한다.
   - AI가 임의로 정치적 입장이나 안건을 지어내거나 강요하지 않는다.
4. **개설자 학교 학생 본인 확인 안내**: 해당 대학 구성원이 직접 개설하는지 확인하기 위해 Phase 3에서 본인 학교 이메일(`ADMIN_EMAIL`, `@<허용도메인>`)로 6자리 인증번호를 받아 로컬 터미널에서 학생 본인 확인(`npm run verify:organizer`)을 진행해야 시크릿 주입·배포가 열린다고 사전에 안내한다.

### Phase 2 — 한 번에 확인 & 프리셋 적용 (핑퐁 최소화)
아래 항목을 이해하기 쉬운 체크리스트 한 메시지로 모아 확인받은 뒤 `site.config.json`을 작성하고 `npm run preset:apply -- --id <presetId> --json`을 실행한다(`public/brand/og.png`, `public/robots.txt`, `public/sitemap.xml` 자동 생성).
1. **대학·도메인**: 선택 대학(`presetId`), 허용 이메일 도메인(추가/제외 유무), 학번 형식
2. **확정 현안·안건**: Phase 1에서 사용자가 확정한 `agendaTitle`, `agendaSummary`, `agendaItems`(기본 예시 문구 금지)
3. **운영자·수령 기구**: 주최 단체명(`organizerName`), 총대 성명(`representative`), 개인정보 보호책임자(`privacyOfficer`), 수령 기구(`thirdPartyRecipient`, 예: `OO대학교 총학생회 중앙운영위원회`)
4. **로고**: 기본 이니셜 방패 SVG 유지 vs 사용 허가를 받은 `custom/logo.{svg,png,webp}`(1파일, 512KB 이하)
5. **공개 주소·Cloudflare**: 커스텀 도메인(`assembly.<도메인>`)과 `CLOUDFLARE_ZONE_ID`
6. **메일 발송**: 서비스 선택(`resend` 기본 / `brevo` / `ses`)과 운영자가 소유한 발신 주소 `mailFrom`(대학 `.ac.kr`/`.edu` 사칭 불가)
7. **학생 본인 확인·파기 승인 이메일 & 관제(시크릿)**:
   - `ADMIN_EMAIL` (**필수**): 개설자(총대) 학생 본인 확인(`verify:organizer`) 및 추후 명부 파기 시 6자리 승인번호를 받을 **본인 학교 이메일**(해당 대학 허용 도메인)
   - `ALERT_WEBHOOK_URL` (**선택**): 관리자 로그인 실패·파기 요청 등 중요 보안 이벤트 발생 시 알림을 받을 Slack/Discord HTTPS 웹훅 URL

### Phase 3 — 환경 점검 · 개설자 학생 본인 확인 · Cloudflare 프로비저닝 & 시크릿 주입
1. `npm run doctor -- --json`으로 Node(`>=22.19`), Wrangler, `.gitignore`, Cloudflare API 토큰 권한을 점검한다.
2. `npm run verify:mail-dns -- --json`으로 발신 도메인의 SPF·DKIM·DMARC·MX를 확인한다.
3. **`npm run verify:organizer -- --json`** (**필수 개설자 학생 인증**):
   - 사용자가 **본인 로컬 터미널(대화형 TTY)**에서 직접 실행한다.
   - `0600 .secrets.local` 또는 비공개 입력에서 메일 키와 `ADMIN_EMAIL`을 읽어 해당 대학 허용 학생 도메인 여부를 검증(교직원 도메인·외부 메일·`+` 별칭 차단)한 뒤 6자리 인증번호를 발송한다.
   - 사용자가 학교 메일함에서 받은 6자리 번호를 터미널에 직접 입력해 통과하면 `.deploy-state.json`에 무개인정보 검증 영수증(`ORGANIZER_VERIFIED`)이 기록된다.
   - 이 단계를 통과하지 않거나 학교(`presetId`)·`ADMIN_EMAIL`이 바뀌면 `cf:secrets`와 `deploy`가 자동 차단된다.
4. `npm run cf:provision -- --json`으로 D1(`apac`), `wrangler.jsonc`(`workers_dev: false`, `preview_urls: false`, `run_worker_first: true`), Turnstile 위젯, WAF KR-only 규칙 안전 병합, Edge Rate Limit, Custom Domain을 멱등 설정한다.
5. `npm run cf:secrets -- --json`은 로컬 터미널(에코-오프 TTY 또는 `chmod 0600 .secrets.local`)에서만 메일 키·검증 완료된 `ADMIN_EMAIL`·선택 `ALERT_WEBHOOK_URL`을 읽어 `wrangler secret bulk -` stdin으로 주입한다.

### Phase 4 — 로컬 해시 락 검증 · 배포 · 라이브 검증
1. 배포 전 아래 검증 게이트를 전수 통과한다:
   - `npm run skill:lint`
   - `npm run check:presets`
   - `npm run check:compliance`
   - `npm run typecheck`
   - `npm run test`
   - `npm run build`
2. `npm run deploy -- --record-verified --json`으로 개설자 학생 인증 영수증·실제 안건 작성 여부·트리 해시를 잠근 뒤 `npm run deploy -- --json`으로 마이그레이션과 배포를 실행한다.
3. `npm run verify:live -- --url https://<도메인> --json`을 실행한다:
   - 한국(`loc=KR`): `/`, `/robots.txt`, `/sitemap.xml`, `/api/health`, `/api/stats`, 무인증 `/api/admin/session`(`401`), 외부 도메인 거부(`403`/`422`)를 모두 검증한다.
   - 해외(`loc!=KR`): `/`와 `/api/stats`의 `403` + `X-Geo-Block: fail-closed` 응답을 정상 차단으로 기록하고, 한국 거주 운영자용 확인 명령을 안내한다.

### Phase 5 — 접수 마감 · 명부 문서화 · 총대 인수인계 · 승인 파기
1. **총대 이관**: `npm run handover:guide`를 확인하고 새 총대 터미널에서 먼저 **`npm run verify:organizer`**로 새 총대 본인 학교 이메일을 인증한 뒤 `npm run handover:rotate`로 관리자 비밀번호·`ADMIN_EMAIL`·세션/OTP 페퍼·메일 키를 교체하고 초기 구축자 권한을 회수한다.
2. **접수 마감·재개**: 터미널에서 `npm run close` / `npm run reopen` 한 줄로 전환한다(또는 Cloudflare 대시보드에서 `SIGNATURES_CLOSED`를 `"1"`/`"0"`으로 변경).
3. **명부 내보내기 & 법률문서 생성**: 총대가 `/admin`에서 `signatures.csv`를 내려받은 뒤, `.agents/skills/kr-uni-legal-doc/SKILL.md`에 따라 `npm run doc:export -- --csv signatures.csv`로 정통 흑백 법률문서 형식의 `.hwpx`·`.pdf` 제출본을 생성한다.
4. **승인 기반 영구 파기**: 서명·키·인프라 파기는 **절대 자동 실행하지 않는다**. 제출·요건 확인 종료 후 **총대의 명시적 허락**이 있을 때만 `/admin`에서 본인 학교 이메일(`ADMIN_EMAIL`) 6자리 승인번호 + 비밀번호 + `PURGE-ALL-SIGNATURES` + 승인 체크박스로 파기하고, 이후 `npm run handover:purge-infra`(`APPROVE` + 확인 문구)로 암호화 키·D1을 삭제한다.

## 절대 금지 가드레일
- **개설자 학생 인증 우회 금지**: `.deploy-state.json`의 `organizer_verified_*` 값을 수동 편집하거나 `verify:organizer` 인증번호를 채팅으로 받지 않는다.
- **파기 자동 실행 금지**: `/admin` 영구 파기, `handover:purge-infra`, `cf:secrets --reset-data-keys`는 반드시 운영자(총대)의 명시적 사전 허락과 수동 승인을 거친다.
- **시크릿 Zero-Leak**: 채팅창에 API 키·토큰·비밀번호를 요구하거나 `.secrets.local`, `.handover.local.json`, `.dev.vars`, `.env`를 읽지 않는다.
- **생성 파일·우회 배포 금지**: `src/generated/*`, `wrangler.jsonc`를 수동 편집하거나 `npx wrangler deploy`를 직접 실행하지 않는다.
- **해외 차단 해제 금지**: 해외 환경에서 `verify:live`가 `403`을 반환해도 Geoblock이나 `workers_dev`를 완화하지 않는다.
- **무상한·무캠퍼스·상표권 준수**: 정족수·목표 상한 바, 캠퍼스 분리를 넣지 않고 대학 공식 로고를 Git에 커밋하지 않는다. 안건은 반드시 사용자가 직접 확정한 현안을 그대로 반영한다.
