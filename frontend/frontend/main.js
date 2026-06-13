/* ======================================================================
 *  main.js - UI 로직 (영역 A / B / C 통합)
 *
 *  명세서 핵심 요구사항:
 *    - 영역 A : 비디오 + 478 랜드마크 오버레이 + 캡처(플래시 효과)
 *    - 영역 B : Chart.js 꺾은선 차트, 큐 자료구조, 스로틀링 5~10Hz,
 *               70% 돌파 시 트리거 + 10초 쿨다운
 *    - 영역 C : 다크 콘솔, 타자기 효과, 자동 스크롤, 누적 출력
 *    - 비동기 : C의 3~5초 분석 중에도 A, B는 절대 멈추지 않음
 *    - MP4 100MB 제한, 좌표 0~1 정규화 매핑
 * ====================================================================== */

(function () {
  'use strict';

  // ===== 상수 =====
  const EMOTIONS = window.Backend.EMOTIONS;

  // 명세서 색상 매핑 (CSS 변수와 동일하게 유지)
  const EMOTION_META = {
    angry:     { color: '#ef4444', label: '분노' },
    sad:       { color: '#3b82f6', label: '슬픔' },
    happy:     { color: '#fbbf24', label: '행복' },
    fearful:   { color: '#a78bfa', label: '두려움' },
    disgust:   { color: '#f97316', label: '혐오' },
    surprised: { color: '#ec4899', label: '놀람' },
    calm:      { color: '#06b6d4', label: '평온' },
  };

  // 차트 설정
  const CHART_WINDOW_SEC = 12;      // 최근 12초만 표시 (명세서: 10~15초)
  const CHART_UPDATE_HZ = 8;        // 화면 업데이트 주기 (명세서: 5~10Hz)
  const TRIGGER_THRESHOLD = 70;     // 70% 돌파 시 자동 트리거
  const TRIGGER_COOLDOWN_MS = 10000; // 명세서: 10초 쿨다운
  const QUEUE_MAX = CHART_WINDOW_SEC * 30; // 30Hz × 12초 ≈ 360 포인트

  // MP4 업로드 제한
  const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100MB

  // ===== DOM 캐시 =====
  const $ = (id) => document.getElementById(id);

  const els = {
    // 헤더
    connectionStatus: $('connectionStatus'),
    // 영역 A
    btnWebcam: $('btnWebcam'),
    btnUpload: $('btnUpload'),
    fileInput: $('fileInput'),
    overlayToggle: $('overlayToggle'),
    videoStage: $('videoStage'),
    videoPlayer: $('videoPlayer'),
    overlayCanvas: $('overlayCanvas'),
    videoPlaceholder: $('videoPlaceholder'),
    flashOverlay: $('flashOverlay'),
    btnPlay: $('btnPlay'),
    btnPause: $('btnPause'),
    btnStop: $('btnStop'),
    progressFill: $('progressFill'),
    progressTime: $('progressTime'),
    btnCapture: $('btnCapture'),
    // 영역 B
    emotionChart: $('emotionChart'),
    chartLegend: $('chartLegend'),
    triggerToast: $('triggerToast'),
    // 영역 C
    thumbnailFrame: $('thumbnailFrame'),
    thumbnailImg: $('thumbnailImg'),
    thumbnailEmpty: $('thumbnailEmpty'),
    triggerData: $('triggerData'),
    triggerDataValue: $('triggerDataValue'),
    reportConsole: $('reportConsole'),
    chatForm: $('chatForm'),
    chatInput: $('chatInput'),
    chatSend: $('chatSend'),
    reportMeta: $('reportMeta'),
  };

  // ===== 상태 =====
  const state = {
    inputMode: 'webcam',      // 'webcam' | 'upload'
    videoStream: null,        // MediaStream (웹캠)
    videoSrcUrl: null,        // Object URL (업로드)
    showOverlay: true,

    latestLandmarks: null,    // 가장 최근 478 좌표
    // 차트용 큐 (오래된 데이터는 자동으로 빠짐)
    queue: EMOTIONS.reduce((acc, e) => { acc[e] = []; return acc; }, {}),
    queueTime: [],            // 각 큐 인덱스에 대응하는 timestamp (초)

    chartHiddenSet: new Set(),
    lastTriggerAt: 0,
    isAnalyzing: false,       // 영역 C 분석 중 (true면 캡처 버튼 disable)

    consoleEntries: [],       // 누적 출력용
    chartStartTime: null,
  };

  // ===========================================================
  //                       초기화
  // ===========================================================
  function init() {
    setupVideoControls();
    setupCaptureButton();
    setupOverlayCanvas();
    setupChart();
    setupLegend();
    setupChatForm();

    // 페이지 로드 즉시 백엔드 스트림 시작.
    // 영상 재생 상태와 무관하게 차트는 계속 흐름 (UI 검증 및 시연 목적).
    window.Backend.startRealtimeStream({ onFrame: handleBackendFrame });
    setStatus('active', '스트리밍 중');

    // 차트 화면 업데이트 루프
    startChartRenderLoop();

    // 시연/테스트 자동화 훅:
    // test-runner.js가 로드되어 있으면 그 안에서 추가 동작 (데모 영상, 강제 트리거 등)
    if (typeof window.TestRunner !== 'undefined' &&
        typeof window.TestRunner.onAppReady === 'function') {
      window.TestRunner.onAppReady({
        elements: els,
        state: state,
        setStatus,
        hidePlaceholder,
        setPlaybackEnabled,
      });
    }
  }

  // ===========================================================
  //  헤더 상태 표시
  // ===========================================================
  function setStatus(mode, label) {
    els.connectionStatus.className = 'status-pill ' + (mode || '');
    els.connectionStatus.querySelector('.status-label').textContent = label;
  }

  // ===========================================================
  //  영역 A : 비디오 입력 / 컨트롤 / 오버레이 / 캡처
  // ===========================================================

  // ----- 입력 모드 토글 -----
  function setupVideoControls() {
    els.btnWebcam.addEventListener('click', () => switchInputMode('webcam'));
    els.btnUpload.addEventListener('click', () => {
      els.fileInput.click();
    });

    els.fileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;

      // 명세서: 100MB 이하의 .mp4만 (프론트단 제한 필수)
      if (file.size > MAX_UPLOAD_BYTES) {
        alert(`100MB 이하 파일만 업로드 가능합니다. (선택한 파일: ${(file.size / 1024 / 1024).toFixed(1)}MB)`);
        e.target.value = '';
        return;
      }
      if (!file.type.includes('mp4') && !file.name.toLowerCase().endsWith('.mp4')) {
        alert('.mp4 파일만 업로드 가능합니다.');
        e.target.value = '';
        return;
      }

      switchInputMode('upload', file);
    });

    // 재생 컨트롤
    els.btnPlay.addEventListener('click', () => {
      if (state.videoPlayer) els.videoPlayer.play();
      els.videoPlayer.play().catch(() => {});
    });
    els.btnPause.addEventListener('click', () => {
      els.videoPlayer.pause();
    });
    els.btnStop.addEventListener('click', () => {
      els.videoPlayer.pause();
      els.videoPlayer.currentTime = 0;
    });

    // 비디오 진행 바
    els.videoPlayer.addEventListener('timeupdate', updateProgressBar);
    els.videoPlayer.addEventListener('loadedmetadata', updateProgressBar);

    // 오버레이 토글
    els.overlayToggle.addEventListener('change', (e) => {
      state.showOverlay = e.target.checked;
      // 즉시 한 번 갱신
      if (!state.showOverlay) clearCanvas();
    });
  }

  async function switchInputMode(mode, file) {
    // 기존 입력 정리
    stopWebcam();
    if (state.videoSrcUrl) {
      URL.revokeObjectURL(state.videoSrcUrl);
      state.videoSrcUrl = null;
    }
    els.videoPlayer.src = '';
    els.videoPlayer.srcObject = null;

    state.inputMode = mode;
    els.btnWebcam.classList.toggle('active', mode === 'webcam');
    els.btnUpload.classList.toggle('active', mode === 'upload');

    if (mode === 'webcam') {
      // 웹캠 모드: 재생 컨트롤 비활성
      setPlaybackEnabled(false);
      try {
        state.videoStream = await navigator.mediaDevices.getUserMedia({
          video: { width: 1280, height: 720, facingMode: 'user' },
          audio: false,
        });
        els.videoPlayer.srcObject = state.videoStream;
        await els.videoPlayer.play();
        hidePlaceholder();
      } catch (err) {
        console.warn('웹캠 접근 실패:', err);
        showPlaceholder('웹캠을 사용할 수 없습니다. MP4 업로드를 시도하세요.');
      }
    } else if (mode === 'upload' && file) {
      // 업로드 모드: 재생 컨트롤 활성
      setPlaybackEnabled(true);
      state.videoSrcUrl = URL.createObjectURL(file);
      const v = els.videoPlayer;
      v.src = state.videoSrcUrl;
      v.muted = true;   // 자동재생 정책 회피
      v.loop = false;   // 영상이 끝나면 차트도 함께 정지하도록 (명세서 데이터 흐름)
      v.load();
      v.play().catch(() => {});
      hidePlaceholder();
    }
  }

  function stopWebcam() {
    if (state.videoStream) {
      state.videoStream.getTracks().forEach(t => t.stop());
      state.videoStream = null;
    }
  }

  function setPlaybackEnabled(enabled) {
    [els.btnPlay, els.btnPause, els.btnStop].forEach(b => b.disabled = !enabled);
  }

  function hidePlaceholder() {
    els.videoPlaceholder.hidden = true;
  }
  function showPlaceholder(msg) {
    els.videoPlaceholder.hidden = false;
    if (msg) els.videoPlaceholder.querySelector('p').textContent = msg;
  }

  function updateProgressBar() {
    const v = els.videoPlayer;
    if (!v.duration || !isFinite(v.duration)) {
      els.progressFill.style.width = '0%';
      els.progressTime.textContent = '00:00 / 00:00';
      return;
    }
    const pct = (v.currentTime / v.duration) * 100;
    els.progressFill.style.width = `${pct}%`;
    els.progressTime.textContent =
      `${formatTime(v.currentTime)} / ${formatTime(v.duration)}`;
  }

  function formatTime(s) {
    if (!isFinite(s)) return '00:00';
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;
  }

  // ----- 오버레이 캔버스 -----
  function setupOverlayCanvas() {
    const resize = () => {
      const rect = els.videoStage.getBoundingClientRect();
      els.overlayCanvas.width  = rect.width;
      els.overlayCanvas.height = rect.height;
    };
    resize();
    window.addEventListener('resize', resize);
    // 비디오 사이즈가 정해진 후에도 한 번
    els.videoPlayer.addEventListener('loadedmetadata', resize);
  }

  function clearCanvas() {
    const ctx = els.overlayCanvas.getContext('2d');
    ctx.clearRect(0, 0, els.overlayCanvas.width, els.overlayCanvas.height);
  }

  function drawLandmarks(landmarks) {
    const canvas = els.overlayCanvas;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (!landmarks || !state.showOverlay) return;

    ctx.fillStyle = 'rgba(110, 231, 183, 0.85)';
    ctx.strokeStyle = 'rgba(110, 231, 183, 0.25)';
    ctx.lineWidth = 0.5;

    // 명세서: 0~1 정규화 좌표를 캔버스 픽셀로 매핑 (× w, × h)
    // 점만 그림 (mesh 선까지 그리면 무거움)
    for (let i = 0; i < landmarks.length; i++) {
      const p = landmarks[i];
      const x = p.x * w;
      const y = p.y * h;
      ctx.beginPath();
      ctx.arc(x, y, 1.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ----- 캡처 버튼 -----
  function setupCaptureButton() {
    els.btnCapture.addEventListener('click', () => triggerCapture('manual'));
  }

  function flashEffect() {
    // 명세서: 0.2초간 카메라 플래시 효과
    els.flashOverlay.classList.add('active');
    setTimeout(() => els.flashOverlay.classList.remove('active'), 200);
  }

  // 현재 비디오 프레임을 Blob으로 캡처
  async function captureVideoFrame() {
    const video = els.videoPlayer;
    if (!video || (!video.srcObject && !video.src)) return null;
    if (video.videoWidth === 0) return null;

    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(video, 0, 0);
    return new Promise(res => c.toBlob(b => res({
      blob: b,
      dataURL: c.toDataURL('image/jpeg', 0.9),
    }), 'image/jpeg', 0.9));
  }

  /**
   * 캡처 + 심층 분석 트리거 (수동 / 자동 공통 진입점)
   *   - 캡처 이미지를 영역 C 썸네일에 박고
   *   - backend.requestDeepAnalysis를 비동기 호출
   *   - 분석 중에도 영역 A / B는 절대 멈추지 않음 (콜백/await 분리)
   *
   * @param {'manual'|'auto'} source
   * @param {Object} triggerData
   */
  async function triggerCapture(source, triggerData) {
    if (state.isAnalyzing) return; // 중복 클릭 방지

    flashEffect();
    const captured = await captureVideoFrame();
    if (!captured) {
      // 캡처 실패 - 비디오 없음
      addReportEntry({
        type: source === 'auto' ? 'auto' : 'manual',
        body: '캡처 가능한 비디오가 없습니다. 웹캠을 켜거나 영상을 업로드한 뒤 다시 시도하세요.',
      });
      return;
    }

    // 썸네일 표시
    els.thumbnailImg.src = captured.dataURL;
    els.thumbnailImg.hidden = false;
    els.thumbnailEmpty.hidden = true;

    // 트리거 데이터 표시 (있으면)
    if (triggerData) {
      els.triggerData.classList.add('active');
      els.triggerDataValue.textContent =
        `${EMOTION_META[triggerData.dominant].label} ${Math.round(triggerData.score)}%`;
    } else {
      els.triggerData.classList.remove('active');
      els.triggerDataValue.textContent = '수동 캡처';
    }

    // UI 상태: 분석 중
    state.isAnalyzing = true;
    els.btnCapture.disabled = true;
    els.reportMeta.textContent = '분석 중...';
    setStatus('triggered', source === 'auto' ? '자동 트리거 분석 중' : '심층 분석 중');

    // 분석 진입 메시지 (스피너)
    const entryId = addReportEntry({
      type: source === 'auto' ? 'auto' : 'manual',
      body: null, // 본문은 typewriter로 채움
      showSpinner: true,
    });

    try {
      // 백엔드 응답까지 대기. 실제 모델 응답 시간은 알 수 없으므로
      // 끝날 때까지 무한정 대기 (이 동안 영역 A/B는 절대 멈추지 않음).
      const result = await window.Backend.requestDeepAnalysis({
        imageBlob: captured.blob,
        triggerData,
      });

      // 스피너 제거 후 구조화된 리포트 출력 (제목 + 본문 분리)
      removeSpinner(entryId);
      await renderReportJSON(entryId, result.report);

      els.reportMeta.textContent = `완료 · ${(result.elapsedMs / 1000).toFixed(1)}s`;
    } catch (err) {
      removeSpinner(entryId);
      await typewriterTo(entryId, '분석 요청에 실패했습니다. 잠시 후 다시 시도해주세요.');
      els.reportMeta.textContent = '오류';
    } finally {
      state.isAnalyzing = false;
      els.btnCapture.disabled = false;
      setStatus('active', '스트리밍 중');
    }
  }

  // ===========================================================
  //  영역 B : 차트 + 트리거
  // ===========================================================
  let chart = null;

  function setupChart() {
    const ctx = els.emotionChart.getContext('2d');

    const datasets = EMOTIONS.map(e => ({
      label: EMOTION_META[e].label,
      key: e,
      data: [],
      borderColor: EMOTION_META[e].color,
      backgroundColor: EMOTION_META[e].color + '20',
      borderWidth: 1.5,
      pointRadius: 0,
      tension: 0.35,
      fill: false,
      hidden: false,
    }));

    chart = new Chart(ctx, {
      type: 'line',
      data: { datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,          // 명세서: 실시간 성능 위해 애니메이션 OFF
        parsing: false,            // {x, y} 형식 직접 사용 (성능)
        normalized: true,
        plugins: {
          legend: { display: false },  // 커스텀 범례 사용
          tooltip: { enabled: false },
        },
        scales: {
          x: {
            type: 'linear',
            min: 0,
            max: CHART_WINDOW_SEC,
            ticks: {
              color: '#5a6478',
              font: { family: 'JetBrains Mono', size: 10 },
              callback: (v) => `${Math.round(v)}s`,
              stepSize: 2,
              maxTicksLimit: 7,
            },
            grid: { color: 'rgba(36, 48, 71, 0.5)', drawTicks: false },
            border: { color: '#243047' },
          },
          y: {
            min: 0,
            max: 100,
            ticks: {
              color: '#5a6478',
              font: { family: 'JetBrains Mono', size: 10 },
              callback: (v) => `${v}%`,
              stepSize: 25,
            },
            grid: { color: 'rgba(36, 48, 71, 0.5)', drawTicks: false },
            border: { color: '#243047' },
          },
        },
      },
      plugins: [triggerLinesPlugin],
    });
  }

  // 트리거 발생 시 빨간 세로 점선을 차트에 그리는 Chart.js 플러그인
  // (큐와 같이 슬라이딩 윈도우에서 자동으로 사라짐)
  const triggerMarkers = []; // { time: number(seconds), label: string }

  const triggerLinesPlugin = {
    id: 'triggerLines',
    afterDatasetsDraw(chart) {
      const { ctx, chartArea, scales } = chart;
      if (!triggerMarkers.length) return;
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#f87171';
      ctx.lineWidth = 1.5;
      for (const m of triggerMarkers) {
        const x = scales.x.getPixelForValue(m.time);
        if (x < chartArea.left || x > chartArea.right) continue;
        ctx.beginPath();
        ctx.moveTo(x, chartArea.top);
        ctx.lineTo(x, chartArea.bottom);
        ctx.stroke();
      }
      ctx.restore();
    },
  };

  // 커스텀 범례 (클릭 토글)
  function setupLegend() {
    const html = EMOTIONS.map(e => {
      const meta = EMOTION_META[e];
      return `
        <span class="legend-item" data-key="${e}">
          <span class="legend-swatch" style="background:${meta.color}"></span>
          <span>${meta.label}</span>
        </span>
      `;
    }).join('');
    els.chartLegend.innerHTML = html;
    els.chartLegend.addEventListener('click', (e) => {
      const item = e.target.closest('.legend-item');
      if (!item) return;
      const key = item.dataset.key;
      const ds = chart.data.datasets.find(d => d.key === key);
      ds.hidden = !ds.hidden;
      item.classList.toggle('disabled', ds.hidden);
      if (ds.hidden) state.chartHiddenSet.add(key);
      else state.chartHiddenSet.delete(key);
    });
  }

  // ----- 백엔드 프레임 수신 (영역 A 오버레이 + 영역 B 큐 적재) -----
  function handleBackendFrame({ landmarks, emotions, frame, timestamp }) {
    state.latestLandmarks = landmarks;

    // 차트 큐에 적재 (오래된 데이터는 자동으로 빠짐)
    // 시간축은 차트 시작 시점으로부터의 경과 초
    if (state.chartStartTime === null) {
      state.chartStartTime = timestamp;
    }
    const t = (timestamp - state.chartStartTime) / 1000; // seconds

    state.queueTime.push(t);
    EMOTIONS.forEach(e => {
      state.queue[e].push({ x: t, y: emotions[e] });
    });
    // 큐 크기 제한 (오래된 데이터 제거 = 명세서의 큐 자료구조 요구)
    while (state.queueTime.length > QUEUE_MAX) {
      state.queueTime.shift();
      EMOTIONS.forEach(e => state.queue[e].shift());
    }

    // 트리거 마커도 윈도우 밖이면 정리
    const windowStart = t - CHART_WINDOW_SEC;
    while (triggerMarkers.length && triggerMarkers[0].time < windowStart) {
      triggerMarkers.shift();
    }

    // 70% 돌파 + 쿨다운 검사
    checkAutoTrigger(emotions, t, timestamp);
  }

  function checkAutoTrigger(emotions, t, timestamp) {
    // 가장 높은 감정 확률
    let dominant = null, max = 0;
    for (const e of EMOTIONS) {
      if (emotions[e] > max) {
        max = emotions[e];
        dominant = e;
      }
    }
    if (max < TRIGGER_THRESHOLD) return;

    // 쿨다운 (명세서: 10초)
    if (timestamp - state.lastTriggerAt < TRIGGER_COOLDOWN_MS) return;
    state.lastTriggerAt = timestamp;

    // 마커 + 토스트
    triggerMarkers.push({ time: t });
    showTriggerToast();

    // 자동 캡처 트리거
    if (!state.isAnalyzing) {
      triggerCapture('auto', { dominant, score: max });
    }
  }

  function showTriggerToast() {
    els.triggerToast.classList.add('visible');
    clearTimeout(showTriggerToast._timer);
    showTriggerToast._timer = setTimeout(() => {
      els.triggerToast.classList.remove('visible');
    }, 2500);
  }

  // ----- 차트 렌더링 루프 (스로틀링) -----
  // 명세서: 백엔드 30Hz로 데이터 유입되어도 화면 업데이트는 5~10Hz
  function startChartRenderLoop() {
    setInterval(() => {
      // 데이터셋에 큐 참조 연결
      chart.data.datasets.forEach(ds => {
        ds.data = state.queue[ds.key];
      });

      // 스크롤 윈도우: 최근 CHART_WINDOW_SEC초만 보이게
      // 시작점은 정수 초로 정렬해서 X축 눈금이 깔끔하게 나오도록
      const lastT = state.queueTime[state.queueTime.length - 1] || 0;
      const rawMin = Math.max(0, lastT - CHART_WINDOW_SEC);
      const xMin = Math.floor(rawMin);
      const xMax = xMin + CHART_WINDOW_SEC;
      chart.options.scales.x.min = xMin;
      chart.options.scales.x.max = xMax;
      chart.update('none');

      // 오버레이도 같이 갱신 (영역 A)
      drawLandmarks(state.latestLandmarks);
    }, 1000 / CHART_UPDATE_HZ);
  }

  // ===========================================================
  //  영역 C : 리포트 콘솔 + 타자기 + 챗
  // ===========================================================

  function setupChatForm() {
    els.chatForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const query = els.chatInput.value.trim();
      if (!query) return;

      // 입력창 비활성화
      els.chatInput.disabled = true;
      els.chatSend.disabled = true;
      els.chatSend.querySelector('.send-label').hidden = true;
      els.chatSend.querySelector('.send-spinner').hidden = false;
      els.chatInput.value = '';

      // 사용자 질의를 콘솔에 누적
      addReportEntry({
        type: 'query',
        body: query,
      });

      // 응답 entry (스피너)
      const entryId = addReportEntry({
        type: 'response',
        body: null,
        showSpinner: true,
      });

      try {
        const res = await window.Backend.requestChatQuery(query);
        removeSpinner(entryId);
        await typewriterTo(entryId, res.answer);
      } catch (err) {
        removeSpinner(entryId);
        await typewriterTo(entryId, '응답을 받지 못했습니다. 다시 시도해주세요.');
      } finally {
        els.chatInput.disabled = false;
        els.chatSend.disabled = false;
        els.chatSend.querySelector('.send-label').hidden = false;
        els.chatSend.querySelector('.send-spinner').hidden = true;
        els.chatInput.focus();
      }
    });
  }

  // ----- 콘솔 출력 (누적) -----
  let entrySeq = 0;

  function addReportEntry({ type, body, showSpinner }) {
    // 첫 entry 추가 시 empty 메시지 제거
    if (state.consoleEntries.length === 0) {
      els.reportConsole.innerHTML = '';
    }

    const id = ++entrySeq;
    const entry = document.createElement('div');
    entry.className = 'console-entry';
    entry.dataset.id = id;

    const typeLabel = {
      manual: '수동 캡처',
      auto:   '자동 트리거',
      query:  '사용자 질의',
      response: '응답',
    }[type] || type;

    const time = new Date().toLocaleTimeString('ko-KR', { hour12: false });
    const typeClass = (type === 'query') ? 'query' : '';

    entry.innerHTML = `
      <div class="console-entry-header">
        <span class="console-entry-type ${typeClass}">${typeLabel}</span>
        <span class="console-entry-time">${time}</span>
      </div>
      <div class="console-entry-body"></div>
    `;
    const bodyEl = entry.querySelector('.console-entry-body');

    if (showSpinner) {
      const spin = document.createElement('div');
      spin.className = 'report-spinner';
      // 경과 시간을 실시간 표시 (응답이 얼마나 걸릴지 모르므로 시간 단정 X)
      spin.innerHTML = '<span class="spinner-ring"></span>'
                     + '<span>심층 분석 중<span class="spinner-elapsed" data-spinner-elapsed="0">…</span></span>';
      bodyEl.appendChild(spin);

      // 0.1초 간격으로 경과 시간 업데이트 (entry가 사라지면 자동 정지)
      const startedAt = performance.now();
      const elapsedEl = spin.querySelector('.spinner-elapsed');
      const tick = () => {
        if (!document.body.contains(elapsedEl)) return;     // entry 제거되면 중단
        const secs = (performance.now() - startedAt) / 1000;
        elapsedEl.textContent = ` · ${secs.toFixed(1)}s`;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } else if (body) {
      bodyEl.textContent = body;
    }

    els.reportConsole.appendChild(entry);
    state.consoleEntries.push(id);

    // 명세서: 최하단 자동 스크롤
    scrollConsoleToBottom();
    return id;
  }

  function removeSpinner(entryId) {
    const entry = els.reportConsole.querySelector(`[data-id="${entryId}"]`);
    if (!entry) return;
    const bodyEl = entry.querySelector('.console-entry-body');
    const spin = bodyEl.querySelector('.report-spinner');
    if (spin) spin.remove();
  }

  // ----- 타자기 효과 -----
  // 명세서: 한 글자씩 타이핑, 최하단 자동 스크롤
  // 시간 부족시 타협 가능한 디테일이지만, 명세서의 핵심 요청이라 구현.
  async function typewriterTo(entryId, text) {
    const entry = els.reportConsole.querySelector(`[data-id="${entryId}"]`);
    if (!entry) return;
    const bodyEl = entry.querySelector('.console-entry-body');
    bodyEl.textContent = '';

    const cursor = document.createElement('span');
    cursor.className = 'cursor-blink';
    bodyEl.appendChild(cursor);

    // 글자별 출력 (스로틀링 - 너무 빠르면 한 글자씩 안 보임)
    const charDelayMs = 12;
    let i = 0;
    while (i < text.length) {
      // 한 번에 여러 글자씩 (CPU 부담 줄이기) but 시각적으로는 빠른 타이핑
      const chunkSize = 1;
      const chunk = text.substr(i, chunkSize);
      cursor.before(document.createTextNode(chunk));
      i += chunkSize;
      scrollConsoleToBottom();
      await new Promise(r => setTimeout(r, charDelayMs));
    }
    cursor.remove();
    scrollConsoleToBottom();
  }

  /**
   * 백엔드 JSON 응답을 영역 C에 제목+본문 구조로 출력 (타자기 효과)
   *
   * JSON 형식:
   *   { primary_emotion, micro_expressions, analysis }
   *
   * 출력 형태:
   *   [주요 감정]      ← 제목 (강조)
   *   행복            ← 본문
   *   (공백)
   *   [미세 표정]
   *   큰 눈, 웃는 입, 주름 없음
   *   ...
   */
  async function renderReportJSON(entryId, report) {
    const entry = els.reportConsole.querySelector(`[data-id="${entryId}"]`);
    if (!entry || !report) return;
    const bodyEl = entry.querySelector('.console-entry-body');
    bodyEl.textContent = '';

    // 표시 순서 + 한글 레이블
    const FIELD_ORDER = [
      { key: 'primary_emotion',   label: '주요 감정' },
      { key: 'micro_expressions', label: '미세 표정' },
      { key: 'analysis',          label: '분석' },
    ];

    // 깜박이는 커서는 가장 마지막에만 노출되도록 매 섹션마다 만들었다 지움
    for (let idx = 0; idx < FIELD_ORDER.length; idx++) {
      const { key, label } = FIELD_ORDER[idx];
      const value = (report[key] || '').toString().trim();
      if (!value) continue;

      // 섹션 간 빈 줄
      if (idx > 0) {
        bodyEl.appendChild(document.createTextNode('\n\n'));
      }

      // 제목 (강조 스타일)
      const titleEl = document.createElement('span');
      titleEl.className = 'report-section-title';
      titleEl.textContent = label;
      bodyEl.appendChild(titleEl);
      bodyEl.appendChild(document.createTextNode('\n'));

      // 본문 (타자기 효과)
      const cursor = document.createElement('span');
      cursor.className = 'cursor-blink';
      bodyEl.appendChild(cursor);

      const charDelayMs = 12;
      for (let i = 0; i < value.length; i++) {
        cursor.before(document.createTextNode(value[i]));
        scrollConsoleToBottom();
        await new Promise(r => setTimeout(r, charDelayMs));
      }
      cursor.remove();
    }
    scrollConsoleToBottom();
  }

  function scrollConsoleToBottom() {
    els.reportConsole.scrollTop = els.reportConsole.scrollHeight;
  }

  // ===========================================================
  //  진입점
  // ===========================================================
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
