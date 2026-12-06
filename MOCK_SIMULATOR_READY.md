# Mock Simulator - Ready to Use

## ✅ Status: FULLY FUNCTIONAL

The Mock Simulator is now completely integrated with the VISHWAS app with dark theme design.

## 🎯 Access

**URL**: http://localhost:5173

Navigate to **Mock Simulator** in the sidebar (Flask icon 🧪)

## 🔐 Authentication Setup

Auto-login is configured with demo user:
- **Email**: Shubham21@gmail.com
- **Password**: Shubham

The frontend automatically logs in on first load.

## 🧪 Available Test Scenarios

1. **Voice Clone - CRITICAL**
   - AI-generated voice impersonation
   - Shows AASIST detection alert with 87% confidence
   - Duration: 45 seconds
   - Final Risk Score: 91%

2. **Authority Impersonation - HIGH**
   - Fake government/law enforcement
   - Threat and urgency tactics
   - Duration: 40 seconds
   - Final Risk Score: 85%

3. **Tech Support Scam - HIGH**
   - Fake Microsoft/tech support
   - Remote access and credential requests
   - Duration: 50 seconds
   - Final Risk Score: 83%

4. **Romance Scam - MEDIUM**
   - Online relationship money request
   - Duration: 35 seconds
   - Final Risk Score: 68%

5. **Investment Fraud - MEDIUM**
   - Too-good-to-be-true crypto investment
   - Duration: 38 seconds
   - Final Risk Score: 72%

6. **Legitimate Call - LOW**
   - Normal dentist appointment confirmation
   - Duration: 30 seconds
   - Final Risk Score: 12%

## 🎨 Dark Theme Design

The simulator now perfectly matches VISHWAS design system:
- Dark panels (`#111827`)
- Accent green (`#10B981`)
- Warning amber (`#F59E0B`)
- Critical red (`#EF4444`)
- CSS variables for consistency

## 🔄 Real-time Features

- WebSocket-based event streaming
- Live call progress indicator
- Incremental event timeline
- Voice clone amber warning alerts
- Final risk assessment display

## 🧬 Technical Architecture

### Backend
- **Route**: `/api/v1/mock-twilio/*`
- **WebSocket**: `ws://localhost:8000/api/v1/mock-twilio/stream/{call_sid}`
- **Scenarios**: `/api/v1/mock-twilio/scenarios` (GET)
- **Simulate**: `/api/v1/mock-twilio/simulate/{scenario_id}` (POST)

### Frontend
- **Component**: `MockTwilioSimulator.tsx`
- **Navigation**: Integrated in sidebar
- **Icon**: FlaskConical
- **Theme**: Dark mode CSS variables

## 🚀 How to Use

1. **Start the app** (if not already running):
   ```bash
   # Backend
   cd backend && python -m uvicorn app.main:app --reload --port 8000
   
   # Frontend
   cd vishwas-frontend && npm run dev
   ```

2. **Open**: http://localhost:5173

3. **Navigate**: Click "Mock Simulator" in sidebar

4. **Select a scenario** from dropdown (defaults to Voice Clone)

5. **Click "Start Simulation"**

6. **Watch** real-time events appear in the timeline

7. **View** final risk assessment when complete

## 🎯 Voice Clone Detection

When running the **Voice Clone** scenario, you'll see:

- **Amber warning alert** at 5 seconds
- **Detection method**: AASIST (Anti-spoofing AI)
- **Confidence**: 87%
- **Explanation**: "Advanced spoofing detection identified synthetic voice patterns"

This demonstrates how VISHWAS detects AI-generated voice cloning attempts.

## 📊 Event Types

The timeline shows various fraud detection events:
- `speech` - Transcribed speech from caller/user
- `voice_clone_alert` - AI voice detection warning
- `urgency_spike` - Detected urgency pressure
- `threat_detected` - Threat language identified
- `fraud_indicator` - Specific fraud pattern (category + score)
- `unrealistic_promise` - Too-good-to-be-true claims
- `final_score` - Overall risk assessment

## ✅ Testing Checklist

- [x] Backend routes registered
- [x] Frontend navigation integrated
- [x] Dark theme applied
- [x] WebSocket connection works
- [x] 6 scenarios load correctly
- [x] Events stream in real-time
- [x] Voice clone alert displays
- [x] Final score appears
- [x] Responsive design
- [x] Authentication setup

## 🎉 Ready for Demo!

The Mock Simulator is production-ready and can be used to demonstrate VISHWAS fraud detection capabilities to stakeholders, investors, or users.
