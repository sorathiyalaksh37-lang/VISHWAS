import { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import {
  MicVocalIcon,
  MicIcon,
  MicOffIcon,
  AlertCircleIcon,
  CheckCircle2Icon,
  RefreshCwIcon,
  ActivityIcon,
  DownloadIcon,
  FileAudioIcon,
  VideoIcon,
  BarChart3Icon,
  PlayIcon,
  ShieldAlertIcon,
  Volume2Icon,
  FileTextIcon,
  ArrowRightIcon,
} from 'lucide-react'
import { apiClient, type AnalysisReportResponse } from '../services/api'

type Status = 'idle' | 'requesting-mic' | 'listening' | 'analyzing' | 'error'

interface VoiceDetectionPageProps {
  onViewReport?: (callId: string) => void
}

interface ChunkMetric {
  index: number
  startSec: number
  endSec: number
  spoofProb: number | null
  label: string
  confidence: string
  hasSpeech: boolean
}

interface LiveWordEntry {
  word: string
  startSec: number
  endSec: number
  speaker: string
}

interface AnalyzedWord {
  id: string
  word: string
  startSec: number
  endSec: number
  spoofProb: number | null
  isRiskWord: boolean
  speaker: string
}

interface SpeechRecognitionAlternativeLike {
  transcript: string
}

interface SpeechRecognitionResultLike {
  isFinal: boolean
  length: number
  [index: number]: SpeechRecognitionAlternativeLike
}

interface SpeechRecognitionEventLike {
  resultIndex: number
  results: {
    length: number
    [index: number]: SpeechRecognitionResultLike
  }
}

interface SpeechRecognitionLike {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

const CHUNK_SIZE_BYTES = 48000 // Backend expects 48000 bytes (1.5s at 16kHz mono int16)
const SAMPLE_RATE = 16000
const CHANNELS = 1

const RISK_KEYWORDS = new Set([
  'otp', 'pin', 'password', 'cvv', 'bank', 'account', 'transfer', 'wire', 'upi',
  'urgent', 'immediately', 'arrest', 'police', 'cyber', 'customs', 'warrant',
  'anydesk', 'quicksupport', 'teamviewer', 'remote', 'kyc', 'blocked', 'suspended',
  'verify', 'secret', 'escrow', 'rbi', 'tax', 'irs', 'fraud', 'money', 'pay', 'card',
])

function encodeWav(chunks: Int16Array[], sampleRate: number): Blob {
  const totalSamples = chunks.reduce((acc, c) => acc + c.length, 0)
  const buffer = new ArrayBuffer(44 + totalSamples * 2)
  const view = new DataView(buffer)

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i))
    }
  }

  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + totalSamples * 2, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM header size
  view.setUint16(20, 1, true)  // PCM format
  view.setUint16(22, 1, true)  // Mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // Byte rate
  view.setUint16(32, 2, true)  // Block align
  view.setUint16(34, 16, true) // Bits per sample
  writeStr(36, 'data')
  view.setUint32(40, totalSamples * 2, true)

  let offset = 44
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(offset, chunk[i], true)
      offset += 2
    }
  }

  return new Blob([buffer], { type: 'audio/wav' })
}

function downsampleTo16k(input: Float32Array, sourceRate: number): Float32Array {
  if (sourceRate === SAMPLE_RATE) return input
  const ratio = sourceRate / SAMPLE_RATE
  const targetLen = Math.max(1, Math.floor(input.length / ratio))
  const output = new Float32Array(targetLen)
  for (let i = 0; i < targetLen; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.floor((i + 1) * ratio))
    let sum = 0
    let count = 0
    for (let j = start; j < end; j++) {
      sum += input[j]
      count++
    }
    output[i] = count > 0 ? sum / count : input[start] ?? 0
  }
  return output
}

function float32ToInt16(float32Array: Float32Array): Int16Array {
  const int16Array = new Int16Array(float32Array.length)
  for (let i = 0; i < float32Array.length; i++) {
    const s = Math.max(-1, Math.min(1, float32Array[i]))
    int16Array[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return int16Array
}

function formatSec(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = (sec % 60).toFixed(1).padStart(4, '0')
  return `${m.toString().padStart(2, '0')}:${s}`
}

export function VoiceDetectionPage({ onViewReport }: VoiceDetectionPageProps) {
  const [recording, setRecording] = useState(false)
  const [status, setStatus] = useState<Status>('idle')
  const [spoofProb, setSpoofProb] = useState<number | null>(null)
  const [confidence, setConfidence] = useState<string>('')
  const [chunksProcessed, setChunksProcessed] = useState(0)
  const [errorMsg, setErrorMsg] = useState('')
  const [isSpeaking, setIsSpeaking] = useState(false)
  const [silenceDuration, setSilenceDuration] = useState(0)

  // Session recordings & post-call forensic analysis
  const [recordedVideoUrl, setRecordedVideoUrl] = useState<string | null>(null)
  const [recordedAudioUrl, setRecordedAudioUrl] = useState<string | null>(null)
  const [isProcessingMedia, setIsProcessingMedia] = useState(false)
  const [analysisCallId, setAnalysisCallId] = useState<string | null>(null)
  const [analysisStatus, setAnalysisStatus] = useState<string | null>(null)
  const [fullReport, setFullReport] = useState<AnalysisReportResponse | null>(null)
  const [chunkTimeline, setChunkTimeline] = useState<ChunkMetric[]>([])
  const [liveWords, setLiveWords] = useState<LiveWordEntry[]>([])
  const [interimSpeech, setInterimSpeech] = useState('')

  // Mutable refs so audio callbacks & timers never read stale closures
  const sessionIdRef = useRef<string | null>(null)
  const recordingRef = useRef(false)
  const isSpeakingRef = useRef(false)
  const spoofProbRef = useRef<number | null>(null)
  const waveformDataRef = useRef<Float32Array>(new Float32Array(1024))
  const recordedPcmChunksRef = useRef<Int16Array[]>([])
  const chunkCounterRef = useRef(0)
  const hadSpeechInChunkRef = useRef(false)

  const audioContextRef = useRef<AudioContext | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const bufferRef = useRef<Uint8Array>(new Uint8Array(CHUNK_SIZE_BYTES * 2))
  const bufferPositionRef = useRef(0)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const videoPlayerRef = useRef<HTMLVideoElement | null>(null)
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null)

  const animationFrameRef = useRef<number | null>(null)
  const videoDrawIntervalRef = useRef<number | null>(null)
  const silenceCheckIntervalRef = useRef<number | null>(null)
  const lastSpeechTimeRef = useRef<number>(Date.now())
  const recordingStartTimeRef = useRef<number>(0)

  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const recordedChunksRef = useRef<Blob[]>([])
  const speechRecRef = useRef<SpeechRecognitionLike | null>(null)

  // Keep live canvas waveform smooth
  useEffect(() => {
    let active = true
    function drawWaveform() {
      if (!active) return
      const canvas = canvasRef.current
      if (canvas) {
        const ctx = canvas.getContext('2d')
        if (ctx) {
          const width = canvas.width
          const height = canvas.height
          const data = waveformDataRef.current

          ctx.fillStyle = '#0B1220'
          ctx.fillRect(0, 0, width, height)

          // Center baseline
          ctx.strokeStyle = 'rgba(255,255,255,0.06)'
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(0, height / 2)
          ctx.lineTo(width, height / 2)
          ctx.stroke()

          ctx.strokeStyle = recordingRef.current
            ? isSpeakingRef.current
              ? '#10B981'
              : '#3B82F6'
            : '#475569'
          ctx.lineWidth = 2
          ctx.beginPath()

          const sliceWidth = width / Math.max(1, data.length)
          let x = 0
          for (let i = 0; i < data.length; i++) {
            const v = data[i]
            const y = v * (height * 0.42) + height / 2
            if (i === 0) ctx.moveTo(x, y)
            else ctx.lineTo(x, y)
            x += sliceWidth
          }
          ctx.stroke()
        }
      }
      animationFrameRef.current = requestAnimationFrame(drawWaveform)
    }

    animationFrameRef.current = requestAnimationFrame(drawWaveform)
    return () => {
      active = false
      if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current)
    }
  }, [])

  // Keep AudioContext awake & update silence indicator
  useEffect(() => {
    function handleVisibilityChange() {
      if (audioContextRef.current && recordingRef.current && audioContextRef.current.state === 'suspended') {
        audioContextRef.current.resume().catch(() => {})
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)

    if (recording) {
      silenceCheckIntervalRef.current = window.setInterval(() => {
        if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
          audioContextRef.current.resume().catch(() => {})
        }
        const silentFor = Date.now() - lastSpeechTimeRef.current
        setSilenceDuration(Math.floor(silentFor / 1000))
        if (silentFor > 1800) {
          isSpeakingRef.current = false
          setIsSpeaking(false)
        }
      }, 400)
    }

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      if (silenceCheckIntervalRef.current) {
        clearInterval(silenceCheckIntervalRef.current)
        silenceCheckIntervalRef.current = null
      }
    }
  }, [recording])

  // Poll call status & fetch full report once upload completes
  const pollForReport = useCallback(async (callId: string) => {
    setAnalysisStatus('queued')
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((r) => setTimeout(r, 1000))
      const st = await apiClient.getCallStatus(callId)
      if (!st) continue
      setAnalysisStatus(st.status)
      if (st.status === 'completed') {
        const rep = await apiClient.getReport(callId)
        if (rep) {
          setFullReport(rep)
        }
        return
      }
      if (st.status === 'failed') {
        setErrorMsg(st.error || 'Backend analysis failed')
        return
      }
    }
  }, [])

  // Upload WAV audio for complete real forensic analysis (never mock)
  const analyzeWavAudio = useCallback(async (wavBlob: Blob) => {
    try {
      setIsProcessingMedia(true)
      const audioFile = new File([wavBlob], `vishwas-voice-${Date.now()}.wav`, { type: 'audio/wav' })
      const result = await apiClient.uploadRecording(audioFile, { forceReal: true })
      if (result) {
        setAnalysisCallId(result.call_id)
        setStatus('analyzing')
        await pollForReport(result.call_id)
      } else {
        setErrorMsg('Failed to upload recording for forensic analysis.')
      }
    } catch (error) {
      console.error('[Analysis] Error analyzing WAV:', error)
      setErrorMsg('Analysis failed - check backend connection.')
    } finally {
      setIsProcessingMedia(false)
    }
  }, [pollForReport])

  // Start optional browser SpeechRecognition for live word-by-word capture
  function startSpeechRecognition() {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike
      webkitSpeechRecognition?: new () => SpeechRecognitionLike
    }
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition
    if (!SpeechRec) return

    try {
      const rec = new SpeechRec()
      rec.continuous = true
      rec.interimResults = true
      rec.lang = 'en-IN'

      rec.onresult = (event) => {
        let interim = ''
        const nowSec = Math.max(0, (Date.now() - recordingStartTimeRef.current) / 1000)

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i]
          const text = (res[0]?.transcript || '').trim()
          if (!text) continue

          if (res.isFinal) {
            const words = text.split(/\s+/).filter(Boolean)
            const span = Math.max(0.35, words.length * 0.35)
            const startBase = Math.max(0, nowSec - span)
            const step = span / Math.max(1, words.length)

            const entries: LiveWordEntry[] = words.map((w, idx) => ({
              word: w,
              startSec: Number((startBase + idx * step).toFixed(2)),
              endSec: Number((startBase + (idx + 1) * step).toFixed(2)),
              speaker: 'Caller / Mic',
            }))
            setLiveWords((prev) => [...prev, ...entries])
            setInterimSpeech('')
          } else {
            interim += `${text} `
          }
        }
        if (interim) setInterimSpeech(interim.trim())
      }

      rec.onerror = () => {
        // Non-fatal; backend Whisper ASR still runs on stop
      }
      rec.onend = () => {
        if (recordingRef.current && speechRecRef.current) {
          try {
            speechRecRef.current.start()
          } catch {
            // Ignore restart errors
          }
        }
      }

      rec.start()
      speechRecRef.current = rec
    } catch {
      // Ignore if SpeechRecognition unsupported
    }
  }

  function stopSpeechRecognition() {
    if (speechRecRef.current) {
      const rec = speechRecRef.current
      speechRecRef.current = null
      rec.onend = null
      try {
        rec.stop()
      } catch {
        // Ignore
      }
    }
    setInterimSpeech('')
  }

  // Send 1.5s chunk to backend streaming AASIST-L endpoint
  async function sendStreamChunk(chunk: Uint8Array, hadSpeech: boolean) {
    const activeSid = sessionIdRef.current
    if (!activeSid) return

    const idx = chunkCounterRef.current++
    const startSec = idx * 1.5
    const endSec = (idx + 1) * 1.5

    try {
      const blob = new Blob([new Uint8Array(chunk)], { type: 'application/octet-stream' })
      const response = await apiClient.sendVoiceChunk(activeSid, blob)
      if (!response) return

      if (response.spoof_prob !== null && response.spoof_prob !== undefined) {
        spoofProbRef.current = response.spoof_prob
        setSpoofProb(response.spoof_prob)
      }
      setConfidence(response.confidence)
      setChunksProcessed(response.chunks_processed)

      setChunkTimeline((prev) => [
        ...prev,
        {
          index: idx + 1,
          startSec,
          endSec,
          spoofProb: response.spoof_prob,
          label: response.label,
          confidence: response.confidence,
          hasSpeech: hadSpeech,
        },
      ])

      if (response.label !== 'insufficient_data' && recordingRef.current) {
        setStatus('analyzing')
      }
    } catch (error) {
      console.error('Error sending chunk:', error)
      if (error instanceof Error && error.message.includes('404') && recordingRef.current) {
        setStatus('error')
        setErrorMsg('Streaming session expired - please restart listening.')
        await stopRecording()
      }
    }
  }

  // Audio processing callback (uses refs to avoid stale closures)
  function processAudio(rawInput: Float32Array, sourceRate: number) {
    if (!recordingRef.current) return

    const audioData = downsampleTo16k(rawInput, sourceRate)

    // Voice Activity Detection (VAD)
    let energy = 0
    for (let i = 0; i < audioData.length; i++) {
      energy += audioData[i] * audioData[i]
    }
    const rmsEnergy = Math.sqrt(energy / Math.max(1, audioData.length))
    const hasVoice = rmsEnergy > 0.005

    if (hasVoice) {
      hadSpeechInChunkRef.current = true
      isSpeakingRef.current = true
      setIsSpeaking(true)
      lastSpeechTimeRef.current = Date.now()
      setSilenceDuration(0)
    }

    // Update live waveform ref
    waveformDataRef.current = audioData

    // Convert to Int16 PCM and retain for clean WAV export
    const int16Data = float32ToInt16(audioData)
    recordedPcmChunksRef.current.push(int16Data)

    const bytes = new Uint8Array(int16Data.buffer)
    const buffer = bufferRef.current
    let position = bufferPositionRef.current

    for (let i = 0; i < bytes.length; i++) {
      buffer[position++] = bytes[i]
      if (position >= CHUNK_SIZE_BYTES) {
        const chunk = buffer.slice(0, CHUNK_SIZE_BYTES)
        const speechFlag = hadSpeechInChunkRef.current
        hadSpeechInChunkRef.current = false
        bufferPositionRef.current = 0
        position = 0
        void sendStreamChunk(chunk, speechFlag)
      }
    }
    bufferPositionRef.current = position
  }

  // Record 1280x720 canvas + audio into WebM video (uses setInterval so tab switches never freeze video)
  function startVideoRecording(audioStream: MediaStream) {
    try {
      const videoCanvas = document.createElement('canvas')
      videoCanvas.width = 1280
      videoCanvas.height = 720
      const ctx = videoCanvas.getContext('2d', { alpha: false })
      if (!ctx) return

      const paintFrame = () => {
        // Classic slate background
        ctx.fillStyle = '#090D16'
        ctx.fillRect(0, 0, videoCanvas.width, videoCanvas.height)

        // Subtle border frame
        ctx.strokeStyle = '#223047'
        ctx.lineWidth = 4
        ctx.strokeRect(24, 24, videoCanvas.width - 48, videoCanvas.height - 48)

        // Header
        ctx.fillStyle = '#F8FAFC'
        ctx.font = 'bold 38px Inter, Arial, sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText('VISHWAS — Live Voice & Spoof Analysis', videoCanvas.width / 2, 90)

        // Timer + Spoof metric
        const elapsed = Math.floor((Date.now() - recordingStartTimeRef.current) / 1000)
        const mm = Math.floor(elapsed / 60).toString().padStart(2, '0')
        const ss = (elapsed % 60).toString().padStart(2, '0')
        const spoofTxt =
          spoofProbRef.current !== null
            ? `Cloned: ${(spoofProbRef.current * 100).toFixed(1)}% | Natural: ${((1 - spoofProbRef.current) * 100).toFixed(1)}%`
            : 'Voice Clone: Measuring...'

        ctx.fillStyle = '#94A3B8'
        ctx.font = '26px monospace'
        ctx.fillText(`${mm}:${ss}   •   ${spoofTxt}`, videoCanvas.width / 2, 140)

        // Baseline
        const centerY = videoCanvas.height / 2 + 10
        ctx.strokeStyle = 'rgba(255,255,255,0.08)'
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(80, centerY)
        ctx.lineTo(videoCanvas.width - 80, centerY)
        ctx.stroke()

        // Live waveform from ref
        const data = waveformDataRef.current
        ctx.strokeStyle = isSpeakingRef.current ? '#10B981' : '#3B82F6'
        ctx.lineWidth = 3.5
        ctx.beginPath()
        const drawW = videoCanvas.width - 160
        const sliceWidth = drawW / Math.max(1, data.length)
        let x = 80
        for (let i = 0; i < data.length; i++) {
          const y = centerY + data[i] * 210
          if (i === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
          x += sliceWidth
        }
        ctx.stroke()

        // Status dot & label
        ctx.fillStyle = isSpeakingRef.current ? '#10B981' : '#64748B'
        ctx.beginPath()
        ctx.arc(videoCanvas.width / 2 - 120, videoCanvas.height - 92, 10, 0, Math.PI * 2)
        ctx.fill()

        ctx.fillStyle = isSpeakingRef.current ? '#34D399' : '#94A3B8'
        ctx.font = 'bold 26px Inter, Arial, sans-serif'
        ctx.fillText(
          isSpeakingRef.current ? 'Voice Active — Analyzing' : 'Listening for Speech...',
          videoCanvas.width / 2 + 10,
          videoCanvas.height - 83
        )
      }

      paintFrame()
      videoDrawIntervalRef.current = window.setInterval(paintFrame, 33)

      const videoStream = videoCanvas.captureStream(30)
      const combinedStream = new MediaStream([
        ...videoStream.getVideoTracks(),
        ...audioStream.getAudioTracks(),
      ])

      const mimeCandidate = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
        ? 'video/webm;codecs=vp8,opus'
        : 'video/webm'

      const mediaRecorder = new MediaRecorder(combinedStream, {
        mimeType: mimeCandidate,
        videoBitsPerSecond: 2000000,
        audioBitsPerSecond: 128000,
      })

      mediaRecorderRef.current = mediaRecorder
      recordedChunksRef.current = []

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordedChunksRef.current.push(event.data)
      }

      mediaRecorder.onstop = async () => {
        if (videoDrawIntervalRef.current) {
          clearInterval(videoDrawIntervalRef.current)
          videoDrawIntervalRef.current = null
        }

        const videoBlob = new Blob(recordedChunksRef.current, { type: 'video/webm' })
        if (videoBlob.size > 0) {
          setRecordedVideoUrl(URL.createObjectURL(videoBlob))
        }

        const wavBlob = encodeWav(recordedPcmChunksRef.current, SAMPLE_RATE)
        if (wavBlob.size > 44) {
          setRecordedAudioUrl(URL.createObjectURL(wavBlob))
          await analyzeWavAudio(wavBlob)
        }
      }

      mediaRecorder.start(1000)
    } catch (error) {
      console.error('[Video] Failed to start video recording:', error)
    }
  }

  // Start recording
  async function startRecording() {
    try {
      setStatus('requesting-mic')
      setErrorMsg('')
      setSpoofProb(null)
      spoofProbRef.current = null
      setConfidence('')
      setChunksProcessed(0)
      setChunkTimeline([])
      setLiveWords([])
      setInterimSpeech('')
      setFullReport(null)
      setAnalysisCallId(null)
      setAnalysisStatus(null)
      bufferPositionRef.current = 0
      chunkCounterRef.current = 0
      hadSpeechInChunkRef.current = false
      recordedPcmChunksRef.current = []

      if (recordedVideoUrl) URL.revokeObjectURL(recordedVideoUrl)
      if (recordedAudioUrl) URL.revokeObjectURL(recordedAudioUrl)
      setRecordedVideoUrl(null)
      setRecordedAudioUrl(null)

      const session = await apiClient.startVoiceStream()
      if (!session) {
        setStatus('error')
        setErrorMsg('Failed to start session - backend unavailable.')
        return
      }

      sessionIdRef.current = session.session_id

      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: { ideal: CHANNELS },
            echoCancellation: true,
            noiseSuppression: false,
            autoGainControl: true,
          },
        })
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      }

      mediaStreamRef.current = stream
      recordingStartTimeRef.current = Date.now()
      lastSpeechTimeRef.current = Date.now()
      recordingRef.current = true
      setRecording(true)
      setStatus('listening')

      // Use native AudioContext rate and downsample to 16kHz reliably
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const audioContext = new AudioCtx()
      audioContextRef.current = audioContext
      if (audioContext.state === 'suspended') {
        await audioContext.resume()
      }

      const source = audioContext.createMediaStreamSource(stream)
      const processor = audioContext.createScriptProcessor(4096, 1, 1)
      processorRef.current = processor

      processor.onaudioprocess = (e: AudioProcessingEvent) => {
        const inputData = e.inputBuffer.getChannelData(0)
        processAudio(inputData, audioContext.sampleRate)
      }

      source.connect(processor)
      processor.connect(audioContext.destination)

      startVideoRecording(stream)
      startSpeechRecognition()
    } catch (error) {
      recordingRef.current = false
      setRecording(false)
      setStatus('error')
      if (error instanceof Error && error.name === 'NotAllowedError') {
        setErrorMsg('Microphone permission denied. Please allow microphone access and try again.')
      } else if (error instanceof Error && error.name === 'NotFoundError') {
        setErrorMsg('No microphone found. Please connect a microphone and try again.')
      } else {
        setErrorMsg('Failed to access microphone. Check your browser settings.')
      }
    }
  }

  // Stop recording
  async function stopRecording() {
    recordingRef.current = false
    isSpeakingRef.current = false
    setRecording(false)
    setStatus('idle')
    setIsSpeaking(false)
    setSilenceDuration(0)

    stopSpeechRecognition()

    if (videoDrawIntervalRef.current) {
      clearInterval(videoDrawIntervalRef.current)
      videoDrawIntervalRef.current = null
    }

    if (silenceCheckIntervalRef.current) {
      clearInterval(silenceCheckIntervalRef.current)
      silenceCheckIntervalRef.current = null
    }

    // Flush remaining buffered audio if at least 0.5s captured
    if (bufferPositionRef.current > SAMPLE_RATE && sessionIdRef.current) {
      const rem = bufferRef.current.slice(0, bufferPositionRef.current)
      await sendStreamChunk(rem, hadSpeechInChunkRef.current)
    }
    bufferPositionRef.current = 0

    if (processorRef.current) {
      processorRef.current.disconnect()
      processorRef.current = null
    }

    if (audioContextRef.current) {
      await audioContextRef.current.close().catch(() => {})
      audioContextRef.current = null
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop()
    }

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop())
      mediaStreamRef.current = null
    }

    if (sessionIdRef.current) {
      const sid = sessionIdRef.current
      sessionIdRef.current = null
      try {
        await apiClient.deleteVoiceStream(sid)
      } catch {
        // Ignore cleanup error
      }
    }

    waveformDataRef.current = new Float32Array(1024)
  }

  // Cleanup only when truly unmounting
  useEffect(() => {
    return () => {
      if (recordingRef.current) {
        void stopRecording()
      }
    }
  }, [])

  // Seek media players to a specific word/segment timestamp
  function seekToTimestamp(sec: number) {
    if (audioPlayerRef.current) {
      audioPlayerRef.current.currentTime = sec
      audioPlayerRef.current.play().catch(() => {})
    }
    if (videoPlayerRef.current) {
      videoPlayerRef.current.currentTime = sec
    }
  }

  // Correlate every spoken word with its real timestamped voice spoof probability (never mock data)
  const analyzedWords = useMemo<AnalyzedWord[]>(() => {
    const findSpoofAt = (t: number): number | null => {
      const match = chunkTimeline.find((c) => t >= c.startSec && t <= c.endSec)
      if (match && match.spoofProb !== null) return match.spoofProb
      if (
        fullReport?.analysis_mode === 'real' &&
        fullReport?.voice?.spoof_prob !== null &&
        fullReport?.voice?.spoof_prob !== undefined
      ) {
        return fullReport.voice.spoof_prob
      }
      return spoofProb
    }

    const isMockReport =
      fullReport?.analysis_mode === 'mock' || fullReport?.transcript?.is_mock === true

    const segments = !isMockReport ? fullReport?.transcript?.segments : undefined
    if (segments && segments.length > 0) {
      const list: AnalyzedWord[] = []
      segments.forEach((seg, sIdx) => {
        if (seg.words && seg.words.length > 0) {
          seg.words.forEach((wObj, wIdx) => {
            const clean = wObj.word.toLowerCase().replace(/[^a-z0-9]/g, '')
            list.push({
              id: `whisper-${sIdx}-${wIdx}`,
              word: wObj.word,
              startSec: wObj.start,
              endSec: wObj.end,
              spoofProb: findSpoofAt((wObj.start + wObj.end) / 2),
              isRiskWord: RISK_KEYWORDS.has(clean),
              speaker: seg.speaker || 'Caller / Mic',
            })
          })
          return
        }

        const words = seg.text.trim().split(/\s+/).filter(Boolean)
        const duration = Math.max(0.25, seg.end - seg.start)
        const step = duration / Math.max(1, words.length)
        words.forEach((w, wIdx) => {
          const wStart = seg.start + wIdx * step
          const wEnd = wStart + step
          const clean = w.toLowerCase().replace(/[^a-z0-9]/g, '')
          list.push({
            id: `seg-${sIdx}-${wIdx}`,
            word: w,
            startSec: wStart,
            endSec: wEnd,
            spoofProb: findSpoofAt((wStart + wEnd) / 2),
            isRiskWord: RISK_KEYWORDS.has(clean),
            speaker: seg.speaker || 'Caller / Mic',
          })
        })
      })
      return list
    }

    return liveWords.map((lw, idx) => {
      const clean = lw.word.toLowerCase().replace(/[^a-z0-9]/g, '')
      return {
        id: `live-${idx}`,
        word: lw.word,
        startSec: lw.startSec,
        endSec: lw.endSec,
        spoofProb: findSpoofAt((lw.startSec + lw.endSec) / 2),
        isRiskWord: RISK_KEYWORDS.has(clean),
        speaker: lw.speaker,
      }
    })
  }, [fullReport, liveWords, chunkTimeline, spoofProb])

  function downloadJsonReport() {
    const payload = {
      exported_at: new Date().toISOString(),
      call_id: analysisCallId,
      overall_spoof_prob: spoofProb,
      confidence,
      chunks_timeline: chunkTimeline,
      word_voice_analysis: analyzedWords,
      forensic_report: fullReport,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `vishwas-voice-analysis-${analysisCallId || Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  function getSpoofColor(prob: number): string {
    if (prob < 0.35) return '#10B981'
    if (prob < 0.65) return '#F59E0B'
    return '#EF4444'
  }

  return (
    <div className="page-content">
      {/* Header */}
      <div className="page-heading">
        <div className="page-heading__icon-wrap" aria-hidden="true">
          <MicVocalIcon size={20} strokeWidth={1.75} />
        </div>
        <div>
          <h1 className="page-heading__title">Live Voice &amp; Word-by-Word Analysis</h1>
          <p className="page-heading__subtitle">
            Stream live microphone audio (continues across app screen switches), record video &amp; WAV audio, and analyze every spoken word with voice spoof scores.
          </p>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '1.5rem', maxWidth: '980px' }}>
        {/* Live Capture Control Card */}
        <div className="analyse-pipeline-card" style={{ padding: '1.75rem' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
              <span className="text-sm font-medium text-slate-300">Live Microphone Waveform</span>
              {status === 'listening' && (
                <span className="risk-badge badge--medium">
                  <ActivityIcon size={12} /> Listening (Active Across Screens)
                </span>
              )}
              {status === 'analyzing' && (
                <span className="risk-badge badge--low">
                  <CheckCircle2Icon size={12} /> Streaming AASIST-L Analysis
                </span>
              )}
              {status === 'error' && (
                <span className="risk-badge badge--high">
                  <AlertCircleIcon size={12} /> Error
                </span>
              )}
            </div>

            <canvas
              ref={canvasRef}
              width={900}
              height={130}
              style={{
                width: '100%',
                height: '130px',
                borderRadius: '10px',
                border: '1px solid var(--color-border)',
                backgroundColor: '#0B1220',
              }}
              aria-label="Audio waveform visualization"
            />

            <button
              className="btn-primary"
              style={{ justifyContent: 'center', display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '0.8rem' }}
              disabled={status === 'requesting-mic'}
              onClick={recording ? stopRecording : startRecording}
            >
              {status === 'requesting-mic' ? (
                <>
                  <RefreshCwIcon size={16} className="analysis-status__spinner" />
                  Requesting Microphone...
                </>
              ) : recording ? (
                <>
                  <MicOffIcon size={16} />
                  Stop Listening &amp; Generate Full Analysis
                </>
              ) : (
                <>
                  <MicIcon size={16} />
                  Start Listening
                </>
              )}
            </button>

            {errorMsg && (
              <div className="analysis-status analysis-status--error" role="alert">
                <AlertCircleIcon size={16} className="analysis-status__icon" />
                <div className="analysis-status__text">
                  <strong>Notice:</strong>
                  <span> {errorMsg}</span>
                </div>
              </div>
            )}

            {recording && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div
                  className="analysis-status"
                  style={{
                    backgroundColor: isSpeaking ? 'rgba(16, 185, 129, 0.1)' : 'rgba(100, 116, 139, 0.1)',
                    borderColor: isSpeaking ? 'rgba(16, 185, 129, 0.35)' : 'rgba(100, 116, 139, 0.3)',
                  }}
                  role="status"
                >
                  <div
                    style={{
                      width: '10px',
                      height: '10px',
                      borderRadius: '50%',
                      backgroundColor: isSpeaking ? '#10B981' : '#64748B',
                      marginRight: '8px',
                    }}
                  />
                  <div className="analysis-status__text">
                    <strong>{isSpeaking ? 'Voice Detected — Capturing Speech & Tone' : 'Listening — Waiting for Speech'}</strong>
                    {!isSpeaking && silenceDuration > 0 && <span> • Silent {silenceDuration}s</span>}
                    <span> • Keeps running if you switch screens</span>
                  </div>
                </div>

                {(liveWords.length > 0 || interimSpeech) && (
                  <div className="p-3 rounded-lg bg-[#090D16] border border-[#223047] text-xs text-slate-300">
                    <span className="text-emerald-400 font-semibold block mb-1">Live Captured Words:</span>
                    <span>{liveWords.map((w) => w.word).join(' ')} </span>
                    {interimSpeech && <span className="italic text-slate-400">{interimSpeech}</span>}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Real-Time Streaming Spoof Meter + Chunk Timeline */}
        {(recording || chunksProcessed > 0 || spoofProb !== null) && (
          <div className="analyse-pipeline-card" style={{ padding: '1.75rem' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <Volume2Icon size={18} className="text-emerald-400" />
                  <h2 className="text-base font-semibold text-slate-100">Live Voice Clone &amp; Chunk Telemetry</h2>
                </div>
                <span className="text-2xl font-bold font-mono" style={{ color: spoofProb !== null ? getSpoofColor(spoofProb) : '#94A3B8' }}>
                  {spoofProb !== null
                    ? `${(spoofProb * 100).toFixed(1)}% Cloned · ${((1 - spoofProb) * 100).toFixed(1)}% Natural`
                    : 'Measuring...'}
                </span>
              </div>

              <div style={{ width: '100%', height: '10px', backgroundColor: '#0B1220', borderRadius: '999px', overflow: 'hidden', border: '1px solid var(--color-border)' }}>
                <div
                  style={{
                    width: spoofProb !== null ? `${Math.min(100, spoofProb * 100)}%` : '0%',
                    height: '100%',
                    backgroundColor: spoofProb !== null ? getSpoofColor(spoofProb) : '#94A3B8',
                    transition: 'width 300ms ease, background-color 300ms ease',
                  }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '1rem' }}>
                <div>
                  <span className="text-xs text-slate-400 block">Verdict</span>
                  <strong className="text-sm text-slate-100">
                    {spoofProb === null
                      ? 'Listening...'
                      : spoofProb >= 0.80
                      ? 'Synthetic / Cloned Voice'
                      : spoofProb >= 0.60
                      ? 'AI Voice Suspected'
                      : 'Natural Human Voice'}
                  </strong>
                </div>
                <div>
                  <span className="text-xs text-slate-400 block">Confidence</span>
                  <strong className="text-sm text-slate-100 capitalize">{confidence || 'Measuring'}</strong>
                </div>
                <div>
                  <span className="text-xs text-slate-400 block">Chunks Analyzed</span>
                  <strong className="text-sm text-slate-100 font-mono">
                    {chunksProcessed} ({(chunksProcessed * 1.5).toFixed(1)}s)
                  </strong>
                </div>
              </div>

              {chunkTimeline.length > 0 && (
                <div>
                  <span className="text-xs text-slate-400 block mb-2">1.5s Voice Window Timeline:</span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                    {chunkTimeline.map((c) => {
                      const pct = c.spoofProb !== null ? `${(c.spoofProb * 100).toFixed(0)}%` : '—'
                      const col = c.spoofProb !== null ? getSpoofColor(c.spoofProb) : '#64748B'
                      return (
                        <button
                          key={c.index}
                          type="button"
                          onClick={() => seekToTimestamp(c.startSec)}
                          title={`Click to play at ${c.startSec.toFixed(1)}s`}
                          className="px-2.5 py-1 rounded-md text-[11px] font-mono border border-[#223047] bg-[#090D16] hover:border-emerald-500/50"
                          style={{ color: col }}
                        >
                          #{c.index} ({c.startSec.toFixed(1)}s) · {pct}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Recorded Media, Downloads & Word-by-Word Forensic Analysis */}
        {(recordedVideoUrl || recordedAudioUrl) && (
          <div className="analyse-pipeline-card" style={{ padding: '1.75rem' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <CheckCircle2Icon size={20} className="text-emerald-400" />
                  <h3 className="text-lg font-semibold text-slate-100">Recorded Session, Downloads &amp; Analysis</h3>
                </div>
                {analysisStatus && (
                  <span className={`risk-badge ${analysisStatus === 'completed' ? 'badge--low' : 'badge--medium'}`}>
                    Forensic Status: {analysisStatus.toUpperCase()}
                  </span>
                )}
              </div>

              {/* Audio + Video Players */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '1rem' }}>
                {recordedVideoUrl && (
                  <div>
                    <label className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5 mb-2">
                      <VideoIcon size={14} className="text-emerald-400" />
                      Recorded Session Video (Waveform + Live Spoof Overlay)
                    </label>
                    <video
                      ref={videoPlayerRef}
                      src={recordedVideoUrl}
                      controls
                      style={{
                        width: '100%',
                        borderRadius: '10px',
                        border: '1px solid var(--color-border)',
                        backgroundColor: '#090D16',
                      }}
                    />
                  </div>
                )}

                {recordedAudioUrl && (
                  <div className="p-3.5 rounded-xl bg-[#090D16] border border-[#223047]">
                    <label className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5 mb-2">
                      <FileAudioIcon size={14} className="text-emerald-400" />
                      Recorded 16kHz WAV Audio Track
                    </label>
                    <audio ref={audioPlayerRef} src={recordedAudioUrl} controls style={{ width: '100%' }} />
                  </div>
                )}
              </div>

              {/* Download & Action Buttons — ALWAYS available when media exists */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '0.75rem' }}>
                {recordedVideoUrl && (
                  <a
                    href={recordedVideoUrl}
                    download={`vishwas-session-video-${Date.now()}.webm`}
                    className="btn-ghost"
                    style={{ justifyContent: 'center', display: 'flex', alignItems: 'center', gap: 8 }}
                  >
                    <DownloadIcon size={15} />
                    Download Video (.webm)
                  </a>
                )}

                {recordedAudioUrl && (
                  <a
                    href={recordedAudioUrl}
                    download={`vishwas-session-audio-${Date.now()}.wav`}
                    className="btn-ghost"
                    style={{ justifyContent: 'center', display: 'flex', alignItems: 'center', gap: 8 }}
                  >
                    <DownloadIcon size={15} />
                    Download Audio (.wav)
                  </a>
                )}

                <button
                  type="button"
                  onClick={downloadJsonReport}
                  className="btn-ghost"
                  style={{ justifyContent: 'center', display: 'flex', alignItems: 'center', gap: 8 }}
                >
                  <BarChart3Icon size={15} />
                  Download Analysis (.json)
                </button>

                {analysisCallId && onViewReport && (
                  <button
                    type="button"
                    onClick={() => onViewReport(analysisCallId)}
                    className="btn-primary"
                    style={{ justifyContent: 'center', display: 'flex', alignItems: 'center', gap: 8 }}
                  >
                    Full Report <ArrowRightIcon size={15} />
                  </button>
                )}
              </div>

              {isProcessingMedia && (
                <div className="analysis-status" style={{ backgroundColor: 'rgba(16, 185, 129, 0.08)' }}>
                  <RefreshCwIcon size={16} className="analysis-status__spinner" />
                  <div className="analysis-status__text">
                    <strong>Running full speech transcription &amp; Trust Judge analysis...</strong>
                  </div>
                </div>
              )}

              {/* Forensic Verdict Summary */}
              {fullReport && (
                <div className="p-4 rounded-xl bg-[#090D16] border border-[#223047] space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <span className="text-xs uppercase tracking-wider text-slate-400">Trust Judge Verdict</span>
                      <div className="flex items-baseline gap-2 mt-0.5">
                        <span
                          className={`text-3xl font-bold font-mono ${
                            fullReport.level === 'CRITICAL'
                              ? 'text-red-400'
                              : fullReport.level === 'HIGH'
                              ? 'text-orange-400'
                              : fullReport.level === 'MEDIUM'
                              ? 'text-amber-400'
                              : 'text-emerald-400'
                          }`}
                        >
                          {fullReport.score}
                        </span>
                        <span className="text-xs text-slate-400">/ 100 Risk Score</span>
                        <span
                          className={`risk-badge ${
                            fullReport.level === 'CRITICAL'
                              ? 'badge--critical'
                              : fullReport.level === 'HIGH'
                              ? 'badge--high'
                              : fullReport.level === 'MEDIUM'
                              ? 'badge--medium'
                              : 'badge--low'
                          }`}
                        >
                          {fullReport.level}
                        </span>
                      </div>
                    </div>
                    {fullReport.voice?.spoof_prob !== null && fullReport.voice?.spoof_prob !== undefined && (
                      <div className="text-right">
                        <span className="text-xs text-slate-400 block">Voice Clone Analysis</span>
                        <span
                          className="text-sm font-mono font-semibold"
                          style={{ color: getSpoofColor(fullReport.voice.spoof_prob) }}
                        >
                          {(fullReport.voice.spoof_prob * 100).toFixed(1)}% Cloned · {((1 - fullReport.voice.spoof_prob) * 100).toFixed(1)}% Natural
                        </span>
                        <span className="text-[11px] text-slate-400 block">
                          Model: {fullReport.voice.model || 'AASIST-L'}
                        </span>
                      </div>
                    )}
                  </div>

                  {fullReport.reasons.length > 0 && (
                    <div className="space-y-1 pt-2 border-t border-[#223047]">
                      <span className="text-xs font-semibold text-slate-300">Key Findings:</span>
                      {fullReport.reasons.map((r, i) => (
                        <p key={i} className="text-xs text-slate-400">• {r}</p>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Word-by-Word + Voice Synchronization Analysis */}
              <div className="p-4 rounded-xl bg-[#090D16] border border-[#223047] space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-2">
                    <FileTextIcon size={16} className="text-emerald-400" />
                    <h4 className="text-sm font-semibold text-slate-100">
                      Word-by-Word Voice Analysis ({analyzedWords.length} words)
                    </h4>
                  </div>
                  <span className="text-[11px] text-slate-400">
                    Click any word to jump audio playback to that exact voice moment
                  </span>
                </div>

                {analyzedWords.length === 0 ? (
                  <p className="text-xs text-slate-400 italic">
                    {isProcessingMedia
                      ? 'Transcribing speech segments and aligning each word with voice spoof windows...'
                      : 'No spoken words captured in this recording. Speak clearly near the microphone to inspect word-level voice analysis.'}
                  </p>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                    {analyzedWords.map((item) => {
                      const probPct = item.spoofProb !== null ? `${(item.spoofProb * 100).toFixed(0)}%` : '—'
                      const isSynth = item.spoofProb !== null && item.spoofProb >= 0.6
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => seekToTimestamp(item.startSec)}
                          title={`${item.speaker} • ${formatSec(item.startSec)}–${formatSec(item.endSec)} • Voice Spoof: ${probPct}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.35rem',
                            padding: '0.32rem 0.55rem',
                            borderRadius: '7px',
                            border: item.isRiskWord
                              ? '1px solid rgba(239, 68, 68, 0.55)'
                              : isSynth
                              ? '1px solid rgba(245, 158, 11, 0.45)'
                              : '1px solid #223047',
                            backgroundColor: item.isRiskWord
                              ? 'rgba(239, 68, 68, 0.14)'
                              : isSynth
                              ? 'rgba(245, 158, 11, 0.1)'
                              : 'rgba(255, 255, 255, 0.03)',
                            cursor: 'pointer',
                          }}
                        >
                          <PlayIcon size={10} className="text-emerald-400" />
                          <span className="text-xs font-medium text-slate-100">{item.word}</span>
                          {item.isRiskWord && <ShieldAlertIcon size={11} className="text-red-400" />}
                          <span
                            className="text-[10px] font-mono"
                            style={{
                              color: item.spoofProb !== null ? getSpoofColor(item.spoofProb) : '#94A3B8',
                            }}
                          >
                            {formatSec(item.startSec)} · {probPct}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Privacy notice */}
        <aside className="info-card" aria-label="Privacy note">
          <p className="info-card__text">
            <strong>Background &amp; Multi-Screen Listening:</strong> Live voice capture continues smoothly even when you switch VISHWAS screens or browser tabs. Stop listening whenever you are ready to generate downloadable video, WAV audio, and word-by-word voice analysis.
          </p>
        </aside>
      </div>
    </div>
  )
}
