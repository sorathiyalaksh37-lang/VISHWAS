import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIcon,
  AlertTriangleIcon,
  ArrowRightIcon,
  AudioWaveformIcon,
  CheckCircle2Icon,
  ClockIcon,
  CpuIcon,
  FileAudioIcon,
  FlaskConicalIcon,
  GitForkIcon,
  LockIcon,
  MicVocalIcon,
  PhoneCallIcon,
  RadioIcon,
  RefreshCwIcon,
  ScaleIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SparklesIcon,
  UsersIcon,
} from 'lucide-react'
import { SummaryCard } from '../components/overview/SummaryCard'
import { TrustGraphPreview } from '../components/overview/TrustGraphPreview'
import {
  apiClient,
  type AnalysisReportResponse,
  type CallListItem,
  type HealthResponse,
  type TrustContact,
} from '../services/api'
import type { NavItem } from '../components/layout/Sidebar'

interface OverviewProps {
  onNavigate: (item: NavItem) => void
  onViewReport?: (callId: string) => void
}

interface PipelineStage {
  id: string
  step: string
  title: string
  engine: string
  detail: string
  latency: string
}

const PIPELINE_STAGES: PipelineStage[] = [
  {
    id: 'capture',
    step: '01',
    title: 'Audio Ingest',
    engine: '16kHz PCM / WAV / MP3',
    detail: 'Normalizes mono telephony & WebRTC streams into clean frames with SHA-256 integrity hashing.',
    latency: '< 30ms',
  },
  {
    id: 'asr',
    step: '02',
    title: 'Multilingual ASR',
    engine: 'Whisper + Hinglish Norm',
    detail: 'Transcribes English, Hindi, and code-switched Hinglish speech with speaker-attributed timestamps.',
    latency: '~320ms',
  },
  {
    id: 'voice',
    step: '03',
    title: 'Anti-Spoof AI',
    engine: 'AASIST-L + Voiceprint',
    detail: 'Detects synthetic voice cloning, TTS artifacts, and compares embeddings against enrolled Trust Contacts.',
    latency: '~85ms',
  },
  {
    id: 'evidence',
    step: '04',
    title: 'Evidence & PII',
    engine: '7-Type Redaction + Agents',
    detail: 'Masks OTPs, accounts, and phone numbers while extracting urgency, coercion, and impersonation cues.',
    latency: '~45ms',
  },
  {
    id: 'judge',
    step: '05',
    title: 'Trust Judge',
    engine: 'Deterministic v3 Rules',
    detail: 'Combines 5 risk dimensions with hard safety floors & counterfactuals: Agents propose, rules decide.',
    latency: '< 10ms',
  },
]

const STATUS_BADGE: Record<string, string> = {
  completed: 'badge--low',
  processing: 'badge--medium',
  queued: 'badge--medium',
  failed: 'badge--high',
}

const STATUS_LABEL: Record<string, string> = {
  completed: 'Completed',
  processing: 'Processing',
  queued: 'Queued',
  failed: 'Failed',
}

const RISK_LEVEL_BADGE: Record<string, string> = {
  low: 'badge--low',
  medium: 'badge--medium',
  high: 'badge--high',
  critical: 'badge--critical',
}

const CATEGORY_META = [
  { key: 'identity' as const, label: 'Identity Impersonation', color: '#3B82F6' },
  { key: 'request' as const, label: 'Sensitive / Financial Request', color: '#F59E0B' },
  { key: 'behavior' as const, label: 'Urgency & Coercion Tactics', color: '#EF4444' },
  { key: 'channel' as const, label: 'Channel & Number Anomaly', color: '#8B5CF6' },
  { key: 'voice' as const, label: 'Voice Clone / Anti-Spoof', color: '#10B981' },
]

const WAVE_BARS = [34, 62, 48, 86, 54, 92, 68, 44, 78, 95, 58, 74, 42, 84, 64, 46, 72, 38]

/**
 * Enhanced Overview Dashboard — live security telemetry, animated detection pipeline,
 * category risk analytics, interactive Trust Graph preview, and quick module launchpad.
 */
export function Overview({ onNavigate, onViewReport }: OverviewProps) {
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [calls, setCalls] = useState<CallListItem[]>([])
  const [totalCalls, setTotalCalls] = useState(0)
  const [reportsMap, setReportsMap] = useState<Record<string, AnalysisReportResponse>>({})
  const [contacts, setContacts] = useState<TrustContact[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [activeStageId, setActiveStageId] = useState<string>('voice')

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true)
    } else {
      setLoading(true)
    }

    try {
      const [healthResp, callsResp, contactsResp] = await Promise.all([
        apiClient.checkHealth(),
        apiClient.listCalls(1, 10),
        apiClient.listContacts(),
      ])

      setHealth(healthResp)
      if (contactsResp) {
        setContacts(contactsResp)
      }

      if (callsResp) {
        setCalls(callsResp.calls)
        setTotalCalls(callsResp.pagination.total)

        // Fetch full reports for the latest completed calls (up to 6) for richer telemetry
        const completed = callsResp.calls.filter((c) => c.status === 'completed').slice(0, 6)
        if (completed.length > 0) {
          const settled = await Promise.all(
            completed.map(async (c) => ({ id: c.call_id, report: await apiClient.getReport(c.call_id) }))
          )
          const nextMap: Record<string, AnalysisReportResponse> = {}
          for (const item of settled) {
            if (item.report) nextMap[item.id] = item.report
          }
          setReportsMap(nextMap)
        } else {
          setReportsMap({})
        }
      }
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    loadData(false)
  }, [loadData])

  const backendOnline = health !== null

  const completedCount = calls.filter((c) => c.status === 'completed').length
  const failedCount = calls.filter((c) => c.status === 'failed').length
  const processingCount = calls.filter((c) => c.status === 'processing' || c.status === 'queued').length

  const reportList = useMemo(() => Object.values(reportsMap), [reportsMap])

  const highRiskCount = useMemo(
    () =>
      reportList.filter((r) => {
        const lvl = (r.level || '').toLowerCase()
        return lvl === 'high' || lvl === 'critical' || r.score >= 60
      }).length,
    [reportList]
  )

  const avgRiskScore = useMemo(() => {
    if (reportList.length === 0) return null
    const sum = reportList.reduce((acc, r) => acc + (typeof r.score === 'number' ? r.score : 0), 0)
    return Math.round(sum / reportList.length)
  }, [reportList])

  const enrolledVoiceprints = useMemo(
    () => contacts.filter((c) => c.voiceprint_enrolled).length,
    [contacts]
  )

  // Compute average 5-category breakdown from real reports when available
  const categoryStats = useMemo(() => {
    const hasLiveScores = reportList.some((r) => r.category_scores)
    return {
      isLive: hasLiveScores,
      items: CATEGORY_META.map((cat, idx) => {
        if (!hasLiveScores) {
          const baseline = [24, 38, 31, 18, 15][idx]
          return { ...cat, score: baseline }
        }
        const vals = reportList
          .map((r) => r.category_scores?.[cat.key])
          .filter((v): v is number => typeof v === 'number')
        const avg = vals.length > 0 ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0
        return { ...cat, score: Math.min(100, Math.max(0, avg)) }
      }),
    }
  }, [reportList])

  const threatPosture = useMemo(() => {
    if (!backendOnline) {
      return { label: 'OFFLINE', tone: 'warn', detail: 'Start backend API to resume live telemetry' }
    }
    if (highRiskCount > 0 || (avgRiskScore !== null && avgRiskScore >= 60)) {
      return {
        label: 'ELEVATED ALERT',
        tone: 'critical',
        detail: `${highRiskCount} high-risk call${highRiskCount === 1 ? '' : 's'} flagged in recent checks`,
      }
    }
    return {
      label: 'SHIELD ACTIVE',
      tone: 'accent',
      detail: 'All voice & trust verification layers operational',
    }
  }, [backendOnline, highRiskCount, avgRiskScore])

  const activeStage = PIPELINE_STAGES.find((s) => s.id === activeStageId) ?? PIPELINE_STAGES[2]

  function formatDate(dateString: string): string {
    try {
      const date = new Date(dateString)
      const now = new Date()
      const diffMs = now.getTime() - date.getTime()
      const diffMins = Math.floor(diffMs / 60000)
      const diffHours = Math.floor(diffMs / 3600000)

      if (diffMins < 1) return 'Just now'
      if (diffMins < 60) return `${diffMins}m ago`
      if (diffHours < 24) return `${diffHours}h ago`

      return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      })
    } catch {
      return dateString
    }
  }

  function getScoreColor(score: number): string {
    if (score >= 70) return '#EF4444'
    if (score >= 40) return '#F59E0B'
    return '#10B981'
  }

  return (
    <div className="overview-page">
      {/* ── Hero Command Center Banner ───────────────────────────── */}
      <section className="ov-hero" aria-label="Security Command Center">
        <div className="ov-hero__glow" aria-hidden="true" />
        <div className="ov-hero__grid-bg" aria-hidden="true" />

        <div className="ov-hero__top">
          <div className="ov-hero__brand">
            <div className="ov-hero__shield" aria-hidden="true">
              <span className="ov-hero__shield-ring" />
              <span className="ov-hero__shield-ring ov-hero__shield-ring--outer" />
              <ShieldCheckIcon size={26} strokeWidth={2} />
            </div>

            <div>
              <div className="ov-hero__pills">
                <span className={`ov-status-pill ov-status-pill--${threatPosture.tone}`}>
                  <span className="ov-live-dot" aria-hidden="true" />
                  {threatPosture.label}
                </span>
                {health && (
                  <span className="ov-version-pill">
                    {health.service} · v{health.version}
                  </span>
                )}
              </div>
              <h1 className="ov-hero__title">Call Security Command Center</h1>
              <p className="ov-hero__subtitle">
                Real-time AI voice-clone detection, multilingual fraud analytics, and deterministic trust verification.{' '}
                <span className="ov-hero__posture-note">{threatPosture.detail}.</span>
              </p>
            </div>
          </div>

          <div className="ov-hero__wave-card" aria-hidden="true">
            <div className="ov-hero__wave-head">
              <AudioWaveformIcon size={14} />
              <span>AASIST-L Acoustic Guard</span>
            </div>
            <div className="ov-waveform">
              {WAVE_BARS.map((h, i) => (
                <span
                  key={i}
                  className="ov-waveform__bar"
                  style={{
                    height: `${h}%`,
                    animationDelay: `${i * 75}ms`,
                  }}
                />
              ))}
            </div>
            <div className="ov-hero__wave-foot">
              <span>16kHz Stream Ready</span>
              <span>{processingCount > 0 ? `${processingCount} active` : 'Standby'}</span>
            </div>
          </div>
        </div>

        <div className="ov-hero__actions">
          <button
            className="btn-primary btn-primary--with-icon ov-hero__cta-primary"
            onClick={() => onNavigate('live')}
          >
            <RadioIcon size={15} aria-hidden="true" />
            Start Live Monitor
          </button>
          <button
            className="ov-hero__cta-secondary"
            onClick={() => onNavigate('analyse')}
          >
            <MicVocalIcon size={15} aria-hidden="true" />
            Analyse Recording
          </button>
          <button
            className="ov-hero__cta-secondary"
            onClick={() => onNavigate('voice-detection')}
          >
            <ActivityIcon size={15} aria-hidden="true" />
            Voice Clone Detector
          </button>
          <button
            className="btn-ghost btn-ghost--sm ov-hero__refresh"
            onClick={() => loadData(true)}
            disabled={refreshing}
            aria-label="Refresh overview metrics"
          >
            <RefreshCwIcon size={14} className={refreshing ? 'ov-spin' : ''} aria-hidden="true" />
            {refreshing ? 'Syncing…' : 'Sync'}
          </button>
        </div>
      </section>

      {/* ── KPI Summary Cards ────────────────────────────────────── */}
      <div className="summary-cards" role="list" aria-label="Dashboard summary">
        <SummaryCard
          label="Calls Analysed"
          value={loading ? null : String(totalCalls)}
          subtitle={loading ? 'Loading records…' : `${completedCount} completed · ${processingCount} active`}
          icon={<PhoneCallIcon size={18} strokeWidth={1.75} />}
          variant="accent"
          progress={totalCalls > 0 ? (completedCount / Math.max(1, calls.length)) * 100 : 12}
          delayMs={40}
        />
        <SummaryCard
          label="Risk Alerts Flagged"
          value={loading ? null : String(highRiskCount + failedCount)}
          subtitle={
            highRiskCount > 0
              ? `${highRiskCount} high-risk · ${failedCount} failed`
              : failedCount > 0
              ? `${failedCount} failed job${failedCount === 1 ? '' : 's'}`
              : 'No high-risk calls detected'
          }
          icon={<AlertTriangleIcon size={18} strokeWidth={1.75} />}
          variant={highRiskCount > 0 ? 'critical' : 'warn'}
          pulse={highRiskCount > 0}
          progress={reportList.length > 0 ? (highRiskCount / reportList.length) * 100 : 0}
          delayMs={110}
        />
        <SummaryCard
          label="Avg Risk Score"
          value={loading ? null : avgRiskScore !== null ? `${avgRiskScore}/100` : '—'}
          subtitle={
            avgRiskScore !== null
              ? `Across ${reportList.length} recent report${reportList.length === 1 ? '' : 's'}`
              : 'Analyse a call to compute score'
          }
          icon={<ScaleIcon size={18} strokeWidth={1.75} />}
          variant={avgRiskScore !== null && avgRiskScore >= 60 ? 'critical' : 'info'}
          progress={avgRiskScore ?? 0}
          delayMs={180}
        />
        <SummaryCard
          label="Trust Network"
          value={loading ? null : String(contacts.length)}
          subtitle={
            contacts.length > 0
              ? `${enrolledVoiceprints} voiceprint${enrolledVoiceprints === 1 ? '' : 's'} enrolled`
              : 'Demo preview active'
          }
          icon={<UsersIcon size={18} strokeWidth={1.75} />}
          variant="accent"
          progress={contacts.length > 0 ? (enrolledVoiceprints / contacts.length) * 100 : 25}
          delayMs={250}
        />
      </div>

      {/* ── Two-Column Intelligence Grid ─────────────────────────── */}
      <div className="ov-intel-grid">
        {/* Left column: Detection Pipeline & Category Risk Breakdown */}
        <section className="ov-panel ov-card-enter" style={{ animationDelay: '180ms' }} aria-labelledby="pipeline-heading">
          <div className="ov-panel__header">
            <div>
              <h2 id="pipeline-heading" className="section-title">
                5-Layer Detection Pipeline
              </h2>
              <p className="ov-panel__caption">
                Click any stage to inspect how VISHWAS evaluates caller authenticity.
              </p>
            </div>
            <span className="demo-badge demo-badge--live">
              <SparklesIcon size={11} aria-hidden="true" />
              DETERMINISTIC v3
            </span>
          </div>

          {/* Interactive animated pipeline flow */}
          <div className="ov-pipeline" role="tablist" aria-label="Detection stages">
            {PIPELINE_STAGES.map((stage, idx) => {
              const isSelected = stage.id === activeStage.id
              return (
                <div key={stage.id} className="ov-pipeline__node-wrap">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    className={`ov-pipeline__node${isSelected ? ' ov-pipeline__node--active' : ''}`}
                    onClick={() => setActiveStageId(stage.id)}
                  >
                    <span className="ov-pipeline__step">{stage.step}</span>
                    <span className="ov-pipeline__name">{stage.title}</span>
                  </button>
                  {idx < PIPELINE_STAGES.length - 1 && (
                    <span className="ov-pipeline__connector" aria-hidden="true">
                      <span className="ov-pipeline__pulse" style={{ animationDelay: `${idx * 0.35}s` }} />
                    </span>
                  )}
                </div>
              )
            })}
          </div>

          {/* Selected stage detail card */}
          <div className="ov-stage-detail" role="tabpanel">
            <div className="ov-stage-detail__top">
              <div className="ov-stage-detail__title-row">
                <CpuIcon size={15} className="ov-stage-detail__icon" aria-hidden="true" />
                <strong>{activeStage.title}</strong>
                <span className="ov-stage-detail__engine">{activeStage.engine}</span>
              </div>
              <span className="ov-stage-detail__latency">{activeStage.latency}</span>
            </div>
            <p className="ov-stage-detail__text">{activeStage.detail}</p>
          </div>

          {/* 5-Category Risk Breakdown Bars */}
          <div className="ov-categories">
            <div className="ov-categories__header">
              <span className="ov-categories__title">Category Risk Profile</span>
              <span className="ov-categories__mode">
                {categoryStats.isLive ? 'LIVE REPORT AVERAGE' : 'BASELINE MODEL'}
              </span>
            </div>
            <div className="ov-categories__list">
              {categoryStats.items.map((cat, idx) => (
                <div key={cat.key} className="ov-meter">
                  <div className="ov-meter__row">
                    <span className="ov-meter__label">{cat.label}</span>
                    <span className="ov-meter__value" style={{ color: cat.color }}>
                      {cat.score}%
                    </span>
                  </div>
                  <div className="ov-meter__track" aria-hidden="true">
                    <div
                      className="ov-meter__fill"
                      style={{
                        width: `${Math.max(4, cat.score)}%`,
                        background: `linear-gradient(90deg, ${cat.color}88, ${cat.color})`,
                        animationDelay: `${idx * 90}ms`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Right column: Interactive Trust Graph Preview */}
        <section className="ov-panel ov-card-enter" style={{ animationDelay: '240ms' }} aria-labelledby="trust-preview-heading">
          <div className="ov-panel__header">
            <div>
              <h2 id="trust-preview-heading" className="section-title">
                Trust Graph Network
              </h2>
              <p className="ov-panel__caption">
                Hover a node to inspect relationship trust and voiceprint enrollment.
              </p>
            </div>
            {contacts.length > 0 ? (
              <span className="demo-badge demo-badge--live">LIVE CONTACTS</span>
            ) : (
              <span className="demo-badge">DEMO DATA</span>
            )}
          </div>

          <TrustGraphPreview contacts={contacts} />

          <div className="ov-trust-footer">
            <div className="ov-trust-pills">
              <span className="ov-trust-pill">
                <LockIcon size={12} aria-hidden="true" />
                {contacts.length > 0 ? `${contacts.length} Contacts` : '5 Sample Nodes'}
              </span>
              <span className="ov-trust-pill">
                <MicVocalIcon size={12} aria-hidden="true" />
                {enrolledVoiceprints} Voiceprints
              </span>
            </div>
            <button
              className="btn-primary btn-primary--with-icon"
              onClick={() => onNavigate('trust-graph')}
              aria-label="Open the full Trust Graph page"
            >
              Manage Trust Graph
              <ArrowRightIcon size={15} aria-hidden="true" />
            </button>
          </div>
        </section>
      </div>

      {/* ── Recent Analyses Feed (live & clickable) ──────────────── */}
      <section className="ov-panel ov-card-enter" style={{ animationDelay: '300ms' }} aria-labelledby="recent-activity-heading">
        <div className="ov-panel__header">
          <div>
            <h2 id="recent-activity-heading" className="section-title">
              Recent Call Analyses
            </h2>
            <p className="ov-panel__caption">
              Latest processed recordings with risk score, voice anti-spoof signal, and quick report access.
            </p>
          </div>
          <div className="ov-panel__header-right">
            {backendOnline && (
              <span className="demo-badge demo-badge--live">
                <span className="ov-live-dot" aria-hidden="true" />
                LIVE FEED
              </span>
            )}
            <button
              className="btn-ghost btn-ghost--sm"
              onClick={() => onNavigate('history')}
            >
              All History
              <ArrowRightIcon size={13} aria-hidden="true" />
            </button>
          </div>
        </div>

        {loading && (
          <div className="ov-skeleton-list" aria-label="Loading recent calls">
            {[0, 1, 2].map((n) => (
              <div key={n} className="ov-skeleton-row" />
            ))}
          </div>
        )}

        {!loading && calls.length === 0 && (
          <div className="ov-empty-feed" role="note">
            <FileAudioIcon size={28} className="ov-empty-feed__icon" aria-hidden="true" />
            <div>
              <p className="ov-empty-feed__title">No analysed calls yet</p>
              <p className="ov-empty-feed__body">
                Upload a recording or launch the Mock Simulator to generate your first forensic trust report.
              </p>
            </div>
            <button className="btn-primary btn-primary--with-icon" onClick={() => onNavigate('analyse')}>
              Analyse First Call
              <ArrowRightIcon size={14} aria-hidden="true" />
            </button>
          </div>
        )}

        {!loading && calls.length > 0 && (
          <div className="ov-feed-list" role="list">
            {calls.slice(0, 6).map((entry, idx) => {
              const report = reportsMap[entry.call_id]
              const riskLvl = report?.level?.toLowerCase()
              const spoofProb = report?.voice?.spoof_prob
              const topReason = report?.reasons?.[0]
              const canOpen = entry.status === 'completed' && Boolean(onViewReport)

              return (
                <div
                  key={entry.call_id}
                  className={`ov-feed-item${canOpen ? ' ov-feed-item--clickable' : ''}`}
                  style={{ animationDelay: `${idx * 55}ms` }}
                  role="listitem"
                  onClick={() => {
                    if (canOpen && onViewReport) onViewReport(entry.call_id)
                  }}
                >
                  <div className="ov-feed-item__main">
                    <div className="ov-feed-item__icon" aria-hidden="true">
                      {riskLvl === 'high' || riskLvl === 'critical' ? (
                        <ShieldAlertIcon size={17} className="text-red-400" />
                      ) : entry.status === 'completed' ? (
                        <CheckCircle2Icon size={17} className="text-emerald-400" />
                      ) : (
                        <ClockIcon size={17} className="text-amber-400" />
                      )}
                    </div>
                    <div className="ov-feed-item__info">
                      <div className="ov-feed-item__title-row">
                        <span className="ov-feed-item__filename">{entry.original_filename}</span>
                        {report?.analysis_mode && (
                          <span className="ov-mode-chip">{report.analysis_mode.toUpperCase()}</span>
                        )}
                        {report?.language && (
                          <span className="ov-mode-chip">{report.language.toUpperCase()}</span>
                        )}
                      </div>
                      <p className="ov-feed-item__sub">
                        {topReason
                          ? topReason
                          : `Call ID ${entry.call_id.slice(0, 8)}… · ${STATUS_LABEL[entry.status] ?? entry.status}`}
                      </p>
                    </div>
                  </div>

                  <div className="ov-feed-item__telemetry">
                    {typeof spoofProb === 'number' && (() => {
                      const clonedPct = Math.round(spoofProb * 100)
                      const isHigh = clonedPct >= 80
                      const isMed = clonedPct >= 60 && clonedPct < 80
                      return (
                        <span
                          className="ov-spoof-pill"
                          title={`AASIST-L Voice Forensics: ${clonedPct}% Cloned / ${100 - clonedPct}% Natural`}
                          style={{
                            color: isHigh ? '#FCA5A5' : isMed ? '#FDE68A' : '#6EE7B7',
                            borderColor: isHigh ? 'rgba(239,68,68,0.4)' : isMed ? 'rgba(245,158,11,0.4)' : 'rgba(16,185,129,0.35)',
                            backgroundColor: isHigh ? 'rgba(239,68,68,0.12)' : isMed ? 'rgba(245,158,11,0.12)' : 'rgba(16,185,129,0.1)',
                          }}
                        >
                          {clonedPct}% Cloned
                        </span>
                      )
                    })()}

                    {report ? (
                      <div className="ov-score-pill" style={{ borderColor: `${getScoreColor(report.score)}55` }}>
                        <span
                          className="ov-score-pill__num"
                          style={{ color: getScoreColor(report.score) }}
                        >
                          {report.score}
                        </span>
                        <span className="ov-score-pill__denom">/100</span>
                      </div>
                    ) : null}

                    <span
                      className={`risk-badge ${
                        riskLvl && RISK_LEVEL_BADGE[riskLvl]
                          ? RISK_LEVEL_BADGE[riskLvl]
                          : STATUS_BADGE[entry.status] ?? ''
                      }`}
                    >
                      {riskLvl ? `${riskLvl.toUpperCase()} RISK` : STATUS_LABEL[entry.status] ?? entry.status}
                    </span>

                    <span className="activity-item__time">{formatDate(entry.created_at)}</span>

                    {canOpen && (
                      <ArrowRightIcon size={14} className="ov-feed-item__arrow" aria-hidden="true" />
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* ── Protection Modules & Quick Launch Deck ───────────────── */}
      <section className="overview-section ov-card-enter" style={{ animationDelay: '360ms' }} aria-labelledby="quick-actions-heading">
        <div className="overview-section__header">
          <h2 id="quick-actions-heading" className="section-title">
            Protection Modules
          </h2>
          <span className="ov-panel__caption">Jump directly into any VISHWAS analysis workflow.</span>
        </div>

        <div className="ov-module-grid">
          <button className="ov-module-card" onClick={() => onNavigate('live')}>
            <div className="ov-module-card__head">
              <span className="quick-action-btn__icon quick-action-btn__icon--accent">
                <RadioIcon size={18} aria-hidden="true" />
              </span>
              <span className="ov-module-card__tag">REAL-TIME</span>
            </div>
            <h3 className="ov-module-card__title">Live Call Monitor</h3>
            <p className="ov-module-card__desc">
              Stream live WebRTC, cellular, or text sessions with instant rolling fraud scores.
            </p>
            <span className="ov-module-card__cta">
              Open Monitor <ArrowRightIcon size={13} aria-hidden="true" />
            </span>
          </button>

          <button className="ov-module-card" onClick={() => onNavigate('analyse')}>
            <div className="ov-module-card__head">
              <span className="quick-action-btn__icon quick-action-btn__icon--muted">
                <MicVocalIcon size={18} aria-hidden="true" />
              </span>
              <span className="ov-module-card__tag">FORENSIC</span>
            </div>
            <h3 className="ov-module-card__title">Analyse a Call</h3>
            <p className="ov-module-card__desc">
              Upload WAV, MP3, or M4A recordings for Whisper ASR, PII masking, and v3 scoring.
            </p>
            <span className="ov-module-card__cta">
              Upload Audio <ArrowRightIcon size={13} aria-hidden="true" />
            </span>
          </button>

          <button className="ov-module-card" onClick={() => onNavigate('voice-detection')}>
            <div className="ov-module-card__head">
              <span className="quick-action-btn__icon quick-action-btn__icon--purple">
                <ActivityIcon size={18} aria-hidden="true" />
              </span>
              <span className="ov-module-card__tag">AASIST-L</span>
            </div>
            <h3 className="ov-module-card__title">Live Voice Detection</h3>
            <p className="ov-module-card__desc">
              Detect AI voice cloning and synthetic speech via live microphone waveform streaming.
            </p>
            <span className="ov-module-card__cta">
              Test Voice <ArrowRightIcon size={13} aria-hidden="true" />
            </span>
          </button>

          <button className="ov-module-card" onClick={() => onNavigate('trust-graph')}>
            <div className="ov-module-card__head">
              <span className="quick-action-btn__icon quick-action-btn__icon--accent">
                <GitForkIcon size={18} aria-hidden="true" />
              </span>
              <span className="ov-module-card__tag">IDENTITY</span>
            </div>
            <h3 className="ov-module-card__title">Trust Graph</h3>
            <p className="ov-module-card__desc">
              Enrol family & bank voiceprints, manage phone numbers, and inspect trust levels.
            </p>
            <span className="ov-module-card__cta">
              Explore Network <ArrowRightIcon size={13} aria-hidden="true" />
            </span>
          </button>

          <button className="ov-module-card" onClick={() => onNavigate('mock-simulator')}>
            <div className="ov-module-card__head">
              <span className="quick-action-btn__icon quick-action-btn__icon--warn">
                <FlaskConicalIcon size={18} aria-hidden="true" />
              </span>
              <span className="ov-module-card__tag">SIMULATOR</span>
            </div>
            <h3 className="ov-module-card__title">Mock Call Simulator</h3>
            <p className="ov-module-card__desc">
              Replay realistic scam & legitimate call scenarios over simulated Twilio audio streams.
            </p>
            <span className="ov-module-card__cta">
              Launch Simulator <ArrowRightIcon size={13} aria-hidden="true" />
            </span>
          </button>

          <button className="ov-module-card" onClick={() => onNavigate('history')}>
            <div className="ov-module-card__head">
              <span className="quick-action-btn__icon quick-action-btn__icon--muted">
                <ShieldCheckIcon size={18} aria-hidden="true" />
              </span>
              <span className="ov-module-card__tag">AUDIT LOG</span>
            </div>
            <h3 className="ov-module-card__title">Call History & Integrity</h3>
            <p className="ov-module-card__desc">
              Inspect past verdicts, counterfactual explanations, and SHA-256 tamper verification.
            </p>
            <span className="ov-module-card__cta">
              View History <ArrowRightIcon size={13} aria-hidden="true" />
            </span>
          </button>
        </div>
      </section>
    </div>
  )
}
