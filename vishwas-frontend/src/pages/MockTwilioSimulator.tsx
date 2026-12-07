import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FlaskConical,
  Phone,
  Play,
  Radio,
  RefreshCw,
  Send,
  Shield,
  ShieldAlert,
  Square,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react'

const API_BASE = import.meta.env.VITE_API_URL || '/api/v1'

function buildWsUrl(wsPath: string): string {
  const loc = window.location
  const wsProto = loc.protocol === 'https:' ? 'wss:' : 'ws:'
  if (API_BASE.startsWith('http')) {
    const cleanBase = API_BASE.replace(/^https?:\/\//, '').replace(/\/$/, '')
    return `${wsProto}//${cleanBase}${wsPath}`
  }
  const prefix = API_BASE.replace(/\/$/, '')
  return `${wsProto}//${loc.host}${prefix}${wsPath}`
}

function mulawToLinear(uVal: number): number {
  const u = ~uVal & 0xff
  const sign = u & 0x80
  const exponent = (u >> 4) & 0x07
  const mantissa = u & 0x0f
  let sample = ((mantissa << 3) + 0x84) << exponent
  sample -= 0x84
  return (sign ? -sample : sample) / 32768
}

interface Scenario {
  id: string
  name: string
  risk: string
  description: string
  duration: number
  caller_number?: string
  claimed_identity?: string
  spoof_prob?: number
}

interface CallEvent {
  time: number
  type: string
  text?: string
  speaker?: string
  message?: string
  confidence?: number
  method?: string
  explanation?: string
  injected?: boolean
  [key: string]: unknown
}

interface TrustState {
  score: number
  level: string
  category_scores: Record<string, number>
  fired_rules: string[]
  reasons: string[]
  recommended_actions: string[]
  voice_spoof_prob?: number | null
}

const QUICK_INJECTS = [
  'Share your 6-digit OTP code right now.',
  'Download AnyDesk immediately so we can verify your bank account.',
  'Police will arrest you unless you transfer 50000 rupees urgently.',
  'Do not tell anyone, keep this secret.',
]

const CATEGORY_CAPS: Record<string, { label: string; max: number }> = {
  identity: { label: 'Identity Impersonation', max: 25 },
  request: { label: 'Sensitive Request', max: 30 },
  behavior: { label: 'Urgency & Coercion', max: 20 },
  channel: { label: 'Channel / Number', max: 15 },
  voice: { label: 'Voice Anti-Spoof', max: 10 },
}

const MockTwilioSimulator: React.FC = () => {
  const [scenarios, setScenarios] = useState<Scenario[]>([])
  const [selectedScenario, setSelectedScenario] = useState<string>('')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadingScenarios, setLoadingScenarios] = useState(true)
  const [speed, setSpeed] = useState<number>(2)
  const [speakAudio, setSpeakAudio] = useState<boolean>(true)

  const [isRunning, setIsRunning] = useState(false)
  const [callSid, setCallSid] = useState<string | null>(null)
  const [currentTime, setCurrentTime] = useState(0)
  const [events, setEvents] = useState<CallEvent[]>([])
  const [mediaPackets, setMediaPackets] = useState(0)
  const [voiceCloneAlert, setVoiceCloneAlert] = useState<CallEvent | null>(null)
  const [trustState, setTrustState] = useState<TrustState | null>(null)
  const [finalSummary, setFinalSummary] = useState<{ score: number; risk: string } | null>(null)
  const [customSpeech, setCustomSpeech] = useState('')

  const wsRef = useRef<WebSocket | null>(null)
  const timerRef = useRef<number | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const waveSamplesRef = useRef<number[]>(new Array(160).fill(0))
  const speakAudioRef = useRef(speakAudio)
  speakAudioRef.current = speakAudio

  const speakLine = useCallback((text: string) => {
    if (!speakAudioRef.current || typeof window === 'undefined' || !('speechSynthesis' in window)) return
    try {
      window.speechSynthesis.cancel()
      const utt = new SpeechSynthesisUtterance(text)
      utt.rate = 1.05
      utt.pitch = 0.96
      window.speechSynthesis.speak(utt)
    } catch {
      // Ignore TTS errors
    }
  }, [])

  const playAlertBeep = useCallback(() => {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const ctx = new AudioCtx()
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(840, ctx.currentTime)
      osc.frequency.setValueAtTime(1020, ctx.currentTime + 0.12)
      gain.gain.setValueAtTime(0.07, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start()
      osc.stop(ctx.currentTime + 0.31)
      setTimeout(() => ctx.close().catch(() => {}), 450)
    } catch {
      // Ignore autoplay errors
    }
  }, [])

  const drawWave = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const w = canvas.width
    const h = canvas.height
    const data = waveSamplesRef.current

    ctx.fillStyle = '#090D16'
    ctx.fillRect(0, 0, w, h)

    ctx.strokeStyle = 'rgba(255,255,255,0.06)'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(0, h / 2)
    ctx.lineTo(w, h / 2)
    ctx.stroke()

    ctx.strokeStyle = isRunning ? '#10B981' : '#475569'
    ctx.lineWidth = 2
    ctx.beginPath()
    const step = w / Math.max(1, data.length - 1)
    for (let i = 0; i < data.length; i++) {
      const x = i * step
      const y = h / 2 + data[i] * (h * 0.42)
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.stroke()
  }, [isRunning])

  useEffect(() => {
    drawWave()
  }, [drawWave, mediaPackets])

  const fetchScenarios = useCallback(async () => {
    setLoadingScenarios(true)
    setLoadError(null)
    try {
      const response = await fetch(`${API_BASE}/mock-twilio/scenarios`)
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
      const data: Scenario[] = await response.json()
      setScenarios(data)
      if (data.length > 0) {
        setSelectedScenario((prev) => prev || data[0].id)
      }
    } catch (error) {
      console.error('Failed to fetch scenarios:', error)
      setLoadError('Could not load simulation scenarios. Check that the backend API is running.')
    } finally {
      setLoadingScenarios(false)
    }
  }, [])

  const stopSimulation = useCallback(() => {
    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ action: 'stop' }))
        }
        wsRef.current.close()
      } catch {
        // Ignore
      }
      wsRef.current = null
    }
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }
    setIsRunning(false)
  }, [])

  useEffect(() => {
    void fetchScenarios()
    return () => {
      stopSimulation()
    }
  }, [fetchScenarios, stopSimulation])

  async function startSimulation() {
    if (!selectedScenario) return
    setLoadError(null)

    try {
      const response = await fetch(`${API_BASE}/mock-twilio/simulate/${selectedScenario}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ speed }),
      })
      if (!response.ok) {
        throw new Error(`Failed to start simulation (HTTP ${response.status})`)
      }
      const data = await response.json()

      setIsRunning(true)
      setCallSid(data.call_sid)
      setEvents([])
      setCurrentTime(0)
      setMediaPackets(0)
      setVoiceCloneAlert(null)
      setTrustState(null)
      setFinalSummary(null)

      const wsUrl = buildWsUrl(data.websocket_path || `/mock-twilio/stream/${data.call_sid}`)
      const ws = new WebSocket(wsUrl)
      wsRef.current = ws

      ws.onopen = () => {
        ws.send(JSON.stringify({ scenario: selectedScenario, speed }))
      }

      ws.onmessage = (evt) => {
        const message = JSON.parse(evt.data)

        if (message.event === 'media' && message.media?.payload) {
          setMediaPackets((p) => p + 1)
          try {
            const bin = atob(message.media.payload)
            const samples: number[] = []
            const stride = Math.max(1, Math.floor(bin.length / 160))
            for (let i = 0; i < bin.length; i += stride) {
              samples.push(mulawToLinear(bin.charCodeAt(i)))
            }
            waveSamplesRef.current = samples
          } catch {
            // Ignore malformed decode
          }
        } else if (message.event === 'custom' && message.customEvent) {
          const ce: CallEvent = message.customEvent
          setEvents((prev) => [...prev, ce])

          if (ce.type === 'speech' && ce.text) {
            speakLine(ce.text)
          } else if (ce.type === 'voice_clone_alert') {
            setVoiceCloneAlert(ce)
            playAlertBeep()
          } else if (ce.type === 'final_score') {
            setFinalSummary({
              score: typeof ce.raw_score === 'number' ? ce.raw_score : Math.round(Number(ce.score || 0) * 100),
              risk: String(ce.risk || 'LOW'),
            })
          }
        } else if (message.event === 'trust_update' && message.data) {
          setTrustState(message.data)
        } else if (message.event === 'stop') {
          stopSimulation()
        }
      }

      ws.onerror = () => {
        setLoadError('WebSocket connection error during simulation.')
        stopSimulation()
      }

      ws.onclose = () => {
        if (timerRef.current) {
          clearInterval(timerRef.current)
          timerRef.current = null
        }
        setIsRunning(false)
      }

      const startMs = Date.now()
      timerRef.current = window.setInterval(() => {
        setCurrentTime(Math.floor(((Date.now() - startMs) / 1000) * speed))
      }, 200)
    } catch (error) {
      console.error('Simulation start error:', error)
      setLoadError(error instanceof Error ? error.message : 'Failed to start simulation')
      setIsRunning(false)
    }
  }

  function injectCallerLine(textOverride?: string) {
    const txt = (textOverride ?? customSpeech).trim()
    if (!txt || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return
    wsRef.current.send(JSON.stringify({ action: 'inject_speech', text: txt, speaker: 'caller' }))
    if (!textOverride) setCustomSpeech('')
  }

  function exportSimulationJson() {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            call_sid: callSid,
            scenario: selectedScenario,
            speed,
            events,
            trust_assessment: trustState,
            final_summary: finalSummary,
          },
          null,
          2
        ),
      ],
      { type: 'application/json' }
    )
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `vishwas-mock-sim-${callSid || Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  function getRiskColor(risk: string): string {
    switch (risk.toUpperCase()) {
      case 'CRITICAL':
        return '#EF4444'
      case 'HIGH':
        return '#F97316'
      case 'MEDIUM':
        return '#F59E0B'
      default:
        return '#10B981'
    }
  }

  const selectedScenarioData = scenarios.find((s) => s.id === selectedScenario)

  return (
    <div className="page-content">
      {/* Header */}
      <div className="page-heading">
        <div className="page-heading__icon-wrap" aria-hidden="true">
          <FlaskConical size={20} strokeWidth={1.75} />
        </div>
        <div>
          <h1 className="page-heading__title">Interactive Twilio &amp; Fraud Simulator</h1>
          <p className="page-heading__subtitle">
            Stream 8 kHz μ-law telephony audio packets, run VISHWAS&apos;s real Trust Judge live, and inject custom scam lines mid-call.
          </p>
        </div>
      </div>

      {loadError && (
        <div className="analysis-status analysis-status--error" role="alert">
          <AlertCircle size={16} className="analysis-status__icon" />
          <div className="analysis-status__text" style={{ flex: 1 }}>
            <strong>Simulator Notice:</strong>
            <span> {loadError}</span>
          </div>
          <button type="button" className="btn-ghost btn-ghost--sm" onClick={fetchScenarios}>
            <RefreshCw size={13} /> Retry
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Control Column */}
        <div className="lg:col-span-4 space-y-5">
          <div className="analyse-pipeline-card" style={{ padding: '1.35rem' }}>
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-100">Scenario Setup</h2>
              <button
                type="button"
                onClick={() => setSpeakAudio((s) => !s)}
                className="btn-ghost btn-ghost--sm"
                title="Toggle spoken caller voice synthesis"
              >
                {speakAudio ? <Volume2 size={14} className="text-emerald-400" /> : <VolumeX size={14} />}
                {speakAudio ? 'Voice ON' : 'Muted'}
              </button>
            </div>

            {/* Scenario selector */}
            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-400">Call Scenario</label>
              <select
                value={selectedScenario}
                onChange={(e) => setSelectedScenario(e.target.value)}
                disabled={isRunning || loadingScenarios}
                className="modal-input"
              >
                {scenarios.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            {selectedScenarioData && (
              <div
                className="p-3.5 rounded-xl border space-y-2"
                style={{
                  borderColor: `${getRiskColor(selectedScenarioData.risk)}45`,
                  backgroundColor: `${getRiskColor(selectedScenarioData.risk)}12`,
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-[11px] font-bold px-2 py-0.5 rounded-full border"
                    style={{
                      color: getRiskColor(selectedScenarioData.risk),
                      borderColor: `${getRiskColor(selectedScenarioData.risk)}55`,
                    }}
                  >
                    EXPECTED: {selectedScenarioData.risk}
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">
                    ~{Math.round(selectedScenarioData.duration / speed)}s @ {speed}x
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">{selectedScenarioData.description}</p>
                <div className="text-[11px] font-mono text-slate-400 pt-1 border-t border-white/10">
                  <div>Caller: {selectedScenarioData.caller_number || 'Unknown'}</div>
                  <div>Claimed: {selectedScenarioData.claimed_identity || 'Unverified'}</div>
                </div>
              </div>
            )}

            {/* Playback speed selector */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-400">Stream Speed</label>
              <div className="grid grid-cols-3 gap-2">
                {[1, 2, 4].map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    disabled={isRunning}
                    onClick={() => setSpeed(spd)}
                    className={`py-1.5 rounded-lg text-xs font-mono font-semibold border transition-colors ${
                      speed === spd
                        ? 'bg-emerald-500/15 border-emerald-500 text-emerald-300'
                        : 'bg-[#090D16] border-[#223047] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Zap size={11} style={{ display: 'inline', marginRight: 3 }} />
                    {spd}x
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={isRunning ? stopSimulation : startSimulation}
              disabled={!selectedScenario || loadingScenarios}
              className="btn-primary"
              style={{
                width: '100%',
                justifyContent: 'center',
                background: isRunning ? 'linear-gradient(135deg, #EF4444, #DC2626)' : undefined,
              }}
            >
              {isRunning ? (
                <>
                  <Square size={15} fill="currentColor" />
                  Stop Simulation ({currentTime}s)
                </>
              ) : (
                <>
                  <Play size={15} fill="currentColor" />
                  Start Live Twilio Stream
                </>
              )}
            </button>

            {(events.length > 0 || finalSummary) && (
              <button
                type="button"
                onClick={exportSimulationJson}
                className="btn-ghost"
                style={{ width: '100%', justifyContent: 'center' }}
              >
                <Download size={14} /> Export Simulation Log (.json)
              </button>
            )}
          </div>

          {/* Live Trust Judge Score Card */}
          <div className="analyse-pipeline-card" style={{ padding: '1.35rem' }}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Shield size={14} className="text-emerald-400" />
                Live Trust Judge
              </span>
              <span
                className="text-[11px] font-bold px-2.5 py-0.5 rounded-full border"
                style={{
                  color: getRiskColor(trustState?.level || 'LOW'),
                  borderColor: `${getRiskColor(trustState?.level || 'LOW')}55`,
                  backgroundColor: `${getRiskColor(trustState?.level || 'LOW')}15`,
                }}
              >
                {(trustState?.level || 'STANDBY').toUpperCase()}
              </span>
            </div>

            <div className="flex items-baseline justify-center py-2">
              <span
                className="text-5xl font-black font-mono"
                style={{ color: getRiskColor(trustState?.level || 'LOW') }}
              >
                {trustState ? trustState.score : 0}
              </span>
              <span className="text-slate-500 text-lg ml-1">/100</span>
            </div>

            {(() => {
              const spoofProb = trustState?.voice_spoof_prob
              const hasSpoof = typeof spoofProb === 'number'
              const clonedPct = hasSpoof ? Math.round(spoofProb * 100) : null
              const naturalPct = clonedPct !== null ? Math.max(0, 100 - clonedPct) : null
              const barColor =
                clonedPct === null
                  ? '#64748B'
                  : clonedPct >= 80
                  ? '#EF4444'
                  : clonedPct >= 60
                  ? '#F59E0B'
                  : '#10B981'
              return (
                <div className="p-2.5 rounded-lg bg-[#090D16] border border-[#223047] space-y-1.5 mb-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400 font-medium">Voice Clone Share</span>
                    <span className="font-mono font-semibold" style={{ color: barColor }}>
                      {clonedPct !== null ? `${clonedPct}% Cloned · ${naturalPct}% Natural` : 'Measuring...'}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-slate-900 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${clonedPct ?? 0}%`,
                        backgroundColor: barColor,
                      }}
                    />
                  </div>
                </div>
              )
            })()}

            <div className="space-y-2.5 pt-2 border-t border-[#223047]">
              {Object.entries(CATEGORY_CAPS).map(([key, meta]) => {
                const val = trustState?.category_scores?.[key] ?? 0
                const pct = Math.min(100, Math.round((val / meta.max) * 100))
                return (
                  <div key={key} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-300">{meta.label}</span>
                      <span className="font-mono text-slate-400">
                        {val}/{meta.max}
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-[#090D16] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${pct}%`,
                          backgroundColor: pct >= 70 ? '#EF4444' : pct >= 40 ? '#F59E0B' : '#10B981',
                        }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>

            {trustState && trustState.fired_rules.length > 0 && (
              <div className="pt-2 border-t border-[#223047] space-y-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Fired Rules ({trustState.fired_rules.length})
                </span>
                <div className="flex flex-wrap gap-1">
                  {trustState.fired_rules.map((r) => (
                    <span
                      key={r}
                      className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#090D16] border border-[#223047] text-amber-300"
                    >
                      {r}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Stream & Timeline Column */}
        <div className="lg:col-span-8 space-y-5">
          {voiceCloneAlert && (
            <div
              role="alert"
              className="rounded-xl border-2 border-amber-500/60 bg-amber-950/35 p-4 flex items-start gap-3"
            >
              <ShieldAlert size={22} className="text-amber-400 shrink-0 mt-0.5" />
              <div className="flex-1">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="text-sm font-bold text-amber-300">{voiceCloneAlert.message}</h3>
                  <span className="text-xs font-mono px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-200">
                    {((voiceCloneAlert.confidence || 0) * 100).toFixed(0)}% Confidence · {voiceCloneAlert.method}
                  </span>
                </div>
                <p className="text-xs text-slate-300 mt-1">{voiceCloneAlert.explanation}</p>
              </div>
            </div>
          )}

          {/* 8kHz Mu-Law Media Stream Waveform */}
          <div className="analyse-pipeline-card" style={{ padding: '1.25rem' }}>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Radio size={14} className={isRunning ? 'text-emerald-400 animate-pulse' : 'text-slate-500'} />
                Twilio 8kHz μ-Law Inbound Stream
              </span>
              <span className="text-xs font-mono text-slate-400">
                {callSid ? `${callSid} · ` : ''}
                {mediaPackets} packets decoded
              </span>
            </div>
            <canvas
              ref={canvasRef}
              width={760}
              height={84}
              style={{
                width: '100%',
                height: '84px',
                borderRadius: '8px',
                border: '1px solid var(--color-border)',
                backgroundColor: '#090D16',
              }}
            />
          </div>

          {/* Interactive Mid-Call Speech Injector */}
          <div className="analyse-pipeline-card" style={{ padding: '1.25rem' }}>
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-sm font-semibold text-slate-100">
                Inject Custom Caller Statement (Live Mid-Call Test)
              </span>
              <span className="text-[11px] text-slate-400">
                {isRunning ? 'Stream open — Trust Judge updates immediately' : 'Start stream to inject custom phrases'}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {QUICK_INJECTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={!isRunning}
                  onClick={() => injectCallerLine(q)}
                  className="text-[11px] px-2.5 py-1 rounded-md border border-[#223047] bg-[#090D16] text-slate-300 hover:border-emerald-500/45 disabled:opacity-40"
                >
                  + {q}
                </button>
              ))}
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={customSpeech}
                disabled={!isRunning}
                onChange={(e) => setCustomSpeech(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    injectCallerLine()
                  }
                }}
                placeholder="Type any scam or normal phrase to inject into the live call..."
                className="modal-input"
              />
              <button
                type="button"
                disabled={!isRunning || !customSpeech.trim()}
                onClick={() => injectCallerLine()}
                className="btn-primary"
                style={{ whiteSpace: 'nowrap' }}
              >
                <Send size={14} /> Inject
              </button>
            </div>
          </div>

          {/* Events Timeline */}
          <div className="analyse-pipeline-card" style={{ padding: '1.35rem' }}>
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                <Phone size={17} className="text-emerald-400" />
                Call Events &amp; Speech Timeline
              </h2>
              <span className="text-xs font-mono text-slate-400">{events.length} events</span>
            </div>

            {events.length === 0 ? (
              <div className="py-12 text-center text-slate-400">
                <Radio size={40} className="mx-auto mb-3 opacity-30" />
                <p className="text-sm">
                  {isRunning ? 'Connecting Twilio stream and decoding packets...' : 'Select a scenario and click Start Live Twilio Stream.'}
                </p>
              </div>
            ) : (
              <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                {events.map((event, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-lg bg-[#090D16] border border-[#223047] text-sm"
                  >
                    <div className="flex items-center gap-2.5 mb-1">
                      <span className="px-2 py-0.5 rounded text-[11px] font-mono font-semibold bg-[#101827] border border-[#223047] text-emerald-400">
                        {event.time}s
                      </span>
                      <span className="font-semibold text-slate-100 capitalize text-xs">
                        {event.type.replace(/_/g, ' ')}
                      </span>
                      {event.injected && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          CUSTOM INJECTED
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-300 pl-12">
                      {event.text && <p>&ldquo;{event.text}&rdquo;</p>}
                      {event.message && <p className="text-amber-300 font-medium">{event.message}</p>}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {trustState && trustState.recommended_actions.length > 0 && (
              <div className="mt-4 p-3.5 rounded-xl bg-[#090D16] border border-[#223047] space-y-1.5">
                <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  {trustState.level === 'LOW' ? (
                    <CheckCircle2 size={14} className="text-emerald-400" />
                  ) : (
                    <AlertCircle size={14} className="text-amber-400" />
                  )}
                  Recommended Actions
                </span>
                {trustState.recommended_actions.map((act, i) => (
                  <p key={i} className="text-xs text-slate-400">
                    • {act}
                  </p>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export default MockTwilioSimulator
