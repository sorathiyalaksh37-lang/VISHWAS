import { useState } from 'react'
import { PREVIEW_CONTACTS, PREVIEW_EDGES, type NodeCategory } from '../../data/sampleData'
import type { TrustContact } from '../../services/api'

interface GraphNodeView {
  id: string
  label: string
  category: NodeCategory
  relation: string
  trustLabel: string
  enrolled?: boolean
  x: number
  y: number
}

const NODE_COLOR: Record<NodeCategory, string> = {
  self: '#10B981',
  trusted: '#3B82F6',
  verified: '#8B5CF6',
  unverified: '#EF4444',
  pending: '#F59E0B',
}

const LEGEND = [
  { color: '#10B981', label: 'You (Owner)' },
  { color: '#3B82F6', label: 'Trusted' },
  { color: '#8B5CF6', label: 'Verified' },
  { color: '#F59E0B', label: 'Suspicious / Pending' },
  { color: '#EF4444', label: 'Flagged / Unverified' },
]

const PREVIEW_POS: Record<string, { x: number; y: number; relation: string; trustLabel: string }> = {
  self: { x: 190, y: 110, relation: 'Account owner', trustLabel: '100% Verified' },
  family: { x: 64, y: 48, relation: 'Family', trustLabel: 'Trusted (96%)' },
  friend: { x: 64, y: 172, relation: 'Personal', trustLabel: 'Trusted (88%)' },
  bank: { x: 316, y: 48, relation: 'Institution', trustLabel: 'Verified (82%)' },
  'unknown-prev': { x: 316, y: 172, relation: 'Unknown caller', trustLabel: 'Unverified (10%)' },
}

function mapTrustToCategory(level: string | undefined): NodeCategory {
  switch ((level || '').toLowerCase()) {
    case 'low':
      return 'unverified'
    case 'medium':
      return 'pending'
    default:
      return 'trusted'
  }
}

export interface TrustGraphPreviewProps {
  contacts?: TrustContact[]
}

/**
 * Interactive animated SVG Trust Graph preview.
 * Renders real enrolled contacts when available, falling back to illustrative demo data.
 */
export function TrustGraphPreview({ contacts = [] }: TrustGraphPreviewProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const useLive = contacts.length > 0

  const nodes: GraphNodeView[] = useLive
    ? [
        {
          id: 'self',
          label: 'You',
          category: 'self',
          relation: 'Account owner',
          trustLabel: 'Root Identity',
          enrolled: true,
          x: 190,
          y: 110,
        },
        ...contacts.slice(0, 6).map((c, idx, arr) => {
          const angle = (idx / arr.length) * Math.PI * 2 - Math.PI / 2
          const rx = 128
          const ry = 76
          const cat: NodeCategory =
            c.voiceprint_enrolled && c.trust_level === 'high'
              ? 'verified'
              : mapTrustToCategory(c.trust_level)
          return {
            id: c.contact_id,
            label: c.name,
            category: cat,
            relation: c.relation || 'Contact',
            trustLabel: `${c.trust_level.toUpperCase()} TRUST${c.voiceprint_enrolled ? ' · Voiceprint' : ''}`,
            enrolled: c.voiceprint_enrolled,
            x: 190 + rx * Math.cos(angle),
            y: 110 + ry * Math.sin(angle),
          }
        }),
      ]
    : PREVIEW_CONTACTS.map((node) => {
        const meta = PREVIEW_POS[node.id] ?? {
          x: 190,
          y: 110,
          relation: 'Contact',
          trustLabel: 'Demo',
        }
        return {
          id: node.id,
          label: node.label,
          category: node.category,
          relation: meta.relation,
          trustLabel: meta.trustLabel,
          x: meta.x,
          y: meta.y,
        }
      })

  const edges = useLive
    ? nodes.filter((n) => n.id !== 'self').map((n) => ({ source: 'self', target: n.id }))
    : PREVIEW_EDGES

  const nodeMap = Object.fromEntries(nodes.map((n) => [n.id, n]))
  const activeNode = hoveredId ? nodeMap[hoveredId] : nodeMap['self']

  return (
    <div className="tg-preview" aria-label="Interactive trust graph preview">
      <div className="tg-preview__canvas-wrap">
        <svg
          viewBox="0 0 380 220"
          className="tg-preview__svg"
          role="img"
          aria-label={useLive ? 'Live Trust Graph network' : 'Demo Trust Graph network'}
        >
          <defs>
            <radialGradient id="tgCenterGlow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#10B981" stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* Subtle ambient center glow + animated radar rings */}
          <circle cx={190} cy={110} r={85} fill="url(#tgCenterGlow)" />
          <circle cx={190} cy={110} r={44} className="tg-radar-ring" />
          <circle cx={190} cy={110} r={74} className="tg-radar-ring tg-radar-ring--delayed" />

          {/* Animated data-flow edges */}
          {edges.map((edge, idx) => {
            const src = nodeMap[edge.source]
            const tgt = nodeMap[edge.target]
            if (!src || !tgt) return null
            const color = NODE_COLOR[tgt.category]
            const isHighlighted = hoveredId === tgt.id || hoveredId === 'self'
            return (
              <g key={`${edge.source}-${edge.target}`}>
                <line
                  x1={src.x}
                  y1={src.y}
                  x2={tgt.x}
                  y2={tgt.y}
                  stroke={color}
                  strokeOpacity={isHighlighted ? 0.65 : 0.25}
                  strokeWidth={isHighlighted ? 2 : 1.25}
                />
                <line
                  x1={src.x}
                  y1={src.y}
                  x2={tgt.x}
                  y2={tgt.y}
                  stroke={color}
                  strokeOpacity={0.8}
                  strokeWidth={1.5}
                  strokeDasharray="4 10"
                  className="tg-edge-flow"
                  style={{ animationDelay: `${idx * 0.25}s` }}
                />
              </g>
            )
          })}

          {/* Nodes */}
          {nodes.map((node, idx) => {
            const isSelf = node.category === 'self'
            const isHovered = hoveredId === node.id
            const r = isSelf ? 22 : isHovered ? 19 : 16
            const color = NODE_COLOR[node.category]
            const shortLabel =
              node.label.length > 13 ? `${node.label.slice(0, 12)}…` : node.label

            return (
              <g
                key={node.id}
                transform={`translate(${node.x},${node.y})`}
                className="tg-node-group"
                style={{ animationDelay: `${idx * 90}ms`, cursor: 'pointer' }}
                onMouseEnter={() => setHoveredId(node.id)}
                onMouseLeave={() => setHoveredId(null)}
              >
                {isSelf && (
                  <circle
                    r={30}
                    fill="none"
                    stroke="#10B981"
                    strokeOpacity={0.35}
                    strokeWidth={1}
                    className="tg-self-halo"
                  />
                )}
                <circle
                  r={r}
                  fill="#0B1120"
                  stroke={color}
                  strokeWidth={isSelf || isHovered ? 2.25 : 1.5}
                />
                <circle r={r - 2} fill={`${color}24`} />
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={isSelf ? 11 : 9.5}
                  fontWeight="700"
                  fill={color}
                  fontFamily="Inter, sans-serif"
                >
                  {node.label.charAt(0).toUpperCase()}
                </text>
                <text
                  textAnchor="middle"
                  y={r + 12}
                  fontSize={8.5}
                  fontWeight={isHovered ? '600' : '500'}
                  fill={isHovered ? '#F9FAFB' : '#9CA3AF'}
                  fontFamily="Inter, sans-serif"
                >
                  {shortLabel}
                </text>
              </g>
            )
          })}
        </svg>

        {activeNode && (
          <div className="tg-preview__inspector" aria-live="polite">
            <span
              className="tg-preview__inspector-dot"
              style={{ backgroundColor: NODE_COLOR[activeNode.category] }}
            />
            <span className="tg-preview__inspector-name">{activeNode.label}</span>
            <span className="tg-preview__inspector-sep">·</span>
            <span className="tg-preview__inspector-rel">{activeNode.relation}</span>
            <span className="tg-preview__inspector-badge">{activeNode.trustLabel}</span>
          </div>
        )}
      </div>

      {/* Legend */}
      <div className="tg-preview__legend" aria-label="Legend">
        {LEGEND.map(({ color, label }) => (
          <span key={label} className="tg-preview__legend-item">
            <span
              className="tg-preview__legend-dot"
              style={{ background: color }}
              aria-hidden="true"
            />
            {label}
          </span>
        ))}
      </div>
    </div>
  )
}
