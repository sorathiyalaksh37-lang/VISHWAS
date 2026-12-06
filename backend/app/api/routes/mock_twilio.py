"""
Mock Twilio Simulator Routes
Simulates Twilio Media Streams for testing fraud detection
"""
from fastapi import APIRouter, WebSocket, WebSocketDisconnect, HTTPException
from typing import Dict, List
import json
import asyncio
import base64
import os
from datetime import datetime

router = APIRouter(prefix="/mock-twilio", tags=["Mock Twilio"])

# Fraud scenarios with audio patterns
FRAUD_SCENARIOS = {
    "voice_clone": {
        "name": "Voice Clone - CRITICAL",
        "risk": "CRITICAL",
        "description": "AI-generated voice impersonating trusted contact",
        "duration": 45,
        "events": [
            {"time": 2, "type": "speech", "text": "Hi Mom, it's me", "speaker": "caller"},
            {"time": 5, "type": "voice_clone_alert", "message": "🚨 VOICE CLONE DETECTED", "confidence": 0.87, "method": "AASIST", "explanation": "Advanced spoofing detection identified synthetic voice patterns"},
            {"time": 8, "type": "speech", "text": "I'm in trouble and need money urgently", "speaker": "caller"},
            {"time": 12, "type": "urgency_spike", "level": "high"},
            {"time": 15, "type": "speech", "text": "Please wire $5000 to this account", "speaker": "caller"},
            {"time": 20, "type": "fraud_indicator", "category": "urgency", "score": 0.9},
            {"time": 25, "type": "fraud_indicator", "category": "financial_request", "score": 0.95},
            {"time": 30, "type": "speech", "text": "Don't tell anyone, just send it now", "speaker": "caller"},
            {"time": 35, "type": "fraud_indicator", "category": "secrecy", "score": 0.85},
            {"time": 40, "type": "final_score", "risk": "CRITICAL", "score": 0.91}
        ]
    },
    "impersonation": {
        "name": "Authority Impersonation - HIGH",
        "risk": "HIGH",
        "description": "Caller claims to be from government or law enforcement",
        "duration": 40,
        "events": [
            {"time": 2, "type": "speech", "text": "This is Officer Johnson from IRS", "speaker": "caller"},
            {"time": 6, "type": "fraud_indicator", "category": "authority_claim", "score": 0.8},
            {"time": 10, "type": "speech", "text": "You have unpaid taxes and warrant issued", "speaker": "caller"},
            {"time": 15, "type": "threat_detected", "level": "high"},
            {"time": 20, "type": "speech", "text": "Pay immediately or face arrest", "speaker": "caller"},
            {"time": 25, "type": "fraud_indicator", "category": "urgency", "score": 0.85},
            {"time": 30, "type": "fraud_indicator", "category": "threat", "score": 0.9},
            {"time": 35, "type": "final_score", "risk": "HIGH", "score": 0.85}
        ]
    },
    "tech_support": {
        "name": "Tech Support Scam - HIGH",
        "risk": "HIGH",
        "description": "Fake tech support demanding remote access",
        "duration": 50,
        "events": [
            {"time": 2, "type": "speech", "text": "Microsoft security calling about virus", "speaker": "caller"},
            {"time": 7, "type": "fraud_indicator", "category": "authority_claim", "score": 0.75},
            {"time": 12, "type": "speech", "text": "Your computer is infected, we detected it", "speaker": "caller"},
            {"time": 18, "type": "urgency_spike", "level": "medium"},
            {"time": 24, "type": "speech", "text": "Install this remote access software now", "speaker": "caller"},
            {"time": 30, "type": "fraud_indicator", "category": "credential_request", "score": 0.8},
            {"time": 36, "type": "speech", "text": "Give me your banking info to verify", "speaker": "caller"},
            {"time": 42, "type": "fraud_indicator", "category": "financial_info", "score": 0.95},
            {"time": 47, "type": "final_score", "risk": "HIGH", "score": 0.83}
        ]
    },
    "romance": {
        "name": "Romance Scam - MEDIUM",
        "risk": "MEDIUM",
        "description": "Online relationship requesting money",
        "duration": 35,
        "events": [
            {"time": 2, "type": "speech", "text": "Hi sweetheart, I miss you so much", "speaker": "caller"},
            {"time": 8, "type": "speech", "text": "I'm stuck abroad and need help", "speaker": "caller"},
            {"time": 14, "type": "urgency_spike", "level": "medium"},
            {"time": 18, "type": "speech", "text": "Can you send money for plane ticket?", "speaker": "caller"},
            {"time": 24, "type": "fraud_indicator", "category": "financial_request", "score": 0.7},
            {"time": 28, "type": "speech", "text": "I'll pay you back when I get home", "speaker": "caller"},
            {"time": 32, "type": "final_score", "risk": "MEDIUM", "score": 0.68}
        ]
    },
    "investment": {
        "name": "Investment Fraud - MEDIUM",
        "risk": "MEDIUM",
        "description": "Too-good-to-be-true investment opportunity",
        "duration": 38,
        "events": [
            {"time": 2, "type": "speech", "text": "Exclusive crypto investment opportunity", "speaker": "caller"},
            {"time": 7, "type": "fraud_indicator", "category": "investment_pitch", "score": 0.65},
            {"time": 12, "type": "speech", "text": "Guaranteed 500% returns in 3 months", "speaker": "caller"},
            {"time": 18, "type": "unrealistic_promise", "level": "high"},
            {"time": 24, "type": "speech", "text": "Limited time offer, invest now", "speaker": "caller"},
            {"time": 28, "type": "fraud_indicator", "category": "urgency", "score": 0.7},
            {"time": 32, "type": "speech", "text": "Send Bitcoin to secure your spot", "speaker": "caller"},
            {"time": 35, "type": "final_score", "risk": "MEDIUM", "score": 0.72}
        ]
    },
    "legitimate": {
        "name": "Legitimate Call - LOW",
        "risk": "LOW",
        "description": "Normal conversation with no fraud indicators",
        "duration": 30,
        "events": [
            {"time": 2, "type": "speech", "text": "Hi, this is Sarah from the dentist office", "speaker": "caller"},
            {"time": 6, "type": "speech", "text": "Calling to confirm your appointment", "speaker": "user"},
            {"time": 10, "type": "speech", "text": "Yes, tomorrow at 2 PM works for me", "speaker": "user"},
            {"time": 15, "type": "speech", "text": "Great, we'll see you then", "speaker": "caller"},
            {"time": 20, "type": "speech", "text": "Do you need directions to the office?", "speaker": "caller"},
            {"time": 24, "type": "speech", "text": "No, I know where it is, thank you", "speaker": "user"},
            {"time": 28, "type": "final_score", "risk": "LOW", "score": 0.12}
        ]
    }
}

@router.get("/scenarios")
async def get_scenarios() -> List[Dict]:
    """Get all available fraud scenarios"""
    scenarios = []
    for scenario_id, scenario in FRAUD_SCENARIOS.items():
        scenarios.append({
            "id": scenario_id,
            "name": scenario["name"],
            "risk": scenario["risk"],
            "description": scenario["description"],
            "duration": scenario["duration"]
        })
    return scenarios

@router.websocket("/stream/{call_sid}")
async def mock_stream(websocket: WebSocket, call_sid: str):
    """
    Mock Twilio Media Stream WebSocket endpoint
    Simulates real-time audio streaming with fraud events
    """
    await websocket.accept()
    
    try:
        # Wait for start message with scenario selection
        start_msg = await websocket.receive_text()
        start_data = json.loads(start_msg)
        
        scenario_id = start_data.get("scenario", "legitimate")
        scenario = FRAUD_SCENARIOS.get(scenario_id, FRAUD_SCENARIOS["legitimate"])
        
        # Send connected event
        await websocket.send_json({
            "event": "connected",
            "protocol": "Call",
            "version": "1.0.0"
        })
        
        # Send start event
        await websocket.send_json({
            "event": "start",
            "sequenceNumber": "1",
            "start": {
                "streamSid": f"MZ{call_sid}",
                "accountSid": "ACxxxxx",
                "callSid": call_sid,
                "tracks": ["inbound"],
                "mediaFormat": {
                    "encoding": "audio/x-mulaw",
                    "sampleRate": 8000,
                    "channels": 1
                }
            },
            "streamSid": f"MZ{call_sid}"
        })
        
        # Simulate call events
        sequence = 2
        start_time = asyncio.get_event_loop().time()
        
        for event in scenario["events"]:
            # Wait until event time
            elapsed = asyncio.get_event_loop().time() - start_time
            wait_time = event["time"] - elapsed
            if wait_time > 0:
                await asyncio.sleep(wait_time)
            
            # Send media packet (simulated audio)
            await websocket.send_json({
                "event": "media",
                "sequenceNumber": str(sequence),
                "media": {
                    "track": "inbound",
                    "chunk": str(sequence),
                    "timestamp": str(int((asyncio.get_event_loop().time() - start_time) * 1000)),
                    "payload": base64.b64encode(os.urandom(160)).decode()  # Mock audio data
                },
                "streamSid": f"MZ{call_sid}"
            })
            sequence += 1
            
            # Send custom event for fraud detection
            await websocket.send_json({
                "event": "custom",
                "sequenceNumber": str(sequence),
                "customEvent": event,
                "streamSid": f"MZ{call_sid}"
            })
            sequence += 1
            
            await asyncio.sleep(0.1)
        
        # Send stop event
        await websocket.send_json({
            "event": "stop",
            "sequenceNumber": str(sequence),
            "stop": {
                "accountSid": "ACxxxxx",
                "callSid": call_sid
            },
            "streamSid": f"MZ{call_sid}"
        })
        
    except WebSocketDisconnect:
        print(f"WebSocket disconnected for call {call_sid}")
    except Exception as e:
        print(f"Error in mock stream: {e}")
        await websocket.close()

@router.post("/simulate/{scenario_id}")
async def simulate_call(scenario_id: str):
    """
    Start a simulated call with given scenario
    Returns call_sid for WebSocket connection
    """
    if scenario_id not in FRAUD_SCENARIOS:
        raise HTTPException(status_code=404, detail="Scenario not found")
    
    # Generate call SID
    call_sid = f"CA{datetime.now().strftime('%Y%m%d%H%M%S')}"
    
    return {
        "call_sid": call_sid,
        "scenario": scenario_id,
        "websocket_url": f"ws://localhost:8000/api/v1/mock-twilio/stream/{call_sid}"
    }
