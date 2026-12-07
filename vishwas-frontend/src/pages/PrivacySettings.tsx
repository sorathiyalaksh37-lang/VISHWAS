import { useCallback, useEffect, useState } from 'react'
import {
  CheckCircle2Icon,
  DatabaseIcon,
  LayoutIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ServerIcon,
  Settings2Icon,
  WifiOffIcon,
} from 'lucide-react'
import { apiClient, type HealthResponse } from '../services/api'

const PREFS_KEY = 'vishwas:ui-prefs'

interface UIPrefs {
  compactLayout: boolean
}

const DEFAULT_PREFS: UIPrefs = { compactLayout: false }

function loadPrefs(): UIPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (raw) return { ...DEFAULT_PREFS, ...JSON.parse(raw) }
  } catch {
    // Fall through to defaults
  }
  return { ...DEFAULT_PREFS }
}

function savePrefs(prefs: UIPrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    window.dispatchEvent(new Event('vishwas:prefs-changed'))
  } catch {
    // Ignore storage errors
  }
}

/**
 * Privacy & Settings page — live backend connectivity diagnostics,
 * accurate data-handling statements, and interface preferences.
 */
export function PrivacySettings() {
  const [prefs, setPrefs] = useState<UIPrefs>(loadPrefs)
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [checking, setChecking] = useState(true)

  const checkBackend = useCallback(async () => {
    setChecking(true)
    const res = await apiClient.checkHealth()
    setHealth(res)
    setChecking(false)
  }, [])

  useEffect(() => {
    void checkBackend()
  }, [checkBackend])

  useEffect(() => {
    savePrefs(prefs)
  }, [prefs])

  function toggleCompactLayout() {
    setPrefs((p) => ({ ...p, compactLayout: !p.compactLayout }))
  }

  function resetPrefs() {
    const defaults = { ...DEFAULT_PREFS }
    setPrefs(defaults)
    savePrefs(defaults)
  }

  const isConnected = health !== null && health.status === 'ok'

  return (
    <div className="page-content">
      {/* Page heading */}
      <div className="page-heading">
        <div className="page-heading__icon-wrap" aria-hidden="true">
          <Settings2Icon size={20} strokeWidth={1.75} />
        </div>
        <div>
          <h1 className="page-heading__title">Privacy &amp; Settings</h1>
          <p className="page-heading__subtitle">
            Backend analysis status, local data handling policies, and interface preferences.
          </p>
        </div>
      </div>

      {/* ── Section 1: Live Backend Connection & Analysis Engine ─────────── */}
      <section className="settings-section" aria-labelledby="backend-status-heading">
        <div className="settings-section__header">
          <div className="settings-section__icon" aria-hidden="true">
            <ServerIcon size={16} strokeWidth={1.75} />
          </div>
          <h2 id="backend-status-heading" className="settings-section__title">
            Backend Analysis Engine
          </h2>
        </div>

        <div className="settings-section__body">
          <div className="connection-row">
            <div
              className={`connection-status${isConnected ? ' topbar__status--connected' : ''}`}
              role="status"
            >
              {isConnected ? (
                <CheckCircle2Icon size={14} className="text-emerald-400" aria-hidden="true" />
              ) : (
                <WifiOffIcon size={14} className="connection-status__icon" aria-hidden="true" />
              )}
              <span>
                {checking
                  ? 'Checking backend connection...'
                  : isConnected
                  ? `Connected to ${health.service} v${health.version}`
                  : 'Backend not reachable — start backend service on port 8000'}
              </span>
            </div>

            <button
              type="button"
              className="btn-ghost btn-ghost--sm"
              onClick={() => void checkBackend()}
              disabled={checking}
            >
              <RefreshCwIcon size={13} className={checking ? 'ov-spin' : ''} aria-hidden="true" />
              {checking ? 'Checking...' : 'Test Connection'}
            </button>
          </div>

          {isConnected ? (
            <div className="flex flex-wrap gap-2 pt-1">
              <span className="ov-trust-pill">
                Analysis Mode:{' '}
                <strong className="text-emerald-400 uppercase ml-1">
                  {health.analysis_mode || 'real'}
                </strong>
              </span>
              <span className="ov-trust-pill">
                ASR Engine: <strong className="text-slate-200 ml-1">faster-whisper</strong>
              </span>
              <span className="ov-trust-pill">
                Voice Anti-Spoof:{' '}
                <strong className="text-emerald-400 ml-1">
                  {health.voice_layer_enabled !== false ? 'AASIST-L Active' : 'Disabled'}
                </strong>
              </span>
            </div>
          ) : (
            !checking && (
              <p className="connection-notice" role="alert">
                The frontend cannot reach <code>/api/v1/health</code>. Run <code>./start.sh</code> in
                the project root to start the FastAPI analysis backend.
              </p>
            )
          )}
        </div>
      </section>

      {/* ── Section 2: Privacy and Data Handling ─────────────────────────── */}
      <section className="settings-section" aria-labelledby="privacy-heading">
        <div className="settings-section__header">
          <div className="settings-section__icon" aria-hidden="true">
            <DatabaseIcon size={16} strokeWidth={1.75} />
          </div>
          <h2 id="privacy-heading" className="settings-section__title">
            Privacy and Data Handling
          </h2>
        </div>

        <div className="settings-section__body">
          <div className="privacy-statement">
            <ul className="privacy-list" role="list">
              <li className="privacy-list__item">
                <span className="privacy-list__dot" aria-hidden="true" />
                <span>
                  <strong>Local backend processing.</strong> Audio recordings uploaded in Analyse a Call
                  or Live Voice Detection are sent only to your configured VISHWAS FastAPI backend
                  (stored in <code>backend/storage/uploads/</code> with SHA-256 integrity hashes in{' '}
                  <code>backend/vishwas.db</code>).
                </span>
              </li>
              <li className="privacy-list__item">
                <span className="privacy-list__dot" aria-hidden="true" />
                <span>
                  <strong>PII redaction before scoring.</strong> Sensitive identifiers (OTPs, phone
                  numbers, email addresses, account numbers) are masked before evidence extraction and
                  deterministic Trust Judge scoring.
                </span>
              </li>
              <li className="privacy-list__item">
                <span className="privacy-list__dot" aria-hidden="true" />
                <span>
                  <strong>Voiceprint embeddings only.</strong> Enrolled Trust Graph contacts retain
                  speaker embeddings in SQLite rather than raw enrollment audio files.
                </span>
              </li>
              <li className="privacy-list__item">
                <span className="privacy-list__dot" aria-hidden="true" />
                <span>
                  <strong>Browser storage scope.</strong> Only your JWT session token, user profile,
                  and UI layout preferences are stored in browser <code>localStorage</code>.
                </span>
              </li>
            </ul>
          </div>
        </div>
      </section>

      {/* ── Section 3: Interface Preferences ─────────────────────────────── */}
      <section className="settings-section" aria-labelledby="prefs-heading">
        <div className="settings-section__header">
          <div className="settings-section__icon" aria-hidden="true">
            <LayoutIcon size={16} strokeWidth={1.75} />
          </div>
          <h2 id="prefs-heading" className="settings-section__title">
            Interface Preferences
          </h2>
        </div>

        <div className="settings-section__body">
          <div className="pref-row">
            <div className="pref-row__text">
              <span className="pref-row__label">Compact Layout</span>
              <span className="pref-row__description">
                Reduces padding and spacing throughout the interface. Takes effect immediately.
              </span>
            </div>
            <button
              role="switch"
              aria-checked={prefs.compactLayout}
              aria-label="Toggle compact layout"
              className={`toggle${prefs.compactLayout ? ' toggle--on' : ''}`}
              onClick={toggleCompactLayout}
            >
              <span className="toggle__thumb" />
            </button>
          </div>

          <div className="pref-divider" />

          <div className="pref-row">
            <div className="pref-row__text">
              <span className="pref-row__label">Reset Preferences</span>
              <span className="pref-row__description">
                Restore all interface preferences to their defaults.
              </span>
            </div>
            <button
              className="btn-ghost btn-ghost--sm btn-ghost--destructive"
              onClick={resetPrefs}
              aria-label="Reset interface preferences to default"
            >
              <RotateCcwIcon size={13} aria-hidden="true" />
              Reset
            </button>
          </div>

          <p className="prefs-note" role="note">
            Preferences are stored in your browser&apos;s localStorage under the key&nbsp;
            <code>{PREFS_KEY}</code>.
          </p>
        </div>
      </section>
    </div>
  )
}
