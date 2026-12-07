"""
Voice Layer — Synthetic-speech detection and voiceprint matching.

Implementation Plan §5.4 (Phase 2 Enhanced):

  Check A: Synthetic-speech / spoof detection
    - Uses pretrained anti-spoofing models
    - Models: AASIST-L (primary), RawNet2, wav2vec2 (fallback)
    - Model selection via config: settings.voice_model
    - Output: spoof_prob ∈ [0, 1]

  Check B: Voiceprint match
    - Uses SpeechBrain ECAPA-TDNN speaker embeddings
    - Cosine similarity vs enrolled contact voiceprint
    - Output: similarity ∈ [0, 1]

Design rules (from plan):
  1. Runs in a background thread — never blocks ASR / Tier 1
  2. Stores embeddings only, never raw audio
  3. Quality gate: short duration / low SNR → "inconclusive"
  4. Degrades gracefully to "unavailable" on any failure
  5. Model-agnostic interface (Phase 2): same VoiceEvidence schema regardless of model
"""
import logging
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from app.audio.preprocessor import get_audio_duration, estimate_snr
from app.core.config import settings

logger = logging.getLogger(__name__)

# ── Optional heavy imports ────────────────────────────────────────────────────
try:
    import numpy as np
    NUMPY_AVAILABLE = True
except ImportError:
    NUMPY_AVAILABLE = False

try:
    import torch
    TORCH_AVAILABLE = True
except ImportError:
    TORCH_AVAILABLE = False
    logger.warning("PyTorch not installed — voice layer will be unavailable.")

# AASIST model (Phase 2)
try:
    from app.audio.aasist_model import get_aasist_detector, AASISTDetector
    AASIST_AVAILABLE = True
except ImportError:
    AASIST_AVAILABLE = False
    logger.info("AASIST model not available")

# Wav2Vec2 model (fallback)
try:
    from transformers import AutoFeatureExtractor, AutoModelForAudioClassification  # type: ignore
    TRANSFORMERS_AVAILABLE = True
except ImportError:
    TRANSFORMERS_AVAILABLE = False
    logger.warning("transformers not installed — wav2vec2 fallback unavailable.")

try:
    from speechbrain.inference.speaker import SpeakerRecognition  # type: ignore
    SPEECHBRAIN_AVAILABLE = True
except ImportError:
    SPEECHBRAIN_AVAILABLE = False
    logger.warning("speechbrain not installed — Check B (voiceprint) unavailable.")

# ── Quality gate thresholds (from plan §5.4) ──────────────────────────────────
MIN_SPEECH_SECONDS = 3.0     # require at least 3s of speech
MIN_SNR_DB = 5.0             # require SNR ≥ 5 dB

# Phase 2: Multi-model support
# - AASIST-L (primary): Official AASIST model from CLOVA AI
# - RawNet2: End-to-end raw waveform model
# - wav2vec2 (fallback): Vansh180/deepfake-audio-wav2vec2
#
# Model selection controlled by settings.voice_model
SPOOF_MODEL_ID_WAV2VEC2 = "Vansh180/deepfake-audio-wav2vec2"

# SpeechBrain ECAPA-TDNN for voiceprints
ECAPA_SOURCE = "speechbrain/spkrec-ecapa-voxceleb"


@dataclass
class SpeakerMatch:
    """Result of comparing caller voice to an enrolled voiceprint."""
    claimed_contact: str
    similarity: float          # cosine similarity 0-1
    enrolled: bool = True
    threshold: float = 0.75   # tune from test data


@dataclass
class VoiceEvidence:
    """
    The VoiceEvidence JSON contract (§4 Data Contracts).
    status: "ok" | "inconclusive" | "unavailable"
    """
    status: str                        # ok | inconclusive | unavailable
    spoof_prob: Optional[float] = None # Check A result
    windows_analyzed: int = 0
    speaker_match: Optional[SpeakerMatch] = None  # Check B result
    duration_s: float = 0.0
    snr_db: float = 0.0
    model: str = ""
    processing_time_s: float = 0.0
    error: Optional[str] = None


class VoiceLayer:
    """
    Orchestrates Check A (synthetic detection) and Check B (voiceprint).
    Designed to run as a background task — never blocks ASR.
    
    Phase 2: Multi-model support for voice anti-spoofing.
    """

    def __init__(self):
        self._spoof_model = None          # Can be AASISTDetector or wav2vec2 model
        self._spoof_extractor = None       # For wav2vec2 only
        self._ecapa_model = None
        self._spoof_loaded = False
        self._ecapa_loaded = False
        self._model_type = None            # 'aasist', 'rawnet2', or 'wav2vec2'

    # ── Check A: Spoof / Deepfake Detection ───────────────────────────────────

    def _load_spoof_model(self) -> bool:
        """
        Lazy-load the spoof detection model based on settings.voice_model.
        
        Returns:
            True if model loaded successfully
        """
        if self._spoof_loaded:
            return self._spoof_model is not None

        self._spoof_loaded = True
        
        # Determine which model to load
        voice_model = settings.voice_model.lower()
        logger.info(f"Loading voice anti-spoof model: {voice_model}")
        
        # Option 1: AASIST-L (primary)
        if voice_model == "aasist":
            if not AASIST_AVAILABLE:
                logger.warning("AASIST requested but not available, falling back to wav2vec2")
                return self._load_wav2vec2_model()
            
            try:
                self._spoof_model = get_aasist_detector(
                    model_path=settings.aasist_model_path,
                    device=settings.voice_model_device,
                    temperature=settings.voice_model_temperature,
                )
                self._model_type = 'aasist'
                logger.info("AASIST model loaded ✓")
                return True
            except Exception as e:
                logger.error(f"Failed to load AASIST: {e}", exc_info=True)
                logger.info("Falling back to wav2vec2")
                return self._load_wav2vec2_model()
        
        # Option 2: RawNet2 (future)
        elif voice_model == "rawnet2":
            logger.warning("RawNet2 not yet implemented, falling back to wav2vec2")
            return self._load_wav2vec2_model()
        
        # Option 3: wav2vec2 (fallback)
        else:
            return self._load_wav2vec2_model()
    
    def _load_wav2vec2_model(self) -> bool:
        """
        Load wav2vec2 model (fallback option).
        
        Returns:
            True if model loaded successfully
        """
        if not TRANSFORMERS_AVAILABLE or not TORCH_AVAILABLE:
            logger.warning("Check A unavailable: transformers or torch missing.")
            return False
        
        try:
            logger.info(f"Loading wav2vec2 model: {SPOOF_MODEL_ID_WAV2VEC2}…")
            self._spoof_extractor = AutoFeatureExtractor.from_pretrained(SPOOF_MODEL_ID_WAV2VEC2)
            self._spoof_model = AutoModelForAudioClassification.from_pretrained(SPOOF_MODEL_ID_WAV2VEC2)
            self._spoof_model.eval()
            self._model_type = 'wav2vec2'
            logger.info("wav2vec2 model loaded ✓")
            return True
        except Exception as e:
            logger.error(f"Failed to load wav2vec2 model: {e}")
            self._spoof_model = None
            return False

    def _spoof_prob_for_window(self, samples: "np.ndarray") -> float:
        """
        Run spoof detection on one audio window. Returns spoof_prob.
        
        Supports multiple model types (Phase 2):
        - AASIST: Uses AASISTDetector.predict()
        - RawNet2: (future) Uses RawNet2Detector.predict()
        - wav2vec2: Uses transformers inference
        
        Returns:
            float in [0, 1] where higher = more likely spoof
        """
        try:
            # Route to appropriate model
            if self._model_type == 'aasist':
                # AASIST model
                if isinstance(self._spoof_model, AASISTDetector):
                    spoof_prob = self._spoof_model.predict(samples)
                    return float(spoof_prob)
                else:
                    logger.warning("Model type is aasist but model is not AASISTDetector")
                    return 0.5
            
            elif self._model_type == 'wav2vec2':
                # wav2vec2 model (original implementation)
                import torch
                inputs = self._spoof_extractor(
                    samples,
                    sampling_rate=16000,
                    return_tensors="pt",
                    padding=True,
                )
                with torch.no_grad():
                    logits = self._spoof_model(**inputs).logits
                    probs = torch.softmax(logits, dim=-1).squeeze()

                # Convention: class 0 = bonafide, class 1 = spoof
                if probs.ndim == 0:
                    logger.warning("Model returned single class, expected binary. Using fallback.")
                    return 0.5
                
                if probs.shape[0] < 2:
                    logger.warning(f"Model returned {probs.shape[0]} classes, expected 2.")
                    return 0.5
                
                # Return probability of spoof class (index 1)
                spoof_prob = float(probs[1].item())
                return spoof_prob
            
            else:
                logger.warning(f"Unknown model type: {self._model_type}")
                return 0.5
            
        except Exception as e:
            logger.debug(f"Window spoof detection error: {e}")
            return 0.5   # neutral on error

    def run_check_a(self, wav_path: Path) -> tuple[Optional[float], int]:
        """
        Run synthetic-speech detection across the complete recording.

        Uses official AASIST-L 64,600-sample (~4.04s) windows with dense 0.5s
        stride, active-speech RMS gating, explicit tail coverage, and top-quartile
        active-window aggregation so localized cloned segments or two-speaker
        calls are never washed out by silences or a second speaker.

        Returns:
            (spoof_prob, windows_analyzed)
        """
        if not self._load_spoof_model():
            return None, 0

        if not NUMPY_AVAILABLE:
            return None, 0

        try:
            import math
            import numpy as np
            import wave

            with wave.open(str(wav_path), "rb") as wf:
                frames = wf.readframes(wf.getnframes())
                samples = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0

            if len(samples) == 0:
                return None, 0

            sample_rate = 16000
            is_aasist = self._model_type == "aasist"
            win_samples = 64600 if is_aasist else int(sample_rate * 5)

            duration_s = len(samples) / float(sample_rate)
            # Dense 0.5s scan up to 90s; scale stride slightly on multi-minute calls
            if duration_s <= 90.0:
                hop_samples = int(sample_rate * 0.5)
            elif duration_s <= 240.0:
                hop_samples = int(sample_rate * 1.0)
            else:
                hop_samples = int(sample_rate * 1.5)

            min_chunk_samples = int(sample_rate * 0.75)
            active_rms_threshold = 0.005

            # Build overlapping windows covering the ENTIRE recording including tail
            starts: list[int] = []
            if len(samples) <= win_samples:
                starts = [0]
            else:
                pos = 0
                while pos < len(samples):
                    if len(samples) - pos < min_chunk_samples and starts:
                        break
                    starts.append(pos)
                    if pos + win_samples >= len(samples):
                        break
                    pos += hop_samples
                # Ensure final window reaches end of recording
                last_start = max(0, len(samples) - win_samples)
                if starts and (starts[-1] + win_samples < len(samples)) and (last_start - starts[-1] >= int(sample_rate * 0.25)):
                    starts.append(last_start)

            active_windows: list["np.ndarray"] = []
            fallback_windows: list["np.ndarray"] = []
            for start in starts:
                window = samples[start : start + win_samples]
                if len(window) < min_chunk_samples and len(samples) >= min_chunk_samples:
                    continue
                fallback_windows.append(window)
                rms = float(np.sqrt(np.mean(window ** 2)))
                if rms >= active_rms_threshold:
                    active_windows.append(window)

            windows = active_windows if active_windows else fallback_windows
            if not windows:
                logger.warning(f"No valid windows extracted from {len(samples)} samples")
                return None, 0

            probs = [self._spoof_prob_for_window(w) for w in windows]
            if is_aasist:
                sorted_probs = np.sort(np.asarray(probs, dtype=np.float32))
                n_win = len(sorted_probs)
                # Top-quartile mean preserves high detection recall on two-speaker /
                # conversational calls while keeping genuine human speech (<0.05) near zero.
                top_k = 1 if n_win == 1 else max(2, math.ceil(n_win * 0.25))
                agg_prob = float(np.mean(sorted_probs[-top_k:]))
            else:
                agg_prob = float(np.median(probs))

            logger.info(
                f"Check A ({self._model_type}): {len(windows)} active windows, "
                f"median={float(np.median(probs)):.3f}, max={float(np.max(probs)):.3f}, "
                f"calibrated_spoof_prob={agg_prob:.3f}"
            )
            return agg_prob, len(windows)

        except Exception as e:
            logger.error(f"Check A failed: {e}", exc_info=True)
            return None, 0

    # ── Check B: Voiceprint Match ─────────────────────────────────────────────

    def _load_ecapa(self) -> bool:
        """Lazy-load SpeechBrain ECAPA-TDNN."""
        if self._ecapa_loaded:
            return self._ecapa_model is not None

        self._ecapa_loaded = True
        if not SPEECHBRAIN_AVAILABLE:
            logger.warning("Check B unavailable: speechbrain missing.")
            return False
        try:
            logger.info(f"Loading ECAPA-TDNN: {ECAPA_SOURCE}…")
            self._ecapa_model = SpeakerRecognition.from_hparams(
                source=ECAPA_SOURCE,
                savedir="pretrained_models/ecapa-tdnn",
            )
            logger.info("ECAPA-TDNN loaded ✓")
            return True
        except Exception as e:
            logger.error(f"Failed to load ECAPA-TDNN: {e}")
            self._ecapa_model = None
            return False

    def get_embedding(self, wav_path: Path) -> Optional["np.ndarray"]:
        """
        Compute a speaker embedding for the given WAV file.
        Used for enrollment and for comparison during analysis.
        """
        if not self._load_ecapa() or not NUMPY_AVAILABLE:
            return None
        try:
            import torchaudio
            signal, fs = torchaudio.load(str(wav_path))
            embedding = self._ecapa_model.encode_batch(signal)
            return embedding.squeeze().detach().numpy()
        except Exception as e:
            logger.error(f"Embedding extraction failed: {e}", exc_info=True)
            return None

    def cosine_similarity(self, emb1: "np.ndarray", emb2: "np.ndarray") -> float:
        """Compute cosine similarity between two embeddings."""
        try:
            import numpy as np
            n1 = np.linalg.norm(emb1)
            n2 = np.linalg.norm(emb2)
            if n1 == 0 or n2 == 0:
                return 0.0
            return float(np.dot(emb1, emb2) / (n1 * n2))
        except Exception:
            return 0.0

    def run_check_b(
        self,
        wav_path: Path,
        claimed_contact: str,
        enrolled_embedding: "np.ndarray",
    ) -> Optional[SpeakerMatch]:
        """
        Compare caller voice embedding to enrolled contact voiceprint.

        Args:
            wav_path:           Caller's audio (16 kHz mono WAV).
            claimed_contact:    Name of the claimed identity.
            enrolled_embedding: Stored embedding for that contact.

        Returns:
            SpeakerMatch or None if unavailable.
        """
        caller_embedding = self.get_embedding(wav_path)
        if caller_embedding is None or enrolled_embedding is None:
            return None

        similarity = self.cosine_similarity(caller_embedding, enrolled_embedding)
        logger.info(
            f"Check B: claimed={claimed_contact}, similarity={similarity:.3f}"
        )
        return SpeakerMatch(
            claimed_contact=claimed_contact,
            similarity=round(similarity, 4),
            enrolled=True,
        )

    # ── Main entry point ──────────────────────────────────────────────────────

    def analyze(
        self,
        wav_path: Path,
        claimed_contact: Optional[str] = None,
        enrolled_embedding: Optional["np.ndarray"] = None,
    ) -> VoiceEvidence:
        """
        Run the full voice layer (Check A + Check B) on a 16 kHz mono WAV.

        Design rules:
          - Quality gate checked first
          - Check A always runs if model is available
          - Check B only runs if claimed_contact + enrolled_embedding provided
          - Any failure returns "unavailable" — never breaks the main pipeline

        Returns:
            VoiceEvidence dataclass
        """
        t0 = time.perf_counter()

        try:
            # ── Quality gate ─────────────────────────────────────────────────
            duration = get_audio_duration(wav_path)
            snr = estimate_snr(wav_path)

            if duration < MIN_SPEECH_SECONDS or (snr > 0 and snr < MIN_SNR_DB):
                reason = (
                    f"duration={duration:.1f}s < {MIN_SPEECH_SECONDS}s"
                    if duration < MIN_SPEECH_SECONDS
                    else f"SNR={snr:.1f}dB < {MIN_SNR_DB}dB"
                )
                logger.info(f"Voice layer: inconclusive ({reason})")
                return VoiceEvidence(
                    status="inconclusive",
                    duration_s=round(duration, 2),
                    snr_db=round(snr, 2),
                    processing_time_s=round(time.perf_counter() - t0, 2),
                    error=reason,
                )

            # ── Check A: Synthetic-speech detection ───────────────────────────
            spoof_prob, windows_analyzed = self.run_check_a(wav_path)

            # ── Check B: Voiceprint match ─────────────────────────────────────
            speaker_match: Optional[SpeakerMatch] = None
            if (
                claimed_contact
                and enrolled_embedding is not None
                and SPEECHBRAIN_AVAILABLE
            ):
                speaker_match = self.run_check_b(
                    wav_path, claimed_contact, enrolled_embedding
                )

            processing_time = round(time.perf_counter() - t0, 2)
            
            # Build model name string
            model_name = self._get_model_name()

            return VoiceEvidence(
                status="ok",
                spoof_prob=round(spoof_prob, 4) if spoof_prob is not None else None,
                windows_analyzed=windows_analyzed,
                speaker_match=speaker_match,
                duration_s=round(duration, 2),
                snr_db=round(snr, 2),
                model=model_name,
                processing_time_s=processing_time,
            )

        except Exception as e:
            logger.error(f"Voice layer failed: {e}", exc_info=True)
            return VoiceEvidence(
                status="unavailable",
                processing_time_s=round(time.perf_counter() - t0, 2),
                error=str(e),
            )
    
    def _get_model_name(self) -> str:
        """Get human-readable model name for reporting."""
        check_a_name = "Check A: "
        
        if self._model_type == 'aasist':
            check_a_name += "AASIST-L"
        elif self._model_type == 'rawnet2':
            check_a_name += "RawNet2"
        elif self._model_type == 'wav2vec2':
            check_a_name += "wav2vec2-deepfake"
        else:
            check_a_name += "unavailable"
        
        check_b_name = f" | Check B: {ECAPA_SOURCE}" if SPEECHBRAIN_AVAILABLE else ""
        
        return check_a_name + check_b_name


# ── Singleton ─────────────────────────────────────────────────────────────────
_voice_layer_instance: Optional[VoiceLayer] = None


def get_voice_layer() -> VoiceLayer:
    """Return (or create) the global VoiceLayer singleton."""
    global _voice_layer_instance
    if _voice_layer_instance is None:
        _voice_layer_instance = VoiceLayer()
    return _voice_layer_instance
