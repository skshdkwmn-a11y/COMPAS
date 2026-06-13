/* ======================================================================
 *  test-backend.js — UI 검증용 더미 데이터 모듈
 *
 *  명세서 요구:
 *    "프론트엔드 내부에서 타이머를 돌려 초당 10~30회씩 7가지 감정에 대한
 *     무작위 확률 수치(0~100%)를 임의로 발생시켜 차트에 주입"
 *    "임시 데이터 발생 로직은 실제 백엔드 API 호출 함수로 언제든 쉽게
 *     교체할 수 있게 독립적인 모듈로 분리하여 작성"
 *
 *  → 이 파일은 백엔드가 없는 상태에서 UI/차트/트리거/비동기 처리의
 *     내구성을 검증하기 위한 임시 모듈입니다.
 *
 *  실제 백엔드가 준비되면:
 *    index.html에서 이 파일 대신 real-backend.js를 로드하면 됩니다.
 *    main.js는 한 줄도 수정할 필요 없습니다.
 *
 *  외부 인터페이스 (real-backend.js와 동일하게 유지):
 *    window.Backend = {
 *      EMOTIONS:               감정 7종 키 배열
 *      startRealtimeStream(handlers): 실시간 LSTM 데이터 수신 시작
 *      stopRealtimeStream():          실시간 데이터 수신 중단
 *      isStreaming():                 현재 스트림 동작 여부
 *      requestDeepAnalysis(payload):  Face-LLaVA 심층 분석 요청
 *      requestChatQuery(query):       챗봇 질의 응답 요청
 *      forceSpike(emotion, durationFrames):  데모용 강제 트리거 (테스트 전용)
 *    }
 * ====================================================================== */

(function () {
  'use strict';

  // ===== 감정 키 (백엔드와 동일하게 유지해야 함) =====
  const EMOTIONS = [
    'angry', 'sad', 'happy', 'fearful', 'disgust', 'surprised', 'calm',
  ];

  // ===== 실시간 스트림 더미 발생기 =====
  // 명세서: 초당 10~30회 데이터 유입 시뮬레이션
  let streamTimer = null;
  let streamFrame = 0;

  // 자연스러운 변화를 위한 상태값 (sin 기반)
  const emotionState = EMOTIONS.map((_, i) => ({
    base: 15 + Math.random() * 25,
    amp:  10 + Math.random() * 15,
    speed: 0.02 + Math.random() * 0.04,
    phase: (i / EMOTIONS.length) * Math.PI * 2,
  }));

  // 명세서 요구: "특정 감정 수치가 70%를 돌파하도록 의도적으로 데이터 조작"
  //
  // spike는 부드러운 종(bell) 모양 곡선:
  //   코사인 함수 (1 - cos(2πt)) / 2 사용. 모든 점에서 미분이 연속이라
  //   시작/peak/끝 모두 꺾임 없이 매끄러운 S-curve.
  let spikeStartFrame = -1;
  let spikeEndFrame   = -1;
  let spikeEmotion    = null;
  const SPIKE_PEAK    = 600;   // peak 추가량 (실제 표시는 약 73~76%)

  function getSpikeAmount(frame) {
    if (spikeEmotion === null) return 0;
    if (frame < spikeStartFrame || frame >= spikeEndFrame) return 0;

    const total = spikeEndFrame - spikeStartFrame;
    const elapsed = frame - spikeStartFrame;
    const t = elapsed / total;            // 0 → 1
    const bell = (1 - Math.cos(2 * Math.PI * t)) / 2;
    return SPIKE_PEAK * bell;
  }

  function generateEmotionProbs(frame) {
    const raw = emotionState.map((s, i) => {
      let v = s.base + Math.sin(frame * s.speed + s.phase) * s.amp;
      if (spikeEmotion === i) {
        v += getSpikeAmount(frame);
      }
      return Math.max(0, v);
    });
    const sum = raw.reduce((a, b) => a + b, 0);
    const probs = {};
    raw.forEach((v, i) => {
      probs[EMOTIONS[i]] = (v / sum) * 100;
    });
    return probs;
  }

  // ===== 478 랜드마크 더미 좌표 (얼굴 모양 타원 배치) =====
  // 명세서: 백엔드에서 0.0~1.0 정규화 비율로 넘어옴
  const landmarkBase = new Array(478);
  for (let i = 0; i < 478; i++) {
    const angle = (i / 478) * Math.PI * 2;
    const r = 0.22 + (i % 7) * 0.015;
    landmarkBase[i] = {
      x: 0.5 + Math.cos(angle) * r,
      y: 0.5 + Math.sin(angle) * r * 1.3,
    };
  }

  function generateLandmarks(frame) {
    const t = frame * 0.05;
    return landmarkBase.map((p, i) => ({
      x: p.x + Math.sin(t + i * 0.1) * 0.003,
      y: p.y + Math.cos(t + i * 0.15) * 0.003,
    }));
  }

  // ===== Public API =====
  const Backend = {

    MODE: 'test',  // real-backend.js와 구분용 (디버깅 편의)
    EMOTIONS,

    startRealtimeStream(handlers) {
      if (streamTimer) return;
      streamFrame = 0;

      // 30Hz (초당 30회) 유입 시뮬레이션
      streamTimer = setInterval(() => {
        streamFrame++;
        const landmarks = generateLandmarks(streamFrame);
        const emotions = generateEmotionProbs(streamFrame);
        if (handlers && typeof handlers.onFrame === 'function') {
          handlers.onFrame({
            landmarks,
            emotions,
            frame: streamFrame,
            timestamp: Date.now(),
          });
        }
      }, 33);
    },

    stopRealtimeStream() {
      if (streamTimer) {
        clearInterval(streamTimer);
        streamTimer = null;
      }
    },

    isStreaming() {
      return streamTimer !== null;
    },

    /**
     * 데모용: 특정 감정을 강제로 70% 이상으로 끌어올림.
     * 명세서: "특정 감정이 70%를 돌파하도록 의도적으로 조작하여
     *         자동 트리거 마커가 잘 뜨는지 확인"
     *
     * 부드러운 사다리꼴 곡선으로 spike (ramp up → peak → ramp down).
     */
    forceSpike(emotionName = 'angry', durationFrames = 60) {
      const idx = EMOTIONS.indexOf(emotionName);
      if (idx < 0) return;
      spikeEmotion = idx;
      spikeStartFrame = streamFrame;
      spikeEndFrame   = streamFrame + durationFrames;
    },

    /**
     * Face-LLaVA 심층 분석 (더미)
     * 시연용으로 3~5초 지연을 시뮬레이션. 실제 백엔드는 모델/서버 상황에
     * 따라 수초~수십초까지 걸릴 수 있으며, UI는 응답이 올 때까지 무한정
     * 대기 (스피너 + 경과 시간 표시).
     *
     * 응답 형식 (실제 백엔드 응답과 동일한 JSON 스키마):
     *   {
     *     primary_emotion:   '행복',
     *     micro_expressions: '큰 눈, 웃는 입, 주름 없음',
     *     analysis:          '그 사람은 웃고 있는 것처럼...'
     *   }
     */
    async requestDeepAnalysis(payload) {
      const delay = 3000 + Math.random() * 2000;  // 3~5초
      const t0 = performance.now();
      // 챗 응답에서 활용할 수 있도록 마지막 trigger 감정 보관
      lastDominantEmotion = payload?.triggerData?.dominant || lastDominantEmotion;
      await new Promise(r => setTimeout(r, delay));
      return {
        report: generateDummyReportJSON(payload.triggerData),
        elapsedMs: performance.now() - t0,
      };
    },

    async requestChatQuery(query) {
      const delay = 1500 + Math.random() * 2000;
      await new Promise(r => setTimeout(r, delay));
      return {
        answer: generateDummyChatResponse(query),
      };
    },

  };

  // ===== 감정명 한글 매핑 (정확히 7가지만 사용) =====
  const EMOTION_KR = {
    angry: '분노', sad: '슬픔', happy: '행복', fearful: '두려움',
    disgust: '혐오', surprised: '놀람', calm: '평온',
  };

  // 가장 최근에 trigger된 감정 (챗 응답에서 활용)
  let lastDominantEmotion = 'happy';

  // ===== 감정별 더미 분석 텍스트 =====
  // ※ 7개 감정명(분노/슬픔/행복/두려움/혐오/놀람/평온) 외의 정서 표현은
  //   혼동을 줄 수 있으므로 사용하지 않음.
  const ANALYSIS_TEMPLATES = {
    angry: {
      micro: '미간의 강한 주름, 굳게 다문 입, 좁아진 눈',
      analysis: '얼굴 근육의 수축이 평균보다 강하게 관측됩니다. 미간의 주름과 입꼬리 하강은 분노 정서의 전형적 표지로 해석됩니다.',
    },
    sad: {
      micro: '아래로 처진 입꼬리, 약간 감긴 눈꺼풀, 미간 위로 올라간 눈썹 안쪽',
      analysis: '입꼬리 하강과 눈꺼풀 처짐 패턴이 관측됩니다. 표정 활성도가 낮은 상태가 지속되어 슬픔 정서로 해석됩니다.',
    },
    happy: {
      micro: '큰 눈, 웃는 입, 주름 없음',
      analysis: '그 사람은 웃고 있는 것처럼 보이며, 이는 행복 정서를 암시합니다. 넓은 눈과 웃는 입은 행복이나 즐거움을 나타냅니다.',
    },
    fearful: {
      micro: '크게 뜬 눈, 들어올린 눈썹, 살짝 벌어진 입',
      analysis: '눈썹과 눈꺼풀이 동시에 위로 들어올려져 있고, 입이 살짝 벌어진 형태입니다. 외부 자극에 대한 두려움 반응으로 해석됩니다.',
    },
    disgust: {
      micro: '주름진 코, 올라간 윗입술, 좁아진 눈',
      analysis: '코의 주름과 윗입술의 들림이 관측됩니다. 회피적 표정 패턴으로, 혐오 정서의 전형적인 특징입니다.',
    },
    surprised: {
      micro: '크게 뜬 눈, 들린 눈썹, 벌어진 입',
      analysis: '눈썹이 높이 올라가고 입이 크게 벌어져 있으며, 눈동자가 확장된 상태입니다. 예상치 못한 자극에 대한 놀람 정서로 보입니다.',
    },
    calm: {
      micro: '균일한 호흡, 이완된 표정 근육, 부드러운 시선',
      analysis: '얼굴 근육의 움직임이 적고 표정 변화의 폭이 작습니다. 외부 자극에 크게 반응하지 않는 평온 정서로 해석됩니다.',
    },
  };

  // ===== 감정별 챗 응답 템플릿 (7가지 감정만 언급, 다른 정서어 사용 금지) =====
  const CHAT_TEMPLATES = {
    angry:     '미간 근육의 수축과 입꼬리 하강 패턴이 두드러지며, 전반적으로 분노 정서가 우세하게 유지되고 있습니다.',
    sad:       '눈꺼풀의 처짐과 입꼬리 하강이 지속적으로 관측되며, 슬픔 정서가 우세한 상태로 보입니다.',
    happy:     '눈가의 주름과 입꼬리 상승이 일관되게 유지되어, 행복 정서가 우세하게 나타나고 있습니다.',
    fearful:   '눈의 확장과 눈썹 위치 변화가 빠르게 일어나, 두려움 정서가 우세한 상태로 해석됩니다.',
    disgust:   '코 주름과 윗입술 들림 패턴이 반복되어, 혐오 정서가 우세하게 감지됩니다.',
    surprised: '눈썹의 급격한 상승과 입의 벌어짐이 관측되어, 놀람 정서가 우세하게 나타나고 있습니다.',
    calm:      '얼굴 근육의 움직임이 적고 표정 변화의 폭이 작아, 평온 정서가 일관되게 유지되고 있습니다.',
  };

  function generateDummyReportJSON(triggerData) {
    const dominant = triggerData?.dominant || 'happy';
    const template = ANALYSIS_TEMPLATES[dominant] || ANALYSIS_TEMPLATES.happy;
    return {
      primary_emotion:   EMOTION_KR[dominant] || dominant,
      micro_expressions: template.micro,
      analysis:          template.analysis,
    };
  }

  function generateDummyChatResponse(query) {
    const dominant = lastDominantEmotion in CHAT_TEMPLATES
      ? lastDominantEmotion
      : 'calm';
    const emotionKR = EMOTION_KR[dominant];
    const emotionDetail = CHAT_TEMPLATES[dominant];

    return [
      `질문 "${query}"에 대한 응답입니다.`,
      ``,
      `직전 캡처 시점의 표정 데이터를 기반으로 답변합니다. 해당 시점의 안면 근육 `
      + `움직임과 7개 감정 확률 분포를 종합한 결과, 피험자의 정서 상태는 `
      + `${emotionKR} 감정에 가까운 것으로 분석됩니다.`,
      ``,
      emotionDetail,
      ``,
      `추가 정보가 필요하다면 더 구체적인 질문을 해주세요.`,
    ].join('\n');
  }

  // export
  window.Backend = Backend;
  console.log('[Backend] test-backend.js 로드됨 (더미 데이터 모드)');

})();
