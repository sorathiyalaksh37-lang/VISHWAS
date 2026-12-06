import { useState, useRef, useEffect } from 'react'
import {
  MicVocalIcon,
  MicIcon,
  MicOffIcon,
  AlertCircleIcon,
  CheckCircle2Icon,
  RefreshCwIcon,
  ActivityIcon,
} from 'lucide-react'
import { apiClient } from '../services/api'

type Status = 'idle' | 'requesting-mic' | 'listening' | 'analyzing' | 'error'

const CHUNK_SIZE_BYTES = 48000 // Backend expects 48000 bytes (~1.5s at 16kHz mono int16)
const SAMPLE_RATE = 16000
const CHANNELS = 1

export function VoiceDetectionPage() {
  const [recording, setRecording] = useState(false)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [status, setStatus] = useState<Status>('idle')
  const [spoofProb, setSpoofProb] = useState<number | null>(null)
  const [confidence, setConfidence] = useState<string>('')
  const [chunksProcessed, setChunksProcessed] = useState(0)
  const [errorMsg, setErrorMsg] = useState('')
  const [waveformData, setWaveformData] = useState<Float32Array>(new Float32Array(SAMPLE_RATE))
  const [isSpeaking, setIsSpeaking] = useState(false)
  const [silenceDuration, setSilenceDuration] = useState(0)
  
  // Video recording state
  const [isRecordingVideo, setIsRecordingVideo] = useState(false)
  const [recordedVideoUrl, setRecordedVideoUrl] = useState<string | null>(null)
  const [recordedAudioBlob, setRecordedAudioBlob] = useState<Blob | null>(null)
  const [isProcessingVideo, setIsProcessingVideo] = useState(false)
  const [analysisCallId, setAnalysisCallId] = useState<string | null>(null)

  const audioContextRef = useRef<AudioContext | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const bufferRef = useRef<Uint8Array>(new Uint8Array(CHUNK_SIZE_BYTES * 2)) // Double size for buffering
  const bufferPositionRef = useRef(0)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const animationFrameRef = useRef<number | null>(null)
  const keepAliveIntervalRef = useRef<number | null>(null)
  const silenceCheckIntervalRef = useRef<number | null>(null)
  const lastSpeechTimeRef = useRef<number>(Date.now())
  
  // Video recording refs
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const recordedChunksRef = useRef<Blob[]>([])
  const videoCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const videoStreamRef = useRef<MediaStream | null>(null)
  const recordingStartTimeRef = useRef<number>(0)

  // Convert Float32 PCM to Int16
  function float32ToInt16(float32Array: Float32Array): Int16Array {
    const int16Array = new Int16Array(float32Array.length)
    for (let i = 0; i < float32Array.length; i++) {
      const s = Math.max(-1, Math.min(1, float32Array[i]))
      int16Array[i] = s < 0 ? s * 0x8000 : s * 0x7fff
    }
    return int16Array
  }

  // Draw waveform on canvas
  function drawWaveform() {
    const canvas = canvasRef.current
    if (!canvas) return

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const width = canvas.width
    const height = canvas.height
    const data = waveformData

    // Clear canvas
    ctx.fillStyle = 'rgb(15, 23, 42)' // slate-900 background
    ctx.fillRect(0, 0, width, height)

    // Draw waveform
    ctx.strokeStyle = recording ? 'rgb(59, 130, 246)' : 'rgb(71, 85, 105)' // blue-500 or slate-600
    ctx.lineWidth = 1.5
    ctx.beginPath()

    const sliceWidth = width / data.length
    let x = 0

    for (let i = 0; i < data.length; i++) {
      const v = data[i]
      const y = (v * height / 2) + (height / 2)

      if (i === 0) {
        ctx.moveTo(x, y)
      } else {
        ctx.lineTo(x, y)
      }

      x += sliceWidth
    }

    ctx.stroke()
  }

  // Animation loop for waveform
  useEffect(() => {
    let lastFrameTime = 0
    const targetFPS = 30
    const frameDuration = 1000 / targetFPS
    
    function animate(timestamp: number) {
      if (timestamp - lastFrameTime >= frameDuration) {
        drawWaveform()
        lastFrameTime = timestamp
      }
      animationFrameRef.current = requestAnimationFrame(animate)
    }

    animationFrameRef.current = requestAnimationFrame(animate)

    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current)
      }
    }
  }, [waveformData, recording])

  // Keep AudioContext alive when tab is in background
  useEffect(() => {
    function handleVisibilityChange() {
      if (document.hidden && audioContextRef.current && recording) {
        console.log('[VoiceDetection] Tab hidden - ensuring AudioContext stays active')
        
        // Resume AudioContext if it got suspended
        if (audioContextRef.current.state === 'suspended') {
          console.log('[VoiceDetection] Resuming suspended AudioContext')
          audioContextRef.current.resume().catch(err => {
            console.error('[VoiceDetection] Failed to resume AudioContext:', err)
          })
        }
      } else if (!document.hidden && recording) {
        console.log('[VoiceDetection] Tab visible - AudioContext running')
      }
    }

    // Listen for visibility changes
    document.addEventListener('visibilitychange', handleVisibilityChange)

    // Keep-alive interval to prevent AudioContext suspension
    if (recording) {
      keepAliveIntervalRef.current = window.setInterval(() => {
        if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
          console.log('[VoiceDetection] Keep-alive: resuming AudioContext')
          audioContextRef.current.resume().catch(err => {
            console.error('[VoiceDetection] Keep-alive resume failed:', err)
          })
        }
      }, 1000) // Check every second
      
      // Silence detection interval
      silenceCheckIntervalRef.current = window.setInterval(() => {
        const silentFor = Date.now() - lastSpeechTimeRef.current
        setSilenceDuration(Math.floor(silentFor / 1000))
        
        if (silentFor > 2000) { // 2 seconds of silence
          setIsSpeaking(false)
        }
      }, 500) // Check twice per second
    }

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      if (keepAliveIntervalRef.current) {
        clearInterval(keepAliveIntervalRef.current)
        keepAliveIntervalRef.current = null
      }
      if (silenceCheckIntervalRef.current) {
        clearInterval(silenceCheckIntervalRef.current)
        silenceCheckIntervalRef.current = null
      }
    }
  }, [recording])

  // Audio processing callback
  async function processAudio(audioData: Float32Array) {
    // Calculate audio energy for Voice Activity Detection (VAD)
    let energy = 0
    for (let i = 0; i < audioData.length; i++) {
      energy += audioData[i] * audioData[i]
    }
    const rmsEnergy = Math.sqrt(energy / audioData.length)
    
    // Voice Activity Detection threshold
    const VOICE_THRESHOLD = 0.01 // Adjust based on microphone sensitivity
    const hasVoice = rmsEnergy > VOICE_THRESHOLD
    
    if (hasVoice) {
      setIsSpeaking(true)
      lastSpeechTimeRef.current = Date.now()
      setSilenceDuration(0)
    }

    // Update waveform data for visualization
    setWaveformData(new Float32Array(audioData))

    // Convert to Int16 and buffer
    const int16Data = float32ToInt16(audioData)
    const bytes = new Uint8Array(int16Data.buffer)

    // Add to buffer
    const buffer = bufferRef.current
    let position = bufferPositionRef.current

    for (let i = 0; i < bytes.length; i++) {
      buffer[position++] = bytes[i]

      // When buffer reaches chunk size, send it
      if (position >= CHUNK_SIZE_BYTES) {
        const chunk = buffer.slice(0, CHUNK_SIZE_BYTES)
        bufferPositionRef.current = 0
        position = 0

        // Send chunk to backend (continues even when tab is in background)
        if (sessionId) {
          try {
            const blob = new Blob([chunk], { type: 'application/octet-stream' })
            const response = await apiClient.sendVoiceChunk(sessionId, blob)

            if (response) {
              setSpoofProb(response.spoof_prob)
              setConfidence(response.confidence)
              setChunksProcessed(response.chunks_processed)

              if (response.label !== 'insufficient_data') {
                setStatus('analyzing')
              }
            } else {
              console.error('[VoiceDetection] No response from backend')
            }
          } catch (error) {
            console.error('Error sending chunk:', error)
            
            // Check if session expired (404 response)
            if (error instanceof Error && error.message.includes('404')) {
              setStatus('error')
              setErrorMsg('Session expired - please restart')
              await stopRecording()
            }
          }
        }
      }
    }

    bufferPositionRef.current = position
  }

  // Start recording
  async function startRecording() {
    try {
      console.log('[VoiceDetection] 🎤 Starting recording...')
      setStatus('requesting-mic')
      setErrorMsg('')
      setSpoofProb(null)
      setConfidence('')
      setChunksProcessed(0)
      bufferPositionRef.current = 0
      setRecordedVideoUrl(null)
      setRecordedAudioBlob(null)
      setAnalysisCallId(null)

      // Start streaming session on backend
      const session = await apiClient.startVoiceStream()
      
      if (!session) {
        setStatus('error')
        setErrorMsg('Failed to start session - backend unavailable')
        return
      }

      setSessionId(session.session_id)
      console.log('[VoiceDetection] ✓ Session created:', session.session_id)

      // Request microphone access with fallback
      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            sampleRate: { ideal: SAMPLE_RATE },
            channelCount: { ideal: CHANNELS },
            echoCancellation: true,
            noiseSuppression: false,
            autoGainControl: false,
          },
        })
        console.log('[VoiceDetection] ✓ Microphone access granted (ideal constraints)')
      } catch (err) {
        console.warn('[VoiceDetection] Ideal constraints failed, trying basic audio...')
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        console.log('[VoiceDetection] ✓ Microphone access granted (basic constraints)')
      }

      mediaStreamRef.current = stream

      // Start video recording with waveform
      await startVideoRecording(stream)

      // Create audio context at target sample rate
      const audioContext = new AudioContext({ sampleRate: SAMPLE_RATE })
      audioContextRef.current = audioContext
      
      // CRITICAL: Resume AudioContext if suspended (browser security)
      if (audioContext.state === 'suspended') {
        await audioContext.resume()
      }
      
      console.log('[VoiceDetection] ✓ AudioContext created, state:', audioContext.state, 'rate:', audioContext.sampleRate + 'Hz')

      // Create audio pipeline
      const source = audioContext.createMediaStreamSource(stream)
      const processor = audioContext.createScriptProcessor(4096, CHANNELS, CHANNELS)
      processorRef.current = processor

      processor.onaudioprocess = (e: AudioProcessingEvent) => {
        const inputData = e.inputBuffer.getChannelData(0)
        processAudio(inputData)
      }

      // Connect nodes: MediaStream → Processor → Destination
      source.connect(processor)
      processor.connect(audioContext.destination)

      console.log('[VoiceDetection] ✓ Audio pipeline connected')
      
      setRecording(true)
      setStatus('listening')
      
      console.log('[VoiceDetection] 🎵 Recording active - continues in background!')
      
    } catch (error) {
      console.error('[VoiceDetection] ❌ Error starting recording:', error)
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

  // Start video recording with waveform visualization
  async function startVideoRecording(audioStream: MediaStream) {
    try {
      console.log('[Video] Starting video recording with waveform...')
      
      // Create canvas for waveform visualization (lazy creation)
      const videoCanvas = document.createElement('canvas')
      videoCanvas.width = 1280
      videoCanvas.height = 720
      videoCanvasRef.current = videoCanvas
      
      const ctx = videoCanvas.getContext('2d', { 
        alpha: false,  // Disable alpha for better performance
        desynchronized: true  // Allow async rendering
      })
      if (!ctx) throw new Error('Failed to get canvas context')
      
      recordingStartTimeRef.current = Date.now()
      
      let animationId: number
      let lastFrameTime = 0
      const targetFPS = 30
      const frameDuration = 1000 / targetFPS
      
      // Optimized draw function with frame rate limiting
      const drawVideoFrame = (timestamp: number) => {
        if (timestamp - lastFrameTime < frameDuration) {
          animationId = requestAnimationFrame(drawVideoFrame)
          return
        }
        lastFrameTime = timestamp
        
        // Background (cached)
        ctx.fillStyle = '#0f172a'
        ctx.fillRect(0, 0, videoCanvas.width, videoCanvas.height)
        
        // Title
        ctx.fillStyle = '#e2e8f0'
        ctx.font = 'bold 48px Arial'
        ctx.textAlign = 'center'
        ctx.fillText('VISHWAS Voice Analysis', videoCanvas.width / 2, 80)
        
        // Timestamp
        const elapsed = Math.floor((Date.now() - recordingStartTimeRef.current) / 1000)
        const minutes = Math.floor(elapsed / 60)
        const seconds = elapsed % 60
        ctx.fillStyle = '#94a3b8'
        ctx.font = '32px Arial'
        ctx.fillText(`${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`, videoCanvas.width / 2, 140)
        
        // Waveform
        const data = waveformData
        ctx.strokeStyle = isSpeaking ? '#10b981' : '#3b82f6'
        ctx.lineWidth = 3
        ctx.beginPath()
        
        const centerY = videoCanvas.height / 2
        const waveHeight = 200
        const sliceWidth = videoCanvas.width / data.length
        let x = 0
        
        for (let i = 0; i < data.length; i++) {
          const v = data[i]
          const y = centerY + (v * waveHeight)
          
          if (i === 0) {
            ctx.moveTo(x, y)
          } else {
            ctx.lineTo(x, y)
          }
          
          x += sliceWidth
        }
        
        ctx.stroke()
        
        // Voice status indicator
        ctx.fillStyle = isSpeaking ? '#10b981' : '#64748b'
        ctx.beginPath()
        ctx.arc(videoCanvas.width / 2, videoCanvas.height - 100, 20, 0, Math.PI * 2)
        ctx.fill()
        
        ctx.fillStyle = isSpeaking ? '#10b981' : '#94a3b8'
        ctx.font = '28px Arial'
        ctx.fillText(
          isSpeaking ? '🎤 Voice Detected' : '🔇 No Speech',
          videoCanvas.width / 2,
          videoCanvas.height - 50
        )
        
        if (isRecordingVideo) {
          animationId = requestAnimationFrame(drawVideoFrame)
        }
      }
      
      // Start animation with timestamp
      animationId = requestAnimationFrame(drawVideoFrame)
      
      // Capture canvas stream
      const videoStream = videoCanvas.captureStream(30) // 30 FPS
      videoStreamRef.current = videoStream
      
      // Combine video stream with audio stream
      const combinedStream = new MediaStream([
        ...videoStream.getVideoTracks(),
        ...audioStream.getAudioTracks()
      ])
      
      // Create MediaRecorder
      const mediaRecorder = new MediaRecorder(combinedStream, {
        mimeType: 'video/webm;codecs=vp8,opus',
        videoBitsPerSecond: 2500000, // 2.5 Mbps
        audioBitsPerSecond: 128000,  // 128 kbps
      })
      
      mediaRecorderRef.current = mediaRecorder
      recordedChunksRef.current = []
      
      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          recordedChunksRef.current.push(event.data)
          console.log('[Video] Chunk recorded:', event.data.size, 'bytes')
        }
      }
      
      mediaRecorder.onstop = async () => {
        console.log('[Video] Recording stopped, processing...')
        setIsProcessingVideo(true)
        
        // Create video blob
        const videoBlob = new Blob(recordedChunksRef.current, { type: 'video/webm' })
        const videoUrl = URL.createObjectURL(videoBlob)
        setRecordedVideoUrl(videoUrl)
        
        // Extract audio for analysis
        const audioBlob = new Blob(recordedChunksRef.current, { type: 'audio/webm' })
        setRecordedAudioBlob(audioBlob)
        
        console.log('[Video] ✓ Video ready:', videoBlob.size, 'bytes')
        console.log('[Video] ✓ Extracting audio for analysis...')
        
        // Send for analysis
        await analyzeRecording(audioBlob)
        
        setIsProcessingVideo(false)
        setIsRecordingVideo(false)
        
        // Stop animation
        if (animationId) {
          cancelAnimationFrame(animationId)
        }
      }
      
      mediaRecorder.start(1000) // Record in 1-second chunks
      setIsRecordingVideo(true)
      
      console.log('[Video] ✓ Video recording started')
      
    } catch (error) {
      console.error('[Video] Failed to start video recording:', error)
      setErrorMsg('Failed to start video recording')
    }
  }

  // Analyze the recorded audio
  async function analyzeRecording(audioBlob: Blob) {
    try {
      console.log('[Analysis] Uploading recording for analysis...')
      
      // Convert WebM to a format the backend expects (create a File object)
      const audioFile = new File([audioBlob], 'live-recording.webm', { type: 'audio/webm' })
      
      const result = await apiClient.uploadRecording(audioFile)
      
      if (result) {
        console.log('[Analysis] ✓ Upload successful, call_id:', result.call_id)
        setAnalysisCallId(result.call_id)
        setStatus('analyzing')
      } else {
        console.error('[Analysis] Upload failed')
        setErrorMsg('Failed to upload recording for analysis')
      }
    } catch (error) {
      console.error('[Analysis] Error analyzing recording:', error)
      setErrorMsg('Analysis failed - check backend connection')
    }
  }

  // Stop recording
  async function stopRecording() {
    console.log('[VoiceDetection] 🛑 Stopping recording...')
    setRecording(false)
    setStatus('idle')
    setIsSpeaking(false)
    setSilenceDuration(0)

    // Stop video recording
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      console.log('[Video] Stopping MediaRecorder...')
      mediaRecorderRef.current.stop()
    }

    // Clear keep-alive interval
    if (keepAliveIntervalRef.current) {
      clearInterval(keepAliveIntervalRef.current)
      keepAliveIntervalRef.current = null
    }
    
    // Clear silence check interval
    if (silenceCheckIntervalRef.current) {
      clearInterval(silenceCheckIntervalRef.current)
      silenceCheckIntervalRef.current = null
    }

    // Reset buffer position to prevent stale buffer state on restart
    bufferPositionRef.current = 0

    // Stop processor
    if (processorRef.current) {
      processorRef.current.disconnect()
      processorRef.current = null
    }

    // Close audio context
    if (audioContextRef.current) {
      await audioContextRef.current.close()
      audioContextRef.current = null
    }

    // Stop media stream
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(track => track.stop())
      mediaStreamRef.current = null
    }

    // Cleanup session on backend
    if (sessionId) {
      try {
        await apiClient.deleteVoiceStream(sessionId)
        console.log('[VoiceDetection] ✓ Session cleaned up')
      } catch (error) {
        console.error('[VoiceDetection] Error deleting session:', error)
      }
      setSessionId(null)
    }

    // Reset waveform
    setWaveformData(new Float32Array(SAMPLE_RATE))
    
    console.log('[VoiceDetection] ✓ Recording stopped')
  }

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (recording) {
        console.log('[VoiceDetection] Component unmounting - cleaning up')
        stopRecording()
      }
    }
  }, [recording])

  // Get status badge
  function getStatusBadge() {
    if (status === 'error') {
      return (
        <div className="risk-badge badge--high" role="status">
          <AlertCircleIcon size={12} />
          <span>Error</span>
        </div>
      )
    }

    if (status === 'listening') {
      return (
        <div className="risk-badge badge--medium" role="status">
          <ActivityIcon size={12} className="analysis-status__spinner" />
          <span>Listening...</span>
        </div>
      )
    }

    if (status === 'analyzing') {
      return (
        <div className="risk-badge badge--low" role="status">
          <CheckCircle2Icon size={12} />
          <span>Analyzing</span>
        </div>
      )
    }

    return null
  }

  // Get result badge
  function getResultBadge() {
    if (spoofProb === null || confidence === 'insufficient_data') return null

    const isHuman = spoofProb < 0.5
    const highConfidence = confidence === 'high' || confidence === 'medium'

    if (highConfidence) {
      return (
        <div
          className={`analysis-status ${isHuman ? 'analysis-status--success' : 'analysis-status--error'}`}
          role="status"
        >
          {isHuman ? (
            <CheckCircle2Icon size={16} className="analysis-status__icon" />
          ) : (
            <AlertCircleIcon size={16} className="analysis-status__icon" />
          )}
          <div className="analysis-status__text">
            <strong>{isHuman ? 'Human Voice Detected' : 'AI-Generated Voice Detected'}</strong>
          </div>
        </div>
      )
    }

    return null
  }

  // Get spoof probability color
  function getSpoofColor(prob: number): string {
    if (prob < 0.3) return '#10b981' // green
    if (prob < 0.7) return '#f59e0b' // yellow
    return '#ef4444' // red
  }

  return (
    <div className="page-content">
      {/* Header */}
      <div className="page-heading">
        <div className="page-heading__icon-wrap" aria-hidden="true">
          <MicVocalIcon size={20} strokeWidth={1.75} />
        </div>
        <div>
          <h1 className="page-heading__title">Real-Time Voice Detection</h1>
          <p className="page-heading__subtitle">
            Stream live audio from your microphone to detect AI-generated voice spoofing in real-time.
          </p>
        </div>
      </div>

      {/* Main grid layout */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '1.5rem', maxWidth: '900px' }}>
        
        {/* Control Card */}
        <div className="analyse-pipeline-card" style={{ padding: '2rem' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            
            {/* Status badge */}
            {getStatusBadge()}

            {/* Waveform visualization */}
            <div>
              <label className="text-sm font-medium text-slate-300 mb-2 block">
                Audio Waveform
              </label>
              <canvas
                ref={canvasRef}
                width={800}
                height={120}
                style={{
                  width: '100%',
                  height: '120px',
                  borderRadius: '8px',
                  border: '1px solid rgb(51, 65, 85)',
                  backgroundColor: 'rgb(15, 23, 42)',
                }}
                aria-label="Audio waveform visualization"
              />
            </div>

            {/* Start/Stop button */}
            <button
              className="btn-primary"
              style={{ justifyContent: 'center', display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}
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
                  Stop Listening
                </>
              ) : (
                <>
                  <MicIcon size={16} />
                  Start Listening
                </>
              )}
            </button>

            {/* Error banner */}
            {status === 'error' && errorMsg && (
              <div className="analysis-status analysis-status--error" role="alert">
                <AlertCircleIcon size={16} className="analysis-status__icon" />
                <div className="analysis-status__text">
                  <strong>Error:</strong>
                  <span> {errorMsg}</span>
                </div>
              </div>
            )}

            {/* Empty state */}
            {!recording && status === 'idle' && !errorMsg && (
              <div className="info-card" style={{ marginTop: 0 }}>
                <p className="info-card__text" style={{ textAlign: 'center' }}>
                  Click <strong>Start Listening</strong> to begin live voice analysis.
                  Your audio is processed in real-time and sent to the backend for spoof detection.
                  <br />
                  <strong>Recording continues even when you switch tabs or minimize the browser.</strong>
                </p>
              </div>
            )}

            {/* Active recording notice */}
            {recording && (
              <div className="analysis-status analysis-status--success" role="status">
                <CheckCircle2Icon size={16} className="analysis-status__icon" />
                <div className="analysis-status__text">
                  <strong>Recording Active</strong>
                  <span> • Continues in background even if you switch tabs</span>
                </div>
              </div>
            )}
            
            {/* Voice Activity Indicator */}
            {recording && (
              <div 
                className="analysis-status" 
                style={{
                  backgroundColor: isSpeaking ? 'rgba(16, 185, 129, 0.1)' : 'rgba(100, 116, 139, 0.1)',
                  borderColor: isSpeaking ? 'rgba(16, 185, 129, 0.3)' : 'rgba(100, 116, 139, 0.3)',
                  transition: 'all 0.3s ease',
                }}
                role="status"
              >
                <div 
                  style={{
                    width: '12px',
                    height: '12px',
                    borderRadius: '50%',
                    backgroundColor: isSpeaking ? '#10b981' : '#64748b',
                    animation: isSpeaking ? 'pulse 1.5s ease-in-out infinite' : 'none',
                    marginRight: '8px',
                  }}
                />
                <div className="analysis-status__text">
                  <strong>{isSpeaking ? '🎤 Voice Detected' : '🔇 No Speech Detected'}</strong>
                  {!isSpeaking && silenceDuration > 0 && (
                    <span> • Silent for {silenceDuration}s</span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Results Card */}
        {(recording || spoofProb !== null) && (
          <div className="analyse-pipeline-card" style={{ padding: '2rem' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
              
              {/* Result badge */}
              {getResultBadge()}

              {/* Spoof Probability Gauge */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                  <label className="text-sm font-medium text-slate-300">
                    Spoof Probability
                  </label>
                  <span className="text-2xl font-bold" style={{ color: spoofProb !== null ? getSpoofColor(spoofProb) : '#94a3b8' }}>
                    {spoofProb !== null ? `${(spoofProb * 100).toFixed(1)}%` : '—'}
                  </span>
                </div>
                
                {/* Progress bar */}
                <div style={{
                  width: '100%',
                  height: '12px',
                  backgroundColor: 'rgb(30, 41, 59)',
                  borderRadius: '6px',
                  overflow: 'hidden',
                  border: '1px solid rgb(51, 65, 85)',
                }}>
                  <div
                    style={{
                      width: spoofProb !== null ? `${spoofProb * 100}%` : '0%',
                      height: '100%',
                      backgroundColor: spoofProb !== null ? getSpoofColor(spoofProb) : '#94a3b8',
                      transition: 'width 0.3s ease, background-color 0.3s ease',
                    }}
                  />
                </div>
              </div>

              {/* Info grid */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                <div>
                  <label className="text-xs text-slate-400 block mb-1">Confidence Level</label>
                  <p className="text-sm font-medium text-slate-200 capitalize">
                    {confidence || 'Insufficient data'}
                  </p>
                </div>
                <div>
                  <label className="text-xs text-slate-400 block mb-1">Chunks Processed</label>
                  <p className="text-sm font-medium text-slate-200">
                    {chunksProcessed} <span className="text-slate-500">({(chunksProcessed * 1.5).toFixed(1)}s)</span>
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Recorded Video & Analysis */}
        {recordedVideoUrl && (
          <div className="analyse-pipeline-card" style={{ padding: '2rem' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <CheckCircle2Icon size={20} className="text-emerald-400" />
                <h3 className="text-lg font-semibold text-slate-200">📹 Recorded Session Video</h3>
              </div>
              
              {/* Video Player */}
              <video
                src={recordedVideoUrl}
                controls
                style={{
                  width: '100%',
                  borderRadius: '12px',
                  border: '2px solid rgb(51, 65, 85)',
                  backgroundColor: '#000',
                }}
                aria-label="Recorded session video with waveform visualization"
              />
              
              {/* Processing Status */}
              {isProcessingVideo && (
                <div className="analysis-status" style={{ backgroundColor: 'rgba(59, 130, 246, 0.1)' }}>
                  <RefreshCwIcon size={16} className="analysis-status__spinner" />
                  <div className="analysis-status__text">
                    <strong>Processing video and analyzing audio...</strong>
                  </div>
                </div>
              )}
              
              {/* Analysis Status */}
              {analysisCallId && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                  <div className="analysis-status analysis-status--success">
                    <CheckCircle2Icon size={16} />
                    <div className="analysis-status__text">
                      <strong>Audio uploaded for analysis!</strong>
                      <span> • Call ID: {analysisCallId}</span>
                    </div>
                  </div>
                  
                  {/* View Report Button */}
                  <a
                    href={`/analysis/${analysisCallId}`}
                    className="btn-primary"
                    style={{ justifyContent: 'center', display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}
                  >
                    📊 View Full Analysis Report
                  </a>
                  
                  {/* Download Video Button */}
                  <a
                    href={recordedVideoUrl}
                    download="vishwas-voice-analysis.webm"
                    className="btn-ghost"
                    style={{ justifyContent: 'center', display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}
                  >
                    💾 Download Video
                  </a>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Privacy notice */}
        <aside className="info-card" aria-label="Privacy note">
          <p className="info-card__text">
            <strong>Privacy-first:</strong> Audio is streamed in 1.5-second chunks and processed immediately.
            No recordings are permanently stored. The backend analyzes each chunk and discards it after processing.
          </p>
        </aside>
      </div>
    </div>
  )
}
