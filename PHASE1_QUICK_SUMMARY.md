# PHASE 1 AUDIT — QUICK SUMMARY

**Date:** December 6, 2024  
**Goal:** Voice clone detection enhancement with AASIST/RawNet2

---

## 🎯 MAIN FINDINGS

### Current Voice Model
- **Model:** `Vansh180/deepfake-audio-wav2vec2`
- **Location:** 4 integration points (`ai_voice_detector.py`, `aasist_streaming.py`, `voice_layer.py`, `streaming_voice_detector.py`)
- **Input:** 16kHz mono WAV
- **Output:** Softmax probabilities (class 0=real, class 1=fake)
- **Status:** Working, but limited to ASVspoof 2021 PA dataset

### System Status
- ✅ 10 features complete and working
- ✅ Backend running (port 8000, PID 95473)
- ✅ Frontend running (port 5173, PID 95546)
- ✅ All TypeScript errors fixed
- ✅ Database models in place
- ✅ Trust Judge fully integrated

---

## 📊 INTEGRATION POINTS IDENTIFIED

### Audio Processing (3 modules)
1. **`preprocessor.py`** — 16kHz conversion, validation ✅ REUSE
2. **`voice_layer.py`** — Unified spoof detection + voiceprint 🔄 EXTEND
3. **`aasist_streaming.py`** — Real-time streaming analysis 🔄 EXTEND

### Session Management (2 managers)
1. **`live_session_manager.py`** — WebSocket sessions ✅ REUSE
2. **`streaming_session_manager.py`** — Legacy streaming ✅ REUSE

### Trust Engine (3 components)
1. **`judge.py`** — Trust Judge decision logic ✅ REUSE
2. **`scoring.py`** — Evidence-based scoring ✅ REUSE
3. **`parameter_scorer.py`** — Deterministic scoring ✅ REUSE

### Database (3 models)
1. **`CallRecord`** — Call metadata ✅ REUSE
2. **`AnalysisReport`** — Risk assessment ✅ REUSE
3. **`Contact`** — Trust Graph contacts ✅ REUSE

### API (1 WebSocket handler)
1. **`/live/ws/analyze`** — Real-time streaming ✅ REUSE

---

## 🔄 WHAT CHANGES FOR AASIST/RawNet2

### ✅ REUSE AS-IS (No Changes)
- Audio preprocessing pipeline
- 16kHz conversion & validation
- WebSocket protocol & session management
- Trust Judge scoring logic
- Database schemas
- Frontend UI (all 10 pages)
- API endpoints

### 🔄 EXTEND (Add Alongside Existing)
```python
# NEW FILES:
backend/app/audio/aasist_model.py      # AASIST model loader
backend/app/audio/rawnet2_model.py     # RawNet2 model loader

# EXTEND:
backend/app/audio/voice_layer.py       # Add AASIST/RawNet2 option
backend/app/audio/aasist_streaming.py  # Replace wav2vec2 inference
backend/app/core/config.py             # Add voice_model setting
```

### ⚠️ REPLACE (Swap Model Only)
- Model loading code (HuggingFace → PyTorch)
- Feature extraction (AutoFeatureExtractor → AASIST preprocessing)
- Inference code (forward pass)

**What Stays Unchanged:**
- Same `VoiceEvidence` schema
- Same scoring thresholds (≥0.80, ≥0.60)
- Same quality gates (≥3.0s, SNR ≥3dB)
- Same Trust Judge integration

### ❌ DO NOT DUPLICATE
- ❌ WebSocket handlers
- ❌ Session managers
- ❌ Database models
- ❌ Trust Judge
- ❌ Scoring engine
- ❌ Frontend pages

---

## 📈 CURRENT VOICE SCORING

**Category Cap:** 10 points (out of 100 total)

**Thresholds:**
- `spoof_prob ≥ 0.80` → 10 points (HIGH confidence)
- `spoof_prob ≥ 0.60` → 5 points (MEDIUM confidence)
- `spoof_prob < 0.60` → 0 points (Likely genuine)

**Hard-Rule Floor:**
- Relative claim + spoof ≥0.80 + unverified channel → Force score to 50 (HIGH risk)

**Voice Status Values:**
- `"ok"` — Analysis successful, spoof_prob available
- `"inconclusive"` — Insufficient audio (<3.0s or SNR <3dB)
- `"unavailable"` — Model not loaded or error
- `"not_authorized"` — No audio consent

---

## 🗺️ DATA FLOW (SIMPLIFIED)

```
Frontend Audio
    ↓
WebSocket Binary Chunks (16kHz PCM)
    ↓
LiveSessionManager.submit_audio_chunk()
    ↓
Audio Queue (bounded, backpressure)
    ↓
_audio_processing_loop()
    ├─→ IncrementalASR (faster-whisper)
    └─→ AASISTStreamingAnalyzer
           ├─→ Quality Gates (≥3.0s, SNR ≥3dB)
           ├─→ Model Inference (wav2vec2 OR AASIST OR RawNet2)
           └─→ VoiceEvidence {status, spoof_prob, windows_analyzed}
                  ↓
           Parameter Extractor → CallParameters
                  ↓
           TrustScorer → ScoreBreakdown
                  ↓
           TrustJudge → RiskAssessment
                  ↓
           Database (CallRecord + AnalysisReport)
                  ↓
           WebSocket Event Broadcast
```

---

## 🎬 NEXT STEPS

**Phase 2: AASIST Integration**
1. Download AASIST-L pretrained weights (.pth file)
2. Create `backend/app/audio/aasist_model.py`
3. Update `voice_layer.py._load_spoof_model()`
4. Update `aasist_streaming.py._lazy_load_model()`
5. Add `voice_model: "aasist"` config setting
6. Test with existing pipeline (no other changes needed!)

**Phase 3: RawNet2 Integration**
1. Download RawNet2 pretrained weights
2. Create `backend/app/audio/rawnet2_model.py`
3. Add model selection logic
4. Test raw PCM input (no spectrogram)

**Phase 4: Calibration**
1. Collect test dataset (Indian English genuine + spoofed)
2. Run evaluation (accuracy, precision, recall)
3. Calibrate thresholds (may adjust ≥0.80, ≥0.60)
4. Update scoring if needed

---

## ⚠️ CRITICAL DESIGN CONSTRAINTS

**DO NOT CHANGE:**
- VoiceEvidence schema (`status`, `spoof_prob`, `windows_analyzed`)
- Trust Judge scoring logic
- Database models (CallRecord, AnalysisReport)
- WebSocket protocol
- Frontend pages

**MUST PRESERVE:**
- Quality gates (≥3.0s audio, SNR ≥3dB)
- Audio consent check (`audio_authorized` flag)
- Backpressure management (500 chunk queue)
- Sequence validation (reject duplicates)

**SINGLE SOURCE OF TRUTH:**
- One WebSocket endpoint: `/live/ws/analyze`
- One session manager: `LiveSessionManager`
- One Trust Judge: `TrustJudge`
- One voice layer: `VoiceLayer`

---

## 📂 KEY FILES TO MODIFY

**Model Integration (Primary):**
- `backend/app/audio/voice_layer.py` (line 103-150: `_load_spoof_model()`)
- `backend/app/audio/aasist_streaming.py` (line 68-100: `_lazy_load_model()`)
- `backend/app/audio/ai_voice_detector.py` (line 90-150: `_load_model()`)

**Configuration:**
- `backend/app/core/config.py` (add `voice_model` setting)

**Testing:**
- `backend/tests/test_voice_layer.py` (verify inference)
- `backend/e2e_test.py` (end-to-end validation)

---

## 📋 DELIVERABLES COMPLETE

✅ **Backend structure mapped** (35 Python files)  
✅ **Audio processing pipeline documented** (4 modules)  
✅ **Voice model integration points identified** (3 locations)  
✅ **Trust Judge scoring logic mapped** (3 components)  
✅ **WebSocket session management documented**  
✅ **Database schemas reviewed** (3 models)  
✅ **Frontend integration points listed** (10 pages)  
✅ **Reuse vs. extend vs. replace identified**  
✅ **No duplication warnings documented**

---

## 🚀 READY TO PROCEED

**Status:** ✅ Phase 1 Complete  
**Next:** Phase 2 — AASIST Model Integration  
**Risk:** LOW (well-defined interfaces, existing infrastructure reusable)  
**Confidence:** HIGH (clear separation of concerns, single responsibility)

---

**Full audit report:** `PHASE1_INTEGRATION_AUDIT.md` (71KB, 15 sections)  
**This summary:** Quick reference for Phase 2+ implementation
