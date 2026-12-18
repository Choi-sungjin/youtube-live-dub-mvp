(() => {
  if (window.__YLD_CONTENT_SCRIPT_READY__) {
    return;
  }
  window.__YLD_CONTENT_SCRIPT_READY__ = true;

  const PANEL_ID = "yld-panel";
  const VIDEO_HUD_ID = "yld-video-hud";
  const BUILD_VERSION = "1.0.0";
  const DEFAULT_BACKEND_URL = "http://127.0.0.1:18789";
  const BACKEND_STORAGE_KEY = "yld-backend-url";
  const PANEL_VISIBLE_STORAGE_KEY = "yld-panel-visible";
  const AUTO_CONTINUE_STORAGE_KEY = "yld-auto-continue";
  const AUTO_CONTINUE_SESSION_KEY = "yld-auto-continue-last-video";
  const ORIGINAL_VOLUME_STORAGE_KEY = "yld-original-volume";
  const SFX_PRESERVE_STORAGE_KEY = "yld-sfx-preserve";
  const DEFAULT_ORIGINAL_VOLUME = 75;
  const PREPARE_LEAD_SECONDS = 0.18;
  const BUFFER_WINDOW_SECONDS = 90;
  const NEXT_BUFFER_THRESHOLD_SECONDS = 60;
  const MAX_PREPARE_CHUNKS = 4;
  const IMMEDIATE_PREPARE_CHUNKS = 1;
  const BUFFER_CHECK_INTERVAL_MS = 1000;
  const MIN_START_BUFFER_SECONDS = 12;
  const MIN_START_BUFFER_CLIPS = 1;
  const SEEK_BUFFER_CLIPS = 2;
  const PREPARE_RETRY_DELAY_MS = 1500;
  const PREPARE_ATTEMPTS_PER_CLIP = 2;
  const MAX_CONSECUTIVE_PREPARE_FAILURES = 6;
  const TEXT_TRACK_WAIT_MS = 4500;
  const CAPTION_FETCH_BUDGET_MS = 3500;
  const PAGE_CAPTION_PRIME_WAIT_MS = 7500;
  const PREPROCESS_WAIT_MS = 8 * 60 * 1000;
  const PREPROCESS_POLL_MS = 1000;
  const INITIAL_STT_DURATION_SECONDS = 35;
  const STT_MODEL = "tiny";
  const STT_EXTENSION_SECONDS = 120;
  const STT_EXTENSION_THRESHOLD_SECONDS = 90;
  const STT_EXTENSION_OVERLAP_SECONDS = 2;
  const STT_MAX_DURATION_SECONDS = 2 * 60 * 60;
  const ENABLE_VISIBLE_CAPTION_FALLBACK = false;
  const VISIBLE_CAPTION_COLLECT_MS = 12000;
  const SYNC_TOLERANCE_SECONDS = 0.45;
  const MIN_SYNC_PLAYBACK_RATE = 1.0;
  const MAX_SYNC_PLAYBACK_RATE = 1.18;
  const NATURAL_CLIP_START_GRACE_SECONDS = 0.25;

  const state = {
    connectionLost: false,
    recoveryReloading: false,
    recoveryResume: null,
    running: false,
    sessionId: 0,
    captionAbortController: null,
    sourceCapture: null,
    captureProcessing: false,
    browserAudioSource: false,
    bufferedAudioSource: false,
    bufferedRetryAt: 0,
    bufferedFailures: 0,
    bufferedSourceInfo: "대기",
    bufferedInferenceMs: 0,
    status: "idle",
    lastError: "",
    videoId: "",
    video: null,
    originalVideoVolume: null,
    originalMuted: null,
    resumeVideoAfterPrepare: false,
    startupPreparing: false,
    startupStartedAt: 0,
    prepareBatchStartedAt: 0,
    wasPlayingBeforeStart: false,
    playbackHold: null,
    boundVideo: null,
    lastProgrammaticPauseAt: 0,
    lastProgrammaticPlayAt: 0,
    lastUserSeekAt: 0,
    lastSeekTargetTime: null,
    pausedSeekActive: false,
    userPlayConfirmedAt: 0,
    extraPlayClickAt: 0,
    lastResumedAt: 0,
    lastRenderedUiKey: "",
    lastActionStateKey: "",
    lastMetaKey: "",
    activePrepareIds: new Set(),
    uiTimer: null,
    sfxPreserve: true,
    autoContinue: false,
    lastKnownVideoId: "",
    queuedAutoVideoId: "",
    pendingAutoContinue: null,
    autoContinueTimer: null,
    lastSyncVideoTime: null,
    metrics: null,
    sourceSegments: [],
    transcriptWindows: [],
    chunks: [],
    prepared: [],
    preparedChunkIndexes: new Set(),
    skippedChunkIndexes: new Set(),
    chunkPrepareFailures: new Map(),
    consecutivePrepareFailures: 0,
    prepareRetryAt: 0,
    preparingChunks: false,
    currentAudio: null,
    testAudio: null,
    currentChunkIndex: -1,
    syncTimer: null,
    bufferTimer: null,
    transcriptExpanding: false,
    transcriptTargetDuration: 0,
    objectUrls: [],
    pageProbeStatus: "연결 중",
    pagePlayerResponse: null,
    pagePlayerResponseVideoId: "",
    pageTranscriptEndpoint: null,
    pageYoutubeConfig: null,
    pageTranscriptSegments: [],
    pageTranscriptVideoId: "",
  };

  const els = {};
  const prepareProgress = new Map();
  const pendingAudioPlays = new WeakMap();
  const videoAudioGraphs = new WeakMap();

  init();

  function init() {
    ensurePanel();
    state.sfxPreserve = getSavedSfxPreserve();
    state.autoContinue = getSavedAutoContinue();
    state.lastKnownVideoId = getVideoId();
    state.recoveryResume = consumeRecovery();
    bindPanelEvents();
    renderSfxPreserveControls();
    renderAutoContinueControls();
    refreshPageState();
    setStatus("idle");
    maybeResumeContinuousSessionOnLoad();

    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
    window.addEventListener("message", handlePageMessage);
    installPageProbe();
    document.addEventListener("yt-navigate-start", () => {
      if (state.running || state.activePrepareIds.size) stopDub({ resumeVideo: false, preserveAutoContinue: true });
    });
    window.addEventListener?.("pagehide", () => {
      if (state.running || state.activePrepareIds.size) stopDub({ resumeVideo: false, preserveAutoContinue: true });
    });
    document.addEventListener("yt-navigate-finish", handleNavigation);
    window.addEventListener("popstate", handleNavigation);
    setInterval(refreshPageState, 1500);
  }

  function ensurePanel() {
    let panel = document.getElementById(PANEL_ID);
    if (!panel) {
      panel = injectPanel();
    } else if (els.panel !== panel) {
      cachePanelElements(panel);
    }
    return panel;
  }

  function injectPanel() {
    const panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.hidden = !getSavedPanelVisible();
    panel.innerHTML = `
      <div class="yld-header" data-yld-header>
        <div class="yld-title">Live Dub <span class="yld-version">v${BUILD_VERSION}</span></div>
        <div class="yld-header-actions">
          <div class="yld-status" data-yld-status>idle</div>
          <button class="yld-panel-button yld-settings-toggle" type="button" data-yld-settings-toggle aria-expanded="false" aria-controls="yld-settings">설정</button>
          <button class="yld-icon-button" type="button" title="패널 접기 / 펼치기" aria-label="패널 접기 또는 펼치기" data-yld-collapse>−</button>
          <button class="yld-icon-button" type="button" title="패널 숨기기" aria-label="Hide panel" data-yld-hide>×</button>
        </div>
      </div>
      <div class="yld-body">
        <div class="yld-alert" data-yld-alert hidden></div>
        <p class="yld-mode-summary" data-yld-mode-summary aria-live="polite"></p>
          <div class="yld-row-inline">
            <label class="yld-row">
              <span class="yld-label">번역</span>
              <select class="yld-panel-select" data-yld-translation>
                <option value="ollama">Gemma 4 · 로컬</option>
                <option value="openai">GPT</option>
                <option value="gemini">Gemini</option>
              </select>
            </label>
            <label class="yld-row">
              <span class="yld-label">음성</span>
              <select class="yld-panel-select" data-yld-speech>
                <option value="supertonic3">Supertonic 3 · 로컬</option>
                <option value="openai-realtime">GPT 음성</option>
                <option value="gemini">Gemini 음성</option>
              </select>
            </label>
          </div>
          <p class="yld-mode-note" data-yld-mode-note></p>

        <div class="yld-state-banner" data-yld-state-banner data-tone="idle" hidden role="status" aria-live="polite">
          <div class="yld-state-top">
            <span class="yld-state-badge" data-yld-state-title>대기 중</span>
            <button class="yld-state-action" type="button" data-yld-state-action hidden>일시정지</button>
          </div>
          <div class="yld-state-detail" data-yld-state-detail></div>
          <div class="yld-state-progress" data-yld-state-progress hidden>
            <div class="yld-state-progress-fill" data-yld-state-progress-fill></div>
          </div>
        </div>

        <div class="yld-row-inline">
          <button class="yld-panel-button yld-primary" type="button" data-yld-start>Start</button>
          <button class="yld-panel-button" type="button" data-yld-stop disabled>Stop</button>
        </div>

        <button class="yld-auto-continue-toggle" type="button" role="switch" aria-checked="false" data-yld-auto-continue>
          <span class="yld-auto-continue-copy">
            <strong data-yld-auto-continue-label>🔁 다음 영상 이어서 더빙</strong>
            <small data-yld-auto-continue-hint>꺼짐 · 영상마다 직접 Start를 누릅니다</small>
          </span>
          <span class="yld-switch-pill" data-yld-auto-continue-pill>OFF</span>
        </button>

        <div class="yld-row">
          <label class="yld-label" for="yld-volume">
            <span data-yld-volume-title>효과음·원음 음량</span>
            <span data-yld-volume-label>${DEFAULT_ORIGINAL_VOLUME}%</span>
          </label>
          <input id="yld-volume" class="yld-panel-range" type="range" min="0" max="100" step="1" value="${DEFAULT_ORIGINAL_VOLUME}" data-yld-volume>
          <button class="yld-auto-continue-toggle yld-is-on" type="button" role="switch" aria-checked="true" data-yld-sfx-preserve>
            <span class="yld-auto-continue-copy">
              <strong>🔇 원음 발화만 음소거 · 효과음 유지</strong>
              <small data-yld-sfx-hint>켜짐 · 말소리는 지우고 효과음·배경음은 살립니다</small>
            </span>
            <span class="yld-switch-pill" data-yld-sfx-pill>ON</span>
          </button>
        </div>

        <div class="yld-row-inline">
          <label class="yld-row">
            <span class="yld-label">음색</span>
            <select class="yld-panel-select" data-yld-voice>
              <option value="763d5f200a9f5808056733">Low male</option>
              <option value="8590d2b8884926372c6b4f">High male</option>
              <option value="2c5f135cb33f49a2c8882d">Female</option>
              <option value="d39f0ea3c259e885e69a3c">Low female</option>
            </select>
          </label>
          <label class="yld-row">
            <span class="yld-label">목표 언어</span>
            <select class="yld-panel-select" data-yld-lang>
              <option value="ko">한국어</option>
              <option value="en">영어</option>
              <option value="ja">일본어</option>
            </select>
          </label>
        </div>

        <section id="yld-settings" class="yld-advanced-settings" hidden>
          <p class="yld-mode-note">원문은 유튜브 자막, 페이지 자막, 또는 이 PC의 음성 인식으로 준비해요. 위 선택은 번역과 음성 출력에 적용돼요.</p>
          <p class="yld-mode-note" data-yld-shortcuts aria-live="polite">단축키 확인 중…</p>
          <div class="yld-row-inline">
            <button class="yld-panel-button" type="button" data-yld-shortcuts-edit>단축키 변경</button>
            <button class="yld-panel-button" type="button" data-yld-api-settings>API 키 · 연결 테스트</button>
          </div>
          <div class="yld-row-inline" data-yld-gpt-fields hidden>
            <label class="yld-row">
              <span class="yld-label">GPT 번역 모델</span>
              <select class="yld-panel-select" data-yld-openai-model>
                <option value="gpt-6.2-sol">GPT-6.2 Sol · 추천</option>
                <option value="gpt-6.2-astra">GPT-6.2 Astra</option>
                <option value="gpt-6.1-sol">GPT-6.1 Sol</option>
                <option value="gpt-6.1-terra">GPT-6.1 Terra</option>
                <option value="gpt-6-luna">GPT-6 Luna</option>
              </select>
            </label>
            <label class="yld-row">
              <span class="yld-label">GPT 응답 속도</span>
              <select class="yld-panel-select" data-yld-openai-tier>
                <option value="">기본 · Standard</option>
                <option value="fast">Fast · 빠름</option>
                <option value="ultrafast">Ultrafast · 초고속</option>
              </select>
            </label>
          </div>
        <div class="yld-row">
          <label class="yld-label" for="yld-backend">
            로컬 서버 주소
          </label>
          <div class="yld-row-inline yld-backend-grid">
            <input id="yld-backend" class="yld-panel-input" type="text" value="${DEFAULT_BACKEND_URL}" data-yld-backend>
            <button class="yld-panel-button" type="button" data-yld-test>Test</button>
          </div>
        </div>

        <div class="yld-row" hidden>
          <label class="yld-label" for="yld-tts-provider">음성 엔진</label>
          <select id="yld-tts-provider" class="yld-panel-select" data-yld-tts-provider>
            <option value="openai-realtime">GPT Realtime · API 음성 · 1배</option><option value="gemini">Gemini · API 음성 · 1배</option><option value="supertonic3">Supertonic 3 · 로컬 음성 · 1.15배</option>
            <option value="windows-sapi">Windows 로컬 음성 (설치된 한국어 음성)</option>
            <option value="supertone">Supertone API</option>
          </select>
        </div>
        <div class="yld-row" data-yld-supertone-fields hidden>
          <label class="yld-label" for="yld-model">음성 모델</label>
          <select id="yld-model" class="yld-panel-select" data-yld-model>
            <option value="sona_speech_2">Sona speech 2</option>
            <option value="sona_speech_2_flash">Sona speech 2 flash</option>
            <option value="sona_speech_1">Sona speech 1</option>
            <option value="supertonic_api_1">Supertonic API 1</option>
          </select>
          <div class="yld-row-inline">
            <label class="yld-row">
              <span class="yld-label">Pitch</span>
              <input class="yld-panel-input" type="number" min="-24" max="24" step="1" value="0" data-yld-pitch>
            </label>
            <label class="yld-row">
              <span class="yld-label">Variance</span>
              <input class="yld-panel-input" type="number" min="0" max="2" step="0.1" value="1.5" data-yld-variance>
            </label>
          </div>
        </div>

        <div class="yld-row">
          <label class="yld-label" for="yld-speed">더빙 재생 속도</label>
          <input id="yld-speed" class="yld-panel-input" type="number" min="0.5" max="2" step="0.1" value="1" data-yld-speed>
          <small class="yld-mode-note">0.5~2배 · 바로 반영돼요. 느리게 설정하면 문장이 끝날 때까지 영상이 잠시 기다릴 수 있어요.</small>
        </div>

        <div class="yld-meta" data-yld-meta>
          <div><strong>Video:</strong> waiting for watch page</div>
          <div><strong>Captions:</strong> not loaded</div>
          <div><strong>Audio:</strong> none</div>
          <div class="yld-error" data-yld-error hidden></div>
        </div>
        <details class="yld-diagnostics">
          <summary>재생 진단</summary>
          <pre data-yld-diagnostics></pre>
        </details>
        </section>
      </div>
    `;

    document.documentElement.appendChild(panel);
    cachePanelElements(panel);
    return panel;
  }

  function cachePanelElements(panel) {
    els.panel = panel;
    els.status = panel.querySelector("[data-yld-status]");
    els.alert = panel.querySelector("[data-yld-alert]");
    els.start = panel.querySelector("[data-yld-start]");
    els.stop = panel.querySelector("[data-yld-stop]");
    els.test = panel.querySelector("[data-yld-test]");
    els.hide = panel.querySelector("[data-yld-hide]");
    els.collapse = panel.querySelector("[data-yld-collapse]");
    els.header = panel.querySelector("[data-yld-header]");
    els.backend = panel.querySelector("[data-yld-backend]");
    els.backend.value = getSavedBackendUrl();
    els.volume = panel.querySelector("[data-yld-volume]");
    els.volumeTitle = panel.querySelector("[data-yld-volume-title]");
    els.volumeLabel = panel.querySelector("[data-yld-volume-label]");
    const savedVolume = getSavedOriginalVolume();
    els.volume.value = String(savedVolume);
    els.volumeLabel.textContent = `${savedVolume}%`;
    els.sfxPreserve = panel.querySelector("[data-yld-sfx-preserve]");
    els.sfxHint = panel.querySelector("[data-yld-sfx-hint]");
    els.sfxPill = panel.querySelector("[data-yld-sfx-pill]");
    els.voice = panel.querySelector("[data-yld-voice]");
    els.lang = panel.querySelector("[data-yld-lang]");
    els.model = panel.querySelector("[data-yld-model]");
    els.translation = panel.querySelector("[data-yld-translation]");
    els.ttsProvider = panel.querySelector("[data-yld-speech]");
    els.openaiModel = panel.querySelector("[data-yld-openai-model]");
    els.openaiTier = panel.querySelector("[data-yld-openai-tier]");
    try {
      const savedModel = localStorage.getItem("yld-openai-model");
      if (savedModel && [...els.openaiModel.options].some(o => o.value === savedModel)) els.openaiModel.value = savedModel;
      const savedTier = localStorage.getItem("yld-openai-tier");
      if (savedTier !== null && [...els.openaiTier.options].some(o => o.value === savedTier)) els.openaiTier.value = savedTier;
    } catch {}
    els.pitch = panel.querySelector("[data-yld-pitch]");
    els.variance = panel.querySelector("[data-yld-variance]");
    els.speed = panel.querySelector("[data-yld-speed]");
    try { els.speed.value = String(normalizeDubSpeed(localStorage.getItem("yld-playback-speed"))); } catch {}
    els.meta = panel.querySelector("[data-yld-meta]");
    els.error = panel.querySelector("[data-yld-error]");
    els.diagnostics = panel.querySelector("[data-yld-diagnostics]");
    els.stateBanner = panel.querySelector("[data-yld-state-banner]");
    els.stateTitle = panel.querySelector("[data-yld-state-title]");
    els.stateDetail = panel.querySelector("[data-yld-state-detail]");
    els.stateAction = panel.querySelector("[data-yld-state-action]");
    els.stateProgress = panel.querySelector("[data-yld-state-progress]");
    els.stateProgressFill = panel.querySelector("[data-yld-state-progress-fill]");
    els.autoContinue = panel.querySelector("[data-yld-auto-continue]");
    els.autoContinueHint = panel.querySelector("[data-yld-auto-continue-hint]");
    els.autoContinuePill = panel.querySelector("[data-yld-auto-continue-pill]");
  }

  function bindPanelEvents() {
    ensurePanel();
    if (els.panel.dataset.yldBound === "1") {
      return;
    }
    els.panel.dataset.yldBound = "1";
    const cloudVoices = els.voice.innerHTML;
    const modelOptions = els.model.innerHTML;
    const legacyModes = { local: ['ollama', 'supertonic3'], 'gemma-gpt': ['ollama', 'openai-realtime'], 'gpt-local': ['openai', 'supertonic3'], gpt: ['openai', 'openai-realtime'], 'gemini-local': ['gemini', 'supertonic3'], gemini: ['gemini', 'gemini'] };
    const pairModes = { 'ollama|supertonic3': 'local', 'ollama|openai-realtime': 'gemma-gpt', 'ollama|gemini': 'gemma-gemini', 'openai|supertonic3': 'gpt-local', 'openai|openai-realtime': 'gpt', 'openai|gemini': 'gpt-gemini', 'gemini|supertonic3': 'gemini-local', 'gemini|openai-realtime': 'gemini-gpt', 'gemini|gemini': 'gemini' };
    const translationNames = { ollama: 'Gemma 4', openai: 'GPT', gemini: 'Gemini' };
    const speechNames = { supertonic3: 'Supertonic 3', 'openai-realtime': 'GPT 음성', gemini: 'Gemini 음성' };
    let translation = 'ollama';
    let speech = 'supertonic3';
    try {
      const savedTranslation = localStorage.getItem('yld-translation');
      const savedSpeech = localStorage.getItem('yld-speech');
      const legacy = legacyModes[localStorage.getItem('yld-dubbing-mode')];
      if (['ollama', 'openai', 'gemini'].includes(savedTranslation)) translation = savedTranslation;
      else if (legacy) translation = legacy[0];
      if (['supertonic3', 'openai-realtime', 'gemini'].includes(savedSpeech)) speech = savedSpeech;
      else if (legacy) speech = legacy[1];
    } catch {}
    const recovered = state.recoveryResume;
    if (['ollama', 'openai', 'gemini'].includes(recovered?.translation)) translation = recovered.translation;
    if (['supertonic3', 'openai-realtime', 'gemini'].includes(recovered?.speech)) speech = recovered.speech;
    else if (legacyModes[recovered?.mode] && !recovered?.translation) {
      translation = legacyModes[recovered.mode][0];
      speech = legacyModes[recovered.mode][1];
    }
    els.translation.value = translation;
    els.ttsProvider.value = speech;
    const savedVoices = { supertonic3: "auto", "openai-realtime": "auto", gemini: "Kore", supertone: els.voice.value };
    let previousSpeechProvider = "supertone";
    const updateSpeechControls = () => {
      const provider = els.ttsProvider.value;
      savedVoices[previousSpeechProvider] = els.voice.value;
      els.voice.innerHTML = provider === "supertonic3"
        ? '<option value="auto">자동 · 원본 음색에 맞춤</option>' + ["M1","M2","M3","M4","M5","F1","F2","F3","F4","F5"].map(voice => `<option value="${voice}">${voice} · ${voice[0] === "M" ? "남성" : "여성"}</option>`).join("")
        : provider === 'openai-realtime'
          ? '<option value="auto">자동 · 원본 음색에 맞춤</option>' + ['marin','cedar','coral','alloy'].map(voice => `<option value="${voice}">${voice}</option>`).join('')
          : provider === 'gemini'
            ? ['Kore','Charon','Puck','Aoede','Fenrir','Leda'].map(voice => `<option value="${voice}">${voice}</option>`).join('')
          : cloudVoices;
      els.voice.value = savedVoices[provider] || savedVoices.supertone;
      previousSpeechProvider = provider;
      els.voice.disabled = provider === "windows-sapi";
      [els.model, els.pitch, els.variance].forEach(control => { control.disabled = provider !== "supertone"; });
      const supertoneBox = els.panel.querySelector('[data-yld-supertone-fields]');
      if (supertoneBox) supertoneBox.hidden = provider !== "supertone";
      const gptBox = els.panel.querySelector('[data-yld-gpt-fields]');
      if (gptBox) gptBox.hidden = els.translation.value !== 'openai';
      els.model.innerHTML = provider === 'openai-realtime' ? '<option>gpt-realtime-2.1-mini</option>' : provider === 'gemini' ? '<option>gemini-3.8-flash-tts</option>' : provider === 'supertonic3' ? '<option>supertonic-3</option>' : modelOptions;
      els.speed.disabled = false;
    };
    const updateSummaryLabel = () => {
      const gptName = (els.openaiModel?.value || 'gpt-6.2-sol').replace(/^gpt-/i, 'GPT-').replace(/-(sol|astra|terra|luna)$/i, (_, n) => ` ${n[0].toUpperCase()}${n.slice(1)}`);
      const translationLabel = els.translation.value === 'openai' ? gptName : translationNames[els.translation.value] || '번역';
      els.panel.querySelector('[data-yld-mode-summary]').textContent = `${translationLabel} → ${speechNames[els.ttsProvider.value] || '음성'}`;
    };
    function applyProviders() {
      const nextMode = pairModes[`${els.translation.value}|${els.ttsProvider.value}`] || 'local';
      if (nextMode !== els.panel.dataset.mode || state.running || state.currentAudio) stopDub({ resumeVideo: false });
      els.panel.dataset.mode = nextMode;
      updateSummaryLabel();
      const translationLocal = els.translation.value === 'ollama';
      const speechLocal = els.ttsProvider.value === 'supertonic3';
      els.panel.querySelector('[data-yld-mode-note]').textContent = translationLocal && speechLocal
        ? '번역과 음성 모두 이 PC에서 처리해요.'
        : translationLocal
          ? '번역은 이 PC의 Gemma 4, 음성은 선택한 API로 처리해요.'
          : speechLocal
            ? '번역은 선택한 API, 음성은 이 PC의 Supertonic 3으로 처리해요.'
            : '번역과 음성을 선택한 API로 처리해요. 키는 설정에서 저장합니다.';
      try {
        localStorage.setItem('yld-translation', els.translation.value);
        localStorage.setItem('yld-speech', els.ttsProvider.value);
        localStorage.setItem('yld-dubbing-mode', nextMode);
      } catch {}
      updateSpeechControls();
      syncBackendMode(translationLocal ? 'local' : 'gpt', false);
    }
    els.openaiModel?.addEventListener('change', () => {
      try { localStorage.setItem('yld-openai-model', els.openaiModel.value); } catch {}
      updateSummaryLabel();
    });
    els.openaiTier?.addEventListener('change', () => {
      try { localStorage.setItem('yld-openai-tier', els.openaiTier.value); } catch {}
    });
    els.collapse?.addEventListener('click', () => {
      const collapsed = els.panel.classList.toggle('yld-collapsed');
      els.collapse.textContent = collapsed ? '+' : '−';
    });
    if (els.header) {
      let drag = null;
      const clampPanel = (left, top) => {
        const rect = els.panel.getBoundingClientRect();
        const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
        const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
        els.panel.style.right = 'auto';
        els.panel.style.left = `${Math.min(maxLeft, Math.max(8, left))}px`;
        els.panel.style.top = `${Math.min(maxTop, Math.max(8, top))}px`;
      };
      els.header.addEventListener('pointerdown', event => {
        if (event.button !== 0 || event.target.closest('button')) return;
        state.panelUserPlaced = true;
        const rect = els.panel.getBoundingClientRect();
        drag = { dx: event.clientX - rect.left, dy: event.clientY - rect.top, id: event.pointerId };
        els.header.setPointerCapture?.(event.pointerId);
      });
      els.header.addEventListener('pointermove', event => {
        if (!drag || event.pointerId !== drag.id) return;
        clampPanel(event.clientX - drag.dx, event.clientY - drag.dy);
      });
      const endDrag = event => { if (drag && event.pointerId === drag.id) drag = null; };
      els.header.addEventListener('pointerup', endDrag);
      els.header.addEventListener('pointercancel', endDrag);
      window.addEventListener('resize', () => {
        if (state.running) parkDubChromeOutsideVideo();
        else if (els.panel.style.left) {
          const rect = els.panel.getBoundingClientRect();
          clampPanel(rect.left, rect.top);
        }
      });
      window.addEventListener('scroll', () => {
        if (state.running) parkDubChromeOutsideVideo();
      }, true);
    }
    const toggle = els.panel.querySelector('[data-yld-settings-toggle]');
    toggle.addEventListener('click', () => {
      const settings = els.panel.querySelector('#yld-settings');
      settings.hidden = !settings.hidden;
      toggle.setAttribute('aria-expanded', String(!settings.hidden));
      if (!settings.hidden) void refreshShortcuts();
    });
    els.translation.addEventListener('change', applyProviders);
    els.ttsProvider.addEventListener('change', applyProviders);
    els.panel.querySelector('[data-yld-shortcuts-edit]').addEventListener('click', async () => {
      try {
        const response = await sendRuntimeMessage({type:'YLD_SHORTCUTS_OPEN'});
        if (!response?.ok) throw new Error(response?.error || '설정을 열지 못했어요.');
      } catch {
        els.panel.querySelector('[data-yld-shortcuts]').textContent = '크롬 주소창에 chrome://extensions/shortcuts 를 입력해 변경해 주세요.';
      }
    });
    window.addEventListener('focus', () => {
      if (!els.panel.querySelector('#yld-settings').hidden && !state.connectionLost) void refreshShortcuts();
    });
    applyProviders();
    els.speed.addEventListener("input", applyDubSpeed);
    els.speed.addEventListener("change", () => { els.speed.value = String(getDubSpeed()); applyDubSpeed(); });
    els.panel.querySelector('[data-yld-api-settings]').addEventListener('click', async () => {
      try {
        const response = await sendRuntimeMessage({ type: 'YLD_API_SETTINGS_OPEN', payload: { backendUrl: els.backend.value } });
        if (!response?.ok) throw new Error(response?.error || 'API 설정을 열지 못했습니다.');
      } catch (error) { state.lastError = error.message; renderAlert(); }
    });
    els.start.addEventListener("click", () => {
      primeVocalSuppressorFromGesture();
      void startDub();
    });
    els.stop.addEventListener("click", stopDub);
    els.autoContinue?.addEventListener("click", () => toggleAutoContinue());
    els.sfxPreserve?.addEventListener("click", () => {
      primeVocalSuppressorFromGesture();
      setSfxPreserve(!state.sfxPreserve);
    });
    els.stateAction?.addEventListener("click", handlePlaybackBannerAction);
    els.test.addEventListener("click", testBackend);
    els.hide.addEventListener("click", () => setPanelVisible(false));
    els.backend.addEventListener("change", () => saveBackendUrl(els.backend.value));
    els.backend.addEventListener("blur", () => saveBackendUrl(els.backend.value));
    const onVolumeInput = () => {
      const pct = normalizeVolumePercent(els.volume.value);
      els.volume.value = String(pct);
      els.volumeLabel.textContent = `${pct}%`;
      saveOriginalVolume(pct);
      applyOriginalVolume();
    };
    els.volume.addEventListener("input", onVolumeInput);
    els.volume.addEventListener("change", onVolumeInput);
    els.diagnostics?.closest?.("details")?.addEventListener("toggle", () => {
      renderPlaybackDiagnostics({ force: true });
    });
  }

  async function refreshShortcuts() {
    const display = els.panel.querySelector('[data-yld-shortcuts]');
    try {
      const response = await sendRuntimeMessage({type:'YLD_SHORTCUTS_GET'});
      if (!response?.ok || !Array.isArray(response.payload)) throw new Error('Unavailable');
      const key = name => response.payload.find(item => item.name === name)?.shortcut || '미지정';
      display.textContent = `패널: ${key('yld-panel')} · 시작: ${key('yld-start')} · 정지: ${key('yld-stop')}`;
    } catch {
      display.textContent = '단축키를 확인하지 못했어요. 아래 버튼에서 설정할 수 있어요.';
    }
  }

  function handleRuntimeMessage(message, _sender, sendResponse) {
    if (message?.type === 'YLD_PREPARE_PROGRESS') {
      if (_sender?.id === chrome.runtime.id) prepareProgress.get(message.requestId)?.(message.item);
      sendResponse({ok:true}); return false;
    }
    if (!message || ![
      "YLD_DUB_START",
      "YLD_DUB_STOP",
      "YLD_PANEL_STATUS",
      "YLD_PANEL_SHOW",
      "YLD_PANEL_HIDE",
      "YLD_PANEL_TOGGLE",
    ].includes(message.type)) {
      return false;
    }

    try {
      if (message.type === "YLD_DUB_START") {
        setPanelVisible(true);
        if (!state.running && !els.start.disabled) void startDub({recover:false});
      } else if (message.type === "YLD_DUB_STOP") {
        stopDub();
      } else if (message.type === "YLD_PANEL_SHOW") {
        setPanelVisible(true);
        (els.start.disabled ? els.panel.querySelector("[data-yld-settings-toggle]") : els.start).focus();
      } else if (message.type === "YLD_PANEL_HIDE") {
        setPanelVisible(false);
      } else if (message.type === "YLD_PANEL_TOGGLE") {
        setPanelVisible(!isPanelVisible());
      } else {
        ensurePanel();
      }

      sendResponse({
        ok: true,
        payload: panelStatusPayload(),
      });
    } catch (error) {
      sendResponse({
        ok: false,
        error: error.message || String(error),
      });
    }
    return false;
  }

  function setPanelVisible(visible) {
    const panel = ensurePanel();
    bindPanelEvents();
    panel.hidden = !visible;
    savePanelVisible(visible);
    if (visible) {
      refreshPageState();
      setStatus(state.status || "idle");
    }
  }

  function isPanelVisible() {
    const panel = ensurePanel();
    return !panel.hidden;
  }

  function panelStatusPayload() {
    return {
      version: BUILD_VERSION,
      visible: isPanelVisible(),
      running: state.running,
      status: state.status,
      videoId: state.videoId || getVideoId() || "",
      backendUrl: els.backend?.value || DEFAULT_BACKEND_URL,
      actionState: computeActionIconState(),
    };
  }

  async function startDub(options = {}) {
    if (state.connectionLost || !hasRuntimeConnection()) {
      markConnectionLost();
      if (options.recover !== false) recoverConnection();
      return;
    }
    if (state.running) {
      return;
    }

    refreshPageState();
    if (!state.videoId || !state.video) {
      setStatus("no video");
      updateMeta("페이지에서 재생 중인 영상을 찾지 못했습니다.", "not loaded", "none");
      return;
    }

    const sessionId = ++state.sessionId;
    clearPendingAutoContinue();
    state.queuedAutoVideoId = state.videoId;
    saveAutoContinueSessionVideo(state.videoId);
    state.running = true;
    state.panelUserPlaced = false;
    state.panelUserPlaced = false;
    state.browserAudioSource = false;
    state.bufferedAudioSource = false;
    state.bufferedRetryAt = 0;
    state.bufferedFailures = 0;
    state.playbackHold = null;
    state.lastSyncVideoTime = null;
    state.transcriptWindows = [];
    state.metrics = { startedAt: Date.now(), firstAudioMs: null, bufferWaits: 0, bufferWaitMs: 0, tailWaits: 0, lastPrepareMs: 0, playedClips: 0, fallbackClips: 0, skippedClips: 0 };
    stopTestAudio();
    state.lastError = "";
    els.start.disabled = true;
    els.stop.disabled = false;
    state.originalVideoVolume = state.video.volume;
    state.originalMuted = state.video.muted;
    state.wasPlayingBeforeStart = !state.video.paused && !state.video.ended;
    state.startupPreparing = true;
    state.startupStartedAt = Date.now();
    state.prepareBatchStartedAt = 0;
    state.pausedSeekActive = false;
    state.lastRenderedUiKey = "";
    state.lastMetaKey = "";
    state.extraPlayClickAt = 0;
    state.userPlayConfirmedAt = Date.now();
    if (state.uiTimer) clearInterval(state.uiTimer);
    state.uiTimer = setInterval(() => {
      renderPlaybackStateUi();
    }, 200);
    state.uiTimer?.unref?.();
    pauseVideoForPrepareIfNeeded();
    applyOriginalVolume();
    setStatus("captions");
    renderPlaybackStateUi();

    try {
      await ensureBackendReady(els.backend.value);
      if (!isActiveSession(sessionId)) return;
      const segments = await collectCaptionSegments(state.videoId);
      if (!isActiveSession(sessionId)) return;
      state.sourceSegments = segments;

      if (!segments.length) {
        if ((state.browserAudioSource || state.bufferedAudioSource) && state.transcriptWindows.length) {
          state.chunks = []; state.prepared = []; state.preparedChunkIndexes = new Set();
          state.startupPreparing = false;
          setStatus("ready");
          updateMeta(state.videoId, "현재 구간에 말소리 없음", "다음 구간에서 원음 인식을 이어갑니다");
          beginSyncLoop(); resumeVideoIfNeeded(); return;
        }
        throw new Error("No timed text captions were found for this video.");
      }

      alignVideoToAvailableCaptions(segments);
      state.chunks = chunkSegments(segments);
      state.prepared = [];
      state.preparedChunkIndexes = new Set();
      resetClipRecovery();
      updateMeta(
        state.videoId,
        `${segments.length} segments, ${state.chunks.length} chunks`,
        "paused while preparing first dub buffer"
      );

      const initialChunks = selectChunksForWindow(state.chunks, getVideoTime()).slice(0, state.bufferedAudioSource ? 3 : MIN_START_BUFFER_CLIPS);
      maybeExpandTranscriptCoverage(getVideoTime());
      const preparedCount = await prepareAndAppendChunks(initialChunks);
      if (!isActiveSession(sessionId)) return;
      if (!preparedCount) {
        throw new Error("Backend did not return any playable audio data.");
      }

      setStatus("ready");
      updateMeta(
        state.videoId,
        `${segments.length} segments, ${state.chunks.length} chunks`,
        formatAudioState("buffered", getVideoTime())
      );
      state.startupPreparing = false;
      beginSyncLoop();
      resumeVideoIfNeeded();
    } catch (error) {
      if (!isActiveSession(sessionId)) return;
      state.lastError = error.message || String(error);
      setStatus("error");
      updateMeta(
        state.videoId || "unknown",
        state.sourceSegments.length ? `${state.sourceSegments.length} segments` : "not loaded",
        error.message || String(error)
      );
      stopDub({ keepStatus: true, resumeVideo: true });
    }
  }

  function pauseVideoForPrepareIfNeeded() {
    if (!state.video) return;
    // Start is an explicit request to play the dub, even when the video was paused.
    state.resumeVideoAfterPrepare = true;
    pauseVideoProgrammatically();
    updateMeta(
      state.videoId || getVideoId() || "unknown",
      "not loaded",
      "paused until first dub buffer is ready"
    );
  }

  async function testBackend() {
    if (state.connectionLost || !hasRuntimeConnection()) { markConnectionLost(); return; }
    if (state.running) return;
    const sessionId = ++state.sessionId;
    els.test.disabled = true;
    state.lastError = "";
    setStatus("testing");
    updateMeta(state.videoId || getVideoId() || "unknown", "not loaded", "checking backend");

    try {
      const backendUrl = normalizeBackendUrl(els.backend.value);
      const body = await ensureBackendReady(backendUrl);
      if (sessionId !== state.sessionId) return;

      const prepare = await requestDubPrepare({
        backendUrl,
        videoId: "self-test",
        currentTime: getVideoTime(),
        source: "self-test",
        settings: dubbingSettingsFromControls(),
        segments: [
          {
            index: 0,
            start: 0,
            end: 2.2,
            text: "This is a backend test.",
          },
        ],
      });

      if (!prepare?.segments?.[0]?.audioDataUrl && !prepare?.segments?.[0]?.audioUrl) {
        throw new Error("Backend prepare test did not return audio data.");
      }

      if (sessionId !== state.sessionId) return;
      await playBackendTestAudio(prepare.segments[0], sessionId);
      if (sessionId !== state.sessionId) return;

      setStatus("backend ok");
      updateMeta(
        state.videoId || getVideoId() || "unknown",
        "not loaded",
        `번역·음성 재생 확인 / 음성: ${prepare.requestProvider?.tts || "unknown"}`
      );
    } catch (error) {
      if (sessionId !== state.sessionId) return;
      state.lastError = error.message || String(error);
      setStatus("error");
      updateMeta(state.videoId || getVideoId() || "unknown", "not loaded", "backend check failed");
    } finally {
      els.test.disabled = state.connectionLost;
    }
  }

  function stopDub(options = {}) {
    state.recoveryResume = null;
    if (!options.preserveAutoContinue) {
      clearPendingAutoContinue();
    }
    const shouldResume = options.resumeVideo !== false && state.resumeVideoAfterPrepare &&
      (!state.startupPreparing || state.wasPlayingBeforeStart);
    state.sourceCapture?.cancel();
    state.captureProcessing = false;
    state.sessionId += 1;
    abortActivePrepares();
    state.captionAbortController?.abort();
    state.captionAbortController = null;
    state.running = false;
    state.startupPreparing = false;
    state.startupStartedAt = 0;
    state.prepareBatchStartedAt = 0;
    state.pausedSeekActive = false;
    state.lastRenderedUiKey = "";
    state.lastMetaKey = "";
    state.extraPlayClickAt = 0;
    els.start.disabled = false;
    els.stop.disabled = true;

    if (state.syncTimer) {
      clearInterval(state.syncTimer);
      state.syncTimer = null;
    }
    if (state.bufferTimer) {
      clearInterval(state.bufferTimer);
      state.bufferTimer = null;
    }
    if (state.uiTimer) {
      clearInterval(state.uiTimer);
      state.uiTimer = null;
    }

    stopCurrentAudio();
    stopTestAudio();

    if (state.video) {
      updateVocalSuppressorState(state.video, { active: false, speechActive: false });
      if (options.preserveDubVolume) {
        applyOriginalVolume({ force: true });
      } else if (state.originalVideoVolume !== null) {
        state.video.volume = state.originalVideoVolume;
        const player = typeof document !== "undefined" && typeof document.querySelector === "function" ? document.querySelector("#movie_player") : null;
        try { player?.setVolume?.(Math.round(state.originalVideoVolume * 100)); } catch (_e) {}
      }
      if (!options.preserveDubVolume && state.originalMuted !== null) {
        state.video.muted = state.originalMuted;
      }
    }

    if (shouldResume && state.video) state.video.play().catch(() => {});
    state.prepared = [];
    state.preparedChunkIndexes = new Set();
    resetClipRecovery();
    state.preparingChunks = false;
    state.currentChunkIndex = -1;
    revokeObjectUrls();
    state.originalVideoVolume = null;
    state.originalMuted = null;
    state.resumeVideoAfterPrepare = false;
    finishPlaybackHold();
    state.lastSyncVideoTime = null;
    state.transcriptExpanding = false;
    state.transcriptTargetDuration = 0;

    if (!options.keepStatus) {
      setStatus("stopped");
      updateMeta(state.videoId || "unknown", "not loaded", "none");
    }
    renderPlaybackDiagnostics();
  }

  function beginSyncLoop() {
    if (state.syncTimer) {
      clearInterval(state.syncTimer);
    }
    if (state.bufferTimer) {
      clearInterval(state.bufferTimer);
    }

    syncAudioToVideo();
    maybePrepareMoreAudio(getVideoTime(), "start");
    state.syncTimer = setInterval(() => {
      syncAudioToVideo();
      renderPlaybackDiagnostics();
    }, 160);
    state.bufferTimer = setInterval(() => {
      maybePrepareMoreAudio(getVideoTime(), "timer");
    }, BUFFER_CHECK_INTERVAL_MS);
  }

  function normalizeDubSpeed(value) {
    const speed = Number(value);
    return value === null || value === "" || !Number.isFinite(speed) ? 1 : Math.max(0.5, Math.min(2, speed));
  }

  function getDubSpeed() { return normalizeDubSpeed(els.speed?.value ?? 1); }

  function applyDubSpeed() {
    const speed = getDubSpeed();
    try { localStorage.setItem("yld-playback-speed", String(speed)); } catch {}
    if (state.currentAudio) {
      const syncRate = state.audioRateAnchor?.syncRate || 1;
      state.audioRateAnchor = {audio:state.currentAudio, videoTime:getVideoTime(), audioTime:state.currentAudio.currentTime, syncRate};
      state.currentAudio.playbackRate = syncRate * (state.video?.playbackRate || 1) * speed;
    }
    if (state.testAudio) state.testAudio.playbackRate = speed;
    renderPlaybackDiagnostics();
  }

  function syncAudioToVideo() {
    if (state.captureProcessing) return;
    if (!state.running || !state.video) {
      return;
    }

    applyOriginalVolume();

    const videoTime = getVideoTime();
    const jumped = state.lastSyncVideoTime !== null && Math.abs(videoTime - state.lastSyncVideoTime) > 1.2;
    state.lastSyncVideoTime = videoTime;
    if (jumped) {
      stopCurrentAudio();
      if (state.playbackHold) state.playbackHold.reason = 'buffer';
      // A seek gives skipped clips a fresh chance; the consecutive-failure limit still applies.
      state.skippedChunkIndexes.clear();
      state.chunkPrepareFailures.clear();
    }
    maybePrepareMoreAudio(videoTime, "sync");

    if (state.playbackHold) {
      const speechRemaining = state.currentAudio && !state.currentAudio.ended &&
        state.currentAudio.duration - state.currentAudio.currentTime > 0.08;
      const currentReady = state.prepared.some(item => videoTime >= item.start - PREPARE_LEAD_SECONDS && videoTime < item.end);
      const noCaptionNow = !hasDubbedCaptionAt(videoTime);
      const enoughAudio = currentReady && (hasStartBufferReady(videoTime) || !selectUnpreparedChunksForWindow(state.chunks, videoTime).length);
      const naturalGapReady = noCaptionNow && (isTranscriptKnownAt(videoTime) || (!state.transcriptWindows.length && !state.transcriptExpanding));
      if (!speechRemaining && (enoughAudio || naturalGapReady || (state.playbackHold.reason === 'tail' && noCaptionNow))) {
        finishPlaybackHold();
        resumeVideoIfNeeded();
      } else {
        pauseVideoProgrammatically();
        renderPlaybackStateUi();
        return;
      }
    }

    if (state.video.paused || state.video.ended) {
      // Reaching the final video frame is different from a user pause: let an
      // already playing final sentence finish at its original 1.15 generation speed.
      if (state.video.ended && state.currentAudio && !state.currentAudio.ended) return;
      if (state.currentAudio && !state.currentAudio.paused) {
        pauseDubAudio(state.currentAudio);
      }
      renderPlaybackStateUi();
      return;
    }

    const chunkIndex = state.prepared.findIndex((item) => {
      return videoTime >= item.start - PREPARE_LEAD_SECONDS && videoTime < item.end;
    });

    const nextItem = state.prepared[chunkIndex];
    const previousItem = state.prepared.find(item => item.chunkIndex === state.currentChunkIndex);
    const previousStillSpeaking = previousItem && state.currentAudio && !state.currentAudio.ended &&
      state.currentAudio.duration - state.currentAudio.currentTime > 0.08;
    const expectedCaption = hasDubbedCaptionAt(videoTime);
    if (!jumped && previousStillSpeaking && nextItem?.chunkIndex !== state.currentChunkIndex) {
      if (expectedCaption) holdPlayback(chunkIndex === -1 ? 'buffer' : 'tail');
      return;
    }

    if (chunkIndex === -1) {
      updateMeta(
        state.videoId,
        `${state.sourceSegments.length} segments, ${state.chunks.length} chunks`,
        formatAudioState(state.preparingChunks ? "buffering" : "waiting", videoTime)
      );
      stopCurrentAudio();
      const transcriptEnded = !isTranscriptKnownAt(videoTime) && (state.transcriptWindows.length > 0 || (state.transcriptExpanding && videoTime >= getLastSegmentEnd(state.sourceSegments))) && videoTime < (state.video.duration || Infinity) - 0.3;
      if (expectedCaption || transcriptEnded) holdPlayback('buffer');
      return;
    }

    const item = state.prepared[chunkIndex];
    const audioDuration = item.audio?.duration || item.duration || Math.max(0, item.end - item.start);
    const nextChunk = state.chunks.find((chunk) => chunk.index !== item.chunkIndex && chunk.start >= item.end - 0.05);
    const slotEnd = nextChunk
      ? Math.max(item.end, Math.min(item.end + 4, nextChunk.start - PREPARE_LEAD_SECONDS))
      : item.end;
    const segmentDuration = Math.max(0.35, slotEnd - item.start);
    // Supertonic files already contain the requested 1.15x speech. Do not retime them again.
    const syncRate = item.ttsModel === "supertonic-3" ? 1 : clampPlaybackRate(audioDuration / segmentDuration);
    const userSpeed = getDubSpeed();
    if (state.audioRateAnchor?.audio !== item.audio) {
      const naturalEntry = videoTime <= item.start + NATURAL_CLIP_START_GRACE_SECONDS;
      state.audioRateAnchor = {
        audio: item.audio,
        videoTime: naturalEntry ? videoTime : item.start,
        audioTime: 0,
        syncRate,
      };
    }
    const anchor = state.audioRateAnchor;
    anchor.syncRate = syncRate;
    const elapsed = Math.max(0, anchor.audioTime + (videoTime - anchor.videoTime) * syncRate * userSpeed);
    // A clip may start slightly before its caption. HTMLMediaElement.play() on
    // an ended clip restarts it from zero even while video elapsed is still short
    // of duration. Keep the completed clip until the next caption or a real seek.
    if (item.chunkIndex === state.currentChunkIndex && state.currentAudio?.ended) return;
    if (elapsed >= audioDuration) {
      // The media clock may trail the predicted offset after a rate change.
      // Preserve this clip/anchor until its real ended event; resetting either
      // would let the next tick re-enter the same sentence at an older offset.
      if (item.chunkIndex === state.currentChunkIndex && state.currentAudio) {
        state.currentAudio.preservesPitch = true;
        state.currentAudio.playbackRate = syncRate * (state.video.playbackRate || 1) * userSpeed;
        if (state.currentAudio.paused && !state.currentAudio.ended) playAudio(state.currentAudio);
        return;
      }
      stopCurrentAudio();
      return;
    }
    const offset = elapsed;

    if (item.chunkIndex !== state.currentChunkIndex) {
      stopCurrentAudio();
      state.currentChunkIndex = item.chunkIndex;
      state.currentAudio = item.audio;
      state.audioRateAnchor = anchor;
      state.currentAudio.volume = 1;
      state.currentAudio.preservesPitch = true;
      state.currentAudio.playbackRate = syncRate * (state.video.playbackRate || 1) * userSpeed;
      if (offset > 0.02 || state.currentAudio.currentTime > 0.02) {
        seekAudio(state.currentAudio, offset);
      }
      playAudio(state.currentAudio);
      const hqLabel = item.ttsModel === "gpt-realtime-2.1" ? " [HQ 2.1]" : "";
      updateMeta(
        state.videoId,
        `${state.sourceSegments.length} segments, ${state.chunks.length} chunks`,
        formatAudioState(`playing clip ${item.chunkIndex + 1}/${state.chunks.length}${hqLabel} @${state.currentAudio.playbackRate.toFixed(2)}x`, videoTime)
      );
      renderPlaybackStateUi();
      return;
    }

    if (!state.currentAudio) {
      renderPlaybackStateUi();
      return;
    }

    state.currentAudio.preservesPitch = true;
    state.currentAudio.playbackRate = syncRate * (state.video.playbackRate || 1) * userSpeed;

    if (Math.abs(state.currentAudio.currentTime - offset) > SYNC_TOLERANCE_SECONDS) {
      seekAudio(state.currentAudio, offset);
      state.audioRateAnchor = { audio: state.currentAudio, videoTime, audioTime: offset, syncRate };
    }

    if (state.currentAudio.paused) {
      playAudio(state.currentAudio);
    }
    renderPlaybackStateUi();
  }

  function holdPlayback(reason) {
    if (state.playbackHold || state.video.paused || state.video.ended) return;
    state.playbackHold = { reason, startedAt: Date.now() };
    state.resumeVideoAfterPrepare = true;
    state.pausedSeekActive = false;
    state.lastRenderedUiKey = "";
    state.lastMetaKey = "";
    state.extraPlayClickAt = 0;
    if (state.metrics) state.metrics[reason === 'tail' ? 'tailWaits' : 'bufferWaits']++;
    pauseVideoProgrammatically();
    setStatus(reason === 'tail' ? 'finishing speech' : 'buffering');
    renderPlaybackStateUi();
  }

  function finishPlaybackHold() {
    if (state.playbackHold?.reason === 'buffer' && state.metrics) {
      state.metrics.bufferWaitMs += Date.now() - state.playbackHold.startedAt;
    }
    state.playbackHold = null;
    state.pausedSeekActive = false;
    state.lastRenderedUiKey = "";
    state.lastMetaKey = "";
    state.extraPlayClickAt = 0;
  }

  function stopCurrentAudio() {
    state.audioRateAnchor = null;
    if (!state.currentAudio) {
      return;
    }

    pauseDubAudio(state.currentAudio);
    seekAudio(state.currentAudio, 0);
    state.currentAudio = null;
    state.currentChunkIndex = -1;
  }

  function isUserPausedIdle() {
    return Boolean(
      state.video?.paused && !state.video.ended && !state.playbackHold && !state.startupPreparing && !state.resumeVideoAfterPrepare
    );
  }

  function maybePrepareMoreAudio(videoTime, reason = "auto") {
    if (state.captureProcessing || !state.running || state.video?.ended) return;
    maybeExpandTranscriptCoverage(videoTime);
    if (state.captureProcessing || !state.chunks.length) return;

    if (state.preparingChunks || Date.now() < state.prepareRetryAt) {
      return;
    }

    const bufferInfo = getBufferInfo(videoTime);

    if (bufferInfo.readyAhead > NEXT_BUFFER_THRESHOLD_SECONDS && bufferInfo.readyClipsAhead >= 6) {
      return;
    }

    const nextChunks = selectUnpreparedChunksForWindow(state.chunks, videoTime);
    if (!nextChunks.length) {
      return;
    }

    const currentChunk = state.chunks.find((chunk) => chunk.end > videoTime);
    const needsCurrentAudio = currentChunk && !isChunkCovered(currentChunk.index);
    const pausedIdle = isUserPausedIdle();
    if (pausedIdle) {
      const currentWindowChunk = state.chunks.find(
        (chunk) => videoTime >= chunk.start - PREPARE_LEAD_SECONDS && videoTime < chunk.end
      );
      if (!currentWindowChunk || isChunkCovered(currentWindowChunk.index)) {
        return;
      }
    }
    const immediateLimit = pausedIdle ? 1 : (state.bufferedAudioSource ? SEEK_BUFFER_CLIPS : IMMEDIATE_PREPARE_CHUNKS);
    const requestedChunks = (needsCurrentAudio || pausedIdle) ? nextChunks.slice(0, immediateLimit) : nextChunks;
    const sessionId = state.sessionId;
    prepareAndAppendChunks(requestedChunks).catch((error) => {
      if (!isActiveSession(sessionId)) return;
      const recovery = recoverFailedClip(requestedChunks, error);
      if (recovery) {
        setStatus(recovery === "skip" ? "ready" : "buffering");
        updateMeta(
          state.videoId || "unknown",
          `${state.sourceSegments.length} segments, ${state.chunks.length} chunks`,
          formatAudioState(recovery === "skip" ? `clip left to original audio (${reason})` : `retrying clip (${reason})`, videoTime)
        );
        return;
      }
      state.lastError = error.message || String(error);
      setStatus("error");
      updateMeta(
        state.videoId || "unknown",
        `${state.sourceSegments.length} segments, ${state.chunks.length} chunks`,
        formatAudioState(`rolling buffer failed (${reason})`, videoTime)
      );
      stopDub({ keepStatus: true, resumeVideo: true });
    });
  }

  function isActiveSession(sessionId) {
    return state.running && state.sessionId === sessionId;
  }

  function resetClipRecovery() {
    state.skippedChunkIndexes = new Set();
    state.chunkPrepareFailures = new Map();
    state.consecutivePrepareFailures = 0;
    state.prepareRetryAt = 0;
  }

  function isChunkCovered(index) {
    return state.preparedChunkIndexes.has(index) || state.skippedChunkIndexes.has(index);
  }

  function captionChunkAt(videoTime, skipped) {
    return state.chunks.some(item => state.skippedChunkIndexes.has(item.index) === skipped &&
      videoTime >= item.start - PREPARE_LEAD_SECONDS && videoTime < item.end);
  }

  // Clips left to the original audio count as caption gaps, so playback never waits for them.
  function hasDubbedCaptionAt(videoTime) { return captionChunkAt(videoTime, false); }
  function isSkippedClipAt(videoTime) { return captionChunkAt(videoTime, true); }

  // One failed clip should not end the whole dub: retry it once, then leave it to the original
  // audio and move on. Errors the user must fix, or a lasting outage, still stop the dub.
  function recoverFailedClip(chunks, error) {
    if (error?.retryable === false) return "";
    state.consecutivePrepareFailures++;
    if (state.consecutivePrepareFailures > MAX_CONSECUTIVE_PREPARE_FAILURES) return "";
    const chunk = chunks.find(item => !isChunkCovered(item.index));
    if (!chunk) return "";
    const attempts = (state.chunkPrepareFailures.get(chunk.index) || 0) + 1;
    state.chunkPrepareFailures.set(chunk.index, attempts);
    state.prepareRetryAt = Date.now() + PREPARE_RETRY_DELAY_MS;
    if (attempts < PREPARE_ATTEMPTS_PER_CLIP) return "retry";
    state.skippedChunkIndexes.add(chunk.index);
    if (state.metrics) state.metrics.skippedClips++;
    return "skip";
  }

  async function prepareAndAppendChunks(chunks) {
    const sessionId = state.sessionId;
    const pending = chunks
      .filter((chunk) => !isChunkCovered(chunk.index))
      .slice(0, state.bufferedAudioSource && state.startupPreparing ? 3 : MAX_PREPARE_CHUNKS);

    if (!pending.length) {
      return 0;
    }

    state.preparingChunks = true;
    state.prepareBatchStartedAt = Date.now();
    if (!isUserPausedIdle()) {
      setStatus(state.prepared.length ? "buffering" : "backend");
    }
    renderPlaybackStateUi();
    if (!isUserPausedIdle()) {
      updateMeta(
        state.videoId,
        `${state.sourceSegments.length} segments, ${state.chunks.length} chunks`,
        formatAudioState(`preparing ${pending.length} clips`, getVideoTime())
      );
    }

    try {
      const prepareStarted = Date.now();
      const useStreaming = state.bufferedAudioSource || pending.length > 1;
      const pausedIdle = isUserPausedIdle();
      const currentBuffer = getBufferInfo(getVideoTime());
      const response = await requestDubPrepare({
        backendUrl: els.backend.value,
        videoId: state.videoId,
        currentTime: getVideoTime(),
        bufferAhead: pausedIdle
          ? { seconds: 0, clips: 0 }
          : {
            seconds: roundTime(currentBuffer.readyAhead),
            clips: currentBuffer.readyClipsAhead,
          },
        source: state.bufferedAudioSource ? "youtube-buffered" : state.browserAudioSource ? "youtube-captured" : "youtube-timedtext",
        settings: dubbingSettingsFromControls(),
        segments: pending,
      }, useStreaming ? async item => {
        if (!isActiveSession(sessionId) || !pending.some(chunk => chunk.index === item.index) || state.preparedChunkIndexes.has(item.index)) return;
        const partial = normalizePreparedAudio({segments:[item]},pending);
        await bufferPreparedAudio(partial);
        if (!isActiveSession(sessionId)) { partial.forEach(entry=>entry.audio?.pause()); return; }
        for (const entry of partial) {
          if (!state.chunks.some(chunk=>chunk.index===entry.chunkIndex) || state.preparedChunkIndexes.has(entry.chunkIndex)) continue;
          state.preparedChunkIndexes.add(entry.chunkIndex);
          state.chunkPrepareFailures.delete(entry.chunkIndex);
          state.consecutivePrepareFailures = 0;
          if (entry.fallback && state.metrics) state.metrics.fallbackClips++;
          state.prepared.push(entry);
        }
        state.prepared.sort((a,b)=>a.start-b.start);
        if (!state.playbackHold && hasStartBufferReady(getVideoTime())) {
          resumeVideoIfNeeded();
        }
        renderAlert();
        renderPlaybackStateUi();
      } : undefined);
      if (!isActiveSession(sessionId)) return 0;
      if (state.metrics) state.metrics.lastPrepareMs = Date.now() - prepareStarted;
      const prepared = normalizePreparedAudio(response, pending).filter(item => !state.preparedChunkIndexes.has(item.chunkIndex));

      if (!prepared.length) {
        const installed = pending.filter(chunk => state.preparedChunkIndexes.has(chunk.index)).length;
        if (installed && !isUserPausedIdle()) setStatus("ready");
        return installed;
      }

      await bufferPreparedAudio(prepared);
      if (!isActiveSession(sessionId)) {
        prepared.forEach(item => item.audio?.pause());
        return 0;
      }

      const validPrepared = prepared.filter(item => state.chunks.some(chunk => chunk.index === item.chunkIndex));
      prepared.filter(item => !validPrepared.includes(item)).forEach(item => item.audio?.pause());
      validPrepared.forEach((item) => {
        state.preparedChunkIndexes.add(item.chunkIndex);
        state.chunkPrepareFailures.delete(item.chunkIndex);
      });
      state.consecutivePrepareFailures = 0;
      if (state.metrics) state.metrics.fallbackClips += validPrepared.filter(item => item.fallback).length;
      state.prepared = state.prepared
        .concat(validPrepared)
        .sort((a, b) => a.start - b.start);

      if (!state.playbackHold && hasStartBufferReady(getVideoTime())) {
        resumeVideoIfNeeded();
      }

      if (!isUserPausedIdle()) {
        setStatus("ready");
        updateMeta(
          state.videoId,
          `${state.sourceSegments.length} segments, ${state.chunks.length} chunks`,
          formatAudioState(`${state.prepared.length}/${state.chunks.length} clips buffered`, getVideoTime())
        );
      }
      return validPrepared.length;
    } finally {
      if (state.sessionId === sessionId) {
        state.preparingChunks = false;
        state.prepareBatchStartedAt = 0;
        renderPlaybackStateUi();
      }
      if (isActiveSession(sessionId)) {
        setTimeout(() => { if (isActiveSession(sessionId)) maybePrepareMoreAudio(getVideoTime(), "after-prepare"); }, 0);
      }
    }
  }

  function resumeVideoIfNeeded() {
    if (state.captureProcessing) return;
    if (!state.video || !state.resumeVideoAfterPrepare) {
      return;
    }
    state.resumeVideoAfterPrepare = false;
    state.lastResumedAt = Date.now();
    applyOriginalVolume();
    playVideoProgrammatically();
    renderPlaybackStateUi();
  }

  function hasStartBufferReady(videoTime) {
    const bufferInfo = getBufferInfo(videoTime);
    return bufferInfo.readyAhead >= MIN_START_BUFFER_SECONDS ||
      bufferInfo.readyClipsAhead >= MIN_START_BUFFER_CLIPS;
  }

  function stopTestAudio() {
    if (!state.testAudio) {
      return;
    }

    state.testAudio.pause();
    seekAudio(state.testAudio, 0);
    state.testAudio = null;
  }

  async function playBackendTestAudio(segment, sessionId) {
    stopTestAudio();

    const fetched = segment.audioDataUrl
      ? {
        dataUrl: segment.audioDataUrl,
        contentType: segment.contentType || parseDataUrlContentType(segment.audioDataUrl),
        bytes: segment.bytes || 0,
      }
      : await fetchAudioDataUrl(segment.audioUrl);
    if (sessionId !== state.sessionId) return;
    const audio = new Audio(fetched.dataUrl);
    audio.volume = 1;
    audio.preservesPitch = true;
    audio.playbackRate = getDubSpeed();
    state.testAudio = audio;

    await waitForAudioReady(audio);

    if (sessionId !== state.sessionId) return;
    try {
      await audio.play();
    } catch (error) {
      if (sessionId !== state.sessionId || state.testAudio !== audio || isInterruptedPlay(error)) return;
      throw new Error(`Test audio play failed: ${error.message || String(error)}. Click the YouTube video once, then press Test again.`);
    }
  }

  function pauseDubAudio(audio) {
    pendingAudioPlays.delete(audio);
    audio.pause();
  }

  function isInterruptedPlay(error) {
    return error?.name === "AbortError" || /play\(\) request was interrupted/i.test(error?.message || "");
  }

  function playAudio(audio) {
    if (pendingAudioPlays.has(audio)) return;
    const sessionId = state.sessionId;
    const attempt = {};
    pendingAudioPlays.set(audio, attempt);
    const fail = error => {
      if (!isActiveSession(sessionId) || state.currentAudio !== audio || pendingAudioPlays.get(audio) !== attempt || isInterruptedPlay(error)) return;
      state.lastError = `음성을 재생하지 못했습니다: ${error.message || String(error)}. 영상 재생 버튼을 누른 뒤 다시 시작해 주세요.`;
      setStatus("error");
      updateMeta(state.videoId || "unknown", `${state.sourceSegments.length} segments`, state.lastError);
    };
    let promise;
    try { promise = audio.play(); } catch (error) { fail(error); pendingAudioPlays.delete(audio); return; }
    Promise.resolve(promise).then(() => {
      if (isActiveSession(sessionId) && state.currentAudio === audio && pendingAudioPlays.get(audio) === attempt && !audio.paused && state.metrics) {
        if (state.metrics.firstAudioMs === null) state.metrics.firstAudioMs = Date.now() - state.metrics.startedAt;
        state.metrics.playedClips++;
      }
    }, fail).finally(() => {
      if (pendingAudioPlays.get(audio) === attempt) pendingAudioPlays.delete(audio);
    });
  }

  function seekAudio(audio, seconds) {
    try {
      audio.currentTime = Number.isFinite(seconds) ? seconds : 0;
    } catch (_error) {
      // Some audio URLs may not be seekable until metadata has loaded.
    }
  }

  async function bufferPreparedAudio(items) {
    revokeObjectUrls();

    await Promise.all(
      items.map(async (item) => {
        const fetched = item.audioDataUrl
          ? {
            dataUrl: item.audioDataUrl,
            contentType: item.contentType || parseDataUrlContentType(item.audioDataUrl),
            bytes: item.bytes || 0,
          }
          : await fetchAudioDataUrl(item.audioUrl);

        const audio = new Audio(fetched.dataUrl);
        audio.preload = "auto";
        audio.preservesPitch = true;
        item.audio = audio;
        await waitForAudioReady(audio);
      })
    );
  }

  function waitForAudioReady(audio) {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        audio.removeEventListener("loadeddata", onReady);
        audio.removeEventListener("canplaythrough", onReady);
        audio.removeEventListener("error", onError);
      };
      const onReady = () => { cleanup(); resolve(); };
      const onError = () => { cleanup(); reject(new Error("Audio decoding failed.")); };
      const timer = setTimeout(() => { cleanup(); reject(new Error("Audio did not decode within 10 seconds.")); }, 10000);
      audio.addEventListener("loadeddata", onReady, { once: true });
      audio.addEventListener("canplaythrough", onReady, { once: true });
      audio.addEventListener("error", onError, { once: true });
      audio.load();
    });
  }

  // A reloaded extension invalidates the old isolated world. Never retry paid
  // prepare requests on a closed message channel: the server may have received it.
  function hasRuntimeConnection() {
    try { return Boolean(chrome.runtime?.id); } catch { return false; }
  }

  function markConnectionLost() {
    if (state.connectionLost) return;
    const wasActive = state.running || Boolean(state.testAudio);
    state.connectionLost = true;
    state.recoveryResume = null;
    stopDub({ keepStatus: true, resumeVideo: false });
    if (wasActive) state.video?.pause();
    state.pageProbeStatus = "확장 연결 끊김";
    state.lastError = "확장 프로그램과 연결이 끊겼어요. ‘연결 복구’를 누르면 보던 위치와 설정으로 다시 시작해요.";
    els.start.textContent = "연결 복구";
    els.start.disabled = false;
    els.test.disabled = true;
    setStatus("연결 복구 필요");
    updateMeta(state.videoId, "연결 복구 대기", "중복 요청을 중단했어요.");
    renderPlaybackDiagnostics();
  }

  async function sendRuntimeMessage(message) {
    if (state.connectionLost || !hasRuntimeConnection()) {
      markConnectionLost();
      throw new Error("확장 연결 복구가 필요합니다.");
    }
    try { return await chrome.runtime.sendMessage(message); }
    catch (error) {
      if (!hasRuntimeConnection() || /Extension context invalidated|Receiving end does not exist|message (?:port|channel) closed|message channel closed before/i.test(error?.message || "")) {
        markConnectionLost();
        throw new Error("확장 연결 복구가 필요합니다.");
      }
      throw error;
    }
  }

  function recoverConnection() {
    if (state.recoveryReloading) return;
    state.recoveryReloading = true;
    state.video = typeof findMainVideo === "function" ? findMainVideo() : (document.querySelector("video.html5-main-video") || document.querySelector("video"));
    els.start.disabled = true;
    try {
      sessionStorage.setItem("yld-connection-recovery", JSON.stringify({
        videoId: getVideoId(), time: getVideoTime(), savedAt: Date.now(), mode: els.panel.dataset.mode,
        translation: els.translation?.value || "ollama", speech: els.ttsProvider?.value || "supertonic3",
        voice: els.voice.value, lang: els.lang.value, volume: Number(els.volume.value), playbackSpeed: Number(els.speed?.value) || 1,
      }));
      savePanelVisible(true);
    } catch { /* Reload still repairs the connection if storage is unavailable. */ }
    window.location.reload();
  }

  function consumeRecovery() {
    try {
      const raw = sessionStorage.getItem("yld-connection-recovery");
      sessionStorage.removeItem("yld-connection-recovery");
      const saved = JSON.parse(raw || "null");
      if (saved?.videoId !== getVideoId() || !Number.isFinite(saved.time) || saved.time < 0 ||
          !Number.isFinite(saved.savedAt) || Date.now() - saved.savedAt > 30000 || saved.savedAt > Date.now()) return null;
      return saved;
    } catch { return null; }
  }

  function resumeAfterRecovery() {
    const saved = state.recoveryResume;
    if (!saved) return;
    if (saved.videoId !== getVideoId() || Date.now() - saved.savedAt > 30000) { state.recoveryResume = null; return; }
    if (!state.video || state.video.readyState < 1 || !Number.isFinite(state.video.duration)) return;
    state.recoveryResume = null; // Consumed before starting: failure cannot cause a reload loop.
    if (Array.from(els.voice.options).some(option => option.value === saved.voice)) els.voice.value = saved.voice;
    if (["ko", "en", "ja"].includes(saved.lang)) els.lang.value = saved.lang;
    if (Number.isFinite(saved.volume)) {
      els.volume.value = String(Math.max(0, Math.min(100, saved.volume)));
      els.volumeLabel.textContent = `${els.volume.value}%`;
    }
    if (els.speed && Number.isFinite(saved.playbackSpeed)) els.speed.value = String(Math.max(0.5, Math.min(2, saved.playbackSpeed)));
    seekVideo(Math.min(saved.time, Math.max(0, state.video.duration - 0.1)));
    const resumeSessionId = state.sessionId;
    if (saved.autoStart !== false) setTimeout(() => {
      if (!state.connectionLost && state.sessionId === resumeSessionId) startDub({ recover: false });
    }, 0);
  }

  async function fetchAudioDataUrl(audioUrl) {
    const response = await sendRuntimeMessage({
      type: "YLD_FETCH_AUDIO",
      payload: { audioUrl },
    });

    if (!response || !response.ok || !response.payload?.dataUrl) {
      throw new Error(response && response.error ? response.error : `Audio fetch failed for ${audioUrl}`);
    }

    return response.payload;
  }

  function revokeObjectUrls() {
    state.objectUrls.forEach((url) => URL.revokeObjectURL(url));
    state.objectUrls = [];
  }

  function syncBackendMode(mode, active = false) {
    if (state.connectionLost || typeof chrome?.runtime?.sendMessage !== "function" || !hasRuntimeConnection()) {
      return;
    }
    Promise.resolve(chrome.runtime.sendMessage({
      type: "YLD_SYNC_MODE",
      payload: {
        backendUrl: els.backend?.value || DEFAULT_BACKEND_URL,
        mode: mode || els.panel?.dataset?.mode || "local",
        active: Boolean(active),
      },
    })).catch(() => {});
  }

  function abortActivePrepares() {
    if (!state.activePrepareIds.size) return;
    const requestIds = [...state.activePrepareIds];
    state.activePrepareIds.clear();
    if (!state.connectionLost && typeof chrome?.runtime?.sendMessage === "function" && hasRuntimeConnection()) {
      Promise.resolve(chrome.runtime.sendMessage({ type: "YLD_ABORT_PREPARE", payload: { requestIds } })).catch(() => {});
    }
  }

  async function requestDubPrepare(payload, onSegment) {
    const requestId = `dub-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    state.activePrepareIds.add(requestId);
    let progress = Promise.resolve(), progressError;
    if (onSegment) prepareProgress.set(requestId, item => {
      progress = progress.then(() => onSegment(item)).catch(error => { progressError = error; });
    });
    try {
      const response = await sendRuntimeMessage({type:"YLD_PREPARE_DUB",payload:{...payload,stream:Boolean(onSegment),requestId}});
      await progress;
      if (progressError) throw progressError;
      if (!response?.ok) {
        const error = new Error(response?.error || "Backend request failed.");
        if (typeof response?.retryable === "boolean") error.retryable = response.retryable;
        throw error;
      }
      return response.payload || {};
    } finally {
      state.activePrepareIds.delete(requestId);
      prepareProgress.delete(requestId);
    }
  }

  async function ensureBackendReady(backendUrl) {
    const response = await sendRuntimeMessage({ type: "YLD_BACKEND_HEALTH", payload: { backendUrl } });
    if (!response?.ok || !response.payload?.ok) throw new Error(response?.error || "Backend is unavailable.");
    return response.payload;
  }

  async function startBackendViaNativeHost(backendUrl) {
    const response = await sendRuntimeMessage({
      type: "YLD_BACKEND_START",
      payload: { backendUrl },
    });

    if (!response || !response.ok) {
      throw new Error(response && response.error ? response.error : "Failed to start backend via native host.");
    }
    return response.payload || {};
  }

  async function collectTimedCaptionTracks(videoId, sessionId) {
    const cached = await fetchBackendCaptionSegments(videoId, { cacheOnly: true });
    if (!isActiveSession(sessionId)) return { segments: [], cached: [], fallbackReason: "Session ended" };
    if (segmentsCoverPlaybackStart(cached, getVideoTime())) return { segments: cached, cached, fallbackReason: "" };

    let playerResponse = findPlayerResponse(videoId) || null;
    let tracks = getPlayerCaptionTracks(playerResponse);

    if (!tracks.length) {
      const pagePlayerResponse = await requestPagePlayerResponse(videoId);
      if (!isActiveSession(sessionId)) return { segments: [], cached, fallbackReason: "Session ended" };
      const pageTracks = getPlayerCaptionTracks(pagePlayerResponse);
      if (pageTracks.length || !playerResponse) {
        playerResponse = pagePlayerResponse;
        tracks = pageTracks;
      }
    }

    const fallbackReason = tracks.length
      ? "No timed transcript segments were available for this video"
      : "No YouTube caption tracks were found";

    if (tracks.length) {
      const parsed = await collectCaptionTracksWithBudget(tracks, videoId, sessionId);
      if (!isActiveSession(sessionId)) return { segments: [], cached, fallbackReason };
      if (parsed.length) {
        state.transcriptWindows = [{ start: 0, end: state.video?.duration || getLastSegmentEnd(parsed) }];
        return { segments: parsed, cached, fallbackReason };
      }
    }

    const textTrackSegments = readVideoTextTrackSegments();
    if (textTrackSegments.length) {
      return { segments: textTrackSegments, cached, fallbackReason };
    }

    const transcriptSegments = state.pageTranscriptVideoId === videoId ? state.pageTranscriptSegments : [];
    if (transcriptSegments.length) {
      return { segments: transcriptSegments, cached, fallbackReason };
    }

    if (ENABLE_VISIBLE_CAPTION_FALLBACK) {
      const visibleCaptionSegments = await collectVisibleCaptionSegments();
      if (!isActiveSession(sessionId)) return { segments: [], cached, fallbackReason };
      if (visibleCaptionSegments.length) {
        return { segments: visibleCaptionSegments, cached, fallbackReason };
      }
    }

    return { segments: [], cached, fallbackReason };
  }

  async function recoverBufferedWithTimedCaptions(sessionId) {
    try {
      const timed = await collectTimedCaptionTracks(state.videoId, sessionId);
      if (!isActiveSession(sessionId) || !timed.segments.length) return false;
      state.bufferedAudioSource = false;
      state.browserAudioSource = false;
      state.bufferedFailures = 0;
      state.bufferedSourceInfo = "유튜브 자막 트랙으로 끊김 없이 전환";
      state.transcriptWindows = [{ start: 0, end: state.video?.duration || getLastSegmentEnd(timed.segments) }];
      maybeInstallExpandedSegments(timed.segments);
      return true;
    } catch {
      return false;
    }
  }

  async function collectWebVideoSegments(videoId, sessionId) {
    try { if (state.video?.readyState < 1) state.video.load(); } catch { /* The caption wait still covers a slow metadata load. */ }
    const textTrackSegments = await collectVideoTextTrackSegments();
    if (!isActiveSession(sessionId)) return [];
    if (textTrackSegments.length) return textTrackSegments;
    if (typeof state.video?.captureStream === "function") {
      const localSegments = await captureCaptionWindow(videoId);
      if (!isActiveSession(sessionId)) return [];
      if (localSegments.length || state.browserAudioSource) return localSegments;
    }
    throw new Error("이 페이지 영상에서 자막이나 원음을 읽지 못했습니다. 재생 가능한 영상을 연 뒤 다시 시작하세요.");
  }

  async function collectCaptionSegments(videoId) {
    const sessionId = state.sessionId;
    if (!isYouTubeWatchPage()) return collectWebVideoSegments(videoId, sessionId);
    // Automatic voices prefer zero-delay MSE buffered audio for word-aligned speaker turns,
    // then fall back to instant timed captions (with backend speaker classification) before
    // ever resorting to 8-second muted live recording.
    if (els.voice?.value === "auto") {
      try {
        const buffered = await transcribeBufferedWindow(videoId, getVideoTime(), 12);
        if (!isActiveSession(sessionId)) return [];
        if (buffered !== null) { state.bufferedAudioSource = true; return buffered; }
      } catch (error) {
        if (!isActiveSession(sessionId)) return [];
        state.bufferedSourceInfo = `원음 분석 재시도: ${error.message}`;
      }
      const timed = await collectTimedCaptionTracks(videoId, sessionId);
      if (!isActiveSession(sessionId)) return [];
      if (timed.segments.length) return timed.segments;
      if (typeof state.video?.captureStream === "function") return captureCaptionWindow(videoId);
      const preprocessed = await preprocessCaptionSegments(videoId, timed.cached);
      if (!isActiveSession(sessionId)) return [];
      if (preprocessed.length) return preprocessed;
      throw new Error(`${timed.fallbackReason}; local speech recognition did not return captions.`);
    }

    const timed = await collectTimedCaptionTracks(videoId, sessionId);
    if (!isActiveSession(sessionId)) return [];
    if (timed.segments.length) return timed.segments;

    // Decode audio already buffered by YouTube without playing/rewinding it.
    try {
      const buffered = await transcribeBufferedWindow(videoId, getVideoTime(), 12);
      if (!isActiveSession(sessionId)) return [];
      if (buffered !== null) { state.bufferedAudioSource = true; return buffered; }
    } catch (error) {
      if (!isActiveSession(sessionId)) return [];
      state.bufferedSourceInfo = `실시간 수집 사용: ${error.message}`;
    }
    // Original-element fallback for unsupported players/codecs.
    const localSegments = typeof state.video?.captureStream === "function"
      ? await captureCaptionWindow(videoId)
      : await preprocessCaptionSegments(videoId, timed.cached);
    if (!isActiveSession(sessionId)) return [];
    if (localSegments.length || state.browserAudioSource) return localSegments;
    throw new Error(`${timed.fallbackReason}; local speech recognition did not return captions.`);
  }

  function getPlayerCaptionTracks(playerResponse) {
    return playerResponse &&
      playerResponse.captions &&
      playerResponse.captions.playerCaptionsTracklistRenderer &&
      playerResponse.captions.playerCaptionsTracklistRenderer.captionTracks
        ? playerResponse.captions.playerCaptionsTracklistRenderer.captionTracks
        : [];
  }

  function requestPageCaptionPrime(videoId) {
    return new Promise((resolve) => {
      const requestId = `yld-prime-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      let settled = false;

      const finish = (segments) => {
        if (settled) {
          return;
        }
        settled = true;
        window.removeEventListener("message", onMessage);
        resolve(Array.isArray(segments) ? normalizeTranscriptSegments(segments) : []);
      };

      const onMessage = (event) => {
        if (event.source !== window || event.data?.source !== "YLD_PAGE") {
          return;
        }

        const sameRequest = event.data.requestId === requestId;
        const sameVideo = !event.data.videoId || event.data.videoId === videoId;
        if (!sameVideo || (!sameRequest && event.data.type !== "TRANSCRIPT_OBSERVED")) {
          return;
        }

        if (
          event.data.type === "PLAYER_RESPONSE" ||
          event.data.type === "TRANSCRIPT_OBSERVED" ||
          event.data.type === "TRANSCRIPT_RESPONSE" ||
          event.data.type === "CAPTIONS_PRIMED"
        ) {
          storePageTranscriptData(event.data);
        }

        const segments = Array.isArray(event.data.segments) && event.data.segments.length
          ? event.data.segments
          : state.pageTranscriptVideoId === videoId && state.pageTranscriptSegments.length
            ? state.pageTranscriptSegments
            : [];
        if (segments.length) {
          finish(segments);
        }
      };

      setStatus("page captions");
      updateMeta(
        videoId,
        "asking YouTube player for captions",
        "waiting for browser caption data"
      );

      window.addEventListener("message", onMessage);
      injectPageProbe(requestId, "prime-captions", { targetLang: els.lang.value }).then((ok) => { if (!ok) finish([]); });
      setTimeout(() => {
        const cached = state.pageTranscriptVideoId === videoId ? state.pageTranscriptSegments : [];
        finish(cached);
      }, PAGE_CAPTION_PRIME_WAIT_MS);
    });
  }

  async function collectVideoTextTrackSegments() {
    if (!state.video) {
      return [];
    }

    setStatus("text tracks");
    updateMeta(
      state.videoId || getVideoId() || "unknown",
      "reading player text tracks",
      "checking timed cues"
    );

    const immediate = readVideoTextTrackSegments();
    if (immediate.length) {
      return immediate;
    }

    tryEnableYouTubeCaptions();
    primeVideoTextTracks();

    const startedAt = performance.now();
    let best = [];

    while (state.running && performance.now() - startedAt < TEXT_TRACK_WAIT_MS) {
      const segments = readVideoTextTrackSegments();
      if (segments.length > best.length) {
        best = segments;
      }
      if (segments.length >= 2) {
        return segments;
      }
      await delay(180);
    }

    return best;
  }

  function primeVideoTextTracks() {
    const tracks = Array.from(state.video?.textTracks || []);
    tracks.forEach((track) => {
      if (!isUsableTextTrack(track)) {
        return;
      }
      try {
        if (track.mode === "disabled") {
          track.mode = "hidden";
        }
      } catch (_error) {}
    });
  }

  function readVideoTextTrackSegments() {
    const tracks = Array.from(state.video?.textTracks || [])
      .filter(isUsableTextTrack)
      .sort((a, b) => textTrackScore(a) - textTrackScore(b));

    for (const track of tracks) {
      const segments = readSegmentsFromTextTrack(track);
      if (segments.length) {
        console.info("[YouTube Live Dub MVP] Captions loaded from video textTrack.", {
          label: track.label,
          language: track.language,
          count: segments.length,
        });
        return segments;
      }
    }

    return [];
  }

  function isUsableTextTrack(track) {
    const kind = String(track?.kind || "").toLowerCase();
    return kind === "captions" || kind === "subtitles" || kind === "metadata";
  }

  function textTrackScore(track) {
    const language = String(track.language || "").toLowerCase();
    const label = String(track.label || "").toLowerCase();
    const target = String(els.lang.value || "").toLowerCase();
    const isTarget = target && (language === target || language.startsWith(`${target}-`) || label.includes(languageNameForTarget(target)));
    const isShowing = track.mode === "showing";
    const isHidden = track.mode === "hidden";

    if (!isTarget && isShowing) {
      return 0;
    }
    if (!isTarget && isHidden) {
      return 1;
    }
    if (!isTarget) {
      return 2;
    }
    if (isShowing || isHidden) {
      return 3;
    }
    return 4;
  }

  function languageNameForTarget(target) {
    if (target === "ko") {
      return "korean";
    }
    if (target === "ja") {
      return "japanese";
    }
    if (target === "en") {
      return "english";
    }
    return target;
  }

  function readSegmentsFromTextTrack(track) {
    let cues = [];
    try {
      cues = Array.from(track.cues || []);
    } catch (_error) {
      return [];
    }

    return normalizeTimedSegments(cues
      .map((cue) => {
        const lines = dedupeCaptionLines(String(cue.text || "").split(/\r?\n/));
        const sourceLines = filterSourceCaptionLines(lines, els.lang.value);
        return {
          start: Number(cue.startTime),
          end: Number(cue.endTime),
          text: sourceLines.join(" "),
        };
      })
      .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start && segment.text));
  }

  function normalizeTimedSegments(segments) {
    const normalized = [];
    const sorted = segments
      .map((segment) => ({
        start: roundTime(segment.start),
        end: roundTime(segment.end),
        text: cleanCaptionText(stripCueMarkup(segment.text)),
      }))
      .filter((segment) => segment.text)
      .sort((a, b) => a.start - b.start);

    sorted.forEach((segment) => {
      const previous = normalized[normalized.length - 1];
      const previousKey = previous ? normalizeVisibleCaptionText(previous.text) : "";
      const currentKey = normalizeVisibleCaptionText(segment.text);

      if (previous && previousKey === currentKey && segment.start - previous.end <= 0.5) {
        previous.end = Math.max(previous.end, segment.end);
        return;
      }

      normalized.push(segment);
    });

    return normalized;
  }

  function stripCueMarkup(text) {
    return String(text || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\{\\[^}]+\}/g, " ");
  }

  async function collectVisibleCaptionSegments() {
    if (!state.video) {
      return [];
    }

    setStatus("read captions");
    updateMeta(
      state.videoId || getVideoId() || "unknown",
      "reading visible captions",
      "turn on YouTube captions with C"
    );

    tryEnableYouTubeCaptions();

    const observed = [];
    let lastKey = "";
    let lastSegment = null;
    const startedAt = performance.now();

    while (state.running && performance.now() - startedAt < VISIBLE_CAPTION_COLLECT_MS) {
      const text = readVisibleCaptionText();
      const videoTime = getVideoTime();
      const key = normalizeVisibleCaptionText(text);

      if (key && key !== lastKey) {
        if (lastSegment) {
          lastSegment.end = Math.max(lastSegment.start + 0.6, videoTime);
        }
        lastSegment = {
          start: roundTime(videoTime),
          end: roundTime(videoTime + 2),
          text: text,
        };
        observed.push(lastSegment);
        lastKey = key;
      } else if (key && lastSegment) {
        lastSegment.end = roundTime(Math.max(lastSegment.end, videoTime + 0.4));
      }

      if (observed.length >= 4) {
        break;
      }

      await delay(180);
    }

    if (lastSegment) {
      lastSegment.end = roundTime(Math.max(lastSegment.end, getVideoTime() + 0.4));
    }

    return observed
      .filter((segment) => segment.text && segment.end > segment.start)
      .map((segment, index, segments) => ({
        start: segment.start,
        end: segments[index + 1]
          ? Math.min(segment.end, segments[index + 1].start)
          : segment.end,
        text: segment.text,
      }))
      .filter((segment) => segment.end > segment.start);
  }

  function tryEnableYouTubeCaptions() {
    const player = document.querySelector("#movie_player");
    try {
      if (player?.isSubtitlesOn?.()) {
        return;
      }
      if (player?.toggleSubtitles) {
        player.toggleSubtitles();
        return;
      }
    } catch (_error) {}

    const button = document.querySelector(".ytp-subtitles-button");
    if (button && button.getAttribute("aria-pressed") !== "true") {
      button.click();
    }
  }

  function readVisibleCaptionText() {
    const selectors = [
      ".ytp-caption-segment",
      ".caption-window .captions-text",
      ".ytp-caption-window-container",
      ".ytp-caption-window-bottom",
    ];
    const parts = [];

    selectors.forEach((selector) => {
      document.querySelectorAll(selector).forEach((node) => {
        const rect = node.getBoundingClientRect();
        const style = window.getComputedStyle(node);
        const text = cleanCaptionText(node.textContent || "");
        if (
          text &&
          rect.width > 0 &&
          rect.height > 0 &&
          style.visibility !== "hidden" &&
          style.display !== "none"
        ) {
          parts.push(text);
        }
      });
    });

    return filterSourceCaptionLines(dedupeCaptionLines(parts), els.lang.value).join(" ");
  }

  function normalizeVisibleCaptionText(text) {
    return cleanCaptionText(text)
      .replace(/\s+/g, "")
      .toLowerCase();
  }

  function dedupeCaptionLines(lines) {
    const seen = new Set();
    const result = [];
    lines.forEach((line) => {
      const clean = cleanCaptionText(line);
      const key = clean.replace(/\s+/g, "");
      if (clean && !seen.has(key)) {
        seen.add(key);
        result.push(clean);
      }
    });
    return result;
  }

  function filterSourceCaptionLines(lines, targetLang) {
    const filtered = lines.filter((line) => !isTargetLanguageCaption(line, targetLang));
    return filtered.length ? filtered : lines;
  }

  function isTargetLanguageCaption(line, targetLang) {
    const text = cleanCaptionText(line);
    if (!text) {
      return false;
    }

    if (targetLang === "ko") {
      return scriptRatio(text, /[가-힣]/g) >= 0.35;
    }
    if (targetLang === "ja") {
      return scriptRatio(text, /[\u3040-\u30ff]/g) >= 0.25;
    }
    if (targetLang === "en") {
      return scriptRatio(text, /[A-Za-z]/g) >= 0.55 && scriptRatio(text, /[가-힣\u3040-\u30ff\u4e00-\u9fff]/g) < 0.15;
    }

    return false;
  }

  function scriptRatio(text, pattern) {
    const compact = String(text || "").replace(/\s+/g, "");
    if (!compact) {
      return 0;
    }
    const matches = compact.match(pattern);
    return (matches ? matches.length : 0) / compact.length;
  }

  async function fetchPageTranscriptSegments(videoId) {
    try {
      if (state.pageTranscriptVideoId === videoId && state.pageTranscriptSegments.length) {
        return state.pageTranscriptSegments;
      }

      const pageFetched = await requestPageTranscriptFetch(videoId);
      if (pageFetched.length) {
        return pageFetched;
      }

      if (state.pageTranscriptVideoId !== videoId || !state.pageTranscriptEndpoint || !state.pageYoutubeConfig) {
        await requestPagePlayerResponse(videoId);
      }

      const endpoint =
        state.pageTranscriptVideoId === videoId && state.pageTranscriptEndpoint
          ? state.pageTranscriptEndpoint
          : findTranscriptEndpoint();
      const config =
        state.pageTranscriptVideoId === videoId && state.pageYoutubeConfig
          ? state.pageYoutubeConfig
          : findYouTubeConfig();

      if (!endpoint?.params || !config?.INNERTUBE_API_KEY || !config?.INNERTUBE_CONTEXT) {
        console.warn("[YouTube Live Dub MVP] Transcript endpoint context was not found.", {
          endpoint: Boolean(endpoint?.params),
          config: Boolean(config?.INNERTUBE_API_KEY && config?.INNERTUBE_CONTEXT),
        });
        return [];
      }

      const context = config.INNERTUBE_CONTEXT;
      const visitorData = context.client?.visitorData || config.VISITOR_DATA || "";
      const headers = {
        "content-type": "application/json",
        "x-youtube-client-name": String(config.INNERTUBE_CONTEXT_CLIENT_NAME || "1"),
        "x-youtube-client-version": String(context.client?.clientVersion || ""),
      };
      if (visitorData) {
        headers["x-goog-visitor-id"] = String(visitorData);
      }

      const response = await fetch(`https://www.youtube.com/youtubei/v1/get_transcript?key=${encodeURIComponent(config.INNERTUBE_API_KEY)}`, {
        method: "POST",
        signal: AbortSignal.timeout(6000),
        credentials: "omit",
        headers,
        body: JSON.stringify({
          context,
          params: endpoint.params,
        }),
      });
      const payload = await response.json().catch(() => null);

      if (!response.ok) {
        console.warn("[YouTube Live Dub MVP] Transcript endpoint failed.", response.status, payload);
        return [];
      }

      const segments = parseTranscriptEndpointSegments(payload);
      if (segments.length) {
        storePageTranscriptData({
          videoId,
          segments,
          transcriptEndpoint: endpoint,
          youtubeConfig: config,
        });
        console.info("[YouTube Live Dub MVP] Captions loaded through transcript endpoint.", videoId, segments.length);
      }
      return segments;
    } catch (error) {
      console.warn("[YouTube Live Dub MVP] Transcript endpoint fallback failed.", error);
      return [];
    }
  }

  function requestPageTranscriptFetch(videoId) {
    return new Promise((resolve) => {
      const requestId = `yld-transcript-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      let settled = false;

      const finish = (segments) => {
        if (settled) {
          return;
        }
        settled = true;
        window.removeEventListener("message", onMessage);
        resolve(Array.isArray(segments) ? segments : []);
      };

      const onMessage = (event) => {
        if (event.source !== window || event.data?.source !== "YLD_PAGE" || event.data?.requestId !== requestId) {
          return;
        }

        if (event.data.type === "PLAYER_RESPONSE") {
          storePageTranscriptData(event.data);
          return;
        }

        if (event.data.type === "TRANSCRIPT_RESPONSE") {
          storePageTranscriptData(event.data);
          finish(event.data.segments || []);
        }
      };

      window.addEventListener("message", onMessage);
      injectPageProbe(requestId, "fetch-transcript").then((ok) => { if (!ok) finish([]); });
      setTimeout(() => finish([]), 5500);
    });
  }

  function findTranscriptEndpoint() {
    for (const script of document.scripts) {
      const text = script.textContent || "";
      const endpoint = parseJsonObjectAfterPattern(text, "\"getTranscriptEndpoint\"");
      if (endpoint?.params) {
        return endpoint;
      }
    }
    return null;
  }

  function findYouTubeConfig() {
    for (const script of document.scripts) {
      const text = script.textContent || "";
      let searchIndex = 0;

      while (searchIndex < text.length) {
        const index = text.indexOf("ytcfg.set", searchIndex);
        if (index === -1) {
          break;
        }

        const braceStart = text.indexOf("{", index);
        if (braceStart === -1) {
          break;
        }

        const parsed = safeJsonParse(extractBalancedObject(text, braceStart));
        if (parsed?.INNERTUBE_API_KEY && parsed?.INNERTUBE_CONTEXT) {
          return parsed;
        }
        searchIndex = index + 9;
      }
    }
    return null;
  }

  function parseJsonObjectAfterPattern(text, pattern) {
    const index = text.indexOf(pattern);
    if (index === -1) {
      return null;
    }

    const braceStart = text.indexOf("{", index);
    if (braceStart === -1) {
      return null;
    }

    return safeJsonParse(extractBalancedObject(text, braceStart));
  }

  function parseTranscriptEndpointSegments(payload) {
    const renderers = [];
    collectTranscriptRenderers(payload, renderers);

    const rawSegments = renderers
      .map((renderer) => ({
        start: Number(renderer.startMs || 0) / 1000,
        end: Number(renderer.endMs || 0) / 1000,
        text: cleanCaptionText(readText(renderer.snippet)),
      }))
      .filter((segment) => Number.isFinite(segment.start) && segment.text)
      .sort((a, b) => a.start - b.start);

    return rawSegments
      .map((segment, index) => ({
        start: segment.start,
        end: segment.end > segment.start
          ? segment.end
          : rawSegments[index + 1]?.start || segment.start + 2,
        text: segment.text,
      }))
      .filter((segment) => segment.end > segment.start);
  }

  function collectTranscriptRenderers(value, output) {
    if (!value || typeof value !== "object") {
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => collectTranscriptRenderers(item, output));
      return;
    }
    if (value.transcriptSegmentRenderer) {
      output.push(value.transcriptSegmentRenderer);
    }
    Object.values(value).forEach((item) => collectTranscriptRenderers(item, output));
  }

  function readText(value) {
    if (!value) {
      return "";
    }
    if (typeof value.simpleText === "string") {
      return value.simpleText;
    }
    if (Array.isArray(value.runs)) {
      return value.runs.map((run) => run.text || "").join("");
    }
    return "";
  }

  async function fetchFallbackCaptionSegments(videoId, reason) {
    const sessionId = state.sessionId;
    if (!isActiveSession(sessionId)) return [];
    const backendSegments = await fetchBackendCaptionSegments(videoId);
    if (!isActiveSession(sessionId)) return [];
    if (segmentsCoverPlaybackStart(backendSegments, getVideoTime())) {
      return backendSegments;
    }

    const preprocessedSegments = await preprocessCaptionSegments(videoId, backendSegments);
    if (preprocessedSegments.length) {
      return preprocessedSegments;
    }

    throw new Error(`${reason} for video ${videoId}. Try the sample: https://www.youtube.com/watch?v=kBXQZMmiA4s`);
  }

  function updateTranscriptWindows(payload) {
    for (const range of payload?.windows || []) {
      const start = Number(range.start), end = Number(range.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      if (!state.transcriptWindows.some(item => item.start === start && item.end === end)) state.transcriptWindows.push({ start, end });
    }
  }

  function isTranscriptKnownAt(time) {
    return state.transcriptWindows.some(range => time >= range.start && time < range.end);
  }

  function getKnownTranscriptEndAt(time) {
    let end = time;
    for (const range of [...state.transcriptWindows].sort((a, b) => a.start - b.start)) {
      if (range.start <= end + 0.05 && range.end > end) end = range.end;
    }
    return end;
  }

  function segmentsCoverPlaybackStart(segments, videoTime) {
    if (!Array.isArray(segments) || !segments.length) {
      return false;
    }

    const safeTime = Number.isFinite(videoTime) ? videoTime : 0;
    if (state.transcriptWindows.length) {
      return state.transcriptWindows.some(range => range.start <= safeTime + 2 && range.end >= Math.min(safeTime + MIN_START_BUFFER_SECONDS, state.video?.duration || Infinity));
    }
    const firstStart = Number(segments[0]?.start) || 0;
    const lastEnd = getLastSegmentEnd(segments);
    if (safeTime < firstStart - 2) {
      return false;
    }
    return lastEnd >= safeTime + MIN_START_BUFFER_SECONDS;
  }

  async function fetchBackendCaptionSegments(videoId, options = {}) {
    const sessionId = state.sessionId;
    try {
      const response = await sendRuntimeMessage({
        type: "YLD_FETCH_CAPTIONS",
        payload: {
          backendUrl: els.backend.value,
          videoId,
          cacheOnly: Boolean(options.cacheOnly),
        },
      });

      if (!response || !response.ok) {
        return [];
      }

      if (!isActiveSession(sessionId)) return [];
      updateTranscriptWindows(response.payload);

      return Array.isArray(response.payload?.segments)
        ? response.payload.segments.map((segment) => ({
          start: Number(segment.start),
          end: Number(segment.end),
          text: cleanCaptionText(segment.text || ""),
          ...(segment.speakerKey ? {speakerKey:segment.speakerKey} : {}),
        })).filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.text)
        : [];
    } catch (error) {
      console.warn("[YouTube Live Dub MVP] Backend caption fallback failed.", error);
      return [];
    }
  }

  function requestBufferedAudio(videoId) {
    return new Promise(resolve => {
      const id = crypto.randomUUID();
      const done = value => { clearTimeout(timer); window.removeEventListener("message", receive); resolve(value); };
      const receive = event => {
        if (event.source !== window || event.origin !== location.origin || event.data?.source !== "YLD_BUFFER_RESPONSE" ||
            event.data.id !== id || event.data.videoId !== videoId) return;
        done(event.data);
      };
      const timer = setTimeout(() => done(null), 1200);
      window.addEventListener("message", receive);
      window.postMessage({source:"YLD_BUFFER_REQUEST",id,videoId,read:true}, location.origin);
    });
  }

  async function transcribeBufferedWindow(videoId, start, duration) {
    const sessionId = state.sessionId;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(els.backend.value)) return null;
    const snapshot = await requestBufferedAudio(videoId);
    if (!isActiveSession(sessionId)) return null;
    const range = snapshot?.ranges?.find(item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.start <= start + 0.1 && item.end > start + 0.5);
    if (!snapshot?.available || !range || !(snapshot.audio instanceof ArrayBuffer) || snapshot.audio.byteLength > 8 * 1024 * 1024) {
      state.bufferedSourceInfo = "재생 버퍼 대기"; return null;
    }
    const end = Math.min(start + duration, range.end, state.video.duration);
    if (end - start < Math.min(3, state.video.duration - start)) return null;
    const bytes = new Uint8Array(snapshot.audio);
    let binary = "";
    for (let i=0;i<bytes.length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
    state.bufferedSourceInfo = `미리 준비 ${formatTime(start)}–${formatTime(end)} · 내려받은 원음 ${formatTime(range.end)}까지`;
    if (state.startupPreparing) { setStatus("빠른 원음 인식"); updateMeta(videoId, state.bufferedSourceInfo, "영상을 되감지 않고 다음 구간도 미리 준비합니다"); }
    const response = await sendRuntimeMessage({type:"YLD_TRANSCRIBE_CAPTURE",payload:{
      backendUrl:els.backend.value, videoId, start, end, audio:btoa(binary), buffered:true, autoSpeaker:els.voice?.value === "auto",
    }});
    if (!isActiveSession(sessionId)) return null;
    if (!response?.ok) throw new Error(response?.error || "버퍼 음성인식 실패");
    updateTranscriptWindows(response.payload);
    state.bufferedInferenceMs = response.payload.inferenceMs || 0;
    state.bufferedSourceInfo = `미리 준비 완료 ${formatTime(end)}까지`;
    return normalizePreprocessSegments(response.payload?.segments);
  }

  async function captureCaptionWindow(videoId) {
    const sessionId = state.sessionId;
    const video = state.video;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(els.backend.value)) {
      throw new Error("쿠키 없는 음성인식은 로컬 백엔드에서만 사용할 수 있습니다.");
    }
    if (!Number.isFinite(video.duration) || video.duration <= 0 || video.closest('.ad-showing')) {
      throw new Error(isYouTubeWatchPage() ? "광고가 끝난 일반 유튜브 영상에서 다시 시작해 주세요." : "재생 가능한 영상을 연 뒤 다시 시작해 주세요.");
    }
    const start = video.currentTime;
    const duration = Math.min(8, video.duration - start);
    if (duration < 0.5) return [];
    state.browserAudioSource = true;
    state.captureProcessing = true;
    stopCurrentAudio();
    state.resumeVideoAfterPrepare = true;
    try {
      setStatus("원음 준비 · 0초");
      const recording = await recordOriginalAudio(video, duration, (seconds, paused) => {
        setStatus(paused ? "원음 준비 일시정지 · 영상 재생으로 계속" : `원음 준비 · ${seconds.toFixed(0)}/${duration.toFixed(0)}초`);
        updateMeta(videoId, "쿠키 없이 현재 영상의 원음 인식", `원음 준비 ${seconds.toFixed(0)} / ${duration.toFixed(0)}초 · 준비 후 현재 위치에서 더빙 재생`);
      });
      if (!isActiveSession(sessionId)) return [];
      setStatus("stt");
      updateMeta(videoId, "원음 준비 완료 · 로컬 음성인식 중", "자막을 만든 뒤 같은 위치에서 더빙합니다");
      const bytes = new Uint8Array(await recording.blob.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      const response = await sendRuntimeMessage({ type: "YLD_TRANSCRIBE_CAPTURE", payload: {
        backendUrl: els.backend.value, videoId, start: recording.start, end: recording.end,
        audio: btoa(binary), autoSpeaker:els.voice?.value === "auto",
      }});
      if (!isActiveSession(sessionId)) return [];
      // A user seek while STT was running retires this window's results.
      if (Math.abs(video.currentTime - start) > 0.5) throw new Error("준비 중 위치가 변경되었습니다. Start를 다시 눌러 주세요.");
      if (!response?.ok) throw new Error(response?.error || "원음 음성인식 실패");
      updateTranscriptWindows(response.payload);
      return normalizePreprocessSegments(response.payload?.segments);
    } finally {
      if (state.sessionId === sessionId) {
        state.captureProcessing = false;
        state.lastSyncVideoTime = null;
      }
    }
  }

  function recordOriginalAudio(video, duration, progress) {
    return new Promise((resolve, reject) => {
      const saved = { time: video.currentTime, rate: video.playbackRate, muted: video.muted };
      let stream, recorder, timer, watchdog, settled = false, chunks = [], size = 0;
      const finish = (error, rewind = true) => {
        if (settled) return;
        settled = true;
        clearInterval(timer); clearTimeout(watchdog);
        video.removeEventListener("seeking", onSeek);
        video.removeEventListener("pause", onPause);
        video.removeEventListener("play", onPlay);
        video.removeEventListener("ended", onEnd);
        const end = video.currentTime;
        video.pause();
        if (rewind && video.isConnected) video.currentTime = saved.time;
        video.playbackRate = saved.rate;
        video.muted = saved.muted;
        state.sourceCapture = null;
        const complete = () => {
          stream?.getTracks().forEach(track => track.stop());
          if (error) reject(error);
          else if (!size) reject(new Error("현재 영상의 원음을 읽을 수 없습니다."));
          else resolve({ blob: new Blob(chunks, { type: "audio/webm" }), start: saved.time, end });
        };
        if (recorder && recorder.state !== "inactive") { recorder.onstop = complete; recorder.stop(); }
        else complete();
      };
      const onSeek = () => finish(new Error("원음 준비 중 위치가 변경되었습니다. Start를 다시 눌러 주세요."), false);
      const armWatchdog = () => {
        clearTimeout(watchdog);
        const remaining = Math.max(0, duration - (video.currentTime - saved.time));
        watchdog = setTimeout(() => finish(new Error("원음 준비 시간이 초과되었습니다.")), (remaining + 20) * 1000);
      };
      const onPause = () => {
        if (video.ended || settled || !video.paused) return;
        clearTimeout(watchdog);
        if (recorder?.state === "recording") recorder.pause();
        progress(video.currentTime - saved.time, true);
      };
      const onPlay = () => {
        if (settled) return;
        if (recorder?.state === "paused") recorder.resume();
        armWatchdog();
        progress(video.currentTime - saved.time, false);
      };
      const onEnd = () => finish();
      state.sourceCapture = { cancel: () => finish(new Error("원음 준비 취소")) };
      try {
        video.playbackRate = 1;
        video.muted = true;
        stream = video.captureStream();
        const audioTracks = stream.getAudioTracks();
        if (!audioTracks.length) throw new Error("이 영상에서는 원음 캡처를 지원하지 않습니다.");
        recorder = new MediaRecorder(new MediaStream(audioTracks), { mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 64000 });
        recorder.ondataavailable = event => {
          if (event.data.size) { chunks.push(event.data); size += event.data.size; }
          if (size > 1024 * 1024) finish(new Error("원음 버퍼 한도를 초과했습니다."));
        };
        recorder.onerror = () => finish(new Error("원음 녹음에 실패했습니다."));
        recorder.start(250);
        video.addEventListener("seeking", onSeek);
        video.addEventListener("pause", onPause);
        video.addEventListener("play", onPlay);
        video.addEventListener("ended", onEnd);
        timer = setInterval(() => {
          const elapsed = video.currentTime - saved.time;
          progress(elapsed, video.paused);
          if (video.closest('.ad-showing')) finish(new Error("광고가 시작되어 원음 준비를 중지했습니다."));
          else if (elapsed >= duration - 0.05 || video.ended) finish();
          else if (!video.isConnected || getVideoId() !== state.videoId) finish(new Error("영상이 변경되었습니다."), false);
        }, 100);
        armWatchdog();
        video.play().catch(error => {
          if (settled || isInterruptedPlay(error)) { if (!settled && video.paused) onPause(); return; }
          finish(error);
        });
      } catch (error) { finish(error); }
    });
  }

  async function preprocessCaptionSegments(videoId, seedSegments = []) {
    const sessionId = state.sessionId;
    try {
      const videoTime = getVideoTime();
      const needsCurrentWindow = videoTime > 20;
      const startTime = needsCurrentWindow
        ? Math.max(0, videoTime - STT_EXTENSION_OVERLAP_SECONDS)
        : 0;
      const windowDuration = needsCurrentWindow ? INITIAL_STT_DURATION_SECONDS : 0;
      const maxDuration = needsCurrentWindow
        ? startTime + windowDuration
        : Math.max(INITIAL_STT_DURATION_SECONDS, videoTime + INITIAL_STT_DURATION_SECONDS);
      setStatus("stt");
      updateMeta(
        videoId,
        needsCurrentWindow
          ? `starting local STT ${formatTime(startTime)}-${formatTime(startTime + windowDuration)}`
          : "starting local STT fallback",
        "downloading original audio"
      );

      const payload = {
        backendUrl: els.backend.value,
        videoId,
        videoUrl: window.location.href,
        language: "auto",
        sttModel: STT_MODEL,
        maxDuration,
        prewarmSegments: 0,
        force: !segmentsCoverPlaybackStart(seedSegments, videoTime),
        settings: dubbingSettingsFromControls(),
      };
      if (needsCurrentWindow) {
        payload.startTime = startTime;
        payload.windowDuration = windowDuration;
        payload.force = true;
      }

      const startResponse = await sendRuntimeMessage({
        type: "YLD_PREPROCESS_CAPTIONS",
        payload,
      });

      if (!startResponse || !startResponse.ok) {
        return [];
      }

      if (!isActiveSession(sessionId)) return [];
      updateTranscriptWindows(startResponse.payload);
      const immediateSegments = normalizePreprocessSegments(startResponse.payload?.segments);
      if (immediateSegments.length) {
        return immediateSegments;
      }

      const startedAt = Date.now();
      let lastStatus = startResponse.payload?.status || "running";

      while (isActiveSession(sessionId) && Date.now() - startedAt < PREPROCESS_WAIT_MS) {
        const elapsedSeconds = Math.floor((Date.now() - startedAt) / 1000);
        updateMeta(
          videoId,
          `local STT ${lastStatus} (${elapsedSeconds}s)`,
          "waiting for generated captions"
        );
        await delay(PREPROCESS_POLL_MS);
        if (!isActiveSession(sessionId)) return [];

        const cachedSegments = await fetchBackendCaptionSegments(videoId, { cacheOnly: true });
        if (!isActiveSession(sessionId)) return [];
        if (segmentsCoverPlaybackStart(cachedSegments, videoTime)) {
          state.transcriptTargetDuration = Math.max(state.transcriptTargetDuration, getLastSegmentEnd(cachedSegments));
          return cachedSegments;
        }

        const statusResponse = await sendRuntimeMessage({
          type: "YLD_PREPROCESS_STATUS",
          payload: {
            backendUrl: els.backend.value,
            videoId,
          },
        });

        if (!statusResponse || !statusResponse.ok) {
          return [];
        }

        lastStatus = statusResponse.payload?.status || lastStatus;
        if (!isActiveSession(sessionId)) return [];
        updateTranscriptWindows(statusResponse.payload);
        const segments = normalizePreprocessSegments(statusResponse.payload?.segments);
        if (segments.length) {
          state.transcriptTargetDuration = Math.max(state.transcriptTargetDuration, getLastSegmentEnd(segments));
          return segments;
        }

        if (lastStatus === "done") {
          const fallbackSegments = await fetchBackendCaptionSegments(videoId);
          if (fallbackSegments.length) {
            return fallbackSegments;
          }
          console.warn("[YouTube Live Dub MVP] Local STT status is done, but no segments were returned.", statusResponse.payload);
          return [];
        }

        if (lastStatus === "failed") {
          console.warn("[YouTube Live Dub MVP] Local STT preprocessing failed.", statusResponse.payload);
          return [];
        }
      }
    } catch (error) {
      console.warn("[YouTube Live Dub MVP] Local STT preprocessing fallback failed.", error);
    }

    return [];
  }

  function maybeExpandTranscriptCoverage(videoTime) {
    if (!state.running || state.video?.ended || state.transcriptExpanding || (!state.sourceSegments.length && !state.browserAudioSource && !state.bufferedAudioSource)) {
      return;
    }

    const missingCurrentWindow = state.transcriptWindows.length > 0 && !isTranscriptKnownAt(videoTime);
    const pausedIdle = Boolean(
      state.video?.paused && !state.video.ended && !state.playbackHold && !state.startupPreparing && !state.resumeVideoAfterPrepare
    );
    if (pausedIdle && !missingCurrentWindow) {
      return;
    }
    const lastEnd = state.transcriptWindows.length ? getKnownTranscriptEndAt(videoTime) : getLastSegmentEnd(state.sourceSegments);
    const videoEnd = Math.min(STT_MAX_DURATION_SECONDS, state.video?.duration || Infinity);
    const remainingTranscript = lastEnd - videoTime;
    const currentChunkIndex = state.chunks.findIndex((chunk) => {
      return videoTime >= chunk.start - PREPARE_LEAD_SECONDS && videoTime < chunk.end;
    });
    const chunksRemaining = currentChunkIndex === -1
      ? state.chunks.filter((chunk) => chunk.end >= videoTime).length
      : state.chunks.length - currentChunkIndex - 1;

    if (
      !missingCurrentWindow && (lastEnd >= videoEnd - 0.3 ||
      (remainingTranscript > STT_EXTENSION_THRESHOLD_SECONDS && chunksRemaining > 10)
      )
    ) {
      return;
    }

    if (state.bufferedAudioSource && state.bufferedFailures >= 3 && remainingTranscript < 2) {
      const sessionId = state.sessionId;
      if (typeof recoverBufferedWithTimedCaptions === "function") {
        state.transcriptExpanding = true;
        recoverBufferedWithTimedCaptions(sessionId).then(recovered => {
          if (!isActiveSession(sessionId)) return;
          if (!recovered) {
            state.bufferedAudioSource = false;
            state.browserAudioSource = true;
            state.bufferedSourceInfo = "재생 버퍼를 읽을 수 없어 8초 실시간 수집으로 전환";
          }
        }).finally(() => {
          if (!isActiveSession(sessionId)) return;
          state.transcriptExpanding = false;
          maybePrepareMoreAudio(getVideoTime(), "caption-fallback-complete");
        });
        return;
      }
      state.bufferedAudioSource = false;
      state.browserAudioSource = true;
      state.bufferedSourceInfo = "재생 버퍼를 읽을 수 없어 8초 실시간 수집으로 전환";
    }
    if (state.bufferedAudioSource) {
      if (Date.now() < state.bufferedRetryAt || (!missingCurrentWindow && remainingTranscript > 36) ||
          (state.preparingChunks && remainingTranscript > 24)) return;
      const sessionId = state.sessionId;
      state.transcriptExpanding = true;
      state.bufferedRetryAt = Date.now() + 1500;
      transcribeBufferedWindow(state.videoId, missingCurrentWindow ? videoTime : lastEnd, 24).then(segments => {
        if (!isActiveSession(sessionId)) return;
        if (segments === null) { state.bufferedFailures++; return; }
        state.bufferedFailures = 0;
        maybeInstallExpandedSegments(segments);
      }).catch(error => {
        if (!isActiveSession(sessionId)) return;
        state.bufferedFailures++;
        state.bufferedSourceInfo = `다음 구간 준비 재시도: ${error.message}`;
        state.bufferedRetryAt = Date.now() + 5000;
      }).finally(() => {
        if (!isActiveSession(sessionId)) return;
        state.transcriptExpanding = false;
        maybePrepareMoreAudio(getVideoTime(), "prefetch-complete");
      });
      return;
    }

    if (state.browserAudioSource) {
      if (state.video.paused && !state.playbackHold) return;
      if (!missingCurrentWindow && remainingTranscript > 0.5) return;
      const sessionId = state.sessionId;
      state.transcriptExpanding = true;
      captureCaptionWindow(state.videoId).then(segments => {
        if (!isActiveSession(sessionId)) return;
        maybeInstallExpandedSegments(segments);
      }).catch(error => {
        if (!isActiveSession(sessionId)) return;
        state.lastError = error.message;
        setStatus("error");
        stopDub({ keepStatus: true, resumeVideo: false });
      }).finally(() => {
        if (isActiveSession(sessionId)) {
          state.transcriptExpanding = false;
          maybePrepareMoreAudio(getVideoTime(), "capture-complete");
        }
      });
      return;
    }

    const currentTarget = lastEnd;
    const nextTarget = Math.min(
      videoEnd,
      missingCurrentWindow ? videoTime + INITIAL_STT_DURATION_SECONDS : Math.max(currentTarget + STT_EXTENSION_SECONDS, videoTime + BUFFER_WINDOW_SECONDS)
    );

    if (nextTarget <= currentTarget + 5) {
      return;
    }

    const windowStart = Math.max(0, Math.min(lastEnd, currentTarget) - STT_EXTENSION_OVERLAP_SECONDS);
    const windowDuration = Math.max(15, nextTarget - windowStart);
    state.transcriptExpanding = true;
    state.transcriptTargetDuration = nextTarget;
    const sessionId = state.sessionId;
    expandTranscriptCoverage({
      windowStart,
      windowDuration,
      targetDuration: nextTarget,
    }).then((installed) => {
      if (!isActiveSession(sessionId)) return;
      if (!installed && getLastSegmentEnd(state.sourceSegments) < nextTarget - 5) {
        state.transcriptTargetDuration = getLastSegmentEnd(state.sourceSegments);
      }
    }).finally(() => {
      if (!isActiveSession(sessionId)) return;
      state.transcriptExpanding = false;
      if (state.running) {
        maybePrepareMoreAudio(getVideoTime(), "after-transcript-expand");
      }
    });
  }

  async function expandTranscriptCoverage(request) {
    const sessionId = state.sessionId;
    const targetDuration = Number(request?.targetDuration || 0);
    const windowStart = Math.max(0, Number(request?.windowStart || 0));
    const windowDuration = Math.max(15, Number(request?.windowDuration || STT_EXTENSION_SECONDS));
    const videoId = state.videoId || getVideoId();
    if (!videoId) {
      return false;
    }

    try {
      updateMeta(
        videoId,
        `${state.sourceSegments.length} segments, ${state.chunks.length} chunks`,
        formatAudioState(`extending transcript ${formatTime(windowStart)}-${formatTime(windowStart + windowDuration)}`, getVideoTime())
      );

      const startResponse = await sendRuntimeMessage({
        type: "YLD_PREPROCESS_CAPTIONS",
        payload: {
          backendUrl: els.backend.value,
          videoId,
          videoUrl: window.location.href,
          language: "auto",
          sttModel: STT_MODEL,
          startTime: windowStart,
          windowDuration,
          maxDuration: targetDuration,
          prewarmSegments: 0,
          force: true,
          settings: dubbingSettingsFromControls(),
        },
      });

      if (!startResponse || !startResponse.ok) {
        return false;
      }

      if (!isActiveSession(sessionId)) return [];
      updateTranscriptWindows(startResponse.payload);
      const immediateSegments = normalizePreprocessSegments(startResponse.payload?.segments);
      if (maybeInstallExpandedSegments(immediateSegments)) {
        return true;
      }

      const startedAt = Date.now();
      while (isActiveSession(sessionId) && Date.now() - startedAt < PREPROCESS_WAIT_MS) {
        await delay(PREPROCESS_POLL_MS);
        if (!isActiveSession(sessionId)) return [];
        const statusResponse = await sendRuntimeMessage({
          type: "YLD_PREPROCESS_STATUS",
          payload: {
            backendUrl: els.backend.value,
            videoId,
          },
        });

        if (!statusResponse || !statusResponse.ok) {
          return false;
        }

        if (!isActiveSession(sessionId)) return [];
        updateTranscriptWindows(statusResponse.payload);
        const segments = normalizePreprocessSegments(statusResponse.payload?.segments);
        if (maybeInstallExpandedSegments(segments)) {
          return true;
        }

        if (statusResponse.payload?.status === 'done') return true;

        if (statusResponse.payload?.status === "failed") {
          console.warn("[YouTube Live Dub MVP] Transcript expansion failed.", statusResponse.payload);
          return false;
        }
      }
    } catch (error) {
      console.warn("[YouTube Live Dub MVP] Transcript expansion failed.", error);
    }

    return false;
  }

  function maybeInstallExpandedSegments(segments) {
    if (!Array.isArray(segments) || !segments.length) {
      return false;
    }

    const merged = mergeTimedSegments(state.sourceSegments, segments);
    if (merged.length === state.sourceSegments.length) return false;
    // Keep already-buffered and currently-playing chunks immutable across window
    // expansions so a cross-window sentence merge never cuts off live speech or
    // discards a prepared WAV clip.
    const frozenChunks = state.chunks.filter(chunk =>
      chunk.index === state.currentChunkIndex || isChunkCovered(chunk.index)
    );
    const trimAgainstFrozen = segment => {
      let { start, end } = segment;
      for (const f of frozenChunks) {
        if (end <= f.start + 0.02 || start >= f.end - 0.02) continue;
        if (start >= f.start - 0.05 && end <= f.end + 0.05) return null;
        if (start < f.start && end > f.start) end = roundTime(f.start);
        else if (start < f.end && end > f.end) start = roundTime(f.end);
      }
      return end > start + 0.05 ? { ...segment, start, end } : null;
    };
    const chunkKey = chunk => `${chunk.start}:${chunk.end}:${chunk.text}`;
    const previousIndexes = new Map(state.chunks.map(chunk => [chunkKey(chunk), chunk.index]));
    let nextIndex = Math.max(-1, ...state.chunks.map(chunk => chunk.index)) + 1;
    state.sourceSegments = merged;
    const freeSegments = frozenChunks.length ? merged.map(trimAgainstFrozen).filter(Boolean) : merged;
    const rebuilt = chunkSegments(freeSegments, frozenChunks).map(chunk => ({
      ...chunk,
      index: previousIndexes.get(chunkKey(chunk)) ?? nextIndex++,
    }));
    state.chunks = [...frozenChunks, ...rebuilt].sort((a, b) => a.start - b.start);
    const validIndexes = new Set(state.chunks.map(chunk => chunk.index));
    if (!validIndexes.has(state.currentChunkIndex)) stopCurrentAudio();
    state.prepared = state.prepared.filter(item => validIndexes.has(item.chunkIndex));
    state.preparedChunkIndexes = new Set(state.prepared.map(item => item.chunkIndex));
    state.skippedChunkIndexes = new Set([...state.skippedChunkIndexes].filter(index => validIndexes.has(index)));
    const nextLastEnd = getLastSegmentEnd(merged);
    state.transcriptTargetDuration = Math.max(state.transcriptTargetDuration, nextLastEnd);
    updateMeta(
      state.videoId,
      `${state.sourceSegments.length} segments, ${state.chunks.length} chunks`,
      formatAudioState(`transcript extended to ${formatTime(nextLastEnd)}`, getVideoTime())
    );
    return true;
  }

  function mergeTimedSegments(current, incoming, currentLastEnd = 0) {
    const extensionSegments = incoming.filter((segment) => {
      return Number(segment.end) > currentLastEnd - 1;
    });
    const merged = [...current, ...extensionSegments]
      .map((segment) => ({
        start: Number(segment.start),
        end: Number(segment.end),
        text: cleanCaptionText(segment.text || ""),
        ...(segment.speakerKey ? {speakerKey:segment.speakerKey} : {}),
      }))
      .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start && segment.text)
      .sort((a, b) => a.start - b.start);
    const result = [];
    const seen = new Set();

    merged.forEach((segment) => {
      const key = `${Math.round(segment.start * 10)}:${Math.round(segment.end * 10)}:${segment.text}`;
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      const prev = result[result.length - 1];
      if (prev && segment.start < prev.end - 0.05) {
        if (segment.end <= prev.end + 0.35) {
          return;
        }
        result.push({ start: prev.end, end: segment.end, text: segment.text });
        return;
      }
      result.push(segment);
    });

    return result;
  }

  function normalizePreprocessSegments(segments) {
    return Array.isArray(segments)
      ? segments.map((segment) => ({
        start: Number(segment.start),
        end: Number(segment.end),
        text: cleanCaptionText(segment.text || ""),
        ...(segment.speakerKey ? {speakerKey:segment.speakerKey} : {}),
      })).filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start && segment.text)
      : [];
  }

  function pickCaptionTrack(tracks) {
    const preferredLang = "en";
    return (
      tracks.find((track) => track.languageCode === preferredLang && track.kind !== "asr") ||
      tracks.find((track) => track.languageCode === preferredLang) ||
      tracks.find((track) => track.kind !== "asr") ||
      tracks[0]
    );
  }

  function prioritizeCaptionTracks(tracks) {
    return [...tracks]
      .filter((track) => track && track.baseUrl)
      .sort((a, b) => captionTrackScore(a) - captionTrackScore(b));
  }

  function captionTrackScore(track) {
    const language = String(track.languageCode || "").toLowerCase();
    const name = getCaptionTrackName(track).toLowerCase();
    const isAuto = track.kind === "asr" || name.includes("auto");
    const isEnglish = language === "en" || language.startsWith("en-");

    if (isEnglish && !isAuto) {
      return 0;
    }
    if (isEnglish) {
      return 1;
    }
    if (!isAuto) {
      return 2;
    }
    return 3;
  }

  function getCaptionTrackName(track) {
    return track?.name?.simpleText || track?.name?.runs?.map((run) => run.text || "").join("") || "";
  }

  async function collectCaptionTracksWithBudget(tracks, videoId, sessionId) {
    const controller = new AbortController();
    state.captionAbortController = controller;
    const timer = setTimeout(() => controller.abort(), CAPTION_FETCH_BUDGET_MS);
    try {
      for (const track of prioritizeCaptionTracks(tracks).slice(0, 3)) {
        if (!isActiveSession(sessionId) || controller.signal.aborted) break;
        const parsed = await fetchCaptionTrackSegments(track, videoId, controller.signal);
        if (!isActiveSession(sessionId)) return [];
        if (parsed.length) return parsed;
      }
      return [];
    } finally {
      clearTimeout(timer);
      if (state.captionAbortController === controller) state.captionAbortController = null;
    }
  }

  async function fetchCaptionTrackSegments(track, videoId, signal) {
    const urls = buildCaptionUrls(track.baseUrl, videoId);

    for (const item of urls) {
      if (signal?.aborted) return [];
      try {
        const response = await fetch(item.url, {
          signal,
          credentials: "omit",
          headers: buildYouTubeClientHeaders(),
        });
        const text = await response.text();

        if (!response.ok) {
          console.warn("[YouTube Live Dub MVP] Timedtext request failed.", response.status, item.url);
          continue;
        }

        const parsed = parseCaptionResponse(text, item.format);
        if (parsed.length) {
          return parsed;
        }
      } catch (error) {
        if (signal?.aborted) return [];
        console.warn("[YouTube Live Dub MVP] Timedtext format failed.", item.format, error);
      }
    }

    return [];
  }

  function buildCaptionUrls(baseUrl, videoId) {
    const formats = ["json3", "vtt", "srv3", ""];
    const seen = new Set();
    const urls = [];

    formats.forEach((format) => {
      addCaptionUrlVariant(urls, seen, baseUrl, videoId, format, false);
      addCaptionUrlVariant(urls, seen, baseUrl, videoId, format, true);
    });

    return urls;
  }

  function addCaptionUrlVariant(urls, seen, baseUrl, videoId, format, withBrowserClientParams) {
    const url = new URL(baseUrl);
    if (format) {
      url.searchParams.set("fmt", format);
    } else {
      url.searchParams.delete("fmt");
    }
    if (!url.searchParams.get("v")) {
      url.searchParams.set("v", videoId);
    }
    if (withBrowserClientParams) {
      addBrowserClientCaptionParams(url);
    }

    const href = url.toString();
    if (!seen.has(href)) {
      seen.add(href);
      urls.push({ url: href, format });
    }
  }

  function addBrowserClientCaptionParams(url) {
    const context = state.pageYoutubeConfig?.INNERTUBE_CONTEXT?.client || findYouTubeConfig()?.INNERTUBE_CONTEXT?.client || {};
    const browser = parseBrowserVersion();

    if (!url.searchParams.get("c")) {
      url.searchParams.set("c", "WEB");
    }
    if (!url.searchParams.get("cver") && context.clientVersion) {
      url.searchParams.set("cver", context.clientVersion);
    }
    if (!url.searchParams.get("cbr")) {
      url.searchParams.set("cbr", browser.name);
    }
    if (!url.searchParams.get("cbrver") && browser.version) {
      url.searchParams.set("cbrver", browser.version);
    }
    if (!url.searchParams.get("cos")) {
      url.searchParams.set("cos", "Windows");
    }
    if (!url.searchParams.get("cosver")) {
      url.searchParams.set("cosver", "10.0");
    }
    if (!url.searchParams.get("cplatform")) {
      url.searchParams.set("cplatform", "DESKTOP");
    }
    if (!url.searchParams.get("cplayer")) {
      url.searchParams.set("cplayer", "UNIPLAYER");
    }
    if (!url.searchParams.get("xorb")) {
      url.searchParams.set("xorb", "2");
    }
    if (!url.searchParams.get("xobt")) {
      url.searchParams.set("xobt", "3");
    }
    if (!url.searchParams.get("xovt")) {
      url.searchParams.set("xovt", "3");
    }
  }

  function buildYouTubeClientHeaders() {
    const config = state.pageYoutubeConfig || findYouTubeConfig();
    const context = config?.INNERTUBE_CONTEXT || {};
    const headers = {};

    if (config?.INNERTUBE_CONTEXT_CLIENT_NAME) {
      headers["x-youtube-client-name"] = String(config.INNERTUBE_CONTEXT_CLIENT_NAME);
    }
    if (context.client?.clientVersion) {
      headers["x-youtube-client-version"] = String(context.client.clientVersion);
    }
    if (context.client?.visitorData || config?.VISITOR_DATA) {
      headers["x-goog-visitor-id"] = String(context.client?.visitorData || config.VISITOR_DATA);
    }

    return headers;
  }

  function parseBrowserVersion() {
    const userAgent = navigator.userAgent || "";
    const chrome = userAgent.match(/(?:Chrome|CriOS)\/([0-9.]+)/);
    const firefox = userAgent.match(/Firefox\/([0-9.]+)/);
    const edge = userAgent.match(/Edg\/([0-9.]+)/);

    if (edge) {
      return { name: "Edge", version: edge[1] };
    }
    if (firefox) {
      return { name: "Firefox", version: firefox[1] };
    }
    return { name: "Chrome", version: chrome?.[1] || "" };
  }

  function parseCaptionResponse(text, format) {
    if (format === "vtt" || /^\s*WEBVTT\b/i.test(text || "")) {
      return parseVttCaptions(text);
    }
    if (looksLikeJson(text)) {
      try {
        return parseJson3Captions(JSON.parse(text));
      } catch (_error) {
        return [];
      }
    }
    return parseXmlCaptions(text);
  }

  function parseJson3Captions(payload) {
    const events = Array.isArray(payload.events) ? payload.events : [];
    return events
      .map((event) => {
        const text = Array.isArray(event.segs)
          ? event.segs.map((seg) => seg.utf8 || "").join("")
          : "";
        const cleanText = cleanCaptionText(text);
        const start = Number(event.tStartMs || 0) / 1000;
        const duration = Number(event.dDurationMs || 0) / 1000;
        return {
          start,
          end: start + Math.max(duration, 0.6),
          text: cleanText,
        };
      })
      .filter((segment) => segment.text);
  }

  function parseXmlCaptions(text) {
    const doc = new DOMParser().parseFromString(text, "text/xml");
    const textSegments = Array.from(doc.querySelectorAll("text"))
      .map((node) => {
        const start = Number(node.getAttribute("start") || 0);
        const duration = Number(node.getAttribute("dur") || 0);
        return {
          start,
          end: start + Math.max(duration, 0.6),
          text: cleanCaptionText(node.textContent || ""),
        };
      })
      .filter((segment) => segment.text);

    if (textSegments.length) {
      return textSegments;
    }

    return Array.from(doc.querySelectorAll("p"))
      .map((node) => {
        const start = Number(node.getAttribute("t") || 0) / 1000;
        const duration = Number(node.getAttribute("d") || 0) / 1000;
        return {
          start,
          end: start + Math.max(duration, 0.6),
          text: cleanCaptionText(node.textContent || ""),
        };
      })
      .filter((segment) => segment.text);
  }

  function parseVttCaptions(text) {
    return String(text || "")
      .split(/\n{2,}/)
      .map((block) => {
        const lines = block
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        const timingIndex = lines.findIndex((line) => line.includes("-->"));

        if (timingIndex === -1) {
          return null;
        }

        const match = lines[timingIndex].match(/([\d:.]+)\s+-->\s+([\d:.]+)/);
        if (!match) {
          return null;
        }

        const caption = lines
          .slice(timingIndex + 1)
          .filter((line) => !/^(NOTE|STYLE|REGION)\b/.test(line))
          .join(" ");
        const textValue = cleanCaptionText(caption);

        if (!textValue) {
          return null;
        }

        return {
          start: parseVttTime(match[1]),
          end: parseVttTime(match[2]),
          text: textValue,
        };
      })
      .filter((segment) => segment && Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start);
  }

  function parseVttTime(value) {
    const parts = String(value || "").split(":").map(Number);
    if (parts.length === 3) {
      return (parts[0] * 3600) + (parts[1] * 60) + parts[2];
    }
    if (parts.length === 2) {
      return (parts[0] * 60) + parts[1];
    }
    return Number(value) || 0;
  }

  function chunkSegments(segments, barriers = []) {
    const chunks = [];
    let current = null;

    segments.forEach((segment) => {
      if (!current) {
        current = newChunk(segment);
        return;
      }

      const candidateText = `${current.text} ${segment.text}`.trim();
      const candidateDuration = segment.end - current.start;
      const crossesBarrier = barriers.some(b => b.start >= current.end - 0.02 && b.end <= segment.start + 0.02);

      if (crossesBarrier || current.speakerKey || segment.speakerKey || candidateDuration > 3.8 || candidateText.length > 120) {
        chunks.push(current);
        current = newChunk(segment);
        return;
      }

      current.end = segment.end;
      current.text = candidateText;
      current.segments.push(segment);
    });

    if (current) {
      chunks.push(current);
    }

    return chunks.map((chunk, index) => ({
      id: `${state.videoId || "video"}-${index}`,
      index,
      start: roundTime(chunk.start),
      end: roundTime(chunk.end),
      text: chunk.text,
      ...(chunk.speakerKey ? {speakerKey:chunk.speakerKey} : {}),
      segments: chunk.segments.map((segment) => ({
        start: roundTime(segment.start),
        end: roundTime(segment.end),
        text: segment.text,
      })),
    }));
  }

  function newChunk(segment) {
    return {
      start: segment.start,
      end: segment.end,
      text: segment.text,
      speakerKey: segment.speakerKey,
      segments: [segment],
    };
  }

  function selectChunksForWindow(chunks, currentTime) {
    const safeTime = Number.isFinite(currentTime) ? currentTime : 0;
    const windowEnd = safeTime + BUFFER_WINDOW_SECONDS;
    const preparedEnd = getPreparedEndAfter(safeTime);
    const startAt = Math.max(safeTime, preparedEnd - PREPARE_LEAD_SECONDS);
    const windowed = chunks.filter((chunk) => {
      return chunk.end >= startAt && chunk.start <= windowEnd;
    });

    if (windowed.length) {
      return windowed;
    }

    return chunks.filter((chunk) => chunk.end >= safeTime);
  }

  function selectUnpreparedChunksForWindow(chunks, currentTime) {
    return selectChunksForWindow(chunks, currentTime)
      .filter((chunk) => !isChunkCovered(chunk.index))
      .slice(0, state.bufferedAudioSource && state.startupPreparing ? 3 : MAX_PREPARE_CHUNKS);
  }

  function formatAudioState(label, videoTime) {
    const safeTime = Number.isFinite(videoTime) ? videoTime : getVideoTime();
    const bufferInfo = getBufferInfo(safeTime);
    const nextChunk = state.chunks.find((chunk) => {
      return !isChunkCovered(chunk.index) && chunk.end >= safeTime;
    });
    const nextText = nextChunk
      ? `next ${nextChunk.index + 1}@${formatTime(nextChunk.start)}`
      : "next none";

    return `${label} | video ${formatTime(safeTime)} | ready ${bufferInfo.readyClipsAhead} clips to ${formatTime(bufferInfo.preparedEnd)} (+${Math.round(bufferInfo.readyAhead)}s) | ${nextText}`;
  }

  function getBufferInfo(videoTime) {
    const safeTime = Number.isFinite(videoTime) ? videoTime : getVideoTime();
    const preparedEnd = getPreparedEndAfter(safeTime);
    const readyClipsAhead = state.prepared.filter((item) => {
      return item.end > safeTime && item.start < preparedEnd;
    }).length;
    return {
      preparedEnd,
      readyAhead: Math.max(0, preparedEnd - safeTime),
      readyClipsAhead,
    };
  }

  function getPreparedEndAfter(videoTime) {
    // A later cached block does not cover missing captions at the seek position.
    // Walk caption order so natural gaps between spoken sentences remain valid.
    let preparedEnd = videoTime;
    const coverageEnd = state.transcriptWindows.length ? getKnownTranscriptEndAt(videoTime) : Infinity;
    for (const chunk of state.chunks) {
      if (chunk.end <= videoTime) continue;
      if (chunk.start >= coverageEnd) break;
      if (!isChunkCovered(chunk.index)) break;
      preparedEnd = Math.max(preparedEnd, Math.min(chunk.end, coverageEnd));
    }
    return preparedEnd;
  }

  function getLastSegmentEnd(segments) {
    return Array.isArray(segments) && segments.length
      ? segments.reduce((max, segment) => Math.max(max, Number(segment.end) || 0), 0)
      : 0;
  }

  function alignVideoToAvailableCaptions(segments) {
    if (!state.video || !segments.length) {
      return;
    }

    const currentTime = getVideoTime();
    const firstStart = segments[0].start;
    const lastEnd = segments[segments.length - 1].end;

    if (currentTime < firstStart || currentTime > lastEnd) {
      seekVideo(firstStart);
    }
  }

  function seekVideo(seconds) {
    try {
      state.video.currentTime = Math.max(0, Number(seconds) || 0);
    } catch (_error) {
      // Ignore seek failures from the YouTube player.
    }
  }

  function normalizePreparedAudio(response, chunks) {
    const rawItems = Array.isArray(response.audioUrls)
      ? response.audioUrls.map((audioUrl, index) => ({ audioUrl, index }))
      : Array.isArray(response.segments)
        ? response.segments
      : Array.isArray(response.chunks)
        ? response.chunks
        : Array.isArray(response.items)
          ? response.items
          : [];

    return rawItems
      .map((item, fallbackIndex) => {
        const index = Number.isInteger(item.index) ? item.index : fallbackIndex;
        const sourceChunk = chunks.find((chunk) => chunk.index === index) || chunks[fallbackIndex] || {};
        const audioUrl = item.audioUrl || item.url || item.audio_url;
        const audioDataUrl = item.audioDataUrl || item.dataUrl || item.audio_data_url;

        if (!audioUrl && !audioDataUrl) {
          return null;
        }

        return {
          index,
          chunkIndex: index,
          start: Number(item.start ?? sourceChunk.start ?? 0),
          end: Number(item.end ?? sourceChunk.end ?? sourceChunk.start ?? 0),
          audioUrl,
          audioDataUrl,
          contentType: item.contentType || item.content_type || "",
          bytes: Number(item.bytes || 0),
          sourceText: item.sourceText || sourceChunk.text || "",
          translatedText: item.translatedText || "",
          ttsModel: item.ttsModel || "",
          voiceId: item.voiceId || "",
          speaker: item.speaker || null,
          speechSpeed: Number(item.speechSpeed || 1),
          fallback: item.fallback || null,
          audio: null,
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.start - b.start);
  }

  function findPlayerResponse(videoId = getVideoId()) {
    if (state.pagePlayerResponse && state.pagePlayerResponseVideoId === getVideoId()) {
      return state.pagePlayerResponse;
    }

    const fromWindow = readPlayerResponseFromScriptText("ytInitialPlayerResponse");
    if (isPlayerResponseForVideo(fromWindow, videoId)) {
      return fromWindow;
    }

    for (const script of document.scripts) {
      const text = script.textContent || "";
      const parsed =
        parseAssignedJson(text, "ytInitialPlayerResponse") ||
        parseAssignedJson(text, "playerResponse");
      if (isPlayerResponseForVideo(parsed, videoId)) {
        return parsed;
      }
    }

    return null;
  }

  function isPlayerResponseForVideo(response, videoId) {
    if (!response) {
      return false;
    }
    const responseVideoId = response.videoDetails?.videoId || "";
    return !videoId || !responseVideoId || responseVideoId === videoId;
  }

  function requestPagePlayerResponse(videoId) {
    return new Promise((resolve) => {
      const requestId = `yld-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      let settled = false;

      const finish = (response) => {
        if (settled) {
          return;
        }
        settled = true;
        window.removeEventListener("message", onMessage);
        resolve(response || null);
      };

      const onMessage = (event) => {
        if (event.source !== window || event.data?.source !== "YLD_PAGE" || event.data?.requestId !== requestId) {
          return;
        }

        if (event.data.type === "PLAYER_RESPONSE") {
          const response = event.data.response || null;
          if (response) {
            state.pagePlayerResponse = response;
            state.pagePlayerResponseVideoId = event.data.videoId || videoId || "";
          }
          storePageTranscriptData(event.data);
          finish(response);
        }
      };

      window.addEventListener("message", onMessage);
      injectPageProbe(requestId, "snapshot").then((ok) => { if (!ok) finish(null); });
      setTimeout(() => finish(null), 1800);
    });
  }

  function isYouTubeWatchPage() {
    try {
      if (typeof location === "undefined" || !location?.href) return true;
      const url = new URL(location.href);
      return url.protocol === "https:" && !url.port && ["youtube.com", "www.youtube.com"].includes(url.hostname) && url.pathname === "/watch";
    } catch { return false; }
  }

  function installPageProbe() {
    if (!isYouTubeWatchPage()) {
      state.pageProbeStatus = "웹 영상";
      return;
    }
    injectPageProbe(`yld-install-${Date.now()}`, "install");
  }

  async function injectPageProbe(requestId, mode, options = {}) {
    try {
      const response = await sendRuntimeMessage({
        type: "YLD_PAGE_PROBE",
        payload: { requestId, mode: mode || "snapshot", targetLang: options.targetLang || els.lang?.value || "ko" },
      });
      if (!response?.ok) throw new Error(response?.error || "페이지 연결 응답 없음");
      state.pageProbeStatus = "연결됨";
      renderPlaybackDiagnostics();
      return true;
    } catch (error) {
      state.pageProbeStatus = `연결 실패: ${error?.message || String(error)}`;
      renderPlaybackDiagnostics();
      return false;
    }
  }

  function handlePageMessage(event) {
    if (event.source !== window || event.data?.source !== "YLD_PAGE") {
      return;
    }

    if (event.data.type === "PLAYER_RESPONSE" && event.data.response) {
      state.pagePlayerResponse = event.data.response;
      state.pagePlayerResponseVideoId = event.data.videoId || getVideoId();
    }
    if (event.data.type === "PLAYER_RESPONSE" || event.data.type === "TRANSCRIPT_OBSERVED" || event.data.type === "TRANSCRIPT_RESPONSE") {
      storePageTranscriptData(event.data);
    }
  }

  function storePageTranscriptData(data) {
    if (!data) {
      return;
    }

    const incomingVideoId = data.videoId || getVideoId();
    if (incomingVideoId && incomingVideoId !== getVideoId()) {
      return;
    }

    if (data.transcriptEndpoint || data.youtubeConfig || Array.isArray(data.segments) || Array.isArray(data.cachedTranscriptSegments)) {
      state.pageTranscriptVideoId = incomingVideoId || getVideoId();
    }
    if (data.transcriptEndpoint) {
      state.pageTranscriptEndpoint = data.transcriptEndpoint;
    }
    if (data.youtubeConfig) {
      state.pageYoutubeConfig = data.youtubeConfig;
    }

    const segments = Array.isArray(data.segments) && data.segments.length
      ? data.segments
      : Array.isArray(data.cachedTranscriptSegments) && data.cachedTranscriptSegments.length
        ? data.cachedTranscriptSegments
        : [];
    if (segments.length) {
      state.pageTranscriptSegments = normalizeTranscriptSegments(segments);
    }
  }

  function normalizeTranscriptSegments(segments) {
    return segments
      .map((segment) => ({
        start: Number(segment.start),
        end: Number(segment.end),
        text: cleanCaptionText(segment.text || ""),
        ...(segment.speakerKey ? {speakerKey:segment.speakerKey} : {}),
      }))
      .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start && segment.text)
      .sort((a, b) => a.start - b.start);
  }

  function readPlayerResponseFromScriptText(name) {
    const scripts = Array.from(document.scripts).map((script) => script.textContent || "");
    for (const text of scripts) {
      const parsed = parseAssignedJson(text, name);
      if (parsed) {
        return parsed;
      }
    }
    return null;
  }

  function parseAssignedJson(text, name) {
    const assignmentIndex = text.indexOf(name);
    if (assignmentIndex === -1) {
      return null;
    }

    const braceStart = text.indexOf("{", assignmentIndex);
    if (braceStart === -1) {
      return null;
    }

    const jsonText = extractBalancedObject(text, braceStart);
    if (!jsonText) {
      return null;
    }

    try {
      return JSON.parse(jsonText);
    } catch (_error) {
      return null;
    }
  }

  function safeJsonParse(text) {
    try {
      return JSON.parse(text);
    } catch (_error) {
      return null;
    }
  }

  function extractBalancedObject(text, startIndex) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    let quote = "";

    for (let index = startIndex; index < text.length; index += 1) {
      const char = text[index];

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (char === "\\") {
          escaped = true;
        } else if (char === quote) {
          inString = false;
        }
        continue;
      }

      if (char === "\"" || char === "'") {
        inString = true;
        quote = char;
        continue;
      }

      if (char === "{") {
        depth += 1;
      } else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          return text.slice(startIndex, index + 1);
        }
      }
    }

    return "";
  }

  function refreshPageState() {
    if (!hasRuntimeConnection()) markConnectionLost();
    if (state.connectionLost) return;
    const nextVideoId = getVideoId();
    const previousVideoId = state.lastKnownVideoId;
    if (nextVideoId && previousVideoId && nextVideoId !== previousVideoId) {
      handleVideoTransition(nextVideoId);
    } else if (nextVideoId && !previousVideoId) {
      state.lastKnownVideoId = nextVideoId;
    }
    state.videoId = nextVideoId;
    state.video = findMainVideo();
    bindVideoEvents(state.video);
    resumeAfterRecovery();
    maybeRunAutoContinue();

    if (!state.running && ["idle", "stopped"].includes(state.status)) {
      updateMeta(state.videoId || "unknown", "not loaded", "none");
    }
    renderPlaybackDiagnostics();
  }

  function demoSegmentsFor(videoId) {
    const samples = {
      kBXQZMmiA4s: [
        {
          start: 0,
          end: 3.2,
          text: "I'm Jasmine Lawrence and I'm a program manager on the Xbox One engineering team.",
        },
        {
          start: 3.2,
          end: 7.2,
          text: "One of our biggest features is called Xbox Live.",
        },
        {
          start: 7.2,
          end: 11.5,
          text: "It's an online service that connects gamers from all around the world.",
        },
        {
          start: 11.5,
          end: 16,
          text: "We rely on the internet to make that happen.",
        },
      ],
      Dxcc6ycZ73M: [
        {
          start: 0,
          end: 3,
          text: "What is the internet?",
        },
        {
          start: 3,
          end: 7,
          text: "The internet is a lot like plumbing. It's always moving.",
        },
        {
          start: 7,
          end: 11,
          text: "Most people don't have any idea where the internet came from.",
        },
      ],
    };

    return samples[videoId] || [];
  }

  function handleNavigation() {
    const nextVideoId = getVideoId();
    handleVideoTransition(nextVideoId, { fromNavigationEvent: true });
    setTimeout(refreshPageState, 750);
  }

  function handleVideoTransition(nextVideoId, options = {}) {
    const previousVideoId = state.lastKnownVideoId;
    const changedVideo = Boolean(nextVideoId && nextVideoId !== previousVideoId);
    if (state.running) {
      stopDub({ resumeVideo: false, preserveAutoContinue: true });
    }
    state.lastError = "";
    setStatus("idle");
    if (changedVideo || options.fromNavigationEvent) {
      state.pagePlayerResponse = null;
      state.pagePlayerResponseVideoId = "";
      state.pageTranscriptEndpoint = null;
      state.pageYoutubeConfig = null;
      state.pageTranscriptSegments = [];
      state.pageTranscriptVideoId = "";
      installPageProbe();
    }
    if (nextVideoId) {
      state.lastKnownVideoId = nextVideoId;
    } else {
      clearPendingAutoContinue();
      state.lastKnownVideoId = "";
    }
    if (state.autoContinue && nextVideoId && changedVideo) {
      queueAutoContinueForVideo(nextVideoId);
    }
  }

  function findMainVideo(root = document) {
    const direct = root.querySelector?.("video.html5-main-video, video");
    if (direct) return direct;
    const nodes = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (const node of nodes) {
      if (!node.shadowRoot) continue;
      const found = findMainVideo(node.shadowRoot);
      if (found) return found;
    }
    if (root === document) {
      for (const frame of document.querySelectorAll("iframe")) {
        try {
          if (!frame.contentDocument) continue;
          const found = findMainVideo(frame.contentDocument);
          if (found) return found;
        } catch { /* A cross-origin player stays inside its own frame. */ }
      }
    }
    return null;
  }

  function getVideoId() {
    if (typeof yldPageMediaId === "function") return yldPageMediaId(location.href) || "";
    try { return new URL(window.location.href).searchParams.get("v") || ""; } catch { return ""; }
  }

  function getVideoTime() {
    return state.video && Number.isFinite(state.video.currentTime) ? state.video.currentTime : 0;
  }

  function normalizeBackendUrl(value) {
    const raw = String(value || DEFAULT_BACKEND_URL).trim().replace(/\/+$/, "");
    return raw || DEFAULT_BACKEND_URL;
  }

  function dubbingSettingsFromControls() {
    const knownModes = ["local", "gemma-gpt", "gpt-local", "gpt", "gemini-local", "gemini"];
    const mode = els.panel.dataset.mode || "local";
    return {
      ...(knownModes.includes(mode) ? { mode } : {}),
      translationProvider: els.translation?.value || "ollama",
      openaiModel: els.openaiModel?.value || "gpt-6.2-sol",
      openaiServiceTier: els.openaiTier?.value || "",
      voice: els.voice.value,
      tone: "neutral",
      targetLang: els.lang.value,
      ttsModel: els.model.value,
      ttsProvider: els.ttsProvider.value,
      pitchShift: Number(els.pitch.value),
      pitchVariance: Number(els.variance.value),
      speed: els.ttsProvider.value === "supertonic3" ? 1.15 : 1,
    };
  }

  function getSavedBackendUrl() {
    try {
      const saved = window.localStorage.getItem(BACKEND_STORAGE_KEY) || "";
      if (!saved) {
        window.localStorage.setItem(BACKEND_STORAGE_KEY, DEFAULT_BACKEND_URL);
        return DEFAULT_BACKEND_URL;
      }
      return saved;
    } catch (_error) {
      return DEFAULT_BACKEND_URL;
    }
  }

  function getSavedPanelVisible() {
    try {
      return window.localStorage.getItem(PANEL_VISIBLE_STORAGE_KEY) !== "false";
    } catch (_error) {
      return true;
    }
  }

  function savePanelVisible(visible) {
    try {
      window.localStorage.setItem(PANEL_VISIBLE_STORAGE_KEY, visible ? "true" : "false");
    } catch (_error) {
      // Ignore storage failures on restricted pages.
    }
  }

  function saveBackendUrl(value) {
    try {
      window.localStorage.setItem(BACKEND_STORAGE_KEY, normalizeBackendUrl(value));
    } catch (_error) {
      // Ignore storage failures on restricted pages.
    }
  }

  function parseDataUrlContentType(dataUrl) {
    const match = String(dataUrl || "").match(/^data:([^;,]+)[;,]/);
    return match ? match[1] : "application/octet-stream";
  }

  function normalizeVolumePercent(value, fallback = DEFAULT_ORIGINAL_VOLUME) {
    if (value === null || value === "" || value === undefined) return fallback;
    const num = Number(value);
    return Number.isFinite(num) ? Math.max(0, Math.min(100, Math.round(num))) : fallback;
  }

  function getSavedOriginalVolume() {
    try {
      const raw = window.localStorage?.getItem(ORIGINAL_VOLUME_STORAGE_KEY);
      return normalizeVolumePercent(raw, DEFAULT_ORIGINAL_VOLUME);
    } catch (_error) {
      return DEFAULT_ORIGINAL_VOLUME;
    }
  }

  function saveOriginalVolume(value) {
    try {
      window.localStorage?.setItem(ORIGINAL_VOLUME_STORAGE_KEY, String(normalizeVolumePercent(value)));
    } catch (_error) {}
  }

  function getSavedSfxPreserve() {
    try {
      const raw = window.localStorage?.getItem(SFX_PRESERVE_STORAGE_KEY);
      return raw === null ? true : raw === "true";
    } catch (_error) {
      return true;
    }
  }

  function saveSfxPreserve(enabled) {
    try {
      window.localStorage?.setItem(SFX_PRESERVE_STORAGE_KEY, enabled ? "true" : "false");
    } catch (_error) {}
  }

  function setSfxPreserve(enabled) {
    state.sfxPreserve = Boolean(enabled);
    saveSfxPreserve(state.sfxPreserve);
    renderSfxPreserveControls();
    applyOriginalVolume();
    renderPlaybackDiagnostics();
  }

  function renderSfxPreserveControls() {
    const enabled = Boolean(state.sfxPreserve);
    if (els.sfxPreserve) {
      els.sfxPreserve.setAttribute("aria-checked", String(enabled));
      els.sfxPreserve.classList?.toggle("yld-is-on", enabled);
    }
    if (els.sfxHint) {
      els.sfxHint.textContent = enabled
        ? "켜짐 · 말소리는 지우고 효과음·배경음은 살립니다"
        : "꺼짐 · 전체 구간을 설정한 원음 음량으로 고정합니다";
    }
    if (els.sfxPill) {
      els.sfxPill.textContent = enabled ? "ON" : "OFF";
    }
    if (els.volumeTitle) {
      els.volumeTitle.textContent = enabled ? "효과음·원음 음량 (자동 저장)" : "원음 음량 (전체 고정 · 자동 저장)";
    }
  }

  function getAudioContextConstructor() {
    if (typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext)) {
      return window.AudioContext || window.webkitAudioContext;
    }
    if (typeof AudioContext === "function") return AudioContext;
    return null;
  }

  function smoothAudioParam(param, target, now, timeConstant = 0.05) {
    if (!param) return;
    if (typeof param.setTargetAtTime === "function" && Number.isFinite(now)) {
      param.cancelScheduledValues?.(now);
      param.setTargetAtTime(target, now, timeConstant);
    } else {
      param.value = target;
    }
  }

  function ensureVocalSuppressorGraph(video) {
    if (!video || typeof video !== "object") return null;
    const existing = videoAudioGraphs.get(video);
    if (existing) {
      return existing.failed ? null : existing;
    }
    const Ctor = getAudioContextConstructor();
    if (!Ctor) return null;
    let ctx = null;
    try {
      ctx = new Ctor();
      const source = ctx.createMediaElementSource(video);

      const bypassGain = ctx.createGain();
      bypassGain.gain.value = 1;
      source.connect(bypassGain);
      bypassGain.connect(ctx.destination);

      // Force 2-channel upmix before Mid/Side split so 1-channel mono videos route 100% into Mid (0% speech leak into Side).
      const stereoInput = ctx.createGain();
      stereoInput.gain.value = 1;
      stereoInput.channelCount = 2;
      stereoInput.channelCountMode = "explicit";
      stereoInput.channelInterpretation = "speakers";
      source.connect(stereoInput);

      const splitter = ctx.createChannelSplitter(2);
      stereoInput.connect(splitter);

      // Mid = 0.5 * (L + R): carries centered narration/dialogue.
      const lToMid = ctx.createGain();
      lToMid.gain.value = 0.5;
      const rToMid = ctx.createGain();
      rToMid.gain.value = 0.5;

      const vocalCutLow = ctx.createBiquadFilter();
      vocalCutLow.type = "peaking";
      vocalCutLow.frequency.value = 480;
      vocalCutLow.Q.value = 0.75;
      vocalCutLow.gain.value = 0;

      const vocalCutPresence = ctx.createBiquadFilter();
      vocalCutPresence.type = "peaking";
      vocalCutPresence.frequency.value = 1150;
      vocalCutPresence.Q.value = 0.85;
      vocalCutPresence.gain.value = 0;

      const vocalCutHigh = ctx.createBiquadFilter();
      vocalCutHigh.type = "peaking";
      vocalCutHigh.frequency.value = 2100;
      vocalCutHigh.Q.value = 0.70;
      vocalCutHigh.gain.value = 0;

      const midGain = ctx.createGain();
      midGain.gain.value = 1;

      splitter.connect(lToMid, 0);
      splitter.connect(rToMid, 1);
      lToMid.connect(vocalCutLow);
      rToMid.connect(vocalCutLow);
      vocalCutLow.connect(vocalCutPresence);
      vocalCutPresence.connect(vocalCutHigh);
      vocalCutHigh.connect(midGain);

      // Side = 0.5 * (L - R): carries stereo SFX, ambience, BGM, and spatial cues.
      const lToSide = ctx.createGain();
      lToSide.gain.value = 0.5;
      const rToSide = ctx.createGain();
      rToSide.gain.value = -0.5;
      const sideGain = ctx.createGain();
      sideGain.gain.value = 1;

      splitter.connect(lToSide, 0);
      splitter.connect(rToSide, 1);
      lToSide.connect(sideGain);
      rToSide.connect(sideGain);

      // Reconstruct stereo: L = Mid + Side, R = Mid - Side.
      const sideInvertRight = ctx.createGain();
      sideInvertRight.gain.value = -1;
      sideGain.connect(sideInvertRight);

      const merger = ctx.createChannelMerger(2);
      midGain.connect(merger, 0, 0);
      sideGain.connect(merger, 0, 0);
      midGain.connect(merger, 0, 1);
      sideInvertRight.connect(merger, 0, 1);

      const processedGain = ctx.createGain();
      processedGain.gain.value = 0;
      merger.connect(processedGain);
      processedGain.connect(ctx.destination);

      const graph = {
        ctx,
        bypassGain,
        processedGain,
        vocalCutLow,
        vocalCutPresence,
        vocalCutHigh,
        midGain,
        sideGain,
        modeKey: "bypass",
        failed: false,
      };
      if (typeof video.addEventListener === "function") {
        video.addEventListener("play", () => {
          if (graph.ctx.state === "suspended") graph.ctx.resume?.().catch?.(() => {});
        });
      }
      videoAudioGraphs.set(video, graph);
      return graph;
    } catch (_error) {
      try { ctx?.close?.(); } catch {}
      videoAudioGraphs.set(video, { failed: true });
      return null;
    }
  }

  function primeVocalSuppressorFromGesture() {
    if (!state.sfxPreserve) return;
    const video = state.video || (typeof document !== "undefined" && typeof document.querySelector === "function"
      ? findMainVideo()
      : null);
    if (!video) return;
    const graph = ensureVocalSuppressorGraph(video);
    if (graph?.ctx?.state === "suspended") {
      graph.ctx.resume?.().catch?.(() => {});
    }
  }

  function updateVocalSuppressorState(video, { active, speechActive }) {
    if (!video || typeof video !== "object") return false;
    const existing = videoAudioGraphs.get(video);
    if (!active) {
      if (existing && !existing.failed) {
        if (existing.ctx.state === "suspended") existing.ctx.resume?.().catch?.(() => {});
        if (existing.modeKey !== "bypass") {
          existing.modeKey = "bypass";
          const now = existing.ctx.currentTime || 0;
          smoothAudioParam(existing.bypassGain.gain, 1, now, 0.03);
          smoothAudioParam(existing.processedGain.gain, 0, now, 0.03);
          smoothAudioParam(existing.vocalCutLow.gain, 0, now, 0.03);
          smoothAudioParam(existing.vocalCutPresence.gain, 0, now, 0.03);
          smoothAudioParam(existing.vocalCutHigh.gain, 0, now, 0.03);
          smoothAudioParam(existing.midGain.gain, 1, now, 0.03);
          smoothAudioParam(existing.sideGain.gain, 1, now, 0.03);
        }
      }
      return false;
    }
    const graph = ensureVocalSuppressorGraph(video);
    if (!graph) return false;
    if (graph.ctx.state === "suspended") {
      graph.ctx.resume?.().catch?.(() => {});
      return false;
    }
    const nextKey = "suppress-center";
    if (graph.modeKey !== nextKey) {
      graph.modeKey = nextKey;
      const now = graph.ctx.currentTime || 0;
      smoothAudioParam(graph.bypassGain.gain, 0, now, 0.03);
      smoothAudioParam(graph.processedGain.gain, 1, now, 0.03);
      smoothAudioParam(graph.vocalCutLow.gain, -26, now, 0.045);
      smoothAudioParam(graph.vocalCutPresence.gain, -28, now, 0.045);
      smoothAudioParam(graph.vocalCutHigh.gain, -28, now, 0.045);
      smoothAudioParam(graph.midGain.gain, 0, now, 0.045);
      smoothAudioParam(graph.sideGain.gain, 1, now, 0.045);
    }
    return true;
  }

  function isOriginalSpeechActive(videoTime) {
    const dubSpeaking = Boolean(state.currentAudio && !state.currentAudio.paused && !state.currentAudio.ended);
    const captionNow = hasDubbedCaptionAt(videoTime) && !isSkippedClipAt(videoTime);
    return dubSpeaking || captionNow;
  }

  function applyOriginalVolume(options = {}) {
    if (state.sourceCapture) return;
    if (!state.video || (!state.running && !options.force)) {
      return;
    }

    const nowTime = getVideoTime();
    // A clip left to the original audio plays at the volume the viewer had before dubbing.
    const originalNow = state.running && state.originalVideoVolume !== null && isSkippedClipAt(nowTime);
    const sliderPercent = normalizeVolumePercent(els.volume?.value, DEFAULT_ORIGINAL_VOLUME);
    const basePercent = originalNow ? Math.round(state.originalVideoVolume * 100) : sliderPercent;
    const useSfxPreserve = Boolean(state.running && state.sfxPreserve && !originalNow && !state.startupPreparing && !state.captureProcessing);
    const speechActive = useSfxPreserve && isOriginalSpeechActive(nowTime);
    const dspActive = updateVocalSuppressorState(state.video, { active: useSfxPreserve, speechActive });

    // When Web Audio DSP is active, keep video.volume steady at basePercent so stereo SFX never pump;
    // when DSP is unavailable/suspended, fall back to smooth element-volume auto-ducking during speech.
    const effectivePercent = useSfxPreserve && !dspActive && speechActive
      ? Math.round(basePercent * 0.1)
      : basePercent;
    const muted = originalNow ? Boolean(state.originalMuted) : effectivePercent === 0;

    state.video.volume = effectivePercent / 100;
    state.video.muted = muted;

    const player = typeof document !== "undefined" && typeof document.querySelector === "function"
      ? document.querySelector("#movie_player")
      : null;
    try {
      if (typeof player?.setVolume === "function") {
        player.setVolume(effectivePercent);
      }
      if (muted && typeof player?.mute === "function") {
        player.mute();
      } else if (!muted && typeof player?.unMute === "function") {
        player.unMute();
      }
    } catch (_error) {}
  }

  function setStatus(status) {
    if (state.connectionLost) status = "연결 복구 필요";
    state.status = status;
    const labels = {
      idle: "대기",
      captions: "자막 확인 중",
      stt: "음성 인식 중",
      backend: "첫 더빙 준비 중",
      buffering: "더빙 준비 중",
      "finishing speech": "문장 마무리 중",
      ready: "더빙 활성",
      paused: "일시정지됨",
      stopped: "정지됨",
      testing: "연결 확인 중",
      "backend ok": "연결 정상",
      "no video": "영상 없음",
      error: "오류",
    };
    if (els.status) els.status.textContent = labels[status] || status;
    renderAlert();
    renderPlaybackStateUi();
  }

  function updateMeta(video, captions, audio) {
    const v = video || "unknown";
    const c = captions || "not loaded";
    const a = audio || "none";
    const nextMetaKey = `${v}\n${c}\n${a}`;
    if (els.meta && nextMetaKey !== state.lastMetaKey) {
      state.lastMetaKey = nextMetaKey;
      els.meta.innerHTML = `
        <div><strong>Video:</strong> ${escapeHtml(v)}</div>
        <div><strong>Captions:</strong> ${escapeHtml(c)}</div>
        <div><strong>Audio:</strong> ${escapeHtml(a)}</div>
      `;
    }
    renderAlert();
  }

  function pauseVideoProgrammatically() {
    if (!state.video || state.video.paused) return;
    state.lastProgrammaticPauseAt = Date.now();
    state.video.pause();
  }

  function playVideoProgrammatically() {
    if (!state.video) return;
    state.lastProgrammaticPlayAt = Date.now();
    const playPromise = state.video.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch((error) => {
        if (!isInterruptedPlay(error)) console.warn("[YouTube Live Dub MVP] Could not resume YouTube playback.", error);
      });
    }
  }

  function bindVideoEvents(video) {
    if (!video || state.boundVideo === video || typeof video.addEventListener !== "function") return;
    state.boundVideo = video;
    video.addEventListener("play", () => handleVideoInteractionEvents("play"));
    video.addEventListener("pause", () => handleVideoInteractionEvents("pause"));
    video.addEventListener("seeking", () => handleVideoInteractionEvents("seeking"));
    video.addEventListener("seeked", () => handleVideoInteractionEvents("seeked"));
  }

  function handleVideoInteractionEvents(type) {
    if (!state.running || !state.video || state.captureProcessing) return;
    const now = Date.now();
    if (type === "seeking" || type === "seeked") {
      state.lastUserSeekAt = now;
      state.lastSeekTargetTime = getVideoTime();
      if (state.video.paused) state.pausedSeekActive = true;
      syncAudioToVideo();
      renderPlaybackStateUi();
      return;
    }
    if (type === "play") {
      if (now - state.lastProgrammaticPlayAt <= 250) {
        renderPlaybackStateUi();
        return;
      }
      if (state.playbackHold || state.startupPreparing) {
        state.extraPlayClickAt = now;
        pauseVideoProgrammatically();
        renderPlaybackStateUi();
        return;
      }
      state.pausedSeekActive = false;
      state.userPlayConfirmedAt = now;
      state.lastResumedAt = now;
      if (state.status === "paused") setStatus("ready");
      syncAudioToVideo();
      renderPlaybackStateUi();
      return;
    }
    if (type === "pause") {
      if (now - state.lastProgrammaticPauseAt <= 250 || state.video.ended) {
        renderPlaybackStateUi();
        return;
      }
      if (!state.playbackHold && !state.startupPreparing) {
        state.resumeVideoAfterPrepare = false;
        if (now - state.lastUserSeekAt < 1500) state.pausedSeekActive = true;
        if (state.currentAudio && !state.currentAudio.paused) pauseDubAudio(state.currentAudio);
        setStatus("paused");
      }
      renderPlaybackStateUi();
    }
  }

  function cancelPlaybackHoldToUserPause() {
    if (!state.running || !state.video) return;
    finishPlaybackHold();
    state.resumeVideoAfterPrepare = false;
    state.pausedSeekActive = state.lastUserSeekAt > 0 && Date.now() - state.lastUserSeekAt < 10000;
    state.lastRenderedUiKey = "";
    state.lastMetaKey = "";
    state.extraPlayClickAt = 0;
    stopCurrentAudio();
    pauseVideoProgrammatically();
    setStatus("paused");
    renderPlaybackStateUi();
  }

  function resumeFromUserPause() {
    if (!state.running || !state.video) return;
    state.userPlayConfirmedAt = Date.now();
    state.lastResumedAt = Date.now();
    state.pausedSeekActive = false;
    state.lastRenderedUiKey = "";
    state.lastMetaKey = "";
    state.extraPlayClickAt = 0;
    if (state.status === "paused") setStatus("ready");
    playVideoProgrammatically();
    syncAudioToVideo();
    renderPlaybackStateUi();
  }

  function pauseFromUserControl() {
    if (!state.running || !state.video) return;
    finishPlaybackHold();
    state.resumeVideoAfterPrepare = false;
    state.pausedSeekActive = false;
    state.lastRenderedUiKey = "";
    state.lastMetaKey = "";
    state.extraPlayClickAt = 0;
    if (state.currentAudio && !state.currentAudio.paused) pauseDubAudio(state.currentAudio);
    pauseVideoProgrammatically();
    setStatus("paused");
    renderPlaybackStateUi();
  }

  function getSavedAutoContinue() {
    try {
      return window.localStorage.getItem(AUTO_CONTINUE_STORAGE_KEY) === "true";
    } catch (_error) {
      return false;
    }
  }

  function saveAutoContinue(enabled) {
    try {
      window.localStorage.setItem(AUTO_CONTINUE_STORAGE_KEY, enabled ? "true" : "false");
    } catch (_error) {}
  }

  function saveAutoContinueSessionVideo(videoId) {
    try {
      if (state.autoContinue && videoId) {
        window.sessionStorage.setItem(AUTO_CONTINUE_SESSION_KEY, String(videoId));
      }
    } catch (_error) {}
  }

  function renderAutoContinueControls() {
    const enabled = Boolean(state.autoContinue);
    if (els.autoContinue) {
      els.autoContinue.setAttribute("aria-checked", String(enabled));
      els.autoContinue.classList?.toggle("yld-is-on", enabled);
    }
    if (els.autoContinueHint) {
      els.autoContinueHint.textContent = enabled
        ? "켜짐 · 다음 영상 전환 시 자동으로 더빙 시작"
        : "꺼짐 · 영상마다 직접 Start를 누릅니다";
    }
    if (els.autoContinuePill) {
      els.autoContinuePill.textContent = enabled ? "ON" : "OFF";
    }
    if (!state.connectionLost && els.start) {
      els.start.textContent = enabled ? "Start · 연속" : "Start";
    }
  }

  function clearPendingAutoContinue() {
    state.pendingAutoContinue = null;
    if (state.autoContinueTimer) {
      clearInterval(state.autoContinueTimer);
      state.autoContinueTimer = null;
    }
  }

  function isVideoAdShowing() {
    if (state.video?.closest?.(".ad-showing")) return true;
    if (typeof document !== "undefined" && typeof document.querySelector === "function") {
      return Boolean(document.querySelector("#movie_player.ad-showing"));
    }
    return false;
  }

  function queueAutoContinueForVideo(videoId, options = {}) {
    if (!state.autoContinue || !videoId) return;
    if (!options.force && state.queuedAutoVideoId === videoId && (state.running || state.pendingAutoContinue?.videoId === videoId)) {
      return;
    }
    clearPendingAutoContinue();
    state.queuedAutoVideoId = videoId;
    state.pendingAutoContinue = {
      videoId,
      armedAt: Date.now(),
      minDelayMs: options.immediate ? 0 : 650,
    };
    state.autoContinueTimer = setInterval(() => {
      maybeRunAutoContinue();
      renderPlaybackStateUi();
    }, 350);
    state.autoContinueTimer?.unref?.();
    renderPlaybackStateUi();
    if (options.immediate) {
      maybeRunAutoContinue();
    }
  }

  function maybeRunAutoContinue(now = Date.now()) {
    const pending = state.pendingAutoContinue;
    if (!pending) return false;
    if (!state.autoContinue || state.connectionLost || state.running) {
      clearPendingAutoContinue();
      return false;
    }
    const currentVideoId = getVideoId() || state.videoId;
    if (!currentVideoId || currentVideoId !== pending.videoId) {
      if (now - pending.armedAt > 15000) clearPendingAutoContinue();
      return false;
    }
    if (now - pending.armedAt > 90000) {
      clearPendingAutoContinue();
      return false;
    }
    if (now - pending.armedAt < (pending.minDelayMs ?? 650)) {
      return false;
    }
    if (!state.video && typeof document !== "undefined" && typeof document.querySelector === "function") {
      state.video = findMainVideo();
      bindVideoEvents(state.video);
    }
    if (!state.video) return false;
    const readyState = state.video.readyState ?? 1;
    const duration = state.video.duration ?? 10;
    if (readyState < 1 || !Number.isFinite(duration) || duration <= 0) {
      return false;
    }
    if (isVideoAdShowing()) {
      return false;
    }
    clearPendingAutoContinue();
    state.videoId = currentVideoId;
    state.lastKnownVideoId = currentVideoId;
    saveAutoContinueSessionVideo(currentVideoId);
    void startDub({ recover: false });
    return true;
  }

  function maybeResumeContinuousSessionOnLoad() {
    if (!state.autoContinue || state.recoveryResume) return;
    const currentVideoId = getVideoId();
    if (!currentVideoId) return;
    try {
      const previousSessionVideo = window.sessionStorage.getItem(AUTO_CONTINUE_SESSION_KEY) || "";
      if (previousSessionVideo && previousSessionVideo !== currentVideoId) {
        queueAutoContinueForVideo(currentVideoId);
      }
    } catch (_error) {}
  }

  function setAutoContinue(enabled, options = {}) {
    const next = Boolean(enabled);
    state.autoContinue = next;
    saveAutoContinue(next);
    renderAutoContinueControls();
    if (!next) {
      clearPendingAutoContinue();
      state.queuedAutoVideoId = "";
      try { window.sessionStorage.removeItem(AUTO_CONTINUE_SESSION_KEY); } catch (_error) {}
      renderPlaybackStateUi();
      return;
    }
    const currentVideoId = getVideoId() || state.videoId;
    saveAutoContinueSessionVideo(currentVideoId || "armed");
    if (options.startCurrent !== false && currentVideoId && !state.running && !state.connectionLost && !els.start?.disabled) {
      if (isVideoAdShowing()) {
        queueAutoContinueForVideo(currentVideoId, { force: true });
      } else {
        state.queuedAutoVideoId = currentVideoId;
        void startDub({ recover: false });
      }
    } else if (state.running && currentVideoId) {
      state.queuedAutoVideoId = currentVideoId;
    }
    renderPlaybackStateUi();
  }

  function toggleAutoContinue(options = {}) {
    setAutoContinue(!state.autoContinue, options);
  }

  function handlePlaybackBannerAction() {
    const ui = computePlaybackUiState();
    if (ui.actionKind === "pause-hold") cancelPlaybackHoldToUserPause();
    else if (ui.actionKind === "resume") resumeFromUserPause();
    else if (ui.actionKind === "pause") pauseFromUserControl();
    else if (ui.actionKind === "disable-auto-continue") setAutoContinue(false);
  }

  function estimatedPrepareDurationMs() {
    const mode = els.panel?.dataset?.mode || "local";
    const fallbackMs = mode === "local" ? 2600 : mode === "gpt-local" ? 3400 : 4400;
    const recent = Number(state.metrics?.lastPrepareMs) || 0;
    const base = recent >= 400 ? Math.round(recent * 1.05) : fallbackMs;
    return Math.max(1500, Math.min(12000, base));
  }

  function computePlaybackUiState(now = Date.now()) {
    if (!state.running && state.pendingAutoContinue && state.autoContinue) {
      const adShowing = isVideoAdShowing();
      return {
        visible: true,
        tone: "preparing",
        title: adShowing ? "🔁 광고 종료 후 자동으로 더빙 시작" : "🔁 다음 영상 더빙 자동 시작 중…",
        detail: adShowing
          ? "연속 더빙 켜짐 · 광고가 끝나면 자동으로 더빙을 준비합니다"
          : "연속 더빙 켜짐 · 새 영상 자막과 음성을 준비합니다",
        progress: adShowing ? null : 35,
        actionLabel: "연속 끄기",
        actionKind: "disable-auto-continue",
        compact: false,
      };
    }
    if (!state.running || !state.video) {
      return { visible: false, tone: "idle", title: "", detail: "", progress: null, actionLabel: "", actionKind: "", compact: false };
    }
    const videoTime = getVideoTime();
    const recentSeek = state.lastUserSeekAt > 0 && now - state.lastUserSeekAt < 6000;
    const posLabel = formatTime(videoTime);

    if (state.captureProcessing) {
      return {
        visible: true,
        tone: "preparing",
        title: `⏳ 원음 인식 중 (${posLabel}) · 준비 후 자동 재생`,
        detail: "현재 구간 음성을 인식하고 있습니다 — 재생 버튼을 다시 누르지 마세요",
        progress: 65,
        actionLabel: "❚❚ 일시정지 유지",
        actionKind: "pause-hold",
        compact: false,
      };
    }

    if (state.startupPreparing && state.resumeVideoAfterPrepare) {
      const startedAt = state.prepareBatchStartedAt || state.startupStartedAt || now;
      const budgetMs = estimatedPrepareDurationMs() + (state.prepareBatchStartedAt ? 0 : 1400);
      const elapsedMs = Math.max(0, now - startedAt);
      const remSec = Math.ceil((budgetMs - elapsedMs) / 1000);
      const title = remSec >= 1
        ? `⏳ 첫 더빙 준비 중 · 약 ${remSec}초 후 자동 재생`
        : `⏳ 첫 더빙 마무리 중 · 곧 자동 재생 (${Math.max(1, Math.round(elapsedMs / 1000))}초)`;
      const extraClick = state.extraPlayClickAt > 0 && now - state.extraPlayClickAt < 2800;
      return {
        visible: true,
        tone: "preparing",
        title,
        detail: extraClick
          ? "✓ 이미 자동 재생이 예약되어 있습니다 — 잠시만 기다려 주세요"
          : "✓ 재생 대기 상태입니다 — 재생 버튼을 다시 누르지 마세요",
        progress: Math.max(8, Math.min(94, Math.round((elapsedMs / budgetMs) * 100))),
        actionLabel: "❚❚ 일시정지 유지",
        actionKind: "pause-hold",
        compact: false,
      };
    }

    if (state.playbackHold?.reason === "tail") {
      const audio = state.currentAudio;
      const rate = audio?.playbackRate || 1;
      const rem = audio && Number.isFinite(audio.duration)
        ? Math.max(0.1, (audio.duration - audio.currentTime) / rate)
        : 0.5;
      const total = audio && Number.isFinite(audio.duration) && audio.duration > 0
        ? Math.max(10, Math.min(96, Math.round((audio.currentTime / audio.duration) * 100)))
        : 80;
      return {
        visible: true,
        tone: "tail",
        title: "문장 마무리 중",
        detail: "문장을 끝까지 읽은 뒤 영상이 자동으로 이어집니다",
        progress: total,
        actionLabel: "",
        actionKind: "",
        compact: true,
      };
    }

    if (state.playbackHold) {
      const startedAt = state.prepareBatchStartedAt || state.playbackHold.startedAt || now;
      const budgetMs = estimatedPrepareDurationMs();
      const elapsedMs = Math.max(0, now - startedAt);
      const remSec = Math.ceil((budgetMs - elapsedMs) / 1000);
      const prefix = recentSeek ? `이동 구간(${posLabel}) 준비 중` : "더빙 준비 중";
      const title = remSec >= 1
        ? `⏳ ${prefix} · 약 ${remSec}초 후 자동 재생`
        : `⏳ ${prefix} · 곧 자동 재생 (${Math.max(1, Math.round(elapsedMs / 1000))}초)`;
      const extraClick = state.extraPlayClickAt > 0 && now - state.extraPlayClickAt < 2800;
      return {
        visible: true,
        tone: "preparing",
        title,
        detail: extraClick
          ? "✓ 이미 자동 재생이 예약되어 있습니다 — 다시 누르지 마세요"
          : "✓ 재생 입력 확인됨 — 준비 완료 즉시 자동으로 재생됩니다",
        progress: Math.max(8, Math.min(94, Math.round((elapsedMs / budgetMs) * 100))),
        actionLabel: "❚❚ 일시정지 유지",
        actionKind: "pause-hold",
        compact: false,
      };
    }

    if (state.video.ended) {
      if (state.currentAudio && !state.currentAudio.ended) {
        return {
          visible: true,
          tone: "tail",
          title: "🔊 마지막 문장 마무리 중",
          detail: "마지막 더빙 문장이 끝나면 대기 상태로 전환됩니다",
          progress: 92,
          actionLabel: "",
          actionKind: "",
          compact: true,
        };
      }
      return { visible: false, tone: "idle", title: "", detail: "", progress: null, actionLabel: "", actionKind: "", compact: false };
    }

    if (state.video.paused && !state.video.ended) {
      const currentReady = state.prepared.some(item => videoTime >= item.start - PREPARE_LEAD_SECONDS && videoTime < item.end);
      const noCaptionNow = !hasDubbedCaptionAt(videoTime);
      const readyHere = currentReady || (noCaptionNow && (!state.chunks.length || isTranscriptKnownAt(videoTime) || !state.transcriptWindows.length));
      const seekWhilePaused = state.pausedSeekActive || recentSeek;
      const detail = (state.preparingChunks || state.transcriptExpanding) && !readyHere
        ? `위치 ${posLabel} 미리 준비 중… · 재생(▶) 시 자동 시작`
        : seekWhilePaused && readyHere
          ? `위치 ${posLabel} 준비 완료 ✓ · 재생(▶) 시 즉시 시작`
          : `정지 상태 (${posLabel}) · 재생(▶)을 누르면 이어집니다`;
      return {
        visible: true,
        tone: "paused",
        title: "❚❚ 더빙 일시정지됨",
        detail,
        progress: null,
        actionLabel: "▶ 이어서 재생",
        actionKind: "resume",
        compact: false,
      };
    }

    const justResumed = state.lastResumedAt > 0 && now - state.lastResumedAt < 2400;
    const playingItem = state.currentChunkIndex >= 0 ? state.prepared.find(item => item.chunkIndex === state.currentChunkIndex) : null;
    const hqTag = playingItem?.ttsModel === "gpt-realtime-2.1" ? " · HQ 2.1" : "";
    const activeClip = state.currentChunkIndex >= 0 ? `클립 ${state.currentChunkIndex + 1}/${state.chunks.length}${hqTag}` : "대사 대기";
    return {
      visible: true,
      tone: "playing",
      title: justResumed ? `▶ 더빙 재생 시작됨${hqTag}` : `● 더빙 재생 중${hqTag}`,
      detail: `${activeClip} · 위치 ${posLabel}`,
      progress: null,
      actionLabel: "❚❚ 일시정지",
      actionKind: "pause",
      compact: true,
    };
  }

  function ensureVideoHud() {
    if (typeof document === "undefined") return null;
    const host = document.querySelector("#movie_player") || state.video?.parentElement;
    if (!host) return null;
    let hud = document.getElementById(VIDEO_HUD_ID);
    if (!hud) {
      hud = document.createElement("div");
      hud.id = VIDEO_HUD_ID;
      hud.hidden = true;
      hud.innerHTML = `
        <div class="yld-hud-row">
          <span class="yld-hud-title" data-yld-hud-title></span>
          <button class="yld-hud-action" type="button" data-yld-hud-action hidden></button>
        </div>
        <div class="yld-hud-detail" data-yld-hud-detail></div>
        <div class="yld-hud-progress" data-yld-hud-progress hidden>
          <div class="yld-hud-progress-fill" data-yld-hud-progress-fill></div>
        </div>
      `;
      const btn = hud.querySelector("[data-yld-hud-action]");
      btn?.addEventListener("click", (event) => {
        event.stopPropagation();
        event.preventDefault();
        handlePlaybackBannerAction();
      });
      btn?.addEventListener("pointerdown", (event) => event.stopPropagation());
      btn?.addEventListener("dblclick", (event) => event.stopPropagation());
    }
    if (hud.parentElement !== document.documentElement) {
      document.documentElement.appendChild(hud);
    }
    els.videoHud = hud;
    els.hudTitle = hud.querySelector("[data-yld-hud-title]");
    els.hudDetail = hud.querySelector("[data-yld-hud-detail]");
    els.hudAction = hud.querySelector("[data-yld-hud-action]");
    els.hudProgress = hud.querySelector("[data-yld-hud-progress]");
    els.hudProgressFill = hud.querySelector("[data-yld-hud-progress-fill]");
    return hud;
  }

  function computeActionIconState(ui = computePlaybackUiState()) {
    const mode = els.panel?.dataset?.mode || "local";
    if (state.connectionLost || state.status === "error") {
      return { state: "error", hq: false, mode, clipLabel: "", detail: state.lastError || "오류 발생" };
    }
    if (state.status === "testing") {
      return { state: "preparing", hq: false, mode, clipLabel: "", detail: "연결 및 음성 테스트 중" };
    }
    if (!state.running) {
      if (state.pendingAutoContinue && state.autoContinue) {
        return { state: "preparing", hq: false, mode, clipLabel: "", detail: "다음 영상 자동 더빙 준비 중" };
      }
      if (state.autoContinue && (state.videoId || getVideoId())) {
        return { state: "auto", hq: false, mode, clipLabel: "", detail: "" };
      }
      return { state: "idle", hq: false, mode, clipLabel: "", detail: "" };
    }
    if (state.video?.ended && (!state.currentAudio || state.currentAudio.ended)) {
      return { state: state.autoContinue ? "auto" : "idle", hq: false, mode, clipLabel: "", detail: "" };
    }
    if (ui.tone === "paused") {
      return { state: "paused", hq: false, mode, clipLabel: "", detail: "" };
    }
    if (ui.tone === "preparing") {
      return { state: "preparing", hq: false, mode, clipLabel: "", detail: state.captureProcessing ? "원음 인식 중" : "자막 및 더빙 음성 준비 중" };
    }
    if (ui.tone === "tail") {
      return { state: "tail", hq: false, mode, clipLabel: "", detail: "" };
    }
    const playingItem = state.currentChunkIndex >= 0 ? state.prepared.find(item => item.chunkIndex === state.currentChunkIndex) : null;
    const hq = playingItem?.ttsModel === "gpt-realtime-2.1";
    const clipLabel = state.currentChunkIndex >= 0 && state.chunks.length ? `${state.currentChunkIndex + 1}/${state.chunks.length}` : "";
    return { state: "playing", hq, mode, clipLabel, detail: "" };
  }

  function syncActionIconState(ui) {
    if (state.connectionLost || typeof chrome?.runtime?.sendMessage !== "function" || !hasRuntimeConnection()) {
      return;
    }
    const actionState = computeActionIconState(ui);
    const nextKey = `${actionState.state}|${actionState.hq ? 1 : 0}|${actionState.mode}|${actionState.clipLabel}|${actionState.detail}`;
    if (nextKey === state.lastActionStateKey) return;
    state.lastActionStateKey = nextKey;
    Promise.resolve(chrome.runtime.sendMessage({ type: "YLD_ACTION_STATE", payload: actionState })).catch(() => {});
  }

  function videoViewportRect() {
    const video = state.video;
    if (!video || typeof video.getBoundingClientRect !== "function") return null;
    const rect = video.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return null;
    return rect;
  }

  function placeOutsideVideo(el, onlyIfOverlapping) {
    const video = videoViewportRect();
    if (!el || !video || el.hidden) return;
    const margin = 12;
    const width = el.offsetWidth || 320;
    const height = el.offsetHeight || 72;
    const own = el.getBoundingClientRect();
    const overlaps = own.width > 0 && own.left < video.right && own.right > video.left && own.top < video.bottom && own.bottom > video.top;
    if (onlyIfOverlapping && !overlaps) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const candidates = [
      { left: video.right + margin, top: Math.max(8, video.top) },
      { left: video.left - margin - width, top: Math.max(8, video.top) },
      { left: Math.max(8, video.left), top: video.bottom + margin },
      { left: Math.max(8, video.left), top: video.top - margin - height },
    ];
    const fits = (box) => box.left >= 8 && box.top >= 8 && box.left + width <= vw - 8 && box.top + height <= vh - 8;
    let chosen = candidates.find(fits);
    if (!chosen) {
      const rightSpace = vw - video.right;
      const leftSpace = video.left;
      chosen = rightSpace >= leftSpace
        ? { left: Math.max(8, vw - width - 8), top: Math.max(8, Math.min(video.bottom + margin, vh - height - 8)) }
        : { left: 8, top: Math.max(8, Math.min(video.bottom + margin, vh - height - 8)) };
    }
    const left = `${Math.round(chosen.left)}px`;
    const top = `${Math.round(chosen.top)}px`;
    if (el.style.left === left && el.style.top === top) return;
    el.style.right = "auto";
    el.style.bottom = "auto";
    el.style.left = left;
    el.style.top = top;
  }

  function placeHudBottomLeft(el) {
    const video = videoViewportRect();
    if (!el || el.hidden) return;
    const margin = 8;
    const width = el.offsetWidth || 148;
    const height = el.offsetHeight || 28;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = 8;
    let top = Math.max(8, vh - height - 8);
    if (video) {
      left = Math.max(8, Math.min(video.left, vw - width - 8));
      top = video.bottom + margin;
      if (top + height > vh - 8) top = Math.max(8, vh - height - 8);
    }
    const leftText = `${Math.round(left)}px`;
    const topText = `${Math.round(top)}px`;
    if (el.style.left === leftText && el.style.top === topText) return;
    el.style.right = "auto";
    el.style.bottom = "auto";
    el.style.left = leftText;
    el.style.top = topText;
  }

  function parkDubChromeOutsideVideo() {
    if (!state.running) return;
    if (els.panel && !els.panel.hidden && !state.panelUserPlaced) placeOutsideVideo(els.panel, true);
    const hud = els.videoHud || (typeof document !== "undefined" && typeof document.getElementById === "function" ? document.getElementById(VIDEO_HUD_ID) : null);
    if (!hud || hud.hidden) return;
    if (hud.classList?.contains?.("yld-hud-compact")) placeHudBottomLeft(hud);
    else placeOutsideVideo(hud, false);
  }

  function renderPlaybackStateUi() {
    const ui = computePlaybackUiState();
    syncActionIconState(ui);
    if (state.running) parkDubChromeOutsideVideo();
    const uiKey = JSON.stringify(ui);
    if (uiKey === state.lastRenderedUiKey && (!ui.visible || els.videoHud?.isConnected)) {
      return;
    }
    state.lastRenderedUiKey = uiKey;
    if (els.stateBanner) {
      if (els.stateBanner.hidden !== !ui.visible) els.stateBanner.hidden = !ui.visible;
      if (ui.visible) {
        if (els.stateBanner.dataset.tone !== ui.tone) els.stateBanner.dataset.tone = ui.tone;
        if (els.stateTitle && els.stateTitle.textContent !== ui.title) els.stateTitle.textContent = ui.title;
        if (els.stateDetail && els.stateDetail.textContent !== ui.detail) els.stateDetail.textContent = ui.detail;
        if (els.stateAction) {
          const hideAction = !ui.actionLabel;
          if (els.stateAction.hidden !== hideAction) els.stateAction.hidden = hideAction;
          if (!hideAction && els.stateAction.textContent !== ui.actionLabel) els.stateAction.textContent = ui.actionLabel;
        }
        if (els.stateProgress && els.stateProgressFill) {
          const hideBar = ui.progress === null;
          if (els.stateProgress.hidden !== hideBar) els.stateProgress.hidden = hideBar;
          if (!hideBar) {
            const w = `${ui.progress}%`;
            if (els.stateProgressFill.style.width !== w) els.stateProgressFill.style.width = w;
          }
        }
      }
    }
    const hud = ui.visible ? ensureVideoHud() : els.videoHud;
    if (!hud) return;
    if (hud.hidden !== !ui.visible) hud.hidden = !ui.visible;
    if (!ui.visible) return;
    if (hud.dataset.tone !== ui.tone) hud.dataset.tone = ui.tone;
    hud.classList.toggle("yld-hud-compact", Boolean(ui.compact));
    if (els.hudTitle && els.hudTitle.textContent !== ui.title) els.hudTitle.textContent = ui.title;
    if (els.hudDetail) {
      const hideDetail = Boolean(ui.compact);
      if (els.hudDetail.hidden !== hideDetail) els.hudDetail.hidden = hideDetail;
      if (els.hudDetail.textContent !== ui.detail) els.hudDetail.textContent = ui.detail;
    }
    if (els.hudAction) {
      const showHudAction = Boolean(ui.actionLabel) && !ui.compact;
      if (els.hudAction.hidden !== !showHudAction) els.hudAction.hidden = !showHudAction;
      if (showHudAction && els.hudAction.textContent !== ui.actionLabel) els.hudAction.textContent = ui.actionLabel;
    }
    if (els.hudProgress && els.hudProgressFill) {
      const showBar = ui.progress !== null && !ui.compact;
      if (els.hudProgress.hidden !== !showBar) els.hudProgress.hidden = !showBar;
      if (showBar) {
        const w = `${ui.progress}%`;
        if (els.hudProgressFill.style.width !== w) els.hudProgressFill.style.width = w;
      }
    }
    parkDubChromeOutsideVideo();
  }

  function renderPlaybackDiagnostics(options = {}) {
    renderPlaybackStateUi();
    if (!els.diagnostics) return;
    const detailsBox = els.diagnostics.closest?.("details");
    if (detailsBox && !detailsBox.open && !options.force) return;
    const video = state.video;
    const audio = state.currentAudio || state.testAudio;
    const item = state.prepared.find(entry => entry.audio === audio);
    const finite = value => Number.isFinite(value) ? value.toFixed(2) : "—";
    const mode = media => !media ? "없음" : media.error ? "오류" : media.ended ? "완료" : media.paused ? "일시정지" : "재생 중";
    els.diagnostics.textContent = [
      '재생 코드: buffered-prefetch-v1',
      state.metrics ? `첫 더빙: ${state.metrics.firstAudioMs === null ? '준비 중' : (state.metrics.firstAudioMs / 1000).toFixed(2) + '초'} · 최근 준비: ${(state.metrics.lastPrepareMs / 1000).toFixed(2)}초` : "",
      state.metrics ? `버퍼 대기: ${state.metrics.bufferWaits}회 · 대기 시간: ${(state.metrics.bufferWaitMs / 1000).toFixed(2)}초 · 문장 끝 보존: ${state.metrics.tailWaits}회 · 재생 클립: ${state.metrics.playedClips}` : "",
      `최근 원음 인식: ${(state.bufferedInferenceMs / 1000).toFixed(2)}초`,
      `원음 경로: ${state.bufferedAudioSource ? '재생 버퍼 미리 준비' : state.browserAudioSource ? '실시간 수집' : '자막'} · ${state.bufferedSourceInfo}`,
      `자막 준비: ${finite(getKnownTranscriptEndAt(video?.currentTime || 0))}초까지`,
      `유튜브 페이지 연결: ${state.pageProbeStatus}`,
      `영상: ${finite(video?.currentTime)}초 · ${mode(video)}`,
      `원본 음량: ${finite((video?.volume ?? 0) * 100)}% · 음소거 ${video?.muted ? "켜짐" : "꺼짐"} · 발화 억제(효과음 유지): ${state.sfxPreserve ? (videoAudioGraphs.get(video)?.modeKey || "활성") : "꺼짐"}`,
      `더빙: ${finite(audio?.currentTime)} / ${finite(audio?.duration)}초 · ${mode(audio)}`,
      `재생 속도: ${finite(audio?.playbackRate)}배 · 사용자 설정 ${getDubSpeed().toFixed(2)}배 · 클립 ${item ? item.chunkIndex + 1 : "—"}`,
      item?.ttsModel ? `음성 엔진: ${item.ttsModel} · 생성 속도 ${finite(item.speechSpeed)}배` : "",
      item ? `구간: ${finite(item.start)}–${finite(item.end)}초` : "",
      item?.voiceId ? `음색: ${item.voiceId}${item.speaker ? ' · ' + ({male:'남성 음색',female:'여성 음색',unknown:'기본 음색 (판별 불가)'}[item.speaker.label] || '기본 음색') : ''}` : "",
      item?.sourceText ? `원문: ${item.sourceText}` : "",
      item?.translatedText ? `번역: ${item.translatedText}` : "",
      state.metrics?.fallbackClips || state.metrics?.skippedClips ? `대체 재생: 로컬 엔진 ${state.metrics.fallbackClips}개 · 원음 ${state.metrics.skippedClips}개` : "",
      item?.fallback ? `대체 사유: ${item.fallback.voice || item.fallback.translation}` : "",
      state.playbackHold ? (state.playbackHold.reason === 'tail' ? '문장을 끝까지 읽은 뒤 영상 재개' : '더빙 준비 후 영상과 함께 재개') : "",
    ].filter(Boolean).join("\n");
  }

  function renderAlert() {
    if (!els.alert) {
      return;
    }

    if (!state.lastError) {
      const notice = degradedNotice();
      els.alert.hidden = !notice;
      els.alert.classList?.toggle("yld-notice", Boolean(notice));
      els.alert.textContent = notice;
      return;
    }

    els.alert.classList?.remove("yld-notice");
    els.alert.hidden = false;
    els.alert.textContent = state.connectionLost ? state.lastError : `Error: ${state.lastError}`;
  }

  // Fallback and skipped clips are not errors, but the viewer should know the voice changed.
  function degradedNotice() {
    const metrics = state.running ? state.metrics : null;
    const parts = [
      metrics?.fallbackClips ? `로컬 엔진 ${metrics.fallbackClips}개` : "",
      metrics?.skippedClips ? `원음 ${metrics.skippedClips}개` : "",
    ].filter(Boolean);
    return parts.length ? `OpenAI 연결이 불안정해 일부 구간을 대신 재생했어요 (${parts.join(" · ")}).` : "";
  }

  function cleanCaptionText(text) {
    const textarea = document.createElement("textarea");
    textarea.innerHTML = String(text || "").replace(/<[^>]+>/g, " ");
    return textarea.value.replace(/\s+/g, " ").trim();
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function looksLikeJson(text) {
    return /^\s*[\[{]/.test(text || "");
  }

  function roundTime(value) {
    return Math.round(Number(value) * 1000) / 1000;
  }

  function clampPlaybackRate(value) {
    const rate = Number.isFinite(value) && value > 0 ? value : 1;
    return Math.min(MAX_SYNC_PLAYBACK_RATE, Math.max(MIN_SYNC_PLAYBACK_RATE, rate));
  }

  function formatTime(value) {
    const total = Math.max(0, Math.floor(Number(value) || 0));
    const minutes = Math.floor(total / 60);
    const seconds = String(total % 60).padStart(2, "0");
    return `${minutes}:${seconds}`;
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
})();
