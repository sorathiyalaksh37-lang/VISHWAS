"""
Real analysis service — replaces mock_analysis_service for production.

Orchestrates the full analysis pipeline:
  1. Load file from storage
  2. Convert to 16 kHz mono WAV (ffmpeg or PyAV)
  3. Validate audio
  4. Run ASR (faster-whisper)
  5. Run evidence extraction + Trust Engine assessment
  6. Persist transcript + findings to DB
  7. Update call status

This service is called by BackgroundTasks in the API routes.
The analyze_call method signature matches MockAnalysisService for interchangeability.
"""
import json
import logging
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
from sqlalchemy.orm import Session

from app.audio.preprocessor import convert_to_wav, validate_audio
from app.audio.asr_service import get_asr_service, ASRResult
from app.models.call import CallRecord, AnalysisReport
from app.core.config import settings

logger = logging.getLogger(__name__)


def _run_asr(wav_path: Path, call_id: str) -> ASRResult:
    """Run ASR synchronously."""
    asr = get_asr_service(model_size=settings.whisper_model_size)
    return asr.transcribe(wav_path, call_id=call_id, vad_filter=True)


def _asr_result_to_dict(result: ASRResult, call_id: str) -> dict:
    """Serialize ASRResult to the transcript JSON schema."""
    return {
        "call_id": call_id,
        "language": result.language,
        "language_probability": result.language_probability,
        "transcription_status": result.transcription_status,
        "duration_seconds": result.duration_seconds,
        "processing_time_seconds": result.processing_time_seconds,
        "model_name": result.model_name,
        "is_mock": result.is_mock,
        "segments": [
            {
                "start": seg.start,
                "end": seg.end,
                "text": seg.text,
                "language": seg.language,
                "speaker": seg.speaker,
                "confidence": seg.confidence,
                "words": getattr(seg, "words", None) or None,
            }
            for seg in result.segments
        ],
        "error": result.error,
    }


class RealAnalysisService:
    """
    Production analysis service.
    Uses real faster-whisper ASR and evidence extraction pipeline.

    Falls back gracefully if models are unavailable.
    """

    def __init__(self):
        """Initialize real analysis service."""
        self.analysis_mode = "real"

    def _preliminary_risk(self, ev) -> tuple[float, str]:
        """Compute preliminary risk score from voice evidence alone."""
        if not ev or getattr(ev, "status", None) != "ok":
            return 0.0, "low"
        spoof_prob = getattr(ev, "spoof_prob", 0.0) or 0.0
        if spoof_prob >= 0.80:
            return 10.0, "critical"
        elif spoof_prob >= 0.60:
            return 5.0, "high"
        elif spoof_prob >= 0.40:
            return 2.5, "medium"
        else:
            return 0.0, "low"

    async def analyze_call(self, call_id: str, db: Optional[Session] = None) -> None:
        """
        Full analysis pipeline for a single call.
        Designed to run as a FastAPI BackgroundTask.

        Signature matches MockAnalysisService.analyze_call() so they
        are interchangeable via _analysis_service() in the routes.

        Steps:
          1. Mark call as 'processing'
          2. Locate stored audio file
          3. Convert to 16 kHz mono WAV
          4. Validate audio quality
          5. Run ASR transcription
          6. Extract evidence + run Trust Engine
          7. Persist results
          8. Mark call as 'completed' or 'failed'
        """
        close_db = False
        if db is None:
            # Create a new database session for the background task
            from app.database.session import SessionLocal
            db = SessionLocal()
            close_db = True
        wav_path: Optional[Path] = None

        try:
            logger.info(f"[{call_id}] Starting real analysis pipeline")

            # ── Step 1: Mark as processing ────────────────────────────────────
            call = db.query(CallRecord).filter(CallRecord.id == call_id).first()
            if not call:
                logger.error(f"[{call_id}] CallRecord not found — aborting")
                return

            call.status = "processing"
            call.analysis_mode = self.analysis_mode
            db.commit()

            # ── Step 2: Locate stored file ────────────────────────────────────
            storage_path = Path(call.storage_reference)
            if not storage_path.exists():
                raise FileNotFoundError(
                    f"Audio file not found at {storage_path}"
                )

            # ── Step 3: Convert to 16 kHz mono WAV ───────────────────────────
            tmp_wav = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
            tmp_wav.close()
            wav_path = Path(tmp_wav.name)

            logger.info(f"[{call_id}] Converting audio: {storage_path} → {wav_path}")
            wav_path = convert_to_wav(storage_path, wav_path)

            # ── Step 4: Validate ──────────────────────────────────────────────
            is_valid, reason = validate_audio(wav_path)
            if not is_valid:
                raise ValueError(f"Audio validation failed: {reason}")

            # ── Step 5: Run ASR transcription ─────────────────────────────────
            logger.info(f"[{call_id}] Running ASR transcription...")
            asr_result = _run_asr(wav_path, call_id)

            logger.info(
                f"[{call_id}] ASR: {asr_result.transcription_status} "
                f"({len(asr_result.segments)} segments)"
            )

            # ── Step 6: Evidence extraction + Risk assessment ─────────────────
            transcript_dict = _asr_result_to_dict(asr_result, call_id)
            full_text = " ".join(seg.text for seg in asr_result.segments)

            risk_score = 0
            risk_level = "low"
            reasons = []
            recommended_actions = []
            warnings = []
            agent_findings = []
            category_scores_dict = None
            fired_rules_list = []
            verification_dict = None
            killchain_stage = None
            voice_dict = None

            # ── Step 6a: Voice layer (anti-spoof) ────────────────────────────
            try:
                if settings.enable_voice_layer:
                    from app.audio.voice_layer import get_voice_layer
                    from dataclasses import asdict
                    voice_layer = get_voice_layer()
                    voice_result = voice_layer.analyze(wav_path)

                    if voice_result:
                        # Convert dataclass to dict and populate structured quality for frontend display
                        voice_dict = asdict(voice_result)
                        voice_dict["quality"] = {
                            "duration_s": voice_result.duration_s,
                            "snr_db": voice_result.snr_db,
                        }
                        logger.info(
                            f"[{call_id}] Voice layer: status={voice_result.status}, "
                            f"spoof_prob={voice_result.spoof_prob}"
                        )
                    else:
                        voice_dict = {"status": "unavailable"}
                        warnings.append("Voice layer returned no result")
                else:
                    voice_dict = {"status": "unavailable"}
            except Exception as ve:
                logger.warning(
                    f"[{call_id}] Voice layer failed (continuing safely): {ve}",
                    exc_info=True,
                )
                voice_dict = {"status": "unavailable"}
                warnings.append(f"Voice analysis unavailable: {str(ve)[:100]}")

            # ── Step 6a-bis: Dedicated AI voice detector ──────────────────
            try:
                if settings.enable_voice_layer:
                    from app.audio.ai_voice_detector import get_ai_voice_detector
                    from dataclasses import asdict as _asdict
                    detector = get_ai_voice_detector()
                    detection_result = detector.detect(wav_path)

                    # Store as nested object inside voice_dict
                    detection_dict = _asdict(detection_result)
                    voice_dict["ai_voice_detection"] = detection_dict

                    logger.info(
                        f"[{call_id}] AI Voice Detector: "
                        f"status={detection_result.ai_voice_status}, "
                        f"spoof_score={detection_result.spoof_score}"
                    )

                    # If detector found spoof but voice_layer didn't,
                    # ensure voice_dict reflects it (but keep them separate)
                    if detection_result.ai_voice_status == "ai_generated_or_spoof_suspected":
                        warnings.append(
                            "AI voice detector flagged this audio as potentially "
                            "synthetic/spoofed. Verify the caller's identity through "
                            "a trusted channel."
                        )
                else:
                    voice_dict["ai_voice_detection"] = {
                        "ai_voice_status": "unavailable",
                        "error": "Voice layer disabled in configuration",
                    }
            except Exception as det_err:
                logger.warning(
                    f"[{call_id}] AI voice detector failed (continuing safely): {det_err}",
                    exc_info=True,
                )
                voice_dict["ai_voice_detection"] = {
                    "ai_voice_status": "unavailable",
                    "error": f"Detector error: {str(det_err)[:100]}",
                    "limitations": [
                        "Detection model failed. This does NOT mean the audio is genuine."
                    ],
                }

            # ── Step 6b: Trust Engine assessment ─────────────────────────────
            try:
                from app.trust_engine.trust_graph import TrustGraph
                from app.trust_engine.judge import TrustJudge
                from app.extractors.evidence_pipeline import extract_evidence_from_transcript
                from app.schemas.report import TranscriptResponse, TranscriptSegment as SchemaSegment

                logger.info(f"[{call_id}] Running Trust Engine assessment")

                # Build TranscriptResponse from ASR result for the evidence pipeline
                schema_segments = [
                    SchemaSegment(
                        start=seg.start,
                        end=seg.end,
                        text=seg.text,
                        language=seg.language,
                        speaker=seg.speaker,
                        confidence=seg.confidence,
                        words=getattr(seg, "words", None) or None,
                    )
                    for seg in asr_result.segments
                ]
                transcript_response = TranscriptResponse(
                    call_id=call_id,
                    language=asr_result.language,
                    transcription_status=asr_result.transcription_status,
                    segments=schema_segments,
                    is_mock=False,
                )

                # Extract evidence using the proper pipeline
                evidence = extract_evidence_from_transcript(
                    transcript=transcript_response,
                    call_id=call_id,
                )

                trust_graph = TrustGraph(db, owner_id=call.owner_id)
                trust_context_data = trust_graph.get_trust_context(
                    caller_number=None,
                    claimed_identity=(
                        evidence.claims.primary_claim.value
                        if evidence.claims.primary_claim else None
                    ),
                    claimed_relation=(
                        evidence.claims.primary_claim.type
                        if evidence.claims.primary_claim else None
                    ),
                )
                channel_status = trust_context_data.get("channel_status", "UNKNOWN")

                # ── Parameter-based scoring path ──────────────────────────────
                from app.extractors.parameter_extractor import build_call_parameters
                from app.trust_engine.parameter_scorer import score_from_parameters

                # Convert flat VoiceLayer dict -> structured VoiceEvidence schema so voice score is applied
                _voice_schema_evidence = None
                if voice_dict and voice_dict.get("status") == "ok":
                    try:
                        from app.schemas.evidence import (
                            VoiceEvidence as _VE,
                            VoiceQualityEvidence as _VQE,
                            VoiceSpoofEvidence as _VSE,
                        )
                        spoof_val = voice_dict.get("spoof_prob")
                        if spoof_val is None:
                            ai_det = voice_dict.get("ai_voice_detection") or {}
                            spoof_val = ai_det.get("spoof_score")
                        _voice_schema_evidence = _VE(
                            status="ok",
                            quality=_VQE(
                                duration_s=float(voice_dict.get("duration_s") or 3.0),
                                snr_db=voice_dict.get("snr_db"),
                            ),
                            spoof_detection=_VSE(
                                spoof_prob=float(spoof_val),
                                windows_analyzed=int(voice_dict.get("windows_analyzed") or 1),
                                model=str(voice_dict.get("model") or "AASIST-L"),
                            ) if spoof_val is not None else None,
                        )
                    except Exception:
                        pass

                # Attach structured voice evidence before TrustJudge so it does not emit
                # a false "Voice analysis not performed" warning
                if _voice_schema_evidence is not None:
                    evidence.voice = _voice_schema_evidence

                call_params = build_call_parameters(
                    transcript=transcript_response,
                    call_id=call_id,
                    evidence=evidence,
                    voice_evidence=_voice_schema_evidence,
                    caller_number=None,
                    channel_status=channel_status,
                    trust_context=trust_context_data,
                )
                warnings.extend(call_params.extraction_warnings)

                score_breakdown = score_from_parameters(call_params)

                # Feed the ScoreBreakdown into TrustJudge's assessment builder
                from app.trust_engine.judge import TrustJudge, RiskAssessment
                judge = TrustJudge()
                # Use judge only for verification recommendation + killchain
                # (scoring already done deterministically above)
                assessment = judge.evaluate(
                    call_id=call_id,
                    evidence=evidence,
                    trust_graph=trust_graph,
                    caller_number=None,
                )
                # Override with parameter-based score (more accurate)
                risk_score = score_breakdown.final_score
                risk_level = score_breakdown.risk_level.value
                reasons = list(dict.fromkeys(
                    score_breakdown.reasons + [
                        r for r in assessment.reasons if r not in score_breakdown.reasons
                    ]
                ))
                combined_warnings = warnings + [
                    w for w in assessment.warnings
                    if not (
                        _voice_schema_evidence is not None
                        and "voice analysis not performed" in w.lower()
                    )
                ]
                warnings = list(dict.fromkeys(combined_warnings))
                fired_rules_list = list(set(
                    score_breakdown.fired_rules + assessment.fired_rules
                ))
                killchain_stage = assessment.killchain_stage

                category_scores_dict = {
                    "identity": score_breakdown.identity,
                    "request": score_breakdown.request,
                    "behavior": score_breakdown.behavior,
                    "channel": score_breakdown.channel,
                    "voice": score_breakdown.voice,
                }

                # Verification
                if assessment.verification_details:
                    verification_dict = {
                        "action": assessment.verification_details.get("action"),
                        "target": assessment.verification_details.get("recommendation"),
                        "safe_word_prompt": None,
                    }
                    action = assessment.verification_details.get("action", "")
                    rec = assessment.verification_details.get("recommendation", "")
                    if action:
                        recommended_actions.append(action)
                    if rec:
                        recommended_actions.append(rec)

                # Convert evidence to agent_findings for the report
                if hasattr(evidence, 'claims') and evidence.claims:
                    for claim in evidence.claims.claims:
                        agent_findings.append({
                            "agent": "tier1_classifier",
                            "signal": f"identity_claim_{claim.claim_type}" if hasattr(claim, 'claim_type') else "identity_claim",
                            "severity": "medium",
                            "evidence_text": getattr(claim, 'quote', str(claim)),
                            "source": "real"
                        })
                if hasattr(evidence, 'requests') and evidence.requests:
                    for req in evidence.requests.credential_requests:
                        agent_findings.append({
                            "agent": "tier1_classifier",
                            "signal": "sensitive_credential_request",
                            "severity": "critical",
                            "evidence_text": getattr(req, 'quote', str(req)),
                            "source": "real"
                        })
                    for req in evidence.requests.money_requests:
                        agent_findings.append({
                            "agent": "tier1_classifier",
                            "signal": "financial_request",
                            "severity": "critical",
                            "evidence_text": getattr(req, 'quote', str(req)),
                            "source": "real"
                        })
                if hasattr(evidence, 'behavior') and evidence.behavior:
                    if evidence.behavior.urgency and evidence.behavior.urgency.detected:
                        # Fix: UrgencyEvidence has .quotes (plural), not .quote
                        urgency_text = (
                            "; ".join(evidence.behavior.urgency.quotes[:2]) 
                            if evidence.behavior.urgency.quotes 
                            else "Urgency detected"
                        )
                        agent_findings.append({
                            "agent": "tier1_classifier",
                            "signal": "urgency_tactic",
                            "severity": "high",
                            "evidence_text": urgency_text,
                            "source": "real"
                        })

                logger.info(
                    f"[{call_id}] Trust Judge: {risk_level} (score={risk_score})"
                )

            except Exception as e:
                logger.error(
                    f"[{call_id}] Trust Engine assessment FAILED: {e}",
                    exc_info=True
                )
                # CRITICAL: Trust Judge failed - do NOT present as normal assessment
                # Preserve any detected evidence but mark as degraded analysis
                risk_score, risk_level, reasons, agent_findings = (
                    self._basic_text_analysis(full_text, asr_result)
                )
                
                # If basic analysis found critical evidence, preserve it
                # But add clear warning that this is degraded analysis
                warnings.append(
                    f"⚠ TRUST ENGINE FAILURE: Deterministic risk assessment unavailable. "
                    f"Using basic text-pattern detection only. Error: {str(e)[:100]}"
                )
                warnings.append(
                    "⚠ Assessment is DEGRADED - verification rules may not be reliable"
                )
                
                # For failed Trust Judge, NEVER recommend "Normal conversation"
                # Always require verification for any detected risk
                if agent_findings:
                    # Evidence detected - require verification regardless of score
                    recommended_actions.append(
                        "⚠ VERIFY INDEPENDENTLY: Trust Engine failed - cannot provide reliable guidance"
                    )
                    recommended_actions.append(
                        "Do NOT proceed with any requests until identity is verified through a trusted channel"
                    )
                    # Elevate risk if critical patterns found but Judge couldn't assess properly
                    if risk_score >= 50:
                        risk_level = "high"
                        risk_score = max(risk_score, 60)
                        warnings.append(
                            "Risk elevated due to critical patterns detected during Trust Engine failure"
                        )
                else:
                    # No obvious patterns, but Judge failure means we can't be sure
                    recommended_actions.append(
                        "⚠ Assessment inconclusive due to Trust Engine failure"
                    )
                    recommended_actions.append(
                        "Exercise heightened caution with any sensitive requests"
                    )
                    # Set minimum risk for unknown analysis capability
                    if risk_score < 25:
                        risk_score = 25
                        risk_level = "medium"
                        warnings.append(
                            "Risk set to MEDIUM minimum - cannot verify safety when Trust Engine unavailable"
                        )

            # Add ASR warnings
            if asr_result.transcription_status == "failed":
                warnings.append("ASR transcription failed — transcript unavailable.")
                # Treat failed ASR as uncertainty, not evidence of innocence
                if risk_score < 25:
                    risk_score = 25
                    risk_level = "medium"
                    warnings.append("Risk elevated to MEDIUM due to ASR failure — cannot assess transcript content.")
            elif asr_result.transcription_status == "unavailable":
                warnings.append(
                    "faster-whisper not installed — transcript unavailable. "
                    "Install with: pip install faster-whisper"
                )
                if risk_score < 25:
                    risk_score = 25
                    risk_level = "medium"
                    warnings.append("Risk elevated to MEDIUM — ASR unavailable, transcript content unknown.")
            
            if not recommended_actions:
                recommended_actions = self._get_default_actions(risk_level)

            # ── Step 7: Mask PII & Persist to DB ──────────────────────────────
            from app.services.privacy_service import get_privacy_service

            privacy_service = get_privacy_service()
            masked_transcript, masked_findings, masked_reasons, _ = (
                privacy_service.mask_and_record_for_storage(
                    db=db,
                    call_id=call_id,
                    transcript_dict=transcript_dict,
                    agent_findings=agent_findings,
                    reasons=reasons,
                )
            )

            report = (
                db.query(AnalysisReport)
                .filter(AnalysisReport.call_id == call_id)
                .first()
            )
            if report is None:
                report = AnalysisReport(call_id=call_id)
                db.add(report)

            report.transcript_json = json.dumps(masked_transcript, ensure_ascii=False)
            report.agent_findings_json = json.dumps(masked_findings, ensure_ascii=False)
            report.risk_level = risk_level
            report.risk_score = risk_score
            report.reasons_json = json.dumps(masked_reasons, ensure_ascii=False)
            report.recommended_actions_json = json.dumps(
                recommended_actions, ensure_ascii=False
            )
            report.warnings_json = json.dumps(warnings, ensure_ascii=False)
            report.analysis_mode = self.analysis_mode

            # v3 Trust Engine fields
            if category_scores_dict:
                report.category_scores_json = json.dumps(category_scores_dict, ensure_ascii=False)
            if fired_rules_list:
                report.fired_rules_json = json.dumps(fired_rules_list, ensure_ascii=False)
            if verification_dict:
                report.verification_json = json.dumps(verification_dict, ensure_ascii=False)
            report.killchain_stage = killchain_stage
            if voice_dict:
                report.voice_json = json.dumps(voice_dict, ensure_ascii=False)

            # ── Step 8: Mark completed ────────────────────────────────────────
            call.status = "completed"
            call.completed_at = datetime.now(timezone.utc)
            db.commit()

            logger.info(f"[{call_id}] Real analysis complete ✓")

        except Exception as e:
            logger.error(
                f"[{call_id}] Analysis pipeline failed: {e}", exc_info=True
            )
            try:
                call = db.query(CallRecord).filter(CallRecord.id == call_id).first()
                if call:
                    call.status = "failed"
                    call.error_message = str(e)[:500]
                    call.completed_at = datetime.now(timezone.utc)
                    db.commit()
            except Exception as commit_error:
                logger.error(f"Failed to update error status: {commit_error}")
                db.rollback()

        finally:
            # Clean up temp WAV
            if wav_path and wav_path.exists():
                try:
                    wav_path.unlink()
                except Exception:
                    pass
            # Close the database session if created internally
            if close_db:
                db.close()

    @staticmethod
    def _basic_text_analysis(
        full_text: str, asr_result: ASRResult
    ) -> tuple[int, str, list[str], list[dict]]:
        """
        Fallback text-based analysis when Trust Engine is unavailable.
        Scans transcript for common fraud indicators.
        """
        text_lower = full_text.lower()
        reasons = []
        findings = []
        score = 0

        # Credential requests
        cred_patterns = [
            ("otp", "OTP/one-time password request"),
            ("password", "Password request"),
            ("pin number", "PIN number request"),
            ("card number", "Card number request"),
            ("cvv", "CVV/security code request"),
            ("account number", "Account number request"),
            ("social security", "Social security number request"),
            ("bank details", "Bank details request"),
        ]
        for pattern, label in cred_patterns:
            if pattern in text_lower:
                score += 25
                reasons.append(f"Sensitive credential request detected: {label}")
                findings.append({
                    "agent": "text_analyzer",
                    "signal": "sensitive_credential_request",
                    "severity": "critical",
                    "evidence_text": label,
                    "start_time": None,
                    "end_time": None,
                    "confidence": None,
                    "source": "real_text_analysis"
                })

        # Urgency tactics
        urgency_patterns = [
            ("immediately", "Urgent / immediate demand"),
            ("urgent", "Urgent pressure tactic"),
            ("right now", "Urgent: 'right now'"),
            ("limited time", "Limited time pressure"),
            ("will be blocked", "Account blocking threat"),
            ("will be suspended", "Account suspension threat"),
            ("will be closed", "Account closure threat"),
            ("act fast", "Urgent: 'act fast'"),
            ("hurry", "Urgent: 'hurry'"),
        ]
        for pattern, label in urgency_patterns:
            if pattern in text_lower:
                score += 15
                reasons.append(f"Urgency/pressure tactic: {label}")
                findings.append({
                    "agent": "text_analyzer",
                    "signal": "urgency_tactic",
                    "severity": "high",
                    "evidence_text": label,
                    "start_time": None,
                    "end_time": None,
                    "confidence": None,
                    "source": "real_text_analysis"
                })

        # Authority impersonation
        authority_patterns = [
            ("bank security", "Bank security department claim"),
            ("fraud department", "Fraud department claim"),
            ("government", "Government authority claim"),
            ("police", "Law enforcement claim"),
            ("income tax", "Tax authority claim"),
            ("reserve bank", "Central bank claim"),
            ("rbi", "RBI claim"),
        ]
        for pattern, label in authority_patterns:
            if pattern in text_lower:
                score += 20
                reasons.append(f"Authority impersonation: {label}")
                findings.append({
                    "agent": "text_analyzer",
                    "signal": "authority_impersonation",
                    "severity": "high",
                    "evidence_text": label,
                    "start_time": None,
                    "end_time": None,
                    "confidence": None,
                    "source": "real_text_analysis"
                })

        # Money transfer requests
        money_patterns = [
            ("transfer money", "Money transfer request"),
            ("send money", "Money sending request"),
            ("wire transfer", "Wire transfer request"),
            ("gift card", "Gift card purchase request"),
            ("crypto", "Cryptocurrency payment request"),
            ("bitcoin", "Bitcoin payment request"),
            ("upi", "UPI transfer request"),
            ("google pay", "Payment app request"),
            ("paytm", "Payment app request"),
            ("rupees", "Money transfer request (rupees)"),
            ("transfer", "Money transfer request"),
        ]
        for pattern, label in money_patterns:
            if pattern in text_lower:
                score += 25
                reasons.append(f"Financial request: {label}")
                findings.append({
                    "agent": "text_analyzer",
                    "signal": "financial_request",
                    "severity": "critical",
                    "evidence_text": label,
                    "start_time": None,
                    "end_time": None,
                    "confidence": None,
                    "source": "real_text_analysis"
                })

        # Cap score at 100
        score = min(score, 100)

        # Determine risk level
        if score >= 75:
            level = "critical"
        elif score >= 50:
            level = "high"
        elif score >= 25:
            level = "medium"
        else:
            level = "low"

        if not reasons:
            reasons.append("No suspicious patterns detected in transcript")

        return score, level, reasons, findings

    @staticmethod
    def _get_default_actions(risk_level: str) -> list[str]:
        """Return default recommended actions based on risk level."""
        if risk_level in ("high", "critical"):
            return [
                "Do NOT share any sensitive information with this caller",
                "Hang up and call back using an official number you trust",
                "Report this call to your bank or the relevant authority",
                "Block this number if you suspect fraud",
            ]
        elif risk_level == "medium":
            return [
                "Verify the caller's identity through independent channels",
                "Do not share OTPs, passwords, or financial details",
                "Call back using an official number to confirm",
            ]
        else:
            return [
                "Always verify caller identity for financial matters",
                "Never share OTPs or passwords over the phone",
            ]


# ── Singleton ─────────────────────────────────────────────────────────────────
real_analysis_service = RealAnalysisService()
