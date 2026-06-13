/* ======================================================================
 *  real-backend.js — 실제 백엔드 연동 모듈 (골격)
 *
 *  이 파일은 실제 파이썬 백엔드와의 통신만 담당합니다.
 *  test-backend.js와 정확히 동일한 외부 인터페이스(window.Backend)를
 *  제공하므로, index.html의 <script> 한 줄만 바꾸면 즉시 교체 가능합니다.
 *
 *  교체 방법:
 *    index.html에서
 *      <script src="test-backend.js"></script>
 *    를
 *      <script src="real-backend.js"></script>
 *    로 바꾸기. main.js는 한 줄도 수정 필요 없음.
 *
 *  ===== 백엔드와 합의해야 할 통신 스펙 =====
 *
 *  1) 실시간 LSTM 스트림 (WebSocket)
 *     - URL: wss://<host>/realtime
 *     - 클라이언트 → 서버:
 *         바이너리 메시지로 비디오 프레임(JPEG/640px 권장) 30FPS 전송
 *     - 서버 → 클라이언트:
 *         JSON 메시지를 30FPS로 푸시
 *         {
 *           "landmarks": [[x, y], ...],   // 478개 점, 0.0~1.0 정규화
 *           "emotions":  {                 // 7개 감정 확률, 합 100
 *             "angry": 12.3, "sad": 5.0, "happy": 8.2, "fearful": 4.1,
 *             "disgust": 3.5, "surprised": 2.9, "calm": 64.0
 *           },
 *           "frame":     12345,            // 프레임 번호
 *           "timestamp": 1717650000000     // 서버 타임스탬프 (ms)
 *         }
 *
 *  2) Face-LLaVA 심층 분석 (HTTP POST)
 *     - URL: POST <host>/api/analyze
 *     - 요청: multipart/form-data
 *         image:   캡처된 .jpg Blob
 *         trigger: JSON 문자열 { dominant: 'angry', score: 82 }
 *     - 응답: application/json
 *         {
 *           "primary_emotion":   "행복",
 *           "micro_expressions": "큰 눈, 웃는 입, 주름 없음",
 *           "analysis":          "그 사람은 웃고 있는 것처럼..."
 *         }
 *
 *  3) 챗봇 질의 (HTTP POST)
 *     - URL: POST <host>/api/chat
 *     - 요청: application/json   { "query": "..." }
 *     - 응답: application/json   { "answer": "..." }
 *
 *  ※ 위 스펙은 명세서 [3. 데이터 흐름] 항목 기준입니다.
 *    백엔드 담당자와 최종 확정 후 아래 URL/필드명만 맞추면 됩니다.
 * ====================================================================== */

(function () {
  'use strict';

  // ===== 환경 설정 (배포 시 수정) =====
  const CONFIG = {
    // 백엔드 호스트 — 개발 시 'localhost:8000', 배포 시 실제 도메인
    HTTP_BASE: 'http://localhost:8000',
    WS_URL:    'ws://localhost:8000/realtime',

    // 엔드포인트
    ANALYZE_PATH: '/api/analyze',
    CHAT_PATH:    '/api/chat',

    // WebSocket 재연결 정책
    WS_RECONNECT_DELAY_MS: 2000,
  };

  // ===== 감정 키 (백엔드와 동일해야 함) =====
  const EMOTIONS = [
    'angry', 'sad', 'happy', 'fearful', 'disgust', 'surprised', 'calm',
  ];

  // ===== 내부 상태 =====
  let ws = null;
  let streamHandlers = null;
  let reconnectTimer = null;
  let shouldStream = false;

  // ===========================================================
  //  실시간 스트림 — WebSocket
  // ===========================================================

  function openWebSocket() {
    if (ws && ws.readyState !== WebSocket.CLOSED) return;

    ws = new WebSocket(CONFIG.WS_URL);

    ws.onopen = () => {
      console.log('[Backend] WebSocket 연결됨');
    };

    ws.onmessage = (event) => {
      // 서버가 30FPS로 푸시하는 LSTM 분석 결과
      try {
        const data = JSON.parse(event.data);
        if (streamHandlers && typeof streamHandlers.onFrame === 'function') {
          streamHandlers.onFrame({
            landmarks: (data.landmarks || []).map(p =>
              Array.isArray(p) ? { x: p[0], y: p[1] } : p
            ),
            emotions:  data.emotions || {},
            frame:     data.frame || 0,
            timestamp: data.timestamp || Date.now(),
          });
        }
      } catch (err) {
        console.warn('[Backend] 메시지 파싱 실패:', err);
      }
    };

    ws.onerror = (err) => {
      console.warn('[Backend] WebSocket 에러:', err);
    };

    ws.onclose = () => {
      console.log('[Backend] WebSocket 닫힘');
      if (shouldStream) {
        // 자동 재연결
        reconnectTimer = setTimeout(openWebSocket, CONFIG.WS_RECONNECT_DELAY_MS);
      }
    };
  }

  /**
   * 비디오 프레임을 백엔드로 전송 (30FPS 권장)
   *
   * ※ 현재는 호출만 제공. 실제 전송 트리거 시점은 main.js에서 결정 필요.
   *   예) main.js에서 setInterval(() => Backend.sendFrame(captureBlob), 33);
   *   또는 requestAnimationFrame 기반.
   *
   * @param {Blob} jpegBlob - 비디오 프레임 .jpg Blob
   */
  function sendFrame(jpegBlob) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (!jpegBlob) return;
    ws.send(jpegBlob);  // 바이너리로 전송
  }

  // ===========================================================
  //  Public API
  // ===========================================================
  const Backend = {

    MODE: 'real',
    EMOTIONS,

    startRealtimeStream(handlers) {
      streamHandlers = handlers;
      shouldStream = true;
      openWebSocket();
    },

    stopRealtimeStream() {
      shouldStream = false;
      streamHandlers = null;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (ws) {
        ws.close();
        ws = null;
      }
    },

    isStreaming() {
      return ws !== null && ws.readyState === WebSocket.OPEN;
    },

    /**
     * 비디오 프레임 전송 (real-backend 전용)
     * 명세서: "프론트엔드가 비디오 프레임을 파이썬 백엔드로 전송 (30FPS)"
     *
     * main.js에서 이 함수를 호출해 주세요. test-backend.js에는 이 함수가
     * 없으므로 `if (Backend.sendFrame)` 로 가드해서 사용하면 안전합니다.
     */
    sendFrame,

    /**
     * Face-LLaVA 심층 분석 요청
     *
     * 백엔드 응답 형식:
     *   {
     *     "primary_emotion":   "행복",
     *     "micro_expressions": "큰 눈, 웃는 입, 주름 없음",
     *     "analysis":          "그 사람은 웃고 있는 것처럼..."
     *   }
     */
    async requestDeepAnalysis(payload) {
      const fd = new FormData();
      fd.append('image', payload.imageBlob, 'capture.jpg');
      fd.append('trigger', JSON.stringify(payload.triggerData || {}));

      const t0 = performance.now();
      const res = await fetch(CONFIG.HTTP_BASE + CONFIG.ANALYZE_PATH, {
        method: 'POST',
        body: fd,
      });
      if (!res.ok) {
        throw new Error(`분석 요청 실패: HTTP ${res.status}`);
      }
      const data = await res.json();
      return {
        report: {
          primary_emotion:   data.primary_emotion   || '',
          micro_expressions: data.micro_expressions || '',
          analysis:          data.analysis          || '',
        },
        elapsedMs: performance.now() - t0,
      };
    },

    /**
     * 챗봇 질의응답
     *
     * 백엔드 응답 형식: { "answer": "..." }
     */
    async requestChatQuery(query) {
      const res = await fetch(CONFIG.HTTP_BASE + CONFIG.CHAT_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      if (!res.ok) {
        throw new Error(`챗 요청 실패: HTTP ${res.status}`);
      }
      const data = await res.json();
      return {
        answer: data.answer || '',
      };
    },

    /**
     * test-backend.js와 인터페이스 호환을 위한 더미 메서드.
     * 실제 백엔드 모드에서는 강제 트리거가 의미 없음.
     */
    forceSpike() {
      console.warn('[Backend] forceSpike는 test 모드에서만 동작합니다.');
    },

  };

  window.Backend = Backend;
  console.log('[Backend] real-backend.js 로드됨 (실제 백엔드 모드)');

})();
