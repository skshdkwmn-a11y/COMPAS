/* ======================================================================
 *  test-runner.js — 시연/테스트 자동화 모듈
 *
 *  이 파일은 시연 패키지(frontend-test)에서만 로드됩니다.
 *  production 패키지(frontend)에서는 존재하지 않습니다.
 *
 *  주요 기능:
 *    1. 페이지 로드 시 demo-video.mp4 자동 로드 (한 번만 재생)
 *    2. 페이지 로드 후 일정 주기로 7개 감정 중 무작위 하나를 70%↑로 spike
 *       (영상 재생 상태와 무관하게 차트는 항상 흐름)
 *
 *  명세서 의도:
 *    "임시 시뮬레이션은 UI의 내구성과 비동기 처리를 확인하기 위한 것이며,
 *     실제 모델이 준비되면 즉시 제거할 수 있도록 독립 모듈로 분리한다."
 * ====================================================================== */

(function () {
  'use strict';

  // ===== 시연 자동화 설정 =====
  const DEMO_VIDEO_PATH = 'demo-video.mp4';

  // 페이지 로드 후 첫 spike까지 대기 (ms)
  const FIRST_SPIKE_AFTER_MS = 7000;
  // 그 다음 spike 사이 간격 (ms)  — 자동 트리거 쿨다운 10초 고려해서 충분히 띄움
  const SPIKE_INTERVAL_MS = 20000;
  // 30Hz 기준 180 프레임 = 6초. 부드러운 종 모양 곡선이 6초간 진행.
  const FORCE_SPIKE_FRAMES = 180;

  // 무작위로 고를 감정 목록 (전체 7개 중 어느 거든 spike 가능)
  const SPIKE_EMOTIONS = ['angry', 'sad', 'happy', 'fearful', 'disgust', 'surprised', 'calm'];

  function onAppReady(ctx) {
    console.log('[TestRunner] 시연 자동화 시작');
    autoLoadDemoVideo(ctx);
    scheduleRandomSpikes();
  }

  /**
   * demo-video.mp4 자동 로드 (loop 없음, 한 번만 재생)
   * 영상 동작과 차트 흐름은 독립적이므로 영상이 끝나도 차트는 계속 흐름.
   */
  function autoLoadDemoVideo(ctx) {
    fetch(DEMO_VIDEO_PATH, { method: 'HEAD' })
      .then(res => {
        if (!res.ok) {
          console.log('[TestRunner] demo-video.mp4 없음, 자동 로드 건너뜀');
          return;
        }
        const { elements: els, state } = ctx;

        // 업로드 모드로 전환
        state.inputMode = 'upload';
        els.btnWebcam.classList.remove('active');
        els.btnUpload.classList.add('active');
        ctx.setPlaybackEnabled(true);

        const v = els.videoPlayer;
        v.src = DEMO_VIDEO_PATH;
        v.muted = true;       // 자동재생 정책 회피
        v.loop = false;       // 한 번만 재생
        v.playsInline = true;
        v.load();
        v.play().catch(() => {});

        ctx.hidePlaceholder();
        console.log('[TestRunner] demo-video.mp4 자동 로드 완료');
      })
      .catch(() => { /* 조용히 무시 */ });
  }

  /**
   * 주기적으로 무작위 감정을 spike시켜 자동 트리거를 시연한다.
   * 명세서: "특정 감정 수치가 70%를 돌파하도록 의도적으로 데이터 조작하여
   *         자동 트리거 마커가 잘 뜨는지 확인"
   */
  function scheduleRandomSpikes() {
    const fire = () => {
      const emo = SPIKE_EMOTIONS[Math.floor(Math.random() * SPIKE_EMOTIONS.length)];
      if (window.Backend && typeof window.Backend.forceSpike === 'function') {
        window.Backend.forceSpike(emo, FORCE_SPIKE_FRAMES);
        console.log(`[TestRunner] ${emo} 감정 강제 spike 발동`);
      }
    };
    // 첫 spike
    setTimeout(fire, FIRST_SPIKE_AFTER_MS);
    // 이후 주기적 반복
    setInterval(fire, SPIKE_INTERVAL_MS);
  }

  // export
  window.TestRunner = { onAppReady };
  console.log('[TestRunner] test-runner.js 로드됨');

})();
