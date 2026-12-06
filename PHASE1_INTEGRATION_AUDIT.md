# PHASE 1 — EXISTING PROJECT AUDIT & INTEGRATION MAPPING

**Date:** December 6, 2024  
**Purpose:** Comprehensive audit of VISHWAS codebase before implementing AASIST/RawNet2 voice clone detection enhancements  
**Main Goal:** Voice Clone Detection (detect if voice is cloned or not)

---

## EXECUTIVE SUMMARY

VISHWAS is a mature voice fraud detection system with **10 completed features** running on FastAPI backend (port 8000) and React frontend (port 5173). The system currently uses **Wav2Vec2-based anti-spoof detection** and has robust infrastructure for audio processing, real-time WebSocket streaming, Trust Judge scoring, and database persistence.

**Current Voice Detection Model:**
- **Model ID:** `Vansh180/deepfake-audio-wav2vec2`
- **Architecture:** wav2vec2-base with binary classification head
- **Training Data:** ASVspoof 2021 PA (Physical Access) dataset
- **Performance:** 92.8% accuracy, 89.7% precision, 88.0% recall
- **Input:** 16 kHz mono audio
- **Output:** Binary classification (0=bonafide/real, 1=spoof/fake)

**Integration Points Identified:** 3 audio modules, 2 session managers, 1 WebSocket handler, 1 Trust Judge, 1 scoring engine, 4 database models.

---

## 1. BACKEND ARCHITECTURE

### 1.1 Directory Structure

```
backend/
├── app/
│   ├── audio/                    # Audio processing modules ⭐
│   │   ├── aasist_streaming.py   # Streaming voice anti-spoof analyzer
│   │   ├── ai_voice_detector.py  # Batch file-based deepfake detector
│   │   ├── voice_layer.py        # Unified voice analysis (Check A + Check B)
│   │   ├── streaming_voice_detector.py  # Real-time streaming wrapper
│   │   ├── preprocessor.py       # Audio conversion (ffmpeg/PyAV)
│   │   ├── asr_service.py        # Faster-whisper ASR
│   │   ├── incremental_asr.py    # Streaming ASR
│   │   └── telephony_codec.py    # 8kHz narrowband codec
│   │
│   ├── trust_engine/             # Deterministic scoring ⭐
│   │   ├── judge.py              # Trust Judge - final assessment
│   │   ├── scoring.py            # Evidence-based risk scoring
│   │   ├── parameter_scorer.py   # Parameter-based deterministic scorer
│   │   └── trust_graph.py        # Relationship context
│   │
│   ├── services/                 # Session management ⭐
│   │   ├── live_session_manager.py      # Real-time WebSocket sessions
│   │   ├── streaming_session_manager.py # Legacy streaming sessions
│   │   ├── real_analysis_service.py     # Batch analysis service
│   │   └── mock_analysis_service.py     # Mock mode service
│   │
│   ├── api/routes/               # API endpoints ⭐
│   │   ├── live_analysis.py      # WebSocket + REST live analysis
│   │   ├── analyze.py            # File upload analysis
│   │   ├── calls.py              # Call history & reports
│   │   └── health.py             # Health checks
│   │
│   ├── models/                   # Database ORM models ⭐
│   │   ├── call.py               # CallRecord, AnalysisReport, Contact
│   │   ├── user.py               # User authentication
│   │   └── integrity.py          # Audit integrity
│   │
│   ├── schemas/                  # Pydantic schemas
│   │   ├── parameters.py         # Canonical parameter schemas
│   │   ├── evidence.py           # Evidence extraction schemas
│   │   ├── live_session.py       # Live session schemas
│   │   └── report.py             # Report response schemas
│   │
│   ├── extractors/               # Evidence extraction
│   │   ├── evidence_pipeline.py  # Tier1 evidence extraction
│   │   ├── parameter_extractor.py # CallParameters builder
│   │   └── tier1_classifier.py   # Pattern matching
│   │
│   └── database/                 # Database configuration
│       ├── session.py            # SQLAlchemy session
│       └── base.py               # Base model
│
└── requirements.txt              # Python dependencies
```

---

## 2. CURRENT VOICE ANTI-SPOOF MODEL INTEGRATION

### 2.1 Model Location & Architecture

**Three Integration Points:**

#### A. **Batch File Analysis** (`ai_voice_detector.py`)
- **Class:** `AIVoiceDetector` (singleton)
- **Model:** `Vansh180/deepfake-audio-wav2vec2`
- **Use Case:** Upload analysis (file-based)
- **Pipeline:**
  ```
  Input WAV (16kHz mono) 
    → Split into 5s windows (2.5s hop)
    → Feature extraction (AutoFeatureExtractor)
    → Binary classification (AutoModelForAudioClassification)
    → Softmax → (P(bonafide), P(spoof))
    → Median aggregation across windows
    → Return AIVoiceDetectionResult
  ```
- **Key Methods:**
  - `detect(wav_path: Path) -> AIVoiceDetectionResult`
  - `_infer_window(samples: np.ndarray) -> (genuine_score, spoof_score)`
  - `_load_model() -> bool` (lazy loading)

#### B. **Real-Time Streaming** (`aasist_streaming.py`)
- **Class:** `AASISTStreamingAnalyzer`
- **Use Case:** Live WebSocket sessions
- **Pipeline:**
  ```
  PCM bytes stream (16kHz)
    → Quality gate: ≥3.0s, SNR ≥3dB
    → Load same wav2vec2 model
    → Async inference (asyncio.to_thread)
    → Temperature-scaled logit calibration
    → Return streaming result dict
  ```
- **Key Methods:**
  - `analyze_pcm_window(pcm_bytes, sample_rate) -> Dict[str, Any]`
  - `calibrate_logits(logit_bonafide, logit_spoof) -> float`
  - `_run_inference_sync()` (runs in worker thread)
- **Quality Gates:**
  - Minimum 3.0s audio duration
  - SNR ≥ 3dB
  - Audio consent authorization check

#### C. **Unified Voice Layer** (`voice_layer.py`)
- **Class:** `VoiceLayer` (singleton)
- **Components:**
  - **Check A:** Synthetic-speech detection (same wav2vec2 model)
  - **Check B:** Speaker verification (SpeechBrain ECAPA-TDNN)
- **Key Methods:**
  - `analyze(wav_path, claimed_contact, enrolled_embedding) -> VoiceEvidence`
  - `run_check_a(wav_path) -> (median_spoof_prob, windows_analyzed)`
  - `run_check_b(wav_path, claimed_contact, enrolled_embedding) -> SpeakerMatch`
  - `get_embedding(wav_path) -> np.ndarray` (speaker embedding)

#### D. **Streaming Wrapper** (`streaming_voice_detector.py`)
- **Class:** `StreamingVoiceDetector`
- **Purpose:** Wraps VoiceLayer for real-time chunk-by-chunk analysis
- **Features:**
  - Deque-based buffer management
  - Exponential moving average (EMA) temporal smoothing (α=0.3)
  - Quality gate: ≥3s accumulated audio
  - Thread-safe with `threading.Lock`

---

### 2.2 Model Label Convention

**CRITICAL:** All integrations follow this convention:
```python
# Model config: id2label = {0: 'real', 1: 'fake'}
# Class 0 = bonafide (genuine speech)
# Class 1 = spoof (synthetic/deepfake)

# After softmax:
probs[0] = P(bonafide)  # genuine probability
probs[1] = P(spoof)     # spoof probability (what we score)
```

**Scoring Logic:**
- `spoof_prob = probs[1]` (index 1 = fake class)
- Higher spoof_prob → More likely AI-generated
- Thresholds:
  - ≥0.80: High confidence spoof (10 points)
  - ≥0.60: Medium confidence spoof (5 points)
  - <0.60: Likely genuine (0 points)

---

## 3. AUDIO PREPROCESSING & STREAMING PIPELINE

### 3.1 Audio Conversion (`preprocessor.py`)

**Pipeline:**
```
Input (WAV/MP3/M4A/OGG/FLAC/WebM)
  → ffmpeg OR PyAV conversion
  → 16 kHz mono WAV (PCM 16-bit)
  → Validation (duration 0.5s-600s)
  → Optional chunking (2s segments)
```

**Key Functions:**
- `convert_to_wav(input_path, output_path) -> Path`
- `get_audio_duration(wav_path) -> float`
- `estimate_snr(wav_path) -> float` (energy-based SNR)
- `validate_audio(wav_path) -> (bool, reason)`
- `chunk_audio(wav_path, chunk_seconds=2.0) -> list[Path]`

**Dependencies:**
- Primary: `ffmpeg` CLI binary
- Fallback: `av` (PyAV library, installed with faster-whisper)
- Validation: `wave` module (Python standard library)

### 3.2 Voice Activity Detection (VAD)

**Current Implementation:**
- **Method:** Simple RMS energy threshold
- **Threshold:** 0.01 RMS amplitude
- **Location:** Frontend (`VoiceDetectionPage.tsx`)
- **Used For:** Visual indicator only (green pulsing circle)

**Backend VAD:**
- Not implemented for spoof detection
- Spoof model processes all audio windows (including silence)
- Silence filtering done via `_is_silence()` check (RMS < 0.001)

### 3.3 Sample Rate Conversion

**Standards:**
- **Target:** 16 kHz (required by wav2vec2 and faster-whisper)
- **Input Formats:** 8kHz (telephony), 44.1kHz (CD), 48kHz (video)
- **Conversion:** ffmpeg `-ar 16000` or PyAV AudioResampler
- **Channel:** Mono (`-ac 1`)
- **Codec:** PCM 16-bit signed (`pcm_s16le`)

### 3.4 Streaming Buffer Logic

**WebSocket Audio Chunk Format:**
```
Binary message structure:
[16-byte header] + [audio payload]

Header (little-endian):
- 4 bytes: sequence_number (uint32)
- 8 bytes: timestamp_ms (uint64)
- 2 bytes: sample_rate (uint16)
- 1 byte:  channel_count (uint8)
- 1 byte:  encoding (uint8, 0=PCM_16BIT)

Payload:
- Raw PCM int16 samples (little-endian)
```

**Buffering Strategy:**
```python
# In LiveSessionManager
accumulated_pcm: bytearray  # Rolling buffer
min_bytes_for_voice = int(sample_rate * 2 * 3.0)  # 3.0s = 96000 bytes

# Processing:
1. Accumulate chunks into accumulated_pcm
2. When buffer >= 3.0s:
   - Extract 3.0s window
   - Run voice analysis
   - Keep 1.0s overlap (for temporal continuity)
   - Remove processed bytes (except overlap)
3. Repeat
```

**Backpressure:**
- Max queue size: 500 chunks per session (~10s at 50 chunks/sec)
- Queue full → drop chunk and emit warning
- Sequence validation: reject duplicate/older sequence numbers

---

## 4. TRUST JUDGE & SCORING ENGINE INTEGRATION

### 4.1 Trust Judge Architecture (`judge.py`)

**Class:** `TrustJudge`

**Workflow:**
```
Input: (call_id, EvidenceExtraction, TrustGraph, caller_number)
  ↓
1. Get trust context from TrustGraph
   - Contact found? Verified numbers? Channel status?
  ↓
2. Calculate score via TrustScorer.calculate_score()
   - Category scores: Identity(25), Request(30), Behavior(20), Channel(15), Voice(10)
   - Apply hard-rule floors
  ↓
3. Generate verification recommendations
   - CRITICAL: callback_saved_number or independent_verification
   - HIGH: callback_verification
   - MEDIUM: careful_validation
   - LOW: normal_caution
  ↓
4. Detect killchain stage (Phase 5)
   - RECONNAISSANCE → IMPERSONATION → MANIPULATION → REQUEST → EXFILTRATION
  ↓
5. Build RiskAssessment
   - Score, risk level, reasons, fired rules, verification method
   - Audit hash (SHA256 for reproducibility)
  ↓
Output: RiskAssessment
```

**Key Methods:**
- `evaluate(call_id, evidence, trust_graph, caller_number) -> RiskAssessment`
- `_generate_verification(risk_level, trust_context, evidence) -> (method, details)`
- `_detect_killchain_stage(evidence, trust_context) -> Optional[str]`
- `_generate_audit_hash(assessment, evidence) -> str`
- `explain_decision(assessment) -> Dict[str, Any]`

### 4.2 Scoring Engine (`scoring.py`)

**Class:** `TrustScorer`

**Category Caps:**
```python
SCORING_CATEGORIES = {
    "identity": 25,   # Identity/relationship inconsistency
    "request": 30,    # Sensitive requests (financial, credentials)
    "behavior": 20,   # Urgency, secrecy, pressure tactics
    "channel": 15,    # Communication channel inconsistency
    "voice": 10,      # Voice-clone signal (soft signal)
}
```

**Risk Bands:**
```python
RISK_BANDS = {
    "LOW": (0, 24),
    "MEDIUM": (25, 49),
    "HIGH": (50, 74),
    "CRITICAL": (75, 100),
}
```

**Voice Scoring Logic:**
```python
def _score_voice(evidence, breakdown) -> int:
    if not evidence.voice or evidence.voice.status != "ok":
        return 0  # unavailable/inconclusive = 0 points (never negative)
    
    spoof_prob = evidence.voice.spoof_detection.spoof_prob
    
    if spoof_prob >= 0.80:
        score = 10
        reason = "Voice analysis indicates synthetic speech (experimental)"
        rule = "VOICE_SPOOF_HIGH"
    elif spoof_prob >= 0.60:
        score = 5
        reason = "Possible synthetic voice indicators (experimental)"
        rule = "VOICE_SPOOF_MED"
    else:
        score = 0
    
    # Optional: voiceprint mismatch
    if evidence.voice.voiceprint_match and not evidence.voice.voiceprint_match.is_match:
        score = min(score + 5, 10)  # cap at 10
        rule = "VOICE_MISMATCH"
    
    return score
```

**Hard-Rule Floors:**
```python
HARD_FLOORS = [
    # Floor 1: OTP/PIN on non-verified channel → CRITICAL (75)
    {
        "rule_id": "FLOOR_OTP_NONVERIFIED",
        "floor_score": 75,
        "conditions": ["credential_request_otp_or_pin", "channel_not_verified"],
        "explanation": "OTP/PIN request on unverified channel"
    },
    
    # Floor 2: Money + secrecy + mismatch → HIGH (50)
    {
        "rule_id": "FLOOR_MONEY_SECRECY_MISMATCH",
        "floor_score": 50,
        "conditions": ["money_request", "secrecy_detected", "channel_mismatch"],
        "explanation": "Money request with secrecy and channel mismatch"
    },
    
    # Floor 3: Relative + spoof + unverified → HIGH (50)
    {
        "rule_id": "FLOOR_VOICE_RELATIVE_NONVERIFIED",
        "floor_score": 50,
        "conditions": ["relative_claim", "voice_spoof_high", "channel_not_verified"],
        "explanation": "Family member claim with synthetic voice"
    }
]
```

### 4.3 Parameter-Based Scoring (`parameter_scorer.py`)

**Purpose:** Deterministic scoring from canonical `CallParameters` schema

**Key Function:**
```python
def score_from_parameters(params: CallParameters) -> ScoreBreakdown:
    """
    Deterministically score from CallParameters.
    Returns same ScoreBreakdown used by TrustJudge.
    """
    bd = ScoreBreakdown()
    
    bd.identity = _score_identity(params, bd)
    bd.request = _score_requests(params, bd)
    bd.behavior = _score_behavior(params, bd)
    bd.channel = _score_channel(params, bd)
    bd.voice = _score_voice(params, bd)
    
    bd.total = sum([bd.identity, bd.request, bd.behavior, bd.channel, bd.voice])
    bd.capped_total = min(100, bd.total)
    bd.final_score = _apply_floors(bd.capped_total, params, bd)
    
    return bd
```

**Voice Parameter Scoring:**
```python
def _score_voice(params: CallParameters, bd: ScoreBreakdown) -> int:
    v = params.voice
    
    # Only score when voice layer ran successfully
    if v.status not in ("ok", "inconclusive"):
        return 0  # unavailable/not_analyzed/error → 0 points
    
    if v.spoof_prob is None:
        return 0
    
    score = 0
    if v.spoof_prob >= 0.80:
        score = 10
        bd.reasons.append("Voice indicates synthetic speech (experimental)")
        bd.fired_rules.append("PARAM_VOICE_SPOOF_HIGH")
    elif v.spoof_prob >= 0.60:
        score = 5
        bd.reasons.append("Possible synthetic voice indicators")
        bd.fired_rules.append("PARAM_VOICE_SPOOF_MED")
    
    if v.speaker_match is False:
        score = min(score + 5, 10)
        bd.reasons.append("Voice doesn't match enrolled voiceprint")
        bd.fired_rules.append("PARAM_VOICE_MISMATCH")
    
    return score
```

---

## 5. WEBSOCKET & SESSION MANAGEMENT

### 5.1 LiveSessionManager (`live_session_manager.py`)

**Responsibilities:**
- WebSocket connection management
- Audio chunk ingestion with backpressure
- Real-time ASR (IncrementalASR)
- Voice anti-spoof analysis (AASISTStreamingAnalyzer)
- Parameter extraction & scoring
- Event broadcasting to clients
- Database persistence

**Session Lifecycle:**
```
1. POST /live/sessions → create_session()
   - Allocate session_id
   - Initialize audio_queue (max 500 chunks)
   - Set mode: non_audio | webrtc | cellular
   - Check audio_authorized flag

2. WebSocket /live/ws/analyze → register_websocket()
   - Attach WebSocket to session
   - Start _audio_processing_loop()
   - Send auth_ok event

3. Audio Submission → submit_audio_chunk()
   - Sequence validation (reject duplicates/old)
   - Backpressure check (queue full → drop & warn)
   - Enqueue to audio_queue

4. Background Processing Loop → _audio_processing_loop()
   - Read from audio_queue (1s timeout)
   - Feed to IncrementalASR
   - Check for finalized transcript segments
   - Accumulate PCM buffer
   - When ≥3.0s: run voice anti-spoof analysis
   - Recompute Trust Judge scoring
   - Broadcast events:
     * transcript_partial
     * transcript_final
     * voice_update
     * risk_update

5. POST /live/sessions/{id}/stop → end_session()
   - Cancel processing task
   - Final recompute
   - Persist to database (CallRecord + AnalysisReport)
   - Broadcast session_finalized
   - Close WebSocket connections

6. POST /live/sessions/{id}/cancel → cancel_session()
   - Abort without persistence
   - Cleanup resources
```

**WebSocket Events:**
```javascript
// Client → Server
{type: "submit_message", text: "...", speaker: "caller", timestamp_s: 12.5}
{type: "stop"}
{type: "cancel"}

// Server → Client
{type: "auth_ok", session_id: "...", mode: "webrtc", audio_authorized: true}
{type: "transcript_partial", segment: {...}}
{type: "transcript_final", segment: {...}}
{type: "voice_update", status: "analyzed", spoof_prob: 0.08, windows_analyzed: 2}
{type: "risk_update", score: 45, level: "MEDIUM", category_scores: {...}, fired_rules: [...]}
{type: "warning", message: "Audio processing backpressure"}
{type: "session_finalized", call_id: "...", score: 45, level: "MEDIUM"}
```

### 5.2 Session Modes

**1. Non-Audio Mode (`non_audio`)**
- User manually reports suspicious statements
- No audio consent required
- Voice analysis unavailable
- Scoring based on identity/request/behavior only

**2. WebRTC Mode (`webrtc`)**
- Internet calling (browser microphone)
- Requires audio_authorized=true
- Real-time voice anti-spoof analysis
- Full 10 feature integration

**3. Cellular Mode (`cellular`)**
- Phone call via authorized adapter
- Requires audio_authorized=true
- Supports 8kHz narrowband codec
- Full voice analysis

---

## 6. DATABASE MODELS & SCHEMAS

### 6.1 Database Models (`models/call.py`)

**CallRecord:**
```python
class CallRecord(Base):
    __tablename__ = "call_records"
    
    id = Column(String(36), primary_key=True)
    owner_id = Column(String(36), ForeignKey("users.id"))
    original_filename = Column(String(255))
    stored_filename = Column(String(255))
    storage_reference = Column(String(500))
    status = Column(String(20))  # queued, processing, completed, failed
    analysis_mode = Column(String(20))  # mock, real, webrtc, cellular
    created_at = Column(DateTime(timezone=True))
    completed_at = Column(DateTime(timezone=True))
    error_message = Column(Text)
```

**AnalysisReport:**
```python
class AnalysisReport(Base):
    __tablename__ = "analysis_reports"
    
    id = Column(Integer, primary_key=True)
    call_id = Column(String(36), ForeignKey("call_records.id"))
    
    # JSON fields
    transcript_json = Column(Text)           # TranscriptResponse
    voice_json = Column(Text)                # VoiceEvidence
    agent_findings_json = Column(Text)       # Evidence layer
    category_scores_json = Column(Text)      # CategoryScores
    fired_rules_json = Column(Text)          # List[str]
    verification_json = Column(Text)         # Verification
    reasons_json = Column(Text)              # List[str]
    recommended_actions_json = Column(Text)  # List[str]
    warnings_json = Column(Text)             # List[str]
    
    # Risk assessment
    risk_level = Column(String(20))  # LOW, MEDIUM, HIGH, CRITICAL
    risk_score = Column(Float)       # 0-100
    killchain_stage = Column(String(50))
    
    # Metadata
    analysis_mode = Column(String(20))
    created_at = Column(DateTime(timezone=True))
```

**Contact (Trust Graph):**
```python
class Contact(Base):
    __tablename__ = "contacts"
    
    id = Column(String(36), primary_key=True)
    owner_id = Column(String(36), ForeignKey("users.id"))
    name = Column(String(100))
    relation = Column(String(50))  # mother, bank, etc.
    saved_numbers = Column(Text)   # JSON list
    safe_word_hash = Column(String(64))
    
    # Voiceprint (never raw audio!)
    voiceprint_embedding = Column(LargeBinary)  # numpy float32 bytes
    voiceprint_model = Column(String(100))
    voiceprint_enrolled_at = Column(DateTime(timezone=True))
    
    # Trust tracking
    trust_level = Column(String(20))  # high, medium, low
    trust_flagged_by_call_id = Column(String(36))
    trust_flagged_at = Column(DateTime(timezone=True))
```

### 6.2 Voice Evidence Schema (`schemas/evidence.py`)

```python
@dataclass
class VoiceEvidence:
    status: str  # "ok" | "inconclusive" | "unavailable"
    
    # Check A: Spoof detection
    spoof_prob: Optional[float] = None  # 0-1, higher = more likely AI
    windows_analyzed: int = 0
    
    # Check B: Voiceprint match
    speaker_match: Optional[SpeakerMatch] = None
    
    # Quality metrics
    duration_s: float = 0.0
    snr_db: float = 0.0
    
    # Metadata
    model: str = ""
    processing_time_s: float = 0.0
    error: Optional[str] = None
```

---

## 7. FRONTEND INTEGRATION POINTS

### 7.1 Pages & Components

**Key Pages:**
1. **VoiceDetectionPage.tsx** (933 lines)
   - Live microphone recording
   - Real-time waveform visualization
   - Voice Activity Detection (VAD)
   - Video recording with canvas overlay
   - Automatic fraud analysis
   - Trust score display
   - WebSocket status indicator

2. **LiveAnalysisPage.tsx** (1036 lines)
   - WebSocket connection to `/live/ws/analyze`
   - Two modes: Non-Audio Companion, WebRTC
   - Real-time transcript display
   - Risk score meter (0-100)
   - Recommended actions panel
   - Event log
   - Session start/stop controls

3. **AnalyseACall.tsx**
   - File upload interface
   - Audio format support (WAV, MP3, M4A, WebM)
   - Analysis mode selection (mock/real)
   - Upload progress tracking

4. **AnalysisReport.tsx**
   - Transcript viewer with speaker labels
   - Risk assessment display
   - Category score breakdown
   - Voice analysis results
   - Trust Graph integration
   - Verification recommendations

5. **MockTwilioSimulator.tsx**
   - Telephony simulation
   - WebSocket streaming
   - Bidirectional audio

### 7.2 API Client (`services/api.ts`)

**Key Endpoints:**
```typescript
// Authentication
POST /api/v1/auth/login
POST /api/v1/auth/register
GET  /api/v1/auth/me

// Upload Analysis
POST /api/v1/analyze/recording
GET  /api/v1/analyze/{call_id}

// Live Sessions
POST /api/v1/live/sessions
GET  /api/v1/live/sessions/{id}
POST /api/v1/live/sessions/{id}/message
POST /api/v1/live/sessions/{id}/stop
POST /api/v1/live/sessions/{id}/cancel
WS   /api/v1/live/ws/analyze

// Call History
GET  /api/v1/calls
GET  /api/v1/calls/{id}
GET  /api/v1/calls/{id}/transcript
GET  /api/v1/calls/{id}/report

// Health
GET  /api/v1/health
```

**WebSocket Client Integration:**
```typescript
// Connect
const ws = new WebSocket(`ws://localhost:8000/api/v1/live/ws/analyze?token=${token}&session_id=${sid}`)

// Send audio chunk
const header = new Uint8Array(16)
const view = new DataView(header.buffer)
view.setUint32(0, sequenceNumber, true)
view.setBigUint64(4, BigInt(timestampMs), true)
view.setUint16(12, sampleRate, true)
view.setUint8(14, channelCount)
view.setUint8(15, 0) // PCM encoding
const payload = new Uint8Array(header.length + audioData.length)
payload.set(header, 0)
payload.set(audioData, header.length)
ws.send(payload.buffer)

// Send text message
ws.send(JSON.stringify({
  type: "submit_message",
  text: "Please send OTP to verify your account",
  speaker: "caller",
  timestamp_s: 12.5
}))

// Receive events
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data)
  if (msg.type === "risk_update") {
    updateScore(msg.data.score, msg.data.level)
  }
}
```

### 7.3 Video Recording Feature

**Implementation:**
```typescript
// MediaRecorder setup
const videoStream = await navigator.mediaDevices.getUserMedia({
  video: { width: 1280, height: 720, frameRate: 30 },
  audio: true
})

const canvas = document.createElement('canvas')
canvas.width = 1280
canvas.height = 720
const ctx = canvas.getContext('2d')
const videoElement = document.createElement('video')
videoElement.srcObject = videoStream

// Animation loop (30 FPS cap)
let lastFrameTime = 0
const animate = (timestamp: number) => {
  if (timestamp - lastFrameTime >= 33) { // ~30 FPS
    ctx.drawImage(videoElement, 0, 0, 1280, 720)
    // Draw waveform overlay
    drawWaveform(ctx, audioData)
    lastFrameTime = timestamp
  }
  animationFrameId = requestAnimationFrame(animate)
}

// Record from canvas
const canvasStream = canvas.captureStream(30)
const recorder = new MediaRecorder(canvasStream, {
  mimeType: 'video/webm;codecs=vp8,opus',
  videoBitsPerSecond: 2500000,
  audioBitsPerSecond: 128000
})
```

**Video Format:**
- **Resolution:** 1280x720 (HD)
- **Frame Rate:** 30 FPS (capped for performance)
- **Codec:** VP8 (video) + Opus (audio)
- **Container:** WebM
- **Bitrate:** 2.5 Mbps video + 128 kbps audio

---

## 8. COMPLETED FEATURES (10/10)

### Feature Matrix

| # | Feature | Status | Integration Point |
|---|---------|--------|-------------------|
| 1 | **Live Voice Detection** | ✅ Complete | `VoiceDetectionPage.tsx`, `streaming_voice_detector.py` |
| 2 | **Live Monitor** | ✅ Complete | `LiveAnalysisPage.tsx`, `live_session_manager.py` |
| 3 | **Upload Analysis** | ✅ Complete | `AnalyseACall.tsx`, `analyze.py`, `real_analysis_service.py` |
| 4 | **Video Recording** | ✅ Complete | `VoiceDetectionPage.tsx` MediaRecorder + Canvas |
| 5 | **Voice Activity Detection** | ✅ Complete | Frontend RMS energy threshold |
| 6 | **Background Recording** | ✅ Complete | Page Visibility API + MediaRecorder persistence |
| 7 | **Trust Graph** | ✅ Complete | `TrustGraphPage.tsx`, `trust_graph.py`, Contact model |
| 8 | **Mock Simulator** | ✅ Complete | `MockTwilioSimulator.tsx`, `mock_twilio.py` |
| 9 | **Analysis Reports** | ✅ Complete | `AnalysisReport.tsx`, `calls.py`, AnalysisReport model |
| 10 | **Connection Status** | ✅ Complete | `Header.tsx`, `useBackendStatus.ts` |

---

## 9. REUSABLE COMPONENTS FOR AASIST/RawNet2 ENHANCEMENT

### 9.1 ✅ REUSE AS-IS (No Changes Required)

**Audio Infrastructure:**
- ✅ `preprocessor.py` — 16kHz conversion, validation, chunking
- ✅ `incremental_asr.py` — Streaming ASR (faster-whisper)
- ✅ WebSocket binary chunk protocol (16-byte header + PCM)
- ✅ Backpressure management (500 chunk queue)
- ✅ Sequence validation logic
- ✅ Audio buffering strategy (3.0s windows, 1.0s overlap)

**Session Management:**
- ✅ `live_session_manager.py` — WebSocket session lifecycle
- ✅ `LiveSession` dataclass — session state container
- ✅ Database models — CallRecord, AnalysisReport, Contact
- ✅ Event broadcasting system

**Trust Engine:**
- ✅ `judge.py` — Trust Judge decision logic
- ✅ `scoring.py` — Category caps, risk bands, hard floors
- ✅ `parameter_scorer.py` — Deterministic scoring
- ✅ Voice scoring thresholds (≥0.80, ≥0.60)

**Frontend:**
- ✅ All 10 existing pages (no UI changes needed)
- ✅ WebSocket client implementation
- ✅ Video recording pipeline
- ✅ Waveform visualization
- ✅ Connection status indicator

### 9.2 🔄 EXTEND (Add AASIST/RawNet2 Alongside Existing)

**New Model Integration Files:**
```python
# NEW: backend/app/audio/aasist_model.py
class AASISTModel:
    """Official AASIST model from CLOVA AI"""
    model_path = "pretrained_models/AASIST-L.pth"
    
# NEW: backend/app/audio/rawnet2_model.py
class RawNet2Model:
    """RawNet2 for end-to-end audio spoofing detection"""
    model_path = "pretrained_models/RawNet2.pth"

# EXTEND: backend/app/audio/voice_layer.py
class VoiceLayer:
    def _load_spoof_model(self):
        # Option 1: Load AASIST
        if use_aasist:
            self._spoof_model = load_aasist_model()
        # Option 2: Load RawNet2
        elif use_rawnet2:
            self._spoof_model = load_rawnet2_model()
        # Fallback: Existing wav2vec2
        else:
            self._spoof_model = load_wav2vec2_model()

# EXTEND: backend/app/audio/aasist_streaming.py
class AASISTStreamingAnalyzer:
    def _lazy_load_model(self):
        # Replace wav2vec2 with AASIST
        from app.audio.aasist_model import AASISTModel
        self._model = AASISTModel()
```

**Configuration:**
```python
# NEW: backend/app/core/config.py
class Settings(BaseSettings):
    # Existing
    analysis_mode: str = "mock"
    
    # NEW
    voice_model: Literal["wav2vec2", "aasist", "rawnet2"] = "aasist"
    aasist_model_path: str = "pretrained_models/AASIST-L.pth"
    rawnet2_model_path: str = "pretrained_models/RawNet2.pth"
```

### 9.3 ⚠️ REPLACE (Swap Model Weights Only)

**Files to Update:**
- `voice_layer.py` — Replace `_load_spoof_model()` logic
- `aasist_streaming.py` — Replace `_lazy_load_model()` logic
- `ai_voice_detector.py` — Replace `_load_model()` logic

**What Changes:**
- Model loading code (HuggingFace → PyTorch .pth)
- Input preprocessing (feature extraction)
- Inference code (forward pass)

**What Stays:**
- Same `VoiceEvidence` schema
- Same scoring thresholds (≥0.80, ≥0.60)
- Same quality gates (≥3.0s, SNR ≥3dB)
- Same Trust Judge integration
- Same database persistence

### 9.4 ❌ DO NOT DUPLICATE

**Existing Infrastructure (Use As-Is):**
- ❌ Do NOT create new WebSocket handlers
- ❌ Do NOT create new session managers
- ❌ Do NOT create new database models
- ❌ Do NOT create new Trust Judge
- ❌ Do NOT create new scoring engine
- ❌ Do NOT create new frontend pages
- ❌ Do NOT create new API endpoints

**Single Source of Truth:**
- WebSocket: `/api/v1/live/ws/analyze`
- Session Manager: `LiveSessionManager` (singleton)
- Trust Judge: `TrustJudge` (singleton)
- Voice Layer: `VoiceLayer` (singleton)
- Scoring: `TrustScorer` and `score_from_parameters`

---

## 10. INTEGRATION MAP

### 10.1 Data Flow Diagram

```
┌─────────────────────────────────────────────────────────────┐
│                      FRONTEND                                │
│  ┌────────────────┐  ┌────────────────┐  ┌────────────────┐│
│  │VoiceDetection  │  │ LiveAnalysis   │  │ AnalyseACall   ││
│  │Page.tsx        │  │ Page.tsx       │  │ .tsx           ││
│  │                │  │                │  │                ││
│  │ MediaRecorder  │  │ WebSocket      │  │ File Upload    ││
│  │ ↓              │  │ ↓              │  │ ↓              ││
│  │ 16kHz PCM      │  │ Binary Chunks  │  │ FormData       ││
│  └───────┬────────┘  └────────┬───────┘  └────────┬───────┘│
└──────────│──────────────────────│──────────────────│────────┘
           │                      │                  │
           ├──────────────────────┼──────────────────┘
           │                      │
           ▼                      ▼
    ┌─────────────────────────────────────────────────┐
    │              BACKEND API                         │
    │  ┌──────────────────┐  ┌──────────────────┐    │
    │  │ /live/ws/analyze │  │ /analyze/recording│    │
    │  │                  │  │                   │    │
    │  │ WebSocket        │  │ POST multipart    │    │
    │  └────────┬─────────┘  └─────────┬────────┘    │
    │           │                       │             │
    │           ▼                       ▼             │
    │  ┌─────────────────────┐  ┌─────────────────┐  │
    │  │LiveSessionManager   │  │RealAnalysisService│  │
    │  │                     │  │                  │  │
    │  │ • Audio queue       │  │ • File storage   │  │
    │  │ • Session state     │  │ • Conversion     │  │
    │  │ • Event broadcast   │  │ • Analysis queue │  │
    │  └──────────┬──────────┘  └──────────┬───────┘  │
    └─────────────│─────────────────────────│──────────┘
                  │                         │
                  ├─────────────────────────┘
                  │
                  ▼
    ┌──────────────────────────────────────────────────┐
    │          AUDIO PROCESSING LAYER                   │
    │  ┌─────────────────┐  ┌──────────────────────┐  │
    │  │ Preprocessor    │  │ IncrementalASR       │  │
    │  │                 │  │                      │  │
    │  │ ffmpeg/PyAV     │  │ faster-whisper       │  │
    │  │ 16kHz mono WAV  │  │ partial transcripts  │  │
    │  └────────┬────────┘  └──────────┬───────────┘  │
    │           │                       │              │
    │           ▼                       ▼              │
    │  ┌────────────────────────────────────────────┐  │
    │  │        VOICE ANALYSIS LAYER                │  │
    │  │                                            │  │
    │  │  ┌──────────────┐  ┌──────────────────┐  │  │
    │  │  │ VoiceLayer   │  │ AASIST/Wav2Vec2  │  │  │
    │  │  │              │  │                  │  │  │
    │  │  │ Check A ────►│  │ Spoof Detection  │  │  │
    │  │  │ Check B ────►│  │ ECAPA Voiceprint │  │  │
    │  │  └──────┬───────┘  └──────────┬───────┘  │  │
    │  │         │                      │          │  │
    │  │         └──────────┬───────────┘          │  │
    │  │                    ▼                      │  │
    │  │            VoiceEvidence                  │  │
    │  │            {                              │  │
    │  │              status: "ok",                │  │
    │  │              spoof_prob: 0.08,            │  │
    │  │              windows_analyzed: 3,         │  │
    │  │              speaker_match: {...}         │  │
    │  │            }                              │  │
    │  └────────────────────┬──────────────────────┘  │
    └───────────────────────┼─────────────────────────┘
                            │
                            ▼
    ┌────────────────────────────────────────────────────┐
    │         EVIDENCE EXTRACTION LAYER                   │
    │  ┌─────────────────┐  ┌─────────────────────────┐  │
    │  │ Tier1 Classifier│  │ Parameter Extractor     │  │
    │  │                 │  │                         │  │
    │  │ Regex patterns  │  │ Build CallParameters    │  │
    │  │ Identity claims │  │ Deduplicate evidence_id │  │
    │  │ Money requests  │  │ Normalize values        │  │
    │  │ Pressure tactics│  │                         │  │
    │  └────────┬────────┘  └────────┬────────────────┘  │
    │           │                     │                   │
    │           └──────────┬──────────┘                   │
    │                      ▼                              │
    │              CallParameters                         │
    │              {                                      │
    │                identity: {...},                     │
    │                requests: {...},                     │
    │                behavior: {...},                     │
    │                channel: {...},                      │
    │                voice: {                             │
    │                  status: "ok",                      │
    │                  spoof_prob: 0.08,                  │
    │                  speaker_match: false               │
    │                }                                    │
    │              }                                      │
    └─────────────────────────┬──────────────────────────┘
                              │
                              ▼
    ┌────────────────────────────────────────────────────┐
    │            TRUST ENGINE LAYER                       │
    │  ┌────────────────────┐  ┌────────────────────┐    │
    │  │ TrustScorer        │  │ TrustGraph         │    │
    │  │                    │  │                    │    │
    │  │ • Category caps    │  │ • Contact lookup   │    │
    │  │ • Hard floors      │  │ • Channel status   │    │
    │  │ • Voice scoring    │  │ • Safe word check  │    │
    │  │ • Deduplication    │  │                    │    │
    │  └──────────┬─────────┘  └─────────┬──────────┘    │
    │             │                       │               │
    │             └───────────┬───────────┘               │
    │                         ▼                           │
    │  ┌────────────────────────────────────────────┐    │
    │  │             TrustJudge                      │    │
    │  │                                             │    │
    │  │ • Risk assessment                           │    │
    │  │ • Verification recommendations              │    │
    │  │ • Killchain detection                       │    │
    │  │ • Audit hash generation                     │    │
    │  └──────────────────────┬──────────────────────┘    │
    │                         ▼                           │
    │                  RiskAssessment                     │
    │                  {                                  │
    │                    score: 45,                       │
    │                    risk_level: "MEDIUM",            │
    │                    category_scores: {               │
    │                      identity: 15,                  │
    │                      request: 15,                   │
    │                      behavior: 10,                  │
    │                      channel: 0,                    │
    │                      voice: 5                       │
    │                    },                               │
    │                    fired_rules: [...],              │
    │                    verification_method: "careful"   │
    │                  }                                  │
    └─────────────────────────┬──────────────────────────┘
                              │
                              ▼
    ┌────────────────────────────────────────────────────┐
    │          DATABASE PERSISTENCE                       │
    │  ┌────────────────┐  ┌────────────────────────┐    │
    │  │ CallRecord     │  │ AnalysisReport          │    │
    │  │                │  │                         │    │
    │  │ • call_id      │  │ • transcript_json       │    │
    │  │ • owner_id     │  │ • voice_json            │    │
    │  │ • status       │  │ • category_scores_json  │    │
    │  │ • mode         │  │ • risk_level            │    │
    │  │                │  │ • risk_score            │    │
    │  │                │  │ • verification_json     │    │
    │  └────────────────┘  └────────────────────────┘    │
    │          SQLite (dev) / PostgreSQL (prod)           │
    └─────────────────────────────────────────────────────┘
```

### 10.2 Voice Model Integration Points

**Current (Wav2Vec2):**
```
Input WAV → AutoFeatureExtractor → AutoModelForAudioClassification → Softmax → spoof_prob
```

**Future (AASIST):**
```
Input WAV → Spectrogram/LFCC → AASIST forward() → Score → spoof_prob
```

**Future (RawNet2):**
```
Raw PCM → RawNet2 forward() → Score → spoof_prob
```

**Integration Strategy:**
1. Keep `VoiceEvidence` schema unchanged
2. Replace model loading in `_load_spoof_model()`
3. Replace inference in `_spoof_prob_for_window()`
4. Keep scoring thresholds (≥0.80, ≥0.60)
5. No changes to Trust Judge or database

---

## 11. TECHNICAL DEPENDENCIES

### 11.1 Backend Dependencies (`requirements.txt`)

**Core:**
- `fastapi==0.104.1`
- `uvicorn[standard]==0.24.0`
- `python-multipart==0.0.6`
- `pydantic==2.4.2`
- `sqlalchemy==2.0.23`
- `python-jose[cryptography]==3.3.0`
- `passlib[bcrypt]==1.7.4`

**Audio Processing:**
- `faster-whisper==0.9.0` (includes PyAV)
- `librosa==0.10.1`
- `soundfile==0.12.1`
- `webrtcvad==2.0.10` (optional, not currently used)

**ML Models:**
- `torch==2.1.0`
- `transformers==4.35.0`
- `speechbrain==0.5.16`
- `numpy==1.24.3`

**Current Voice Model:**
- Model hosted on HuggingFace Hub
- Downloaded on first use to `~/.cache/huggingface/`
- Size: ~380MB

### 11.2 Frontend Dependencies (`package.json`)

**Core:**
- `react@18.2.0`
- `react-router-dom@6.20.0`
- `typescript@5.3.3`
- `vite@5.0.8`

**Audio/Video:**
- Native browser APIs (MediaRecorder, AudioContext, WebSocket)
- No external audio libraries

**UI:**
- `lucide-react@0.294.0` (icons)
- `recharts@2.10.3` (Trust Graph visualization)

---

## 12. KNOWN LIMITATIONS & WARNINGS

### 12.1 Current Wav2Vec2 Model Limitations

**Training Data Mismatch:**
- Trained on ASVspoof 2021 PA (Physical Access) dataset
- Focuses on **replay attacks**, not modern TTS/voice cloning
- May not detect:
  - ElevenLabs, Bark, XTTS voice synthesis
  - Voice conversion attacks
  - Indian English accents
  - Code-mixing (Hindi-English)

**Audio Quality:**
- Trained on **clean 16kHz audio**
- May degrade on:
  - 8kHz narrowband telephony
  - Heavy background noise
  - Compressed WebRTC streams
  - Low SNR environments

**Score Calibration:**
- **Uncalibrated softmax outputs**
- Thresholds (≥0.80, ≥0.60) are empirical, not statistically validated
- No false positive/negative rate guarantees

### 12.2 System Warnings

**Voice Analysis Warnings (Captured in RiskAssessment):**
```python
warnings = [
    "Voice analysis unavailable (model not loaded)",
    "Voice analysis inconclusive (insufficient audio quality)",
    "No relationship context available for caller",
    "Very short conversation - limited evidence",
    "Evidence quality below optimal threshold"
]
```

**WebSocket Warnings (Broadcast to Clients):**
```python
await broadcast_event(session, "warning", {
    "message": "Audio processing backpressure detected",
    "dropped_chunks": session.dropped_chunks
})

await broadcast_event(session, "warning", {
    "message": "Caller audio consent not authorized"
})
```

### 12.3 Database Schema Warnings

**Voice JSON Field:**
```json
{
  "status": "unavailable",  // or "inconclusive" or "error"
  "error": "Model not loaded",
  "spoof_prob": null,
  "model": "wav2vec2-base"
}
```

**Trust Judge handles gracefully:**
- `voice.status != "ok"` → 0 voice points (never negative)
- Missing voice evidence → scoring continues with identity/request/behavior

---

## 13. PHASE 2+ ENHANCEMENT PLAN

### 13.1 Model Replacement Checklist

**Prerequisites:**
- ✅ Audit complete (this document)
- ⬜ AASIST model weights downloaded
- ⬜ RawNet2 model weights downloaded
- ⬜ PyTorch dependency verified
- ⬜ Test audio dataset prepared

**Phase 2: AASIST Integration**
1. Create `backend/app/audio/aasist_model.py`
2. Update `voice_layer.py._load_spoof_model()`
3. Update `aasist_streaming.py._lazy_load_model()`
4. Update `ai_voice_detector.py._load_model()`
5. Add configuration in `core/config.py`
6. Test with batch analysis
7. Test with live WebSocket streaming
8. Validate Trust Judge scoring unchanged
9. Validate database persistence unchanged

**Phase 3: RawNet2 Integration**
1. Create `backend/app/audio/rawnet2_model.py`
2. Add model selection logic
3. Test alongside AASIST

**Phase 4: Calibration**
1. Collect test dataset (genuine + spoofed Indian English)
2. Run evaluation (accuracy, precision, recall, AUC)
3. Calibrate thresholds
4. Update scoring rules if needed

**Phase 5: Deployment**
1. Update documentation
2. Migrate production database
3. Monitor performance metrics
4. A/B test with existing wav2vec2

### 13.2 Integration Points to Test

**Critical:**
- ✅ Audio preprocessing (16kHz conversion)
- ✅ Quality gates (≥3.0s, SNR ≥3dB)
- ✅ Streaming buffer logic (3.0s windows, 1.0s overlap)
- ✅ VoiceEvidence schema compatibility
- ✅ Trust Judge scoring (≥0.80, ≥0.60 thresholds)
- ✅ Database persistence (voice_json field)
- ✅ WebSocket event broadcasting
- ✅ Frontend display (no changes required)

**Non-Critical (Can Tune Later):**
- ⬜ Score calibration thresholds
- ⬜ Window size optimization
- ⬜ Temporal smoothing parameters
- ⬜ SNR threshold adjustment

---

## 14. DELIVERABLE SUMMARY

### 14.1 What Will Be Reused

**Audio Pipeline (100%):**
- Preprocessor (ffmpeg/PyAV conversion)
- 16kHz mono WAV standardization
- Audio validation & duration checks
- SNR estimation
- Chunking logic

**Session Management (100%):**
- LiveSessionManager
- WebSocket protocol
- Audio queue & backpressure
- Event broadcasting
- Database persistence

**Trust Engine (100%):**
- TrustJudge decision logic
- TrustScorer category caps
- Hard-rule floors
- Voice scoring thresholds
- VoiceEvidence schema

**Frontend (100%):**
- All 10 existing pages
- WebSocket client
- Video recording
- Waveform visualization

### 14.2 What Will Be Extended

**Voice Model Loading:**
- Add AASIST model loader
- Add RawNet2 model loader
- Add model selection config
- Keep wav2vec2 as fallback

**Configuration:**
- Add `voice_model` setting
- Add model path settings
- Keep existing analysis modes

### 14.3 What Will Be Replaced

**Model Inference Only:**
- Replace `AutoFeatureExtractor` with AASIST preprocessing
- Replace `AutoModelForAudioClassification` with AASIST/RawNet2 forward()
- Replace HuggingFace model loading with PyTorch .pth loading

**Output Interface (Unchanged):**
- Same `VoiceEvidence` schema
- Same spoof_prob range (0-1)
- Same scoring thresholds

### 14.4 What Will NOT Be Duplicated

**Existing Infrastructure:**
- ❌ No new WebSocket handlers
- ❌ No new session managers
- ❌ No new Trust Judge
- ❌ No new scoring engine
- ❌ No new database models
- ❌ No new frontend pages
- ❌ No new API endpoints

**Single Source of Truth:**
- One voice analysis pipeline (`VoiceLayer`)
- One WebSocket endpoint (`/live/ws/analyze`)
- One session manager (`LiveSessionManager`)
- One Trust Judge (`TrustJudge`)
- One scoring engine (`TrustScorer` + `score_from_parameters`)

---

## 15. NEXT STEPS

**Immediate Actions:**
1. ✅ Review this audit report
2. ⬜ Download AASIST-L pretrained weights
3. ⬜ Download RawNet2 pretrained weights
4. ⬜ Prepare test dataset (10 genuine + 10 spoofed Indian English calls)
5. ⬜ Begin Phase 2: AASIST model integration
6. ⬜ Test with existing infrastructure
7. ⬜ Validate no regressions in Trust Judge scoring

**Documentation to Create:**
- Phase 2 implementation plan
- AASIST model integration guide
- RawNet2 model integration guide
- Calibration testing protocol

---

## APPENDIX A: FILE LOCATIONS

**Voice Model Files:**
```
backend/app/audio/
├── aasist_streaming.py          # Line 1-220 (async streaming)
├── ai_voice_detector.py         # Line 1-485 (batch analysis)
├── voice_layer.py               # Line 1-385 (unified Check A + B)
└── streaming_voice_detector.py  # Line 1-180 (real-time wrapper)
```

**Trust Engine Files:**
```
backend/app/trust_engine/
├── judge.py                     # Line 1-320 (Trust Judge)
├── scoring.py                   # Line 1-410 (TrustScorer)
└── parameter_scorer.py          # Line 1-290 (parameter scoring)
```

**Session Management Files:**
```
backend/app/services/
└── live_session_manager.py      # Line 1-711+ (WebSocket sessions)
```

**API Routes:**
```
backend/app/api/routes/
└── live_analysis.py             # Line 1-290 (WebSocket endpoint)
```

**Frontend Files:**
```
vishwas-frontend/src/pages/
├── VoiceDetectionPage.tsx       # Line 1-933 (live detection)
└── LiveAnalysisPage.tsx         # Line 1-1036 (live monitor)
```

---

## APPENDIX B: GIT STATUS

**Repository:** https://github.com/sorathiyalaksh37-lang/VISHWAS  
**Branch:** main  
**Last Commit:** December 6, 2024  
**Working Directory:** Clean (all changes committed)  
**Backend PID:** 95473 (port 8000)  
**Frontend PID:** 95546 (port 5173)

---

**END OF PHASE 1 AUDIT**

✅ **Status:** Audit Complete  
📋 **Deliverable:** Integration map created  
🎯 **Next Phase:** AASIST/RawNet2 model integration  
🚀 **Ready to Proceed:** Yes
