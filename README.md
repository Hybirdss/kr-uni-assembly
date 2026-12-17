# kr-uni-assembly

국내 **324개 대학** 학생총회 소집 요구 서명 사이트를 안전하게 구축·배포하고, 수집된 명부를 **법률·공문서 형식의 한글(`.hwpx`)·PDF**로 바로 출력해 총학생회에 제출할 수 있는 오픈소스 키트입니다.

Cloudflare Workers + D1 + Turnstile 기반으로 운영 비용 부담을 최소화했으며, 처음 사이트를 열어보는 학생 대표자(총대)도 AI 에이전트 안내 또는 5단계 명령으로 그대로 재현할 수 있습니다.

---

## 미리보기

> 아래 화면은 오픈소스 설명용 가상 학교 **「한국대학교」(태극기)**와 가상 명부 **「ㅇㅇ대학교」(홍길동·001218)**로 생성한 예시입니다. 실제 배포 시 선택한 대학의 색상·도메인·학번 형식·안건이 자동 반영됩니다.

### 웹 서명 사이트 (PC · 모바일 반응형)

| PC (`>= 1024px` · 2단 분할) | 모바일 (`< 1024px` · 히어로 카드형) |
| :---: | :---: |
| <img src="docs/images/preview-desktop.png" alt="한국대학교 학생총회 소집 요구 PC 화면" width="560" /> | <img src="docs/images/preview-mobile.png" alt="한국대학교 학생총회 소집 요구 모바일 화면" width="210" /> |

### 제출용 법률·공문서 출력 (`rhwp` · `.hwpx` & `.pdf`)

| 1면 · 학생총회 소집 요구서 | 별첨 · 재학생/졸업생 연서명부 (반복 헤더) |
| :---: | :---: |
| <img src="docs/images/legal-petition-cover.png" alt="ㅇㅇ대학교 학생총회 소집 요구서 예시" width="380" /> | <img src="docs/images/legal-petition-roster.png" alt="ㅇㅇ대학교 재학생 연서명부 예시" width="380" /> |

---

## 주요 특징

- **국내 324개 대학 프리셋 내장** ([universities.kr.json](data/universities.kr.json)) — 대학을 고르면 허용 이메일 도메인(복수·통합 도메인 및 교직원 도메인 제외 규칙 포함), 학번 정규식, WCAG 대비 기준을 맞춘 브랜드 컬러, 카카오톡·에브리타임 공유용 `og:image`, `robots.txt`/`sitemap.xml`이 자동 생성됩니다.
- **이메일 단독 인증 + 재학생/졸업생 분리 집계** — 별도 회원가입 없이 학교 공식 이메일 6자리 일회용 인증번호(OTP)만으로 본인 확인하며, 정족수 상한 바나 캠퍼스 분리 없이 투명한 실집계만 표시합니다.
- **법률·공문서 `.hwpx` · `.pdf` 자동 생성** — `/admin`에서 받은 `signatures.csv`를 `rhwp`로 흑백 명조체 소집 요구서 + 재학생/졸업생 별첨 연서명부(`.hwpx`, `.pdf`)로 변환합니다.
- **Cloudflare 자동 프로비저닝 & 총대 인수인계** — D1(`apac`), Turnstile, KR 전용 WAF, Edge Rate Limit, 커스텀 도메인을 CLI로 멱등 설정하고, 구축 후 총대 계정으로 깔끔하게 이관할 수 있습니다.

---

## 개인정보 보호 및 보안 설계

서명하는 학생과 명부를 책임지는 총대 모두 안심할 수 있도록 Zero-Gap 보안 기준으로 설계되었으며, 실제 `workerd` + Miniflare D1 환경에서 **63개 적대적 테스트**를 통과했습니다. 자세한 검증 내역은 [SECURITY-AUDIT.md](SECURITY-AUDIT.md)와 [SECURITY.md](SECURITY.md)에서 확인할 수 있습니다.

| 보호 영역 | 적용 방식 |
| --- | --- |
| **개인정보 암호화** | 이름·학번·학과(부)는 서버에서 **AES-256-GCM**(필드별 AAD 바인딩)으로 암호화해 저장하며, DB에는 평문 개인정보를 남기지 않습니다. |
| **중복 방지·최소 제공** | 이메일과 학번은 각각 도메인 분리된 **HMAC-SHA256** 키 해시로 중복을 검사합니다. 제출용 CSV에는 개인 이메일 앞부분을 제외하고 인증 도메인만 포함합니다. |
| **해외 접속·봇 차단** | Cloudflare WAF와 Worker 양쪽에서 **대한민국(`KR`) 외 접속을 fail-closed(`403`) 차단**하고, Turnstile·6자리 단일 활성 OTP(5분/5회 잠금)·IP/서브넷/이메일 다층 레이트리밋을 적용합니다. |
| **웹 취약점 방어** | 인라인 스크립트·스타일을 전면 금지하는 **Strict CSP**, Same-Origin/메서드/프로토타입 키 검사, CSV 수식 인젝션 방어, `node:` 런타임 의존성 0건(순수 WebCrypto PBKDF2 100,000회)을 유지합니다. |
| **개설자 학생 확인** | 사이트 개설자(총대)도 배포 전 `npm run verify:organizer`로 **본인 학교 이메일 6자리 OTP 인증**을 통과해야 시크릿 주입·배포가 열리며, 총대 이관 시 새 총대도 동일하게 인증합니다. |
| **수동 승인 파기** | 서명 명부는 **절대 자동 파기되지 않습니다.** `/admin` 파기 시 등록된 **총대 본인 학교 이메일(`ADMIN_EMAIL`) 6자리 승인번호** + 비밀번호 재입력 + 확인 문구(`PURGE-ALL-SIGNATURES`) + 확인 창을 모두 통과해야 합니다. |
| **실시간 보안 관제** | `/admin` 대시보드에서 최근 24시간 보안 이벤트(관리자 로그인 실패, 세션·CSRF 거부, OTP 잠금, 차단 건수 등)를 확인하고, 선택 시크릿 `ALERT_WEBHOOK_URL`로 Slack·Discord 실시간 알림을 받을 수 있습니다. |

---

## AI로 가장 쉽게 시작하기 (권장)

이 저장소에는 배포·운영 스킬([kr-uni-assembly](.agents/skills/kr-uni-assembly/SKILL.md))과 법률문서 생성 스킬([kr-uni-legal-doc](.agents/skills/kr-uni-legal-doc/SKILL.md))이 함께 들어 있습니다.

Claude Code, Codex, Cursor, Antigravity 등 AI 코딩 도구에서 이 폴더를 열고 아래처럼 말하면 AI가 처음부터 끝까지 단계별로 안내합니다.

```text
OO대학교 학생총회 소집 요구 서명 사이트 만들어서 배포해줘
```

1. AI가 324개 대학 프리셋에서 학교와 허용 이메일 도메인을 찾아 확정하고, **제출하고 싶은 현안**을 먼저 물어 정식 학생총회 상정 안건(`agendaTitle`·`agendaSummary`·`agendaItems`)을 함께 정리합니다.
2. 총대 정보, 공개 도메인, 발송 메일 서비스(`resend`/`brevo`/`ses`), 학생 본인 확인 및 파기 승인용 총대 학교 이메일(`ADMIN_EMAIL`)을 한 번에 확인합니다.
3. API 키·토큰 같은 비밀값은 채팅창에 적지 않고 본인 컴퓨터의 터미널 입력란 또는 `0600 .secrets.local`에만 넣도록 안내한 뒤, 로컬 터미널에서 **`npm run verify:organizer`**로 개설자가 해당 학교 학생(재학생·졸업생)이 맞는지 6자리 이메일 OTP로 직접 인증합니다.
4. 배포 완료 후 국내 접속·보안 헤더·SEO 검증까지 마치고, 서명 마감 뒤에는 `"signatures.csv를 한글/PDF 법률문서로 만들어줘"`라고 말하면 제출용 `.hwpx`·`.pdf`까지 완성합니다.

---

## 직접 설정 · 배포하기 (3줄 빠른 시작)

### 사전 준비물
- **Node.js `>= 22.19.0`**
- **Cloudflare 계정** (무료 요금제 가능) 및 본인 소유 도메인 1개 (`CLOUDFLARE_ACCOUNT_ID`, API 토큰 — Zone ID는 도메인으로 자동 탐색 가능)
- **메일 발송 서비스 1곳**: Resend(기본, 무료 구간 제공) · Brevo · AWS SES 중 선택 + 발신 도메인 SPF/DKIM/DMARC 설정 (`.ac.kr`/`.edu` 발신 사칭 불가)
- **개설자(총대) 본인 학교 이메일 (`ADMIN_EMAIL`)**: 개설 시 학생 본인 확인 및 추후 파기 승인번호 수신용

### 1) 설치 · 대화형 설정 · 자동 배포

JSON을 직접 편집하거나 `chmod 0600`·`export`를 일일이 칠 필요 없이, 아래 **3줄**로 설정부터 배포·검증까지 끝납니다.

```sh
npm ci
npm run setup    # 대화형 마법사: 학교 선택 · 제출 현안 입력 · .secrets.local(0600) 자동 생성
npm run launch   # DNS 점검 · 개설자 학교 메일 6자리 OTP 인증 · Cloudflare 구축 · 배포 · 라이브 검증 일괄 실행
```

> - **로고 변경(선택)**: 기본값은 학교 이니셜 방패 SVG입니다. 사용 허가를 받은 로고가 있다면 `custom/logo.{svg,png,webp}`(1파일, 512KB 이하, Git 자동 제외)를 두고 `npm run preset:apply`만 실행하세요.
> - **초기 관리자 비밀번호**: `npm run launch` 완료 후 `.handover.local.json`(권한 `0600`)에 생성됩니다. 비밀번호 관리자에 옮긴 뒤 파일을 삭제하세요.
> - **중단 시 이어서 실행**: DNS 전파 대기 등으로 중간에 멈춰도 `npm run launch`를 다시 실행하면 이미 완료된 학생 인증·리소스를 건너뛰고 이어서 진행합니다.

### 2) 운영 · 접수 마감 · 법률문서 출력 · 인수인계 · 승인 파기

- **서명 접수 마감 / 재개**:
  ```sh
  npm run close    # 신규 서명만 차단 (현황 조회·철회·/admin 유지)
  npm run reopen   # 다시 열기
  ```
- **제출용 한글(`.hwpx`) · PDF 법률문서 출력**: 국내에서 `https://<customDomain>/admin`에 로그인해 `signatures.csv`를 내려받은 뒤, [`rhwp` v0.9.2+](https://github.com/edwardkim/rhwp/releases)를 설치하고 한 줄만 실행합니다(`site.config.json`의 총대·수령 기구·오늘 날짜 자동 적용, 결과는 `exports/`에 `0600` 저장).
  ```sh
  npm run doc:export -- --csv signatures.csv
  ```
- **총대 인수인계**: 새 총대 기기에서 `npm run handover:guide` → `npm run verify:organizer` → `npm run handover:rotate` 순서로 비밀번호·`ADMIN_EMAIL`·키를 교체하고 기존 개발자 권한을 제거합니다. ([HANDOFF.md](HANDOFF.md))
- **보관 종료 후 승인 파기**: 제출·요건 확인 완료 후 총대의 명시적 승인을 거쳐 `/admin`에서 **본인 학교 이메일 6자리 승인번호 + 비밀번호 + 확인 문구**로 서명 데이터를 파기하고, 터미널에서 `npm run handover:purge-infra`(`APPROVE` + 확인 문구)로 암호화 키와 D1을 물리 삭제합니다.

<details>
<summary>단계별 개별 명령어 펼치기 (고급 사용자 · 트러블슈팅용)</summary>

`.secrets.local`(권한 `0600`, [.env.example](.env.example) 참고)에 저장된 값은 아래 모든 명령에서 자동으로 불러옵니다.

```sh
# 1) 대학 검색 및 프리셋 적용
npm run preset:search -- "<대학명>" --json
cp site.config.example.json site.config.json   # 안건·총대·도메인 작성
npm run preset:apply -- --id <presetId> --json

# 2) 환경·DNS 점검 및 개설자 학교 학생 본인 확인
npm run doctor -- --json
npm run verify:mail-dns -- --json
npm run verify:organizer -- --json

# 3) Cloudflare 프로비저닝 및 시크릿 주입
npm run cf:provision -- --json
npm run cf:secrets -- --json

# 4) 로컬 검증 · 해시 잠금 · 배포 · 라이브 확인
npm run deploy -- --record-verified --json
npm run deploy -- --json
npm run verify:live -- --url https://<customDomain> --json
```

</details>

---

## 문서 및 라이선스

- [HANDOFF.md](HANDOFF.md) — 총대 인수인계, 접수 마감, 명부 제출, 승인 파기 절차
- [SECURITY.md](SECURITY.md) — 취약점 비공개 신고 및 Zero-Gap 보안 기준
- [SECURITY-AUDIT.md](SECURITY-AUDIT.md) — 전수 보안 감사 및 63개 적대적 테스트 검증 결과
- [NOTICE.md](NOTICE.md) — 대학 명칭·상표권 비제휴 고지
- [LICENSE](LICENSE) — MIT License
