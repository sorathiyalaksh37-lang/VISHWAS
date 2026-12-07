import { useState, useEffect, useRef, useCallback } from 'react'
import {
  Activity, AlertTriangle, Bell, BellRing, CheckCircle2, Mic, PhoneCall,
  PhoneIncoming, PhoneOff, Shield, ShieldAlert, Sparkles,
  Radio, Send, Lock, Volume2, Info
} from 'lucide-react'
import { apiClient, type LiveSessionStartRequest, type LiveTranscriptSegment } from '../services/api'

interface LiveAnalysisPageProps {
  onViewReport?: (callId: string) => void
}

type SessionMode = 'webrtc' | 'cellular' | 'non_audio'

interface WSMessage {
  type: string
  session_id?: string
  data?: any
  message?: string
  segment?: LiveTranscriptSegment
}

export function LiveAnalysisPage({ onViewReport }: LiveAnalysisPageProps) {

  // Form / Setup State
  const [mode, setMode] = useState<SessionMode>('non_audio')
  const [audioAuthorized, setAudioAuthorized] = useState(false)
  const [callerNumber, setCallerNumber] = useState('')
  const [claimedIdentity, setClaimedIdentity] = useState('')
  const [claimedRelationship, setClaimedRelationship] = useState('unknown')

  // Live Session State
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [isActive, setIsActive] = useState(false)
  const [connectionStatus, setConnectionStatus] = useState<'idle' | 'connecting' | 'connected' | 'disconnected'>('idle')
  const [connectionError, setConnectionError] = useState<string | null>(null)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)

  // Real-Time Analytics State
  const [currentScore, setCurrentScore] = useState(0)
  const [currentLevel, setCurrentLevel] = useState('LOW')
  const [categoryScores, setCategoryScores] = useState<Record<string, number>>({})
  const [firedRules, setFiredRules] = useState<string[]>([])
  const [reasons, setReasons] = useState<string[]>([])
  const [recommendedActions, setRecommendedActions] = useState<string[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [voiceStatus, setVoiceStatus] = useState('unavailable')
  const [voiceSpoofProb, setVoiceSpoofProb] = useState<number | null>(null)
  const [windowsAnalyzed, setWindowsAnalyzed] = useState(0)

  // Phase 5A: Transcript quality / assessment status
  const [assessmentStatus, setAssessmentStatus] = useState<string | null>(null)
  const [transcriptQuality, setTranscriptQuality] = useState<Record<string, any> | null>(null)

  // Transcript state
  const [segments, setSegments] = useState<LiveTranscriptSegment[]>([])
  const [provisionalText, setProvisionalText] = useState<string | null>(null)
  
  // Voice Activity Detection
  const [isSpeaking, setIsSpeaking] = useState(false)
  const [silenceDuration, setSilenceDuration] = useState(0)

  // Auto-start incoming call listener & notifications
  const [autoListenIncoming, setAutoListenIncoming] = useState(true)
  const [incomingNotice, setIncomingNotice] = useState<string | null>(null)
  const [notifPermission, setNotifPermission] = useState<NotificationPermission>(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'denied'
  )
  const [cloneAlert, setCloneAlert] = useState<{
    prob: number
    severity: 'HIGH' | 'CRITICAL'
    message: string
    timestamp: string
  } | null>(null)

  // Non-audio manual message input
  const [manualText, setManualText] = useState('')
  const [isSubmittingMessage, setIsSubmittingMessage] = useState(false)

  // WebSocket & Audio references
  const wsRef = useRef<WebSocket | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null)
  const audioChunkSeqRef = useRef<number>(0)
  const transcriptEndRef = useRef<HTMLDivElement | null>(null)
  const lastSpeechTimeRef = useRef<number>(Date.now())
  const silenceCheckIntervalRef = useRef<number | null>(null)
  const cloneNotifiedRef = useRef(false)
  const criticalNotifiedRef = useRef(false)

  // Auto scroll transcript
  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [segments, provisionalText])

  // Timer
  useEffect(() => {
    if (isActive) {
      timerRef.current = setInterval(() => setElapsedSeconds(s => s + 1), 1000)
      
      // Silence detection interval
      silenceCheckIntervalRef.current = window.setInterval(() => {
        const silentFor = Date.now() - lastSpeechTimeRef.current
        setSilenceDuration(Math.floor(silentFor / 1000))
        
        if (silentFor > 2000) { // 2 seconds of silence
          setIsSpeaking(false)
        }
      }, 500) // Check twice per second
    } else {
      if (timerRef.current) clearInterval(timerRef.current)
      if (silenceCheckIntervalRef.current) {
        clearInterval(silenceCheckIntervalRef.current)
        silenceCheckIntervalRef.current = null
      }
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      if (silenceCheckIntervalRef.current) {
        clearInterval(silenceCheckIntervalRef.current)
        silenceCheckIntervalRef.current = null
      }
    }
  }, [isActive])

  // Quick preset suspicious statements
  const QUICK_REPORTS = [
    { label: 'Demand OTP/PIN', text: 'Please read me the 6-digit one-time password sent to your mobile.' },
    { label: 'Digital Arrest Threat', text: 'This is the cyber crime department. You are under digital arrest. Stay on this call.' },
    { label: 'Install Remote App', text: 'Kindly download QuickSupport or AnyDesk from the Play Store to verify your account.' },
    { label: 'Immediate Account Block', text: 'Your bank account and debit card are suspended due to unverified KYC.' },
    { label: 'Secret Wire Transfer', text: 'Transfer funds immediately to our RBI safety escrow account for verification.' },
  ]

  // Request desktop notification permission
  async function requestDesktopNotifications() {
    if (typeof window === 'undefined' || !('Notification' in window)) return
    try {
      const perm = await Notification.requestPermission()
      setNotifPermission(perm)
    } catch {
      // Ignore unsupported environments
    }
  }

  // Play subtle two-tone alert chime using Web Audio API
  const playAlertChime = useCallback((isCritical: boolean) => {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const ctx = new AudioCtx()
      const now = ctx.currentTime
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(isCritical ? 880 : 660, now)
      osc.frequency.setValueAtTime(isCritical ? 1046 : 784, now + 0.14)
      gain.gain.setValueAtTime(0.08, now)
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now)
      osc.stop(now + 0.36)
      setTimeout(() => ctx.close().catch(() => {}), 500)
    } catch {
      // Ignore autoplay restrictions
    }
  }, [])

  // Send browser + audible notification when voice clone or critical scam is detected
  const triggerThreatNotification = useCallback((title: string, body: string, isCritical: boolean) => {
    playAlertChime(isCritical)
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(title, { body, tag: isCritical ? 'vishwas-clone-critical' : 'vishwas-alert' })
      } catch {
        // Ignore
      }
    }
  }, [playAlertChime])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopAudioCapture()
      if (wsRef.current) {
        wsRef.current.close()
      }
    }
  }, [])

  // Connect WebSocket
  const connectWebSocket = useCallback((sid: string) => {
    const wsUrl = apiClient.getLiveWebSocketUrl(sid)
    const ws = new WebSocket(wsUrl)
    wsRef.current = ws

    ws.onopen = () => {
      setConnectionStatus('connected')
    }

    ws.onmessage = (event) => {
      try {
        const msg: WSMessage = JSON.parse(event.data)

        if (msg.type === 'auth_ok') {
          // Session confirmed
        } else if (msg.type === 'transcript_partial') {
          if (msg.segment) {
            setProvisionalText(msg.segment.text)
          } else if (msg.data?.segment) {
            setProvisionalText(msg.data.segment.text)
          }
        } else if (msg.type === 'transcript_final') {
          setProvisionalText(null)
          const seg: LiveTranscriptSegment = msg.segment || msg.data?.segment
          if (seg) {
            setSegments(prev => [...prev, seg])
          }
        } else if (msg.type === 'risk_update') {
          const d = msg.data || {}
          const nextScore = d.score ?? 0
          const nextLevel = d.level ?? 'LOW'
          setCurrentScore(nextScore)
          setCurrentLevel(nextLevel)
          if (d.category_scores) setCategoryScores(d.category_scores)
          if (d.fired_rules) setFiredRules(d.fired_rules)
          if (d.reasons) setReasons(d.reasons)
          if (d.recommended_actions) setRecommendedActions(d.recommended_actions)
          if (d.voice_status) setVoiceStatus(d.voice_status)
          if (d.voice_spoof_prob !== undefined) setVoiceSpoofProb(d.voice_spoof_prob)
          // Phase 5A: assessment quality signals
          if (d.assessment_status) setAssessmentStatus(d.assessment_status)
          if (d.transcript_quality) setTranscriptQuality(d.transcript_quality)

          if ((nextLevel === 'CRITICAL' || nextScore >= 75) && !criticalNotifiedRef.current) {
            criticalNotifiedRef.current = true
            triggerThreatNotification(
              'VISHWAS: Critical Scam Risk Detected',
              `Risk score reached ${nextScore}/100 (${nextLevel}). Do not share OTPs or transfer money.`,
              true
            )
          }
        } else if (msg.type === 'voice_update') {
          const d = msg.data || {}
          setVoiceStatus(d.status || 'analyzed')
          if (d.spoof_prob !== undefined) {
            setVoiceSpoofProb(d.spoof_prob)
            if (d.spoof_prob >= 0.6) {
              const severity: 'HIGH' | 'CRITICAL' = d.spoof_prob >= 0.8 ? 'CRITICAL' : 'HIGH'
              const pct = (d.spoof_prob * 100).toFixed(1)
              setCloneAlert({
                prob: d.spoof_prob,
                severity,
                message: `AI Voice Clone Suspected (${pct}% spoof probability via ${d.model || 'AASIST-L'}). Verify caller identity via an independent channel.`,
                timestamp: new Date().toLocaleTimeString(),
              })
              if (!cloneNotifiedRef.current) {
                cloneNotifiedRef.current = true
                triggerThreatNotification(
                  'VISHWAS: AI Voice Clone Alert',
                  `Calibrated spoof probability ${pct}% detected. End call or challenge caller with your safe-word.`,
                  severity === 'CRITICAL'
                )
              }
            }
          }
          if (d.windows_analyzed) setWindowsAnalyzed(d.windows_analyzed)
        } else if (msg.type === 'warning') {
          const text = msg.message || msg.data?.message || 'Warning received'
          setWarnings(prev => Array.from(new Set([...prev, text])))
        }
      } catch (e) {
        console.error('WS parse error:', e)
      }
    }

    ws.onerror = (e) => {
      console.error('WS Error:', e)
    }

    ws.onclose = () => {
      setConnectionStatus('disconnected')
    }
  }, [triggerThreatNotification])

  // Start Session (manual or auto-triggered on incoming call)
  const handleStartSession = useCallback(async (override?: Partial<LiveSessionStartRequest>) => {
    const targetMode = override?.mode ?? mode
    const targetAuthorized = override?.audio_authorized ?? audioAuthorized
    const targetNumber = override?.caller_number ?? (callerNumber.trim() || undefined)
    const targetIdentity = override?.claimed_identity ?? (claimedIdentity.trim() || undefined)
    const targetRel = override?.claimed_relationship ?? claimedRelationship

    setConnectionStatus('connecting')
    setConnectionError(null)
    cloneNotifiedRef.current = false
    criticalNotifiedRef.current = false
    setCloneAlert(null)

    try {
      const res = await apiClient.startLiveSession({
        mode: targetMode,
        audio_authorized: targetAuthorized,
        caller_number: targetNumber,
        claimed_identity: targetIdentity,
        claimed_relationship: targetRel,
      })

      if (!res) {
        setConnectionError('Failed to initialize live session. Please check your backend connection and try again.')
        setConnectionStatus('idle')
        return
      }

      setSessionId(res.session_id)
      setIsActive(true)
      setElapsedSeconds(0)
      setSegments([])
      setProvisionalText(null)
      setCurrentScore(0)
      setCurrentLevel('LOW')
      setFiredRules([])
      setReasons([])
      setWarnings([])
      setVoiceSpoofProb(null)
      setWindowsAnalyzed(0)
      setVoiceStatus(res.audio_authorized ? 'pending' : 'not_authorized')

      // Connect WebSocket
      connectWebSocket(res.session_id)

      // Start WebRTC audio capture if mode requires audio and authorized
      if (targetMode === 'webrtc' && targetAuthorized) {
        await startAudioCapture(res.session_id)
      }
    } catch (err) {
      console.error('Error starting live session:', err)
      setConnectionStatus('idle')
    }
  }, [mode, audioAuthorized, callerNumber, claimedIdentity, claimedRelationship, connectWebSocket])

  // Poll for incoming call events when Auto-Start is armed
  useEffect(() => {
    if (!autoListenIncoming || isActive || connectionStatus === 'connecting') return

    let cancelled = false
    const poll = async () => {
      const signal = await apiClient.pollIncomingCall()
      if (cancelled || !signal) return

      setMode(signal.mode)
      setAudioAuthorized(signal.audio_authorized)
      if (signal.caller_number) setCallerNumber(signal.caller_number)
      if (signal.claimed_identity) setClaimedIdentity(signal.claimed_identity)
      if (signal.claimed_relationship) setClaimedRelationship(signal.claimed_relationship)

      setIncomingNotice(
        `Incoming call from ${signal.claimed_identity || signal.caller_number || 'Unknown'} — auto-starting detection...`
      )
      triggerThreatNotification(
        'VISHWAS: Incoming Call Protection Active',
        `Auto-started ${signal.mode.toUpperCase()} fraud & voice-clone monitoring.`,
        false
      )

      await handleStartSession({
        mode: signal.mode,
        audio_authorized: signal.audio_authorized,
        caller_number: signal.caller_number || undefined,
        claimed_identity: signal.claimed_identity || undefined,
        claimed_relationship: signal.claimed_relationship || 'unknown',
      })
    }

    const intervalId = window.setInterval(poll, 2000)
    return () => {
      cancelled = true
      clearInterval(intervalId)
    }
  }, [autoListenIncoming, isActive, connectionStatus, handleStartSession, triggerThreatNotification])

  // One-click incoming call test trigger
  async function handleSimulateIncomingCall() {
    if (notifPermission === 'default') {
      await requestDesktopNotifications()
    }
    setIncomingNotice('Incoming call signal received — initializing WebRTC & AASIST-L guard...')
    await apiClient.triggerIncomingCall({
      mode: 'webrtc',
      audio_authorized: true,
      caller_number: callerNumber.trim() || '+91 98765 43210',
      claimed_identity: claimedIdentity.trim() || 'Incoming Caller (WebRTC)',
      claimed_relationship: claimedRelationship,
    })
  }

  // WebRTC Audio Streaming (PCM 16-bit 16kHz Mono)
  async function startAudioCapture(_sid: string) {
    try {
      console.log('[Audio] Requesting microphone access...')
      
      // Request microphone with specific constraints for best compatibility
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          sampleRate: { ideal: 16000 },
          channelCount: { ideal: 1 },
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        }
      })
      
      console.log('[Audio] Microphone access granted')
      mediaStreamRef.current = stream

      // Create audio context (may use different sample rate)
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)()
      console.log('[Audio] AudioContext created, sample rate:', audioCtx.sampleRate)
      audioContextRef.current = audioCtx

      const source = audioCtx.createMediaStreamSource(stream)
      
      // Buffer size 4096 = ~256ms chunk at 16kHz (or proportional for other rates)
      const processor = audioCtx.createScriptProcessor(4096, 1, 1)
      scriptProcessorRef.current = processor

      let chunksProcessed = 0
      processor.onaudioprocess = (e) => {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return

        const inputData = e.inputBuffer.getChannelData(0)
        
        // Voice Activity Detection (VAD)
        let energy = 0
        for (let i = 0; i < inputData.length; i++) {
          energy += inputData[i] * inputData[i]
        }
        const rmsEnergy = Math.sqrt(energy / inputData.length)
        const VOICE_THRESHOLD = 0.01
        const hasVoice = rmsEnergy > VOICE_THRESHOLD
        
        if (hasVoice) {
          setIsSpeaking(true)
          lastSpeechTimeRef.current = Date.now()
          setSilenceDuration(0)
        }
        
        // Resample if needed (most browsers use 48kHz, we need 16kHz)
        const targetRate = 16000
        const sourceRate = audioCtx.sampleRate
        let pcm16: Int16Array
        
        if (sourceRate !== targetRate) {
          // Simple downsampling by decimation
          const ratio = sourceRate / targetRate
          const targetLength = Math.floor(inputData.length / ratio)
          const resampled = new Float32Array(targetLength)
          
          for (let i = 0; i < targetLength; i++) {
            resampled[i] = inputData[Math.floor(i * ratio)]
          }
          
          // Convert to 16-bit PCM
          pcm16 = new Int16Array(targetLength)
          for (let i = 0; i < targetLength; i++) {
            const s = Math.max(-1, Math.min(1, resampled[i]))
            pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff
          }
        } else {
          // Convert Float32 to 16-bit PCM directly
          pcm16 = new Int16Array(inputData.length)
          for (let i = 0; i < inputData.length; i++) {
            const s = Math.max(-1, Math.min(1, inputData[i]))
            pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff
          }
        }

        // Pack 16-byte binary header:
        // uint32 sequence_number (4)
        // uint64 timestamp_ms (8)
        // uint16 sample_rate (2)
        // uint8  channel_count (1)
        // uint8  encoding (1)
        audioChunkSeqRef.current++
        const seq = audioChunkSeqRef.current
        const nowMs = BigInt(Date.now())

        const headerBuffer = new ArrayBuffer(16)
        const view = new DataView(headerBuffer)
        view.setUint32(0, seq, true)
        view.setBigUint64(4, nowMs, true)
        view.setUint16(12, targetRate, true)
        view.setUint8(14, 1)
        view.setUint8(15, 0) // PCM_16BIT

        // Combine header + audio
        const combined = new Uint8Array(16 + pcm16.byteLength)
        combined.set(new Uint8Array(headerBuffer), 0)
        combined.set(new Uint8Array(pcm16.buffer), 16)

        wsRef.current.send(combined.buffer)
        
        chunksProcessed++
        if (chunksProcessed % 10 === 0) {
          console.log(`[Audio] Sent ${chunksProcessed} chunks (${(pcm16.byteLength / 1024).toFixed(1)}KB each)`)
        }
      }

      source.connect(processor)
      processor.connect(audioCtx.destination)
      
      console.log('[Audio] Audio capture started successfully')
      
      // Show success notification
      setWarnings(prev => [...prev, 'Microphone active - voice capture started'])
      
    } catch (err) {
      console.error('Microphone capture error:', err)
      
      // Update error state
      setConnectionError(
        'Could not access microphone. Please grant microphone permission and try again. ' +
        'Running in non-audio mode instead.'
      )
      
      // Fallback to non-audio mode
      setMode('non_audio')
      setAudioAuthorized(false)
    }
  }

  function stopAudioCapture() {
    if (scriptProcessorRef.current) {
      scriptProcessorRef.current.disconnect()
      scriptProcessorRef.current = null
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {})
      audioContextRef.current = null
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(t => t.stop())
      mediaStreamRef.current = null
    }
  }

  // Submit manual / non-audio message
  async function handleSubmitMessage(textToSend?: string) {
    const text = textToSend || manualText
    if (!text.trim() || !sessionId) return

    setIsSubmittingMessage(true)
    try {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({
          type: 'submit_message',
          text: text.trim(),
          speaker: 'caller',
          timestamp_s: elapsedSeconds,
        }))
      } else {
        await apiClient.submitLiveMessage(sessionId, {
          text: text.trim(),
          speaker: 'caller',
          timestamp_s: elapsedSeconds,
        })
      }
      setManualText('')
    } catch (e) {
      console.error('Error submitting message:', e)
    } finally {
      setIsSubmittingMessage(false)
    }
  }

  // Stop Session (persists to DB)
  async function handleStopSession() {
    if (!sessionId) return
    stopAudioCapture()
    
    // Reset voice activity states
    setIsSpeaking(false)
    setSilenceDuration(0)
    if (silenceCheckIntervalRef.current) {
      clearInterval(silenceCheckIntervalRef.current)
      silenceCheckIntervalRef.current = null
    }
    
    if (wsRef.current) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'stop' }))
      } catch {}
      wsRef.current.close()
    }

    try {
      const res = await apiClient.stopLiveSession(sessionId)
      setIsActive(false)
      setConnectionStatus('idle')
      setCloneAlert(null)
      setIncomingNotice(null)
      if (res && onViewReport) {
        onViewReport(res.call_id)
      } else {
        alert('Live session concluded and saved to database.')
      }
    } catch (e) {
      console.error('Error stopping session:', e)
      setIsActive(false)
      setConnectionStatus('idle')
    }
  }

  // Cancel Session (discards)
  async function handleCancelSession() {
    if (!sessionId) return
    stopAudioCapture()
    
    // Reset voice activity states
    setIsSpeaking(false)
    setSilenceDuration(0)
    if (silenceCheckIntervalRef.current) {
      clearInterval(silenceCheckIntervalRef.current)
      silenceCheckIntervalRef.current = null
    }
    
    if (wsRef.current) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'cancel' }))
      } catch {}
      wsRef.current.close()
    }
    await apiClient.cancelLiveSession(sessionId)
    setIsActive(false)
    setSessionId(null)
    setConnectionStatus('idle')
    setCloneAlert(null)
    setIncomingNotice(null)
  }

  // Score color helper
  function getScoreColor(score: number): string {
    if (score >= 75) return 'text-red-500'
    if (score >= 50) return 'text-orange-500'
    if (score >= 25) return 'text-amber-500'
    return 'text-emerald-500'
  }

  function formatTime(sec: number): string {
    const m = Math.floor(sec / 60)
    const s = sec % 60
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-6 border-b border-slate-700/60">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-500/10 text-blue-400 border border-blue-500/20">
              <Activity className="w-3.5 h-3.5 mr-1 animate-pulse" />
              Live Telephony & Internet Call Detection
            </span>
          </div>
          <h1 className="text-3xl font-extrabold text-slate-100 tracking-tight mt-1">
            Real-Time Fraud Monitor
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Dual-source scam detection with deterministic Trust Judge scoring, live ASR, and anti-spoof evaluation.
          </p>
        </div>

        {isActive && (
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping" />
              <span className="font-mono text-sm font-semibold text-slate-200">{formatTime(elapsedSeconds)}</span>
            </div>
            <button
              onClick={handleStopSession}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-red-600 hover:bg-red-700 text-white transition-colors shadow-sm"
            >
              <PhoneOff className="w-4 h-4" />
              Conclude Call & View Report
            </button>
            <button
              onClick={handleCancelSession}
              className="px-3 py-2 rounded-lg text-sm font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-colors"
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {/* Main Content */}
      {incomingNotice && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <div className="flex items-center gap-2">
            <PhoneIncoming className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{incomingNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setIncomingNotice(null)}
            className="text-emerald-300/80 hover:text-emerald-100 underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {isActive && cloneAlert && (
        <div
          role="alert"
          className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border px-5 py-4 shadow-lg ${
            cloneAlert.severity === 'CRITICAL'
              ? 'border-red-500/60 bg-red-950/50 text-red-100'
              : 'border-amber-500/50 bg-amber-950/40 text-amber-100'
          }`}
        >
          <div className="flex items-start gap-3">
            <ShieldAlert className={`w-6 h-6 shrink-0 mt-0.5 ${cloneAlert.severity === 'CRITICAL' ? 'text-red-400' : 'text-amber-400'}`} />
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-wide uppercase">
                  Voice Clone Alert ({cloneAlert.severity})
                </span>
                <span className="text-[11px] font-mono opacity-75">{cloneAlert.timestamp}</span>
              </div>
              <p className="text-xs opacity-90 mt-1">{cloneAlert.message}</p>
            </div>
          </div>
          <span className="text-xs font-mono font-bold px-3 py-1 rounded-full bg-black/30 border border-white/10 self-start sm:self-center">
            {(cloneAlert.prob * 100).toFixed(1)}% Spoof
          </span>
        </div>
      )}

      {!isActive ? (
        /* Configuration Setup Panel */
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            {/* Auto-Start Incoming Call Guard Bar */}
            <div className="bg-[#101827] rounded-2xl border border-[#223047] p-5 shadow-xl space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center border shrink-0 ${
                    autoListenIncoming
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                      : 'bg-slate-900 border-slate-700 text-slate-500'
                  }`}>
                    <PhoneIncoming className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold text-slate-100">
                        Auto-Start on Incoming Call
                      </h2>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wider border ${
                        autoListenIncoming
                          ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-400'
                          : 'bg-slate-800 border-slate-700 text-slate-400'
                      }`}>
                        {autoListenIncoming ? 'ARMED' : 'PAUSED'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Automatically starts WebRTC / fraud monitoring when an incoming call webhook or companion signal arrives, and notifies you if a voice clone is detected.
                    </p>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={autoListenIncoming}
                    onChange={(e) => setAutoListenIncoming(e.target.checked)}
                    className="w-4 h-4 rounded accent-emerald-500 cursor-pointer"
                  />
                  <span className="text-xs font-medium text-slate-300">Auto-Listen</span>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800">
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  {notifPermission === 'granted' ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-400">
                      <BellRing className="w-3.5 h-3.5" />
                      Desktop clone notifications enabled
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={requestDesktopNotifications}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-900/70 hover:border-emerald-500/40 text-slate-300 transition-colors"
                    >
                      <Bell className="w-3.5 h-3.5 text-amber-400" />
                      Enable Desktop Notifications
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleSimulateIncomingCall}
                  disabled={!autoListenIncoming || connectionStatus === 'connecting'}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  <PhoneIncoming className="w-3.5 h-3.5" />
                  Simulate Incoming Call
                </button>
              </div>
            </div>

            <div className="bg-[#101827] rounded-2xl border border-[#223047] p-6 backdrop-blur-sm shadow-xl space-y-6">
              <h2 className="text-xl font-semibold text-slate-100 flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-emerald-400" />
                Start a New Live Session
              </h2>

              {/* Mode Selection */}
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-2">
                  Session Mode
                </label>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <button
                    type="button"
                    onClick={() => setMode('non_audio')}
                    className={`p-4 rounded-xl border text-left transition-all ${
                      mode === 'non_audio'
                        ? 'bg-emerald-600/10 border-emerald-500 text-slate-100 shadow-md ring-1 ring-emerald-500/40'
                        : 'bg-slate-900/50 border-slate-700 hover:border-slate-600 text-slate-400'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-slate-200">Non-Audio Companion</span>
                      <Shield className="w-4 h-4 text-emerald-400" />
                    </div>
                    <p className="text-xs text-slate-400">
                      Standard cellular call mode. Report claims or suspicious demands in real time with instant Trust Judge scoring.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMode('webrtc')
                      setAudioAuthorized(true)
                    }}
                    className={`p-4 rounded-xl border text-left transition-all ${
                      mode === 'webrtc'
                        ? 'bg-emerald-600/10 border-emerald-500 text-slate-100 shadow-md ring-1 ring-emerald-500/40'
                        : 'bg-slate-900/50 border-slate-700 hover:border-slate-600 text-slate-400'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-slate-200">WebRTC Internet Call</span>
                      <Mic className="w-4 h-4 text-emerald-400" />
                    </div>
                    <p className="text-xs text-slate-400">
                      Live microphone audio streaming with incremental ASR and AASIST-L voice clone anti-spoof analysis.
                    </p>
                  </button>
                </div>
              </div>

              {/* Consent Toggle */}
              <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-700/80 space-y-3">
                <div className="flex items-start justify-between">
                  <div className="space-y-0.5">
                    <span className="text-sm font-medium text-slate-200 flex items-center gap-1.5">
                      <Lock className="w-4 h-4 text-emerald-400" />
                      Caller Audio Consent Authorization
                    </span>
                    <p className="text-xs text-slate-400">
                      Explicit authorization for synthetic speech and voice clone detection in accordance with privacy laws.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={audioAuthorized}
                    onChange={(e) => setAudioAuthorized(e.target.checked)}
                    className="w-5 h-5 rounded accent-emerald-500 bg-slate-800 border-slate-600 cursor-pointer"
                  />
                </div>
                {!audioAuthorized && mode === 'webrtc' && (
                  <div className="flex items-center gap-2 text-xs text-amber-400 bg-amber-500/10 border border-amber-500/20 px-3 py-2 rounded-lg">
                    <Info className="w-4 h-4 shrink-0" />
                    Caller audio consent not authorized. Voice-clone analysis will be disabled and non-audio detection will run.
                  </div>
                )}
              </div>

              {/* Call Metadata */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Caller Phone Number
                  </label>
                  <input
                    type="text"
                    value={callerNumber}
                    onChange={(e) => setCallerNumber(e.target.value)}
                    placeholder="+91 98765 43210"
                    className="w-full px-3 py-2 rounded-lg bg-slate-900/60 border border-slate-700 text-slate-100 placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Claimed Identity / Organization
                  </label>
                  <input
                    type="text"
                    value={claimedIdentity}
                    onChange={(e) => setClaimedIdentity(e.target.value)}
                    placeholder="e.g. State Bank Officer, Police"
                    className="w-full px-3 py-2 rounded-lg bg-slate-900/60 border border-slate-700 text-slate-100 placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Claimed Relationship
                  </label>
                  <select
                    value={claimedRelationship}
                    onChange={(e) => setClaimedRelationship(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-slate-900/60 border border-slate-700 text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="unknown">Unknown Caller</option>
                    <option value="bank">Bank / Financial Institution</option>
                    <option value="government">Government / Police / Customs</option>
                    <option value="telecom">Telecom / Courier Service</option>
                    <option value="relative">Relative / Family Member</option>
                  </select>
                </div>
              </div>

              {/* Action */}
              <button
                onClick={() => handleStartSession()}
                disabled={connectionStatus === 'connecting'}
                className="w-full py-3.5 rounded-xl font-semibold text-white bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 shadow-lg shadow-emerald-600/20 transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <PhoneCall className="w-5 h-5" />
                {connectionStatus === 'connecting' ? 'Initializing Live Channel...' : 'Start Live Detection Session'}
              </button>

              {/* Connection Error Display */}
              {connectionError && (
                <div className="flex items-start gap-3 text-sm text-red-400 bg-red-500/10 border border-red-500/20 px-4 py-3 rounded-lg">
                  <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-medium">Connection Failed</p>
                    <p className="text-xs text-red-300/80 mt-1">{connectionError}</p>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Info Box */}
          <div className="space-y-6">
            <div className="bg-[#101827] rounded-2xl border border-[#223047] p-6 backdrop-blur-sm shadow-xl space-y-4">
              <h3 className="text-base font-semibold text-slate-200 flex items-center gap-2">
                <Shield className="w-4 h-4 text-emerald-400" />
                VISHWAS Protection Pipeline
              </h3>
              <ul className="text-xs text-slate-400 space-y-3">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>Agents propose. Rules decide.</strong> LLMs extract parameters; authoritative scoring stays strictly deterministic.</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>Hard Floor Safeguards:</strong> Demanding OTP/PIN immediately elevates score to at least 75 (CRITICAL).</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>Auto-Trigger &amp; Clone Alerts:</strong> Incoming call signals auto-arm detection and push browser + sound alerts if spoof probability ≥ 60%.</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>Privacy Preservation:</strong> PII is masked before any LLM evaluation; raw audio is never permanently stored.</span>
                </li>
              </ul>
            </div>

            <div className="bg-[#101827] rounded-2xl border border-[#223047] p-6 backdrop-blur-sm shadow-xl space-y-3">
              <h3 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
                <Mic className="w-4 h-4 text-amber-400" />
                How WebRTC Mode Works
              </h3>
              <ol className="text-xs text-slate-400 space-y-2 list-decimal list-inside leading-relaxed">
                <li><strong>Capture:</strong> Browser WebAudio reads live microphone / VoIP call audio (with consent).</li>
                <li><strong>Resample &amp; Stream:</strong> Audio is downsampled to 16kHz 16-bit PCM and sent in 256ms packets over WebSocket.</li>
                <li><strong>ASR &amp; AASIST-L:</strong> Every 3s audio window is checked for AI voice cloning while Whisper transcribes speech.</li>
                <li><strong>Alert:</strong> If a clone or scam demand appears, Trust Judge updates immediately and triggers a notification.</li>
              </ol>
            </div>
          </div>
        </div>
      ) : (
        /* Active Live Monitoring Dashboard */
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Left Column: Live Gauges & Voice Status */}
          <div className="space-y-6">
            {/* Risk Gauge Card */}
            <div className="bg-slate-800/80 rounded-2xl border border-slate-700/60 p-6 backdrop-blur-sm shadow-xl space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Trust Judge Assessment
                </span>
                <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                  currentLevel === 'CRITICAL' ? 'bg-red-500/10 text-red-400 border-red-500/30' :
                  currentLevel === 'HIGH' ? 'bg-orange-500/10 text-orange-400 border-orange-500/30' :
                  currentLevel === 'MEDIUM' ? 'bg-amber-500/10 text-amber-400 border-amber-500/30' :
                  'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                }`}>
                  {currentLevel} RISK
                </span>
              </div>

              {voiceSpoofProb !== null && (
                <div className={`flex items-center justify-between px-3 py-1.5 rounded-lg border text-xs font-mono ${
                  voiceSpoofProb >= 0.80
                    ? 'bg-red-950/40 border-red-500/40 text-red-300'
                    : voiceSpoofProb >= 0.60
                    ? 'bg-amber-950/40 border-amber-500/40 text-amber-300'
                    : 'bg-emerald-950/30 border-emerald-500/30 text-emerald-300'
                }`}>
                  <span>Voice Clone Share</span>
                  <span className="font-semibold">
                    {(voiceSpoofProb * 100).toFixed(1)}% Cloned · {((1 - voiceSpoofProb) * 100).toFixed(1)}% Natural
                  </span>
                </div>
              )}

              {/* Big Score Display */}
              <div className="flex items-baseline justify-center py-4">
                <span className={`text-6xl font-black tracking-tight ${getScoreColor(currentScore)}`}>
                  {currentScore}
                </span>
                <span className="text-slate-500 text-xl font-medium ml-1">/100</span>
              </div>

              {/* Category Breakdown Bars */}
              <div className="space-y-2 pt-2 border-t border-slate-700/60 text-xs">
                {['identity', 'sensitive_request', 'behavior', 'channel', 'voice'].map((cat) => {
                  const val = categoryScores[cat] || 0
                  const maxCap = cat === 'sensitive_request' ? 30 : cat === 'identity' ? 25 : cat === 'behavior' ? 20 : cat === 'channel' ? 15 : 10
                  const pct = Math.min(100, Math.round((val / maxCap) * 100))
                  return (
                    <div key={cat} className="space-y-1">
                      <div className="flex justify-between text-slate-300">
                        <span className="capitalize">{cat.replace('_', ' ')}</span>
                        <span>{val} / {maxCap}</span>
                      </div>
                      <div className="w-full bg-slate-900 rounded-full h-1.5 overflow-hidden">
                        <div
                          className="bg-blue-500 h-1.5 rounded-full transition-all duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Phase 5A: Transcript Quality Banner */}
            {assessmentStatus && assessmentStatus !== 'complete' && (
              <div className={`rounded-xl border px-4 py-3 text-xs flex items-start gap-3 ${
                assessmentStatus === 'unavailable' ? 'bg-slate-900/60 border-slate-600/50 text-slate-400' :
                assessmentStatus === 'degraded' ? 'bg-amber-950/40 border-amber-600/40 text-amber-300' :
                'bg-blue-950/30 border-blue-700/30 text-blue-300'
              }`}>
                <Info className={`w-4 h-4 mt-0.5 shrink-0 ${
                  assessmentStatus === 'degraded' ? 'text-amber-400' :
                  assessmentStatus === 'unavailable' ? 'text-slate-500' : 'text-blue-400'
                }`} />
                <div className="space-y-1">
                  <div className="font-semibold capitalize">
                    Assessment: {assessmentStatus}
                  </div>
                  {transcriptQuality?.reason && (
                    <div className="opacity-80">{transcriptQuality.reason}</div>
                  )}
                  {transcriptQuality?.revision_count != null && transcriptQuality.revision_count > 0 && (
                    <div className="opacity-60">Revisions: {transcriptQuality.revision_count}</div>
                  )}
                  <div className="opacity-60 mt-0.5">
                    {assessmentStatus === 'degraded'
                      ? 'Evidence reliability limited — verify independently before acting.'
                      : assessmentStatus === 'provisional'
                      ? 'Transcript still stabilising — findings are preliminary.'
                      : 'Transcript unavailable — no evidence can be extracted.'}
                  </div>
                </div>
              </div>
            )}

            {/* Voice Anti-Spoof Status */}
            <div className="bg-slate-800/80 rounded-2xl border border-slate-700/60 p-6 backdrop-blur-sm shadow-xl space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <Volume2 className="w-4 h-4 text-blue-400" />
                  Voice-Clone Analysis
                </span>
                <span className={`px-2 py-0.5 rounded text-xs font-semibold ${
                  voiceStatus === 'analyzed' ? 'bg-emerald-500/10 text-emerald-400' :
                  voiceStatus === 'pending' ? 'bg-blue-500/10 text-blue-400 animate-pulse' :
                  'bg-slate-700/50 text-slate-400'
                }`}>
                  {voiceStatus}
                </span>
              </div>

              {voiceStatus === 'not_authorized' ? (
                <p className="text-xs text-slate-400">
                  Caller audio consent is not authorized for this session. Anti-spoofing is disabled per privacy rules.
                </p>
              ) : voiceStatus === 'unavailable' ? (
                <p className="text-xs text-slate-400">
                  Voice anti-spoof model is unavailable or in non-audio companion mode.
                </p>
              ) : (
                <div className="space-y-3">
                  <div>
                    <div className="flex justify-between text-xs text-slate-300 mb-1">
                      <span>Voice Cloned vs. Natural</span>
                      <span className="font-mono font-semibold">
                        {voiceSpoofProb !== null
                          ? `${(voiceSpoofProb * 100).toFixed(1)}% Cloned · ${((1 - voiceSpoofProb) * 100).toFixed(1)}% Natural`
                          : 'Measuring...'}
                      </span>
                    </div>
                    <div className="w-full bg-slate-900 rounded-full h-2 overflow-hidden">
                      <div
                        className={`h-2 rounded-full transition-all duration-500 ${
                          (voiceSpoofProb ?? 0) >= 0.80 ? 'bg-red-500' :
                          (voiceSpoofProb ?? 0) >= 0.60 ? 'bg-amber-500' : 'bg-emerald-500'
                        }`}
                        style={{ width: `${Math.min(100, Math.round((voiceSpoofProb ?? 0) * 100))}%` }}
                      />
                    </div>
                  </div>
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Windows Evaluated: {windowsAnalyzed}</span>
                    <span>
                      {voiceSpoofProb === null
                        ? 'Model: AASIST-L Calibrated'
                        : voiceSpoofProb >= 0.80
                        ? 'Verdict: Synthetic / Cloned'
                        : voiceSpoofProb >= 0.60
                        ? 'Verdict: Suspicious Clone'
                        : 'Verdict: Natural Human'}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Warnings & Recommendations */}
            {(warnings.length > 0 || recommendedActions.length > 0) && (
              <div className="bg-slate-800/80 rounded-2xl border border-red-500/30 p-5 space-y-3 bg-red-950/20">
                <div className="flex items-center gap-2 text-red-400 font-semibold text-xs uppercase tracking-wider">
                  <AlertTriangle className="w-4 h-4 text-red-400" />
                  Urgent Warnings & Guidance
                </div>
                {warnings.map((w, idx) => (
                  <div key={idx} className="text-xs text-red-300 font-medium bg-red-900/30 p-2.5 rounded-lg border border-red-800/50">
                    {w}
                  </div>
                ))}
                {recommendedActions.map((act, idx) => (
                  <div key={idx} className="text-xs text-slate-300 flex items-start gap-1.5">
                    <span className="text-amber-400 font-bold">•</span>
                    <span>{act}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right Column: Live Transcript & Non-Audio Fast Reporter */}
          <div className="lg:col-span-2 space-y-6">
            {/* Live Streaming Transcript Card */}
            <div className="bg-slate-800/80 rounded-2xl border border-slate-700/60 p-6 backdrop-blur-sm shadow-xl flex flex-col h-[420px]">
              <div className="flex items-center justify-between pb-3 border-b border-slate-700/60 mb-3">
                <div className="flex items-center gap-2">
                  <Radio className="w-4 h-4 text-emerald-400 animate-pulse" />
                  <span className="text-sm font-semibold text-slate-200">
                    Live Call Stream & Transcript
                  </span>
                </div>
                <span className="text-xs text-slate-400 font-mono">
                  {segments.length} segment(s)
                </span>
              </div>

              {/* Voice Activity Indicator */}
              {isActive && mode === 'webrtc' && (
                <div 
                  className="mb-3 p-2 rounded-lg flex items-center gap-2 text-xs font-medium transition-all"
                  style={{
                    backgroundColor: isSpeaking ? 'rgba(16, 185, 129, 0.1)' : 'rgba(100, 116, 139, 0.1)',
                    borderLeft: isSpeaking ? '3px solid #10b981' : '3px solid #64748b',
                  }}
                >
                  <div 
                    style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      backgroundColor: isSpeaking ? '#10b981' : '#64748b',
                      animation: isSpeaking ? 'pulse 1.5s ease-in-out infinite' : 'none',
                    }}
                  />
                  <span style={{ color: isSpeaking ? '#10b981' : '#94a3b8' }}>
                    {isSpeaking ? '🎤 Voice Detected' : '🔇 No Speech'}
                    {!isSpeaking && silenceDuration > 0 && ` • ${silenceDuration}s silent`}
                  </span>
                </div>
              )}

              {/* Scrollable transcript area */}
              <div className="flex-1 overflow-y-auto space-y-3 pr-2 scrollbar-thin scrollbar-thumb-slate-700">
                {segments.length === 0 && !provisionalText && (
                  <div className="h-full flex flex-col items-center justify-center text-slate-500 text-sm italic">
                    <Activity className="w-8 h-8 mb-2 opacity-40 animate-pulse" />
                    Listening for incoming call statements...
                  </div>
                )}

                {segments.map((seg, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-xl bg-slate-900/60 border border-slate-700/60 text-slate-200 text-sm space-y-1"
                  >
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span className="font-semibold text-blue-400 capitalize">
                        {seg.speaker}
                      </span>
                      <span>{seg.start.toFixed(1)}s - {seg.end.toFixed(1)}s</span>
                    </div>
                    <p className="leading-relaxed">{seg.text}</p>
                  </div>
                ))}

                {/* Provisional Interim Segment */}
                {provisionalText && (
                  <div className="p-3 rounded-xl bg-blue-950/30 border border-blue-500/40 text-blue-200 text-sm space-y-1 animate-pulse">
                    <div className="flex items-center justify-between text-xs text-blue-400">
                      <span className="font-semibold flex items-center gap-1">
                        <Activity className="w-3 h-3 animate-spin" />
                        Transcribing (Provisional)...
                      </span>
                    </div>
                    <p className="italic leading-relaxed">{provisionalText}</p>
                  </div>
                )}
                <div ref={transcriptEndRef} />
              </div>
            </div>

            {/* Non-Audio Fast Reporter / Companion Input */}
            <div className="bg-slate-800/80 rounded-2xl border border-slate-700/60 p-6 backdrop-blur-sm shadow-xl space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-200 flex items-center gap-2">
                  <Send className="w-4 h-4 text-blue-400" />
                  Companion Report: Submit Caller Statement
                </span>
                <span className="text-xs text-slate-400">Updates Trust Judge immediately</span>
              </div>

              {/* Quick Preset Buttons */}
              <div className="flex flex-wrap gap-2">
                {QUICK_REPORTS.map((qr, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleSubmitMessage(qr.text)}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-700 text-slate-300 border border-slate-700/80 hover:border-blue-500/50 transition-colors"
                  >
                    {qr.label}
                  </button>
                ))}
              </div>

              {/* Custom input */}
              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualText}
                  onChange={(e) => setManualText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      handleSubmitMessage()
                    }
                  }}
                  placeholder="Type or paste what the caller is saying right now..."
                  className="flex-1 px-4 py-2.5 rounded-xl bg-slate-900/70 border border-slate-700 text-slate-100 placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="button"
                  onClick={() => handleSubmitMessage()}
                  disabled={isSubmittingMessage || !manualText.trim()}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium text-sm transition-colors flex items-center gap-1.5 shadow-sm"
                >
                  <Send className="w-4 h-4" />
                  Report
                </button>
              </div>
            </div>

            {/* Fired Rules & Reasons summary */}
            {firedRules.length > 0 && (
              <div className="bg-slate-800/80 rounded-2xl border border-slate-700/60 p-5 space-y-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Fired Deterministic Rules ({firedRules.length})
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {firedRules.map((r, idx) => (
                    <span
                      key={idx}
                      className="px-2.5 py-1 rounded text-xs font-mono font-medium bg-slate-900 border border-slate-700 text-amber-300"
                    >
                      {r}
                    </span>
                  ))}
                </div>
                {reasons.length > 0 && (
                  <div className="pt-2 border-t border-slate-700/60 space-y-1">
                    <span className="text-[11px] font-semibold text-slate-400 uppercase">Detection Rationale:</span>
                    {reasons.map((rsn, idx) => (
                      <p key={idx} className="text-xs text-slate-300">• {rsn}</p>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
