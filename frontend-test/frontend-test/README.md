# 비대면 심리·감정 분석 시스템 — 시연(DEMO) 패키지

이 패키지는 **백엔드 없이 UI 전체 흐름을 자동 시연**하기 위한 독립 패키지입니다. 명세서 [3. 모델 연동 대비 모듈 분리] 요구사항에 따라, 시연용 자산과 실제 백엔드 연동 자산을 별도 zip으로 분리했습니다.

## 실행

별도 빌드/설치 없이 동작합니다.

**옵션 A — 가장 간단**: `index.html` 더블클릭

**옵션 B — 권장 (웹캠도 쓰려면)**: 정적 서버

```bash
python -m http.server 5500
# 브라우저: http://localhost:5500
```

또는 VS Code Live Server 확장 → `index.html` 우클릭 → "Open with Live Server"

## 자동 시연 흐름

페이지 열면 자동 진행:

1. **0초**: 헤더 "스트리밍 중" 활성화, 더미 백엔드(`test-backend.js`)가 7개 감정 데이터 30Hz로 생성
2. **0초**: `demo-video.mp4` 자동 재생 (loop)
3. **0~7초**: 영역 B(LSTM 차트)에 가짜 감정 곡선이 흐름
4. **7초**: `test-runner.js`가 분노 감정을 강제로 70%↑ 돌파시킴 → 빨간 점선 + 트리거 토스트 + 영역 C 자동 캡처
5. **7~12초**: 더미 Face-LLaVA 분석 응답이 타자기 효과로 출력 (이 동안 영역 A/B는 멈추지 않음)
6. **이후**: 챗 입력으로 추가 시연 가능

상단 가운데 **노란색 DEMO MODE 뱃지**가 떠서 진짜 모드와 구분됩니다.

## 폴더 구성

```
frontend-test/
├── index.html             시연 진입점 (DEMO MODE 뱃지 포함)
├── style.css              디자인
├── main.js                UI 로직
├── test-backend.js        더미 데이터 발생기 (sin 기반 7개 감정 + 478 랜드마크)
├── test-runner.js         시연 자동화 (영상 자동 로드 + 강제 트리거)
├── demo-video.mp4         시연 영상 (RAVDESS)
├── vendor/
│   └── chart.umd.min.js   Chart.js 4.4.0
└── README.md              이 파일
```

## 시연 영상 교체

`demo-video.mp4` 파일을 다른 영상으로 교체하면 자동 인식됩니다. 파일명만 `demo-video.mp4`로 유지하세요. 100MB 이하 권장.

## 시연 파라미터 조정

`test-runner.js` 상단 상수를 조정하면 시나리오가 바뀝니다:

```js
const DEMO_VIDEO_PATH = 'demo-video.mp4';
const FORCE_SPIKE_AFTER_MS = 7000;    // 강제 트리거까지 대기 (ms)
const FORCE_SPIKE_EMOTION  = 'angry'; // spike할 감정
const FORCE_SPIKE_FRAMES   = 60;      // spike 지속 프레임
```

## 시연 영상 추출 시 추천 동작

1. 페이지 로드 후 자동으로 분노 spike가 발생하는 7초까지 보여주기
2. 영역 C에서 타자기 효과로 텍스트가 출력되는 동안 좌측이 끊기지 않는 모습 강조
3. 분석 완료 후 챗 입력창에 질문 입력 → 응답 누적
4. "현재 프레임 심층 분석" 버튼 수동 클릭 → 플래시 효과 + 또 다른 분석 트리거

## 실제 백엔드 연동을 위한 별도 패키지

이 시연 패키지와 별도로 **`frontend-prod.zip`(또는 `frontend.zip`)** 패키지를 받아 실제 백엔드 연동에 사용하세요. 그 패키지에는 `real-backend.js` (WebSocket + HTTP) 기반 진짜 모드만 들어있고, 시연용 코드는 일절 없습니다.
