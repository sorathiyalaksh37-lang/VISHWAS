# PHASE 1 — VISUAL INTEGRATION MAP

**Purpose:** Visual guide showing what will be reused, extended, or replaced for AASIST/RawNet2 integration

---

## SYSTEM ARCHITECTURE MAP

```
┌─────────────────────────────────────────────────────────────────────────┐
│                           FRONTEND LAYER                                 │
│                     [✅ REUSE — NO CHANGES]                              │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                           │
│  VoiceDetectionPage.tsx (933 lines)                                     │
│  ├─ MediaRecorder (1280x720, 30 FPS)                                    │
│  ├─ Canvas waveform visualization                                        │
│  ├─ Voice Activity Detection (RMS threshold)                             │
│  └─ WebSocket connection                                                 │
│                                                                           │
│  LiveAnalysisPage.tsx (1036 lines)                                      │
│  ├─ WebSocket client (/live/ws/analyze)                                 │
│  ├─ Real-time transcript display                                         │
│  ├─ Risk score meter (0-100)                                             │
│  └─ Recommended actions panel                                            │
│                                                                           │
│  AnalyseACall.tsx                                                        │
│  └─ File upload (WAV/MP3/M4A/WebM)                                       │
│                                                                           │
│  AnalysisReport.tsx                                                      │
│  └─ Risk assessment display                                              │
│                                                                           │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │
                    HTTP/WebSocket (port 5173 → 8000)
                                │
┌───────────────────────────────▼─────────────────────────────────────────┐
│                        BACKEND API LAYER                                 │
│                     [✅ REUSE — NO CHANGES]                              │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                           │
│  POST /api/v1/analyze/recording    [File Upload]                        │
│  GET  /api/v1/analyze/{call_id}    [Status Check]                       │
│  POST /api/v1/live/sessions        [Create Session]                     │
│  GET  /api/v1/live/sessions/{id}   [Get State]                          │
│  POST /api/v1/live/sessions/{id}/message  [Non-Audio Submit]            │
│  POST /api/v1/live/sessions/{id}/stop     [Finalize]                    │
│  WS   /api/v1/live/ws/analyze      [Real-Time Streaming]                │
│                                                                           │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │
┌───────────────────────────────▼─────────────────────────────────────────┐
│                     SESSION MANAGEMENT LAYER                             │
│                     [✅ REUSE — NO CHANGES]                              │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                           │
│  LiveSessionManager (singleton)                                          │
│  ├─ sessions: Dict[str, LiveSession]                                    │
│  ├─ create_session()                                                     │
│  ├─ register_websocket()                                                 │
│  ├─ submit_audio_chunk()                                                 │
│  │   ├─ Sequence validation                                              │
│  │   ├─ Backpressure check (500 chunk queue)                            │
│  │   └─ Enqueue to audio_queue                                           │
│  ├─ _audio_processing_loop()                                             │
│  │   ├─ Read from queue                                                  │
│  │   ├─ Feed to IncrementalASR                                           │
│  │   ├─ Accumulate PCM buffer                                            │
│  │   ├─ Run voice analysis (when ≥3.0s)                                  │
│  │   └─ Recompute Trust Judge                                            │
│  ├─ broadcast_event()                                                    │
│  └─ end_session()                                                        │
│                                                                           │
│  LiveSession (dataclass)                                                 │
│  ├─ session_id, user_id, mode                                            │
│  ├─ audio_queue: asyncio.Queue[AudioChunkData]                          │
│  ├─ accumulated_pcm: bytearray                                           │
│  ├─ transcript_segments: List[TranscriptSegment]                        │
│  ├─ call_parameters: CallParameters                                      │
│  └─ score_breakdown: ScoreBreakdown                                      │
│                                                                           │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │
┌───────────────────────────────▼─────────────────────────────────────────┐
│                    AUDIO PROCESSING LAYER                                │
│              [✅ REUSE preprocessing, 🔄 EXTEND voice models]             │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                           │
│  preprocessor.py [✅ REUSE]                                              │
│  ├─ convert_to_wav()           # ffmpeg/PyAV → 16kHz mono               │
│  ├─ get_audio_duration()       # Validation                              │
│  ├─ estimate_snr()             # Energy-based SNR                        │
│  └─ validate_audio()           # 0.5s-600s range check                   │
│                                                                           │
│  incremental_asr.py [✅ REUSE]                                           │
│  └─ IncrementalASR             # faster-whisper streaming                │
│                                                                           │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │
┌───────────────────────────────▼─────────────────────────────────────────┐
│                      VOICE ANALYSIS LAYER                                │
│         [🔄 EXTEND — Replace model, keep interface]                      │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                           │
│  ┌────────────────────────────────────────────────────────────────┐    │
│  │  voice_layer.py [🔄 EXTEND]                                     │    │
│  │                                                                  │    │
│  │  class VoiceLayer:                                              │    │
│  │    def _load_spoof_model(self) -> bool:                        │    │
│  │      # 🔄 MODIFY THIS SECTION                                   │    │
│  │      if settings.voice_model == "aasist":                       │    │
│  │        from app.audio.aasist_model import load_aasist          │    │
│  │        self._spoof_model = load_aasist()                       │    │
│  │      elif settings.voice_model == "rawnet2":                    │    │
│  │        from app.audio.rawnet2_model import load_rawnet2        │    │
│  │        self._spoof_model = load_rawnet2()                      │    │
│  │      else:  # fallback to wav2vec2                             │    │
│  │        self._spoof_model = load_wav2vec2()                     │    │
│  │                                                                  │    │
│  │    def _spoof_prob_for_window(self, samples) -> float:         │    │
│  │      # 🔄 MODIFY THIS SECTION                                   │    │
│  │      if isinstance(self._spoof_model, AASISTModel):            │    │
│  │        return self._spoof_model.predict(samples)               │    │
│  │      elif isinstance(self._spoof_model, RawNet2Model):         │    │
│  │        return self._spoof_model.predict(samples)               │    │
│  │      else:  # wav2vec2                                          │    │
│  │        return self._wav2vec2_inference(samples)                │    │
│  │                                                                  │    │
│  │    # ✅ KEEP UNCHANGED                                          │    │
│  │    def analyze(self, wav_path, ...) -> VoiceEvidence:          │    │
│  │      # Quality gates (≥3.0s, SNR ≥5dB)                          │    │
│  │      # Run Check A (spoof detection)                            │    │
│  │      # Run Check B (voiceprint match)                           │    │
│  │      return VoiceEvidence(                                       │    │
│  │        status="ok",                                              │    │
│  │        spoof_prob=0.08,  # ← This interface unchanged           │    │
│  │        windows_analyzed=3,                                       │    │
│  │        speaker_match=...                                         │    │
│  │      )                                                           │    │
│  └────────────────────────────────────────────────────────────────┘    │
│                                                                           │
│  ┌────────────────────────────────────────────────────────────────┐    │
│  │  aasist_streaming.py [🔄 EXTEND]                                │    │
│  │                                                                  │    │
│  │  class AASISTStreamingAnalyzer:                                 │    │
│  │    def _lazy_load_model(self) -> bool:                         │    │
│  │      # 🔄 REPLACE wav2vec2 with AASIST                          │    │
│  │      from app.audio.aasist_model import AASISTModel            │    │
│  │      self._model = AASISTModel()                               │    │
│  │                                                                  │    │
│  │    def _run_inference_sync(self, pcm_bytes, ...) -> Dict:      │    │
│  │      # 🔄 MODIFY inference logic                                │    │
│  │      spoof_prob = self._model.predict(pcm_bytes)               │    │
│  │                                                                  │    │
│  │      # ✅ KEEP return format unchanged                          │    │
│  │      return {                                                    │    │
│  │        "status": "ok",                                           │    │
│  │        "spoof_prob": spoof_prob,  # Same field name             │    │
│  │        "windows_analyzed": self.total_windows_analyzed,         │    │
│  │        "model": "AASIST-L"                                       │    │
│  │      }                                                           │    │
│  └────────────────────────────────────────────────────────────────┘    │
│                                                                           │
│  ┌────────────────────────────────────────────────────────────────┐    │
│  │  [NEW] aasist_model.py [➕ CREATE]                              │    │
│  │                                                                  │    │
│  │  import torch                                                    │    │
│  │  from pathlib import Path                                        │    │
│  │                                                                  │    │
│  │  class AASISTModel:                                             │    │
│  │    def __init__(self, model_path: str):                        │    │
│  │      self.model = torch.load(model_path)                       │    │
│  │      self.model.eval()                                          │    │
│  │                                                                  │    │
│  │    def predict(self, audio_samples: np.ndarray) -> float:      │    │
│  │      # Preprocess audio (LFCC/spectrogram)                      │    │
│  │      features = self._preprocess(audio_samples)                 │    │
│  │      # Forward pass                                              │    │
│  │      with torch.no_grad():                                       │    │
│  │        score = self.model(features)                             │    │
│  │      # Convert to probability [0, 1]                            │    │
│  │      spoof_prob = self._score_to_prob(score)                    │    │
│  │      return float(spoof_prob)                                    │    │
│  └────────────────────────────────────────────────────────────────┘    │
│                                                                           │
│  ┌────────────────────────────────────────────────────────────────┐    │
│  │  [NEW] rawnet2_model.py [➕ CREATE]                             │    │
│  │                                                                  │    │
│  │  class RawNet2Model:                                            │    │
│  │    def __init__(self, model_path: str):                        │    │
│  │      self.model = torch.load(model_path)                       │    │
│  │      self.model.eval()                                          │    │
│  │                                                                  │    │
│  │    def predict(self, audio_samples: np.ndarray) -> float:      │    │
│  │      # Raw waveform input (no spectrogram)                      │    │
│  │      with torch.no_grad():                                       │    │
│  │        score = self.model(audio_samples)                        │    │
│  │      spoof_prob = self._score_to_prob(score)                    │    │
│  │      return float(spoof_prob)                                    │    │
│  └────────────────────────────────────────────────────────────────┘    │
│                                                                           │
│  OUTPUT: VoiceEvidence {status, spoof_prob, windows_analyzed, ...}      │
│                                                                           │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │
┌───────────────────────────────▼─────────────────────────────────────────┐
│                   EVIDENCE EXTRACTION LAYER                              │
│                     [✅ REUSE — NO CHANGES]                              │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                           │
│  evidence_pipeline.py                                                    │
│  ├─ extract_evidence_from_transcript()                                   │
│  └─ Tier1 pattern matching                                               │
│                                                                           │
│  parameter_extractor.py                                                  │
│  ├─ build_call_parameters()                                              │
│  └─ Deduplicate evidence_id                                              │
│                                                                           │
│  OUTPUT: CallParameters {identity, requests, behavior, channel, voice}   │
│                                                                           │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │
┌───────────────────────────────▼─────────────────────────────────────────┐
│                       TRUST ENGINE LAYER                                 │
│                     [✅ REUSE — NO CHANGES]                              │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                           │
│  TrustScorer (scoring.py)                                                │
│  ├─ _score_identity()      → max 25 points                              │
│  ├─ _score_requests()      → max 30 points                              │
│  ├─ _score_behavior()      → max 20 points                              │
│  ├─ _score_channel()       → max 15 points                              │
│  ├─ _score_voice()         → max 10 points                              │
│  │   ├─ if spoof_prob ≥ 0.80 → 10 points                                │
│  │   ├─ if spoof_prob ≥ 0.60 → 5 points                                 │
│  │   └─ else → 0 points                                                  │
│  └─ _apply_hard_floors()                                                 │
│      ├─ OTP + non-verified → force 75 (CRITICAL)                        │
│      ├─ Money + secrecy + mismatch → force 50 (HIGH)                    │
│      └─ Relative + spoof ≥0.80 + unverified → force 50 (HIGH)           │
│                                                                           │
│  TrustJudge (judge.py)                                                   │
│  ├─ evaluate()                                                           │
│  ├─ _generate_verification()                                             │
│  ├─ _detect_killchain_stage()                                            │
│  └─ _generate_audit_hash()                                               │
│                                                                           │
│  OUTPUT: RiskAssessment {score, risk_level, reasons, fired_rules, ...}  │
│                                                                           │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │
┌───────────────────────────────▼─────────────────────────────────────────┐
│                      DATABASE PERSISTENCE                                │
│                     [✅ REUSE — NO CHANGES]                              │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                           │
│  CallRecord                                                              │
│  ├─ id, owner_id, status, analysis_mode                                  │
│  ├─ created_at, completed_at                                             │
│  └─ storage_reference                                                    │
│                                                                           │
│  AnalysisReport                                                          │
│  ├─ call_id (FK)                                                         │
│  ├─ transcript_json                                                      │
│  ├─ voice_json  ← {"status": "ok", "spoof_prob": 0.08, ...}             │
│  ├─ category_scores_json                                                 │
│  ├─ risk_level, risk_score                                               │
│  ├─ fired_rules_json                                                     │
│  └─ verification_json                                                    │
│                                                                           │
│  Contact                                                                 │
│  ├─ id, owner_id, name, relation                                         │
│  ├─ saved_numbers (JSON)                                                 │
│  ├─ voiceprint_embedding (binary)                                        │
│  └─ trust_level, trust_flagged_at                                        │
│                                                                           │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## LEGEND

```
✅ REUSE AS-IS        — No changes required, use existing code
🔄 EXTEND             — Add new functionality alongside existing
➕ CREATE             — New file/module to create
⚠️ REPLACE            — Swap implementation, keep interface
❌ DO NOT DUPLICATE   — Existing infrastructure, do not recreate
```

---

## INTEGRATION STRATEGY BY COMPONENT

### 1. Voice Model Integration [🔄 EXTEND]

**Current (Wav2Vec2):**
```python
# voice_layer.py
from transformers import AutoFeatureExtractor, AutoModelForAudioClassification

self._spoof_extractor = AutoFeatureExtractor.from_pretrained(
    "Vansh180/deepfake-audio-wav2vec2"
)
self._spoof_model = AutoModelForAudioClassification.from_pretrained(
    "Vansh180/deepfake-audio-wav2vec2"
)
```

**Future (AASIST/RawNet2):**
```python
# voice_layer.py
if settings.voice_model == "aasist":
    from app.audio.aasist_model import AASISTModel
    self._spoof_model = AASISTModel(settings.aasist_model_path)
elif settings.voice_model == "rawnet2":
    from app.audio.rawnet2_model import RawNet2Model
    self._spoof_model = RawNet2Model(settings.rawnet2_model_path)
else:  # wav2vec2 (fallback)
    from transformers import AutoFeatureExtractor, AutoModelForAudioClassification
    self._spoof_model = AutoModelForAudioClassification.from_pretrained(...)
```

**What Changes:** Model loading and inference code  
**What Stays:** `VoiceEvidence` schema, scoring thresholds, quality gates

---

### 2. Configuration [🔄 EXTEND]

**Add to `core/config.py`:**
```python
class Settings(BaseSettings):
    # Existing
    database_url: str
    analysis_mode: str = "mock"
    
    # NEW: Voice model selection
    voice_model: Literal["wav2vec2", "aasist", "rawnet2"] = "aasist"
    aasist_model_path: str = "pretrained_models/AASIST-L.pth"
    rawnet2_model_path: str = "pretrained_models/RawNet2.pth"
    
    # NEW: Model configuration
    voice_model_temperature: float = 1.5
    voice_model_threshold_high: float = 0.80
    voice_model_threshold_medium: float = 0.60
```

---

### 3. Trust Engine Scoring [✅ REUSE]

**NO CHANGES NEEDED:**
```python
# scoring.py - _score_voice()
def _score_voice(evidence, breakdown) -> int:
    if not evidence.voice or evidence.voice.status != "ok":
        return 0
    
    spoof_prob = evidence.voice.spoof_detection.spoof_prob
    
    if spoof_prob >= 0.80:
        return 10  # HIGH confidence
    elif spoof_prob >= 0.60:
        return 5   # MEDIUM confidence
    else:
        return 0   # Likely genuine
```

**Works with any model that returns `spoof_prob` in [0, 1] range**

---

### 4. Database Schema [✅ REUSE]

**NO CHANGES NEEDED:**
```python
# models/call.py - AnalysisReport
class AnalysisReport(Base):
    voice_json = Column(Text, nullable=True)
    # Stores: {"status": "ok", "spoof_prob": 0.08, "model": "AASIST-L", ...}
```

**Voice JSON format (unchanged):**
```json
{
  "status": "ok",
  "spoof_prob": 0.08,
  "windows_analyzed": 3,
  "model": "AASIST-L",
  "duration_s": 15.2,
  "snr_db": 24.5
}
```

---

### 5. Frontend [✅ REUSE]

**NO CHANGES NEEDED:**
- Voice analysis results displayed automatically
- Risk score meter updates via WebSocket
- No UI changes required
- Model name shown in report ("AASIST-L" vs "wav2vec2")

---

## FILE MODIFICATION CHECKLIST

### ➕ CREATE (New Files)

```
backend/app/audio/
├── aasist_model.py          # NEW: AASIST model loader & inference
└── rawnet2_model.py         # NEW: RawNet2 model loader & inference
```

### 🔄 EXTEND (Modify Existing)

```
backend/app/audio/
├── voice_layer.py           # MODIFY: _load_spoof_model(), _spoof_prob_for_window()
├── aasist_streaming.py      # MODIFY: _lazy_load_model(), _run_inference_sync()
└── ai_voice_detector.py     # MODIFY: _load_model(), _infer_window()

backend/app/core/
└── config.py                # ADD: voice_model, aasist_model_path, rawnet2_model_path
```

### ✅ REUSE (No Changes)

```
backend/app/audio/
├── preprocessor.py          # Keep as-is
├── incremental_asr.py       # Keep as-is
├── asr_service.py           # Keep as-is
└── telephony_codec.py       # Keep as-is

backend/app/services/
├── live_session_manager.py  # Keep as-is
└── real_analysis_service.py # Keep as-is

backend/app/trust_engine/
├── judge.py                 # Keep as-is
├── scoring.py               # Keep as-is
└── parameter_scorer.py      # Keep as-is

backend/app/models/
└── call.py                  # Keep as-is

backend/app/api/routes/
└── live_analysis.py         # Keep as-is

vishwas-frontend/src/
└── (all files)              # Keep as-is
```

---

## TESTING STRATEGY

### Unit Tests (New)

```python
# tests/test_aasist_model.py
def test_aasist_loads():
    model = AASISTModel("pretrained_models/AASIST-L.pth")
    assert model is not None

def test_aasist_inference():
    model = AASISTModel("pretrained_models/AASIST-L.pth")
    samples = np.random.randn(16000 * 5)  # 5s audio
    spoof_prob = model.predict(samples)
    assert 0 <= spoof_prob <= 1
```

### Integration Tests (Modify)

```python
# tests/test_voice_layer.py
def test_voice_layer_with_aasist():
    settings.voice_model = "aasist"
    voice_layer = VoiceLayer()
    
    result = voice_layer.analyze(test_wav_path)
    
    assert result.status == "ok"
    assert result.spoof_prob is not None
    assert 0 <= result.spoof_prob <= 1
    assert result.model == "AASIST-L"
```

### End-to-End Tests (Existing)

```python
# e2e_test.py - NO CHANGES
# Should pass without modification after AASIST integration
```

---

## DEPLOYMENT CHECKLIST

**Phase 2 (AASIST):**
- [ ] Download AASIST-L.pth weights
- [ ] Place in `backend/pretrained_models/`
- [ ] Create `aasist_model.py`
- [ ] Modify `voice_layer.py`
- [ ] Modify `aasist_streaming.py`
- [ ] Modify `ai_voice_detector.py`
- [ ] Add config settings
- [ ] Run unit tests
- [ ] Run integration tests
- [ ] Run e2e tests
- [ ] Test live WebSocket streaming
- [ ] Test file upload analysis
- [ ] Verify Trust Judge scoring unchanged
- [ ] Verify database persistence unchanged
- [ ] Deploy to staging
- [ ] A/B test with wav2vec2

**Phase 3 (RawNet2):**
- [ ] Download RawNet2.pth weights
- [ ] Create `rawnet2_model.py`
- [ ] Add model selection logic
- [ ] Test alongside AASIST
- [ ] Benchmark performance

**Phase 4 (Calibration):**
- [ ] Collect test dataset (Indian English)
- [ ] Run evaluation
- [ ] Calibrate thresholds
- [ ] Update scoring if needed

---

## SUCCESS CRITERIA

✅ **Phase 1 Complete When:**
- Integration map documented
- All existing components identified
- Reuse/extend/replace decisions made
- No duplication warnings issued

✅ **Phase 2 Complete When:**
- AASIST model loads successfully
- Inference produces valid spoof_prob [0, 1]
- Trust Judge scoring unchanged
- Database persistence unchanged
- Frontend displays results correctly
- All 10 existing features still work
- No regressions in e2e tests

✅ **Phase 3 Complete When:**
- RawNet2 integrated alongside AASIST
- Model selection config working
- Performance benchmarked

✅ **Phase 4 Complete When:**
- Thresholds calibrated on representative data
- Accuracy/precision/recall measured
- Production deployment complete

---

**END OF INTEGRATION MAP**
