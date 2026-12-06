import { useEffect, useState, type ReactNode } from 'react'

export interface SummaryCardProps {
  label: string
  /** Pass `null` when value is not yet available from backend */
  value: string | null
  icon: ReactNode
  /** Optional colour modifier: 'accent' | 'warn' | 'critical' | 'muted' | 'info' */
  variant?: 'accent' | 'warn' | 'critical' | 'muted' | 'info'
  /** Optional secondary detail line */
  subtitle?: string
  /** Optional progress bar percentage (0–100) */
  progress?: number | null
  /** Optional pulse indicator dot */
  pulse?: boolean
  /** Optional stagger delay in ms */
  delayMs?: number
}

/**
 * Animated KPI card with count-up number transition, hover glow, and optional progress bar.
 */
export function SummaryCard({
  label,
  value,
  icon,
  variant = 'muted',
  subtitle,
  progress,
  pulse = false,
  delayMs = 0,
}: SummaryCardProps) {
  const [displayValue, setDisplayValue] = useState<string | null>(value)

  useEffect(() => {
    if (value === null || value === '—') {
      setDisplayValue(value)
      return
    }

    // Extract leading number (supports integers or decimals with optional suffix like /100 or %)
    const match = value.match(/^(\d+(?:\.\d+)?)(.*)$/)
    if (!match) {
      setDisplayValue(value)
      return
    }

    const target = parseFloat(match[1])
    const suffix = match[2] || ''
    const hasDecimal = match[1].includes('.')
    const duration = 550
    const startTime = performance.now()
    let rafId = 0

    function tick(now: number) {
      const elapsed = now - startTime
      const t = Math.min(1, elapsed / duration)
      // Ease-out cubic
      const eased = 1 - Math.pow(1 - t, 3)
      const current = target * eased
      const formatted = hasDecimal ? current.toFixed(1) : String(Math.round(current))
      setDisplayValue(`${formatted}${suffix}`)
      if (t < 1) {
        rafId = requestAnimationFrame(tick)
      }
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [value])

  return (
    <div
      className={`summary-card summary-card--${variant} ov-card-enter`}
      style={{ animationDelay: `${delayMs}ms` }}
      role="status"
      aria-label={`${label}: ${value ?? 'not available'}`}
    >
      <div className="summary-card__top">
        <div className="summary-card__icon" aria-hidden="true">
          {icon}
        </div>
        {pulse && <span className="ov-live-dot" aria-hidden="true" />}
      </div>

      <div className="summary-card__body">
        <span className="summary-card__value">{displayValue ?? '—'}</span>
        <span className="summary-card__label">{label}</span>
        {subtitle && <span className="summary-card__subtitle">{subtitle}</span>}
      </div>

      {typeof progress === 'number' && (
        <div className="summary-card__bar" aria-hidden="true">
          <div
            className="summary-card__bar-fill"
            style={{ width: `${Math.max(4, Math.min(100, progress))}%` }}
          />
        </div>
      )}
    </div>
  )
}
