# kr-uni-assembly 작업 지침
배포와 인수인계 전에 `.agents/skills/kr-uni-assembly/SKILL.md`를 읽는다.
`signatures.csv`를 법률문서(`.hwpx`·`.pdf`)로 변환할 때는 `.agents/skills/kr-uni-legal-doc/SKILL.md`를 읽는다.
파일이 없으면 `README.md`의 ‘수동 배포’를 따른다.
대학과 이메일 도메인을 추측하지 않는다.
온보딩 시 제출할 현안을 먼저 확인해 사용자 문구로 안건을 확정하고, 배포·이관 전 개설자(총대) 학교 이메일 OTP 본인 확인(`npm run verify:organizer`)을 우회하지 않는다.
비밀값을 채팅으로 받거나 로컬 비밀 파일을 읽지 않는다.
생성 파일은 프리셋 명령으로만 갱신한다.
검증한 트리와 배포 대상이 다르면 중단한다.
해외 차단을 유지하고 국내 접속을 별도로 확인한다.
운영 이관과 파기는 `HANDOFF.md`에서 구분하며, 모든 파기 작업은 자동 실행하지 않고 운영자(총대)의 명시적 허락을 먼저 받는다.
