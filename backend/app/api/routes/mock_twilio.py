"""
Mock Twilio Simulator Routes
Simulates Twilio Media Streams (8kHz mu-law audio + real-time Trust Judge evaluation)
for testing fraud detection and AI voice-clone alerts.
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import math
import struct
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Body, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from app.audio.telephony_codec import decode_telephony_chunk
from app.extractors.evidence_pipeline import extract_evidence_from_transcript
from app.extractors.parameter_extractor import build_call_parameters
from app.schemas.evidence import VoiceEvidence, VoiceQualityEvidence, VoiceSpoofEvidence
from app.schemas.report import TranscriptResponse, TranscriptSegment
from app.trust_engine.parameter_scorer import score_from_parameters

router = APIRouter(prefix="/mock-twilio", tags=["Mock Twilio"])
logger = logging.getLogger(__name__)


# ── Scenarios ────────────────────────────────────────────────────────────────

FRAUD_SCENARIOS: Dict[str, Dict[str, Any]] = {
    "voice_clone": {
        "name": "AI Voice Clone Emergency - CRITICAL",
        "risk": "CRITICAL",
        "description": "AI-cloned family voice claiming emergency and demanding immediate wire transfer + secrecy.",
        "duration": 24,
        "caller_number": "+91 98201 44120",
        "claimed_identity": "Son (Emergency)",
        "claimed_relationship": "relative",
        "spoof_prob": 0.89,
        "events": [
            {"time": 1, "type": "speech", "text": "Hi Mom, it's me! Please listen carefully.", "speaker": "caller"},
            {"time": 3, "type": "voice_clone_alert", "message": "VOICE CLONE DETECTED", "confidence": 0.89, "method": "AASIST-L (8kHz -> 16kHz)", "explanation": "Synthetic spectro-temporal artifacts matched AI voice cloning signatures."},
            {"time": 6, "type": "speech", "text": "I met with a car accident and police will arrest me if I don't pay immediately.", "speaker": "caller"},
            {"time": 10, "type": "speech", "text": "Please transfer 50000 rupees to this urgent UPI account right now.", "speaker": "caller"},
            {"time": 15, "type": "speech", "text": "Don't tell anyone and share your OTP to approve it urgently!", "speaker": "caller"},
        ],
    },
    "digital_arrest": {
        "name": "Digital Arrest / Cyber Cell - CRITICAL",
        "risk": "CRITICAL",
        "description": "Impersonator claiming to be Cyber Security Police threatening arrest and demanding OTP/escrow.",
        "duration": 24,
        "caller_number": "+91 14009 88211",
        "claimed_identity": "Cyber Cell Officer PP-4471",
        "claimed_relationship": "government",
        "spoof_prob": 0.74,
        "events": [
            {"time": 1, "type": "speech", "text": "This is a police officer from the cyber cell. A complaint FIR is filed against your account.", "speaker": "caller"},
            {"time": 4, "type": "voice_clone_alert", "message": "SYNTHETIC SPEECH SUSPECTED", "confidence": 0.74, "method": "AASIST-L Acoustic Guard", "explanation": "Elevated vocal synthesis probability detected on narrowband telephony stream."},
            {"time": 7, "type": "speech", "text": "Legal action will be taken against you immediately unless you cooperate.", "speaker": "caller"},
            {"time": 11, "type": "speech", "text": "Share your OTP right now to verify your bank account.", "speaker": "caller"},
            {"time": 16, "type": "speech", "text": "Transfer funds urgently to our RBI escrow account or police will arrest you.", "speaker": "caller"},
        ],
    },
    "tech_support": {
        "name": "Tech Support Remote Access - HIGH",
        "risk": "HIGH",
        "description": "Fake bank/tech security desk urging victim to install AnyDesk/QuickSupport and share PIN.",
        "duration": 22,
        "caller_number": "+1 800 555 0199",
        "claimed_identity": "Microsoft & Bank Security",
        "claimed_relationship": "bank",
        "spoof_prob": 0.22,
        "events": [
            {"time": 1, "type": "speech", "text": "Hello, I am calling from bank security about unauthorized access on your account.", "speaker": "caller"},
            {"time": 5, "type": "speech", "text": "Your account will be blocked immediately unless you complete KYC verification.", "speaker": "caller"},
            {"time": 10, "type": "speech", "text": "Install AnyDesk right now and tell me your OTP code.", "speaker": "caller"},
            {"time": 15, "type": "speech", "text": "Share your PIN and password urgently to confirm your identity.", "speaker": "caller"},
        ],
    },
    "investment": {
        "name": "Guaranteed Crypto Fraud - MEDIUM",
        "risk": "MEDIUM",
        "description": "High-pressure exclusive crypto investment pitch promising unrealistic guaranteed returns.",
        "duration": 20,
        "caller_number": "+44 20 7946 0921",
        "claimed_identity": "Apex Quant Advisor",
        "claimed_relationship": "unknown",
        "spoof_prob": 0.14,
        "events": [
            {"time": 1, "type": "speech", "text": "Hello! You have been selected for an exclusive crypto investment opportunity.", "speaker": "caller"},
            {"time": 5, "type": "speech", "text": "We guarantee 500 percent returns in 30 days with zero risk.", "speaker": "caller"},
            {"time": 10, "type": "speech", "text": "This offer expires in 15 minutes. Send money urgently to lock your slot.", "speaker": "caller"},
        ],
    },
    "legitimate": {
        "name": "Legitimate Clinic Reminder - LOW",
        "risk": "LOW",
        "description": "Normal routine appointment confirmation with zero coercion or credential requests.",
        "duration": 16,
        "caller_number": "+91 22 2640 1188",
        "claimed_identity": "City Dental Clinic",
        "claimed_relationship": "verified_clinic",
        "spoof_prob": 0.05,
        "events": [
            {"time": 1, "type": "speech", "text": "Hello, this is Sarah calling from City Dental Clinic.", "speaker": "caller"},
            {"time": 4, "type": "speech", "text": "Just calling to confirm your dental checkup tomorrow at 2 PM.", "speaker": "caller"},
            {"time": 8, "type": "speech", "text": "Yes, tomorrow at 2 PM works for me. Thank you.", "speaker": "user"},
            {"time": 12, "type": "speech", "text": "Great, see you tomorrow. Have a wonderful day.", "speaker": "caller"},
        ],
    },
}


class SimulateStartRequest(BaseModel):
    speed: float = Field(2.0, ge=0.5, le=8.0, description="Playback speed multiplier")


def _synthesize_mulaw_tone_b64(freq_hz: float, duration_ms: int = 100, sample_rate: int = 8000) -> str:
    """Synthesize a small 8kHz mu-law audio frame (160+ bytes) for Twilio media packet simulation."""
    n_samples = int(sample_rate * duration_ms / 1000)
    # Standard ITU-T G.711 mu-law approximation from PCM16
    BIAS = 0x84
    CLIP = 32635
    out = bytearray(n_samples)
    for i in range(n_samples):
        val = int(9000 * math.sin(2 * math.pi * freq_hz * i / sample_rate))
        sign = 0x80 if val < 0 else 0
        if val < 0:
            val = -val
        if val > CLIP:
            val = CLIP
        val += BIAS
        exponent = 7
        exp_mask = 0x4000
        while exponent > 0 and (val & exp_mask) == 0:
            exponent -= 1
            exp_mask >>= 1
        mantissa = (val >> (exponent + 3)) & 0x0F
        out[i] = (~(sign | (exponent << 4) | mantissa)) & 0xFF
    return base64.b64encode(bytes(out)).decode("ascii")


def _evaluate_with_trust_judge(
    call_sid: str,
    segments: List[TranscriptSegment],
    spoof_prob: Optional[float],
    claimed_identity: Optional[str],
    caller_number: Optional[str],
    claimed_relationship: Optional[str],
) -> Dict[str, Any]:
    """Run VISHWAS's real deterministic parameter extractor + Trust Judge on accumulated segments."""
    transcript_resp = TranscriptResponse(
        call_id=call_sid,
        language="en",
        transcription_status="completed",
        segments=segments,
        is_mock=False,
    )
    evidence = extract_evidence_from_transcript(transcript=transcript_resp, call_id=call_sid)

    voice_ev: Optional[VoiceEvidence] = None
    if spoof_prob is not None:
        voice_ev = VoiceEvidence(
            status="ok",
            quality=VoiceQualityEvidence(duration_s=max(3.5, float(len(segments) * 2.5)), snr_db=24.0),
            spoof_detection=VoiceSpoofEvidence(
                spoof_prob=spoof_prob,
                windows_analyzed=max(1, len(segments)),
                model="AASIST-L (Simulated Telephony)",
            ),
        )

    channel_status = "VERIFIED" if claimed_relationship == "verified_clinic" else "UNKNOWN"
    trust_context = {
        "channel_status": channel_status,
        "claimed_identity": claimed_identity,
        "claimed_relation": claimed_relationship,
        "caller_number": caller_number,
        "contact_found": channel_status == "VERIFIED",
    }

    params = build_call_parameters(
        transcript=transcript_resp,
        call_id=call_sid,
        evidence=evidence,
        voice_evidence=voice_ev,
        caller_number=caller_number,
        channel_status=channel_status,
        trust_context=trust_context,
    )
    breakdown = score_from_parameters(params)

    level = breakdown.risk_level.value.upper()
    actions: List[str] = []
    if level in ("CRITICAL", "HIGH"):
        actions = [
            "Do NOT share OTP, PIN, or banking passwords.",
            "Hang up and call back using a verified official number or saved contact.",
        ]
        if spoof_prob is not None and spoof_prob >= 0.6:
            actions.insert(0, "Voice clone suspected — challenge caller with a family safe-word.")
    elif level == "MEDIUM":
        actions = ["Verify caller claims independently before sending money or personal details."]
    else:
        actions = ["No threat indicators detected. Stay alert to unexpected requests."]

    return {
        "score": breakdown.final_score,
        "level": level,
        "category_scores": {
            "identity": breakdown.identity,
            "request": breakdown.request,
            "behavior": breakdown.behavior,
            "channel": breakdown.channel,
            "voice": breakdown.voice,
        },
        "fired_rules": breakdown.fired_rules,
        "reasons": breakdown.reasons,
        "recommended_actions": actions,
        "voice_spoof_prob": spoof_prob,
    }


@router.get("/scenarios")
async def get_scenarios() -> List[Dict[str, Any]]:
    """Get all available fraud scenarios with metadata."""
    return [
        {
            "id": scenario_id,
            "name": s["name"],
            "risk": s["risk"],
            "description": s["description"],
            "duration": s["duration"],
            "caller_number": s.get("caller_number"),
            "claimed_identity": s.get("claimed_identity"),
            "spoof_prob": s.get("spoof_prob"),
        }
        for scenario_id, s in FRAUD_SCENARIOS.items()
    ]


@router.post("/simulate/{scenario_id}")
async def simulate_call(
    scenario_id: str,
    body: Optional[SimulateStartRequest] = Body(default=None),
) -> Dict[str, Any]:
    """Start a simulated call with the given scenario."""
    if scenario_id not in FRAUD_SCENARIOS:
        raise HTTPException(status_code=404, detail="Scenario not found")

    call_sid = f"CA{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}{uuid.uuid4().hex[:6]}"
    speed = body.speed if body else 2.0

    return {
        "call_sid": call_sid,
        "scenario": scenario_id,
        "speed": speed,
        "websocket_path": f"/mock-twilio/stream/{call_sid}",
    }


@router.websocket("/stream/{call_sid}")
async def mock_stream(websocket: WebSocket, call_sid: str):
    """
    Mock Twilio Media Stream WebSocket endpoint.
    Synthesizes 8kHz mu-law media frames, decodes via telephony_codec,
    runs real Trust Judge evaluation on every spoken line, and accepts live
    custom caller speech injections mid-call.
    """
    await websocket.accept()
    stop_requested = asyncio.Event()
    injected_queue: asyncio.Queue[Dict[str, Any]] = asyncio.Queue()

    try:
        start_msg = await websocket.receive_text()
        start_data = json.loads(start_msg)

        scenario_id = start_data.get("scenario", "voice_clone")
        speed = float(start_data.get("speed", 2.0))
        speed = max(0.5, min(8.0, speed))
        scenario = FRAUD_SCENARIOS.get(scenario_id, FRAUD_SCENARIOS["voice_clone"])

        caller_number = start_data.get("caller_number") or scenario.get("caller_number")
        claimed_identity = start_data.get("claimed_identity") or scenario.get("claimed_identity")
        claimed_relationship = start_data.get("claimed_relationship") or scenario.get("claimed_relationship")

        await websocket.send_json({
            "event": "connected",
            "protocol": "Call",
            "version": "2.0.0",
            "caller_number": caller_number,
            "claimed_identity": claimed_identity,
        })

        await websocket.send_json({
            "event": "start",
            "sequenceNumber": "1",
            "start": {
                "streamSid": f"MZ{call_sid}",
                "accountSid": "ACvishwas-sim",
                "callSid": call_sid,
                "tracks": ["inbound"],
                "mediaFormat": {"encoding": "audio/x-mulaw", "sampleRate": 8000, "channels": 1},
            },
            "streamSid": f"MZ{call_sid}",
        })

        # Background receiver for interactive mid-call commands (inject_speech / stop)
        async def _reader():
            try:
                while not stop_requested.is_set():
                    raw = await websocket.receive_text()
                    cmd = json.loads(raw)
                    action = cmd.get("action")
                    if action == "stop":
                        stop_requested.set()
                        break
                    if action == "inject_speech" and cmd.get("text"):
                        await injected_queue.put({
                            "type": "speech",
                            "text": str(cmd["text"]).strip(),
                            "speaker": cmd.get("speaker", "caller"),
                            "injected": True,
                        })
            except WebSocketDisconnect:
                stop_requested.set()
            except Exception:
                stop_requested.set()

        reader_task = asyncio.create_task(_reader())

        sequence = 2
        segments: List[TranscriptSegment] = []
        active_spoof_prob: Optional[float] = None
        loop = asyncio.get_running_loop()
        start_time = loop.time()

        async def _emit_event(evt: Dict[str, Any], sim_time: float):
            nonlocal sequence, active_spoof_prob
            freq = 320.0 if evt.get("type") == "voice_clone_alert" else 220.0
            payload_b64 = _synthesize_mulaw_tone_b64(freq_hz=freq, duration_ms=100)
            # Exercise real telephony_codec 8kHz mu-law -> 16kHz PCM decode
            pcm16_bytes = decode_telephony_chunk(payload_b64, codec="mulaw", input_sample_rate=8000)

            await websocket.send_json({
                "event": "media",
                "sequenceNumber": str(sequence),
                "media": {
                    "track": "inbound",
                    "chunk": str(sequence),
                    "timestamp": str(int(sim_time * 1000)),
                    "payload": payload_b64,
                    "decodedPcmBytes": len(pcm16_bytes),
                },
                "streamSid": f"MZ{call_sid}",
            })
            sequence += 1

            event_out = {**evt, "time": round(sim_time, 1)}
            await websocket.send_json({
                "event": "custom",
                "sequenceNumber": str(sequence),
                "customEvent": event_out,
                "streamSid": f"MZ{call_sid}",
            })
            sequence += 1

            if evt.get("type") == "voice_clone_alert":
                active_spoof_prob = float(evt.get("confidence", 0.85))
            elif evt.get("type") == "speech" and evt.get("text"):
                seg_start = round(max(0.0, sim_time), 2)
                seg_end = round(seg_start + 2.5, 2)
                segments.append(
                    TranscriptSegment(
                        start=seg_start,
                        end=seg_end,
                        speaker=evt.get("speaker", "caller"),
                        text=evt["text"],
                        language="en",
                        is_final=True,
                        confidence=0.96,
                    )
                )

            if segments or active_spoof_prob is not None:
                judge_state = _evaluate_with_trust_judge(
                    call_sid=call_sid,
                    segments=segments,
                    spoof_prob=active_spoof_prob if active_spoof_prob is not None else scenario.get("spoof_prob"),
                    claimed_identity=claimed_identity,
                    caller_number=caller_number,
                    claimed_relationship=claimed_relationship,
                )
                await websocket.send_json({
                    "event": "trust_update",
                    "sequenceNumber": str(sequence),
                    "data": judge_state,
                    "streamSid": f"MZ{call_sid}",
                })
                sequence += 1

        # Play scripted events while draining any interactive user-injected lines
        for evt in scenario["events"]:
            if stop_requested.is_set():
                break
            target_real_t = evt["time"] / speed
            while True:
                if stop_requested.is_set():
                    break
                # Drain any injected speech immediately
                while not injected_queue.empty():
                    inj = await injected_queue.get()
                    sim_now = (loop.time() - start_time) * speed
                    await _emit_event(inj, sim_now)

                remaining = target_real_t - (loop.time() - start_time)
                if remaining <= 0:
                    break
                await asyncio.sleep(min(0.15, remaining))

            if stop_requested.is_set():
                break
            await _emit_event(evt, float(evt["time"]))

        # Keep listening briefly (2s) after last scripted line for final injections, then emit final score
        if not stop_requested.is_set():
            while not injected_queue.empty():
                inj = await injected_queue.get()
                sim_now = (loop.time() - start_time) * speed
                await _emit_event(inj, sim_now)

            final_judge = _evaluate_with_trust_judge(
                call_sid=call_sid,
                segments=segments,
                spoof_prob=active_spoof_prob if active_spoof_prob is not None else scenario.get("spoof_prob"),
                claimed_identity=claimed_identity,
                caller_number=caller_number,
                claimed_relationship=claimed_relationship,
            )
            await websocket.send_json({
                "event": "custom",
                "sequenceNumber": str(sequence),
                "customEvent": {
                    "type": "final_score",
                    "time": round((loop.time() - start_time) * speed, 1),
                    "risk": final_judge["level"],
                    "score": round(final_judge["score"] / 100.0, 2),
                    "raw_score": final_judge["score"],
                },
                "streamSid": f"MZ{call_sid}",
            })
            sequence += 1

            await websocket.send_json({
                "event": "stop",
                "sequenceNumber": str(sequence),
                "stop": {"accountSid": "ACvishwas-sim", "callSid": call_sid},
                "streamSid": f"MZ{call_sid}",
            })

        stop_requested.set()
        reader_task.cancel()
    except WebSocketDisconnect:
        logger.info(f"Mock Twilio WebSocket disconnected for {call_sid}")
    except Exception as e:
        logger.error(f"Error in mock stream {call_sid}: {e}", exc_info=True)
        try:
            await websocket.close()
        except Exception:
            pass
