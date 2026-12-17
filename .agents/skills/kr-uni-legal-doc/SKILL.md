---
name: kr-uni-legal-doc
description: /admin에서 내보낸 signatures.csv를 rhwp(HWPX)로 대한민국 공식 법률·공문서 양식(흑백 명조체·표지 학생총회 소집 요구서 + 별첨 재학생/졸업생 연서명부·반복 헤더·쪽번호·메타데이터 제거)의 .hwpx와 인쇄용 .pdf로 변환·검증한다. "signatures.csv를 한글/HWPX/PDF 문서로 만들어줘", "명부 제출 문서 생성", "rhwp로 소집요구서 작성" 요청 시 활성화한다.
---

# kr-uni-legal-doc — 학생총회 소집 요구서·연서명부 법률문서 생성 스킬 (`rhwp`)

`/admin`에서 내보낸 `signatures.csv`를 AI-slop·컬러 강조 없는 **정통 흑백 법률·공문서 양식**의 `.hwpx`(한컴오피스 한글 호환)와 인쇄용 `.pdf`로 변환하고, `rhwp`로 메타데이터 제거·구조 검증·레이아웃 이상 탐지까지 일괄 완료한다.

## 사전 조건
1. `rhwp` CLI (`v0.9.2+`)가 `PATH`에 있어야 한다(`rhwp --version`으로 확인).
   - 미설치 시 공식 릴리즈(`https://github.com/edwardkim/rhwp/releases`)에서 OS·아키텍처별 바이너리를 내려받아 SHA-256 검증 후 설치하거나 `cargo install rhwp --locked --bin rhwp`로 설치한다.
2. 시스템에 한글 명조 계열 폰트(`Noto Serif CJK KR` 또는 `함초롬바탕`)가 설치되어 있어야 한다.

## 3단계 실행 절차

### 1단계 · 입력 확인 (PII 출력 금지)
- 사용자에게 `signatures.csv` 경로와 소집 요구 대표자(총대) 성명·연락처·제출 수령 기구·작성일자를 확인한다(미지정 시 `site.config.json` 값 사용).
- **절대 금지**: `signatures.csv`의 서명자 이름·학번·학과 내용을 채팅·로그에 출력하거나 Git 추적 경로에 복사하지 않는다.

### 2단계 · 법률문서 `.hwpx` + `.pdf` 생성 및 자동 검증
```sh
npm run doc:export -- \
  --csv <경로/signatures.csv> \
  --out-dir exports \
  --basename <출력파일명> \
  --representative "<총대 성명>" \
  --contact "<연락처>" \
  --recipient "<총학생회/중앙운영위원회>" \
  --date YYYY-MM-DD \
  --json
```
시각 점검이 필요하면 `--preview-png`를 추가해 쪽별 PNG를 `exports/<출력파일명>-preview/`에 함께 생성한다(실제 개인정보가 든 CSV의 미리보기 PNG는 점검 직후 삭제한다).

내부 파이프라인은 다음 5단계를 결정론적으로 실행한다:
1. RFC 4180 CSV 파싱(UTF-8 BOM·CSV 수식 방어 `'` 복원·KST 변환) 및 `enrolled`(재학생)·`alumni`(졸업생) 분리 정렬.
2. 정통 흑백 법률문서 OWPML `.hwpx` 조립:
   - **A4 세로(`210×297mm`)**, 명조체(`Noto Serif CJK KR`), 순흑(`#000000`) + 무채색 회색 음영(`#F0F0F0`·`#EFEFEF`·`#F6F6F6`)만 사용(파란색·장식·이모지·정족수 막대 금지).
   - **1면**: `학 생 총 회  소 집  요 구 서` (수신·제목·요구주체·대표자·연락처·집계기준 표, `제1. 상정 안건`, `제2. 연서명 집계 현황`, `제3. 소집 요구 취지 및 제출 사항`, `제4. 별첨 서류`, 작성일자, 대표자 서명·날인란, 하단 수령 기구 `귀중`).
   - **별첨 1(새 쪽)**: `별첨 1. 재학생 연서명부` — 6열(`연번 | 성명 | 학번 | 학과(부) | 인증 도메인 | 서명일시 (KST)`), 쪽 넘어갈 때 헤더 행 자동 반복(`repeatHeader=1`).
   - **별첨 2(새 쪽, 졸업생 존재 시)**: `별첨 2. 졸업생 연서명부` — 동일 6열 반복 헤더.
   - 전 쪽 머리말(1면 숨김) 및 바닥글 쪽번호(`- 1 -`, `- 2 -`).
3. `rhwp edit sanitize`로 작성자·OS·편집 이력·미리보기 메타데이터 완전 제거(`chmod 0600`).
4. `rhwp verify --expect-table-count` 및 `rhwp layout-anomaly --strict --json`으로 표 개수·오버플로·텍스트 겹침·쪽 밖 이탈 `0건` 검증.
5. `rhwp export-pdf --profile print --font-path /usr/share/fonts --fallback-serif "Noto Serif CJK KR"`로 인쇄용 `.pdf` 생성(`chmod 0600`) 및 SHA-256 해시 출력.

### 3단계 · 제출 및 사본 파기
- 산출물(`exports/<name>.hwpx`, `exports/<name>.pdf`)은 `.gitignore` 대상이며 권한 `0600`으로 저장된다.
- 총학생회·중앙운영위원회 제출 시 암호 설정 압축(ZIP/PDF, 비밀번호 별도 채널 전달) 또는 인쇄본으로 공식 접수하고 접수 확인을 받는다.
- 요건 확인 및 보관 종료 후 `HANDOFF.md`에 따라 로컬 CSV·HWPX·PDF·미리보기 PNG와 서버 데이터를 운영 대표자 승인을 거쳐 영구 파기한다.

## 절대 금지 가드레일
- **AI-slop·컬러 금지**: 파란색·브랜드 컬러·둥근 카드·아이콘·이모지·정족수 달성률을 넣지 않는다.
- **PII Zero-Leak**: 서명자 명단 원문을 채팅·로그·Git 커밋·PR에 절대 남기지 않는다.
- **레이아웃 게이트 생략 금지**: `rhwp layout-anomaly --strict`에서 이상 신호가 나오면 그대로 제출하지 않고 열 폭·폰트 설정을 바로잡아 0건을 확인한다.
