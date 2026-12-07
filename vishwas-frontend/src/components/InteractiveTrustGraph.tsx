import { useEffect, useRef, useCallback } from 'react'

interface GraphNode {
  id: string
  label: string
  relation: string
  enrolled: boolean
  trust_level: string
  x: number
  y: number
  vx: number
  vy: number
}

interface InteractiveTrustGraphProps {
  nodes: GraphNode[]
  selected: string | null
  onSelect: (id: string) => void
}

function trustColor(trust: string): string {
  switch (trust.toLowerCase()) {
    case 'low':    return '#ef4444'
    case 'medium': return '#f59e0b'
    default:       return '#10b981'
  }
}

function cleanInitials(label: string): string {
  const words = label
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0) return label.slice(0, 2).toUpperCase() || '?'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return (words[0][0] + words[1][0]).toUpperCase()
}

export function InteractiveTrustGraph({ nodes, selected, onSelect }: InteractiveTrustGraphProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const nodesRef = useRef<GraphNode[]>([])
  const dragNodeRef = useRef<string | null>(null)
  const mouseRef = useRef({ x: 0, y: 0 })
  const animRef = useRef<number>(0)

  // Always sync incoming node properties (trust_level, label, relation, enrolled) while preserving live positions
  useEffect(() => {
    const existingById = new Map(nodesRef.current.map(n => [n.id, n]))
    nodesRef.current = nodes.map(n => {
      const prev = existingById.get(n.id)
      if (prev) {
        return {
          ...prev,
          label: n.label,
          relation: n.relation,
          enrolled: n.enrolled,
          trust_level: n.trust_level,
        }
      }
      return { ...n }
    })
  }, [nodes])

  // Physics simulation
  const simulate = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const W = canvas.offsetWidth
    const H = canvas.offsetHeight
    const cx = W / 2
    const cy = H / 2

    nodesRef.current.forEach(n => {
      if (dragNodeRef.current === n.id) {
        // Dragged node smoothly follows mouse
        n.x += (mouseRef.current.x - n.x) * 0.25
        n.y += (mouseRef.current.y - n.y) * 0.25
        n.vx = 0
        n.vy = 0
        return
      }

      // Spring force toward circular formation
      const angle = nodesRef.current.findIndex(node => node.id === n.id) / nodesRef.current.length * Math.PI * 2 - Math.PI / 2
      const targetRadius = Math.min(W, H) * 0.32
      const targetX = cx + targetRadius * Math.cos(angle)
      const targetY = cy + targetRadius * Math.sin(angle)

      const dx = targetX - n.x
      const dy = targetY - n.y
      n.vx += dx * 0.03
      n.vy += dy * 0.03

      // Repulsion from other nodes
      nodesRef.current.forEach(other => {
        if (other.id === n.id) return
        const dx = n.x - other.x
        const dy = n.y - other.y
        const dist = Math.sqrt(dx * dx + dy * dy)
        if (dist < 100 && dist > 0) {
          const repelForce = (100 - dist) * 0.08
          n.vx += (dx / dist) * repelForce
          n.vy += (dy / dist) * repelForce
        }
      })

      // Damping
      n.vx *= 0.82
      n.vy *= 0.82

      // Update position
      n.x += n.vx
      n.y += n.vy

      // Boundaries
      const margin = 50
      if (n.x < margin) { n.x = margin; n.vx *= -0.5 }
      if (n.x > W - margin) { n.x = W - margin; n.vx *= -0.5 }
      if (n.y < margin) { n.y = margin; n.vy *= -0.5 }
      if (n.y > H - margin) { n.y = H - margin; n.vy *= -0.5 }
    })
  }, [])

  // Drawing
  const draw = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    const W = canvas.width
    const H = canvas.height
    const scale = window.devicePixelRatio
    
    ctx.clearRect(0, 0, W, H)

    const cx = (W / scale) / 2
    const cy = (H / scale) / 2

    // Draw edges with glow
    nodesRef.current.forEach(n => {
      ctx.save()
      const color = trustColor(n.trust_level)
      const alpha = n.trust_level === 'low' ? 0.7 : n.enrolled ? 0.6 : 0.4
      
      ctx.globalAlpha = alpha
      ctx.beginPath()
      ctx.moveTo(cx, cy)
      ctx.lineTo(n.x, n.y)
      ctx.strokeStyle = color
      ctx.lineWidth = n.trust_level === 'low' ? 3 : n.enrolled ? 2.5 : 2
      ctx.shadowColor = color
      ctx.shadowBlur = 10
      ctx.setLineDash(n.trust_level === 'low' ? [10, 5] : n.enrolled ? [] : [8, 8])
      ctx.stroke()
      ctx.restore()
    })

    // Draw center "YOU" node with pulse
    const time = Date.now() / 1000
    const pulse = 1 + Math.sin(time * 2) * 0.08
    
    ctx.save()
    // Outer pulse ring
    ctx.globalAlpha = 0.15
    ctx.beginPath()
    ctx.arc(cx, cy, 36 * pulse, 0, Math.PI * 2)
    ctx.fillStyle = '#10b981'
    ctx.fill()
    
    // Main node
    ctx.globalAlpha = 1
    ctx.beginPath()
    ctx.arc(cx, cy, 30, 0, Math.PI * 2)
    const gradient = ctx.createRadialGradient(cx, cy - 10, 0, cx, cy, 30)
    gradient.addColorStop(0, '#34d399')
    gradient.addColorStop(1, '#059669')
    ctx.fillStyle = gradient
    ctx.fill()
    ctx.strokeStyle = '#10b981'
    ctx.lineWidth = 3
    ctx.shadowColor = '#10b981'
    ctx.shadowBlur = 20
    ctx.stroke()
    
    // Text
    ctx.shadowBlur = 0
    ctx.fillStyle = '#fff'
    ctx.font = 'bold 14px Inter, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('YOU', cx, cy)
    ctx.restore()

    // Draw contact nodes
    nodesRef.current.forEach(n => {
      const isSelected = n.id === selected
      const isDragging = n.id === dragNodeRef.current
      const color = trustColor(n.trust_level)
      const r = (isSelected || isDragging) ? 28 : 24

      ctx.save()

      // Glow for selected/dragging
      if (isSelected || isDragging) {
        ctx.globalAlpha = 0.3
        ctx.beginPath()
        ctx.arc(n.x, n.y, r + 15, 0, Math.PI * 2)
        ctx.fillStyle = color
        ctx.fill()
      }

      // Node shadow
      ctx.globalAlpha = 1
      ctx.shadowColor = 'rgba(0,0,0,0.5)'
      ctx.shadowBlur = 15
      ctx.shadowOffsetY = 5

      // Node background
      ctx.beginPath()
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2)
      const nodeGradient = ctx.createRadialGradient(n.x, n.y - r * 0.4, 0, n.x, n.y, r)
      nodeGradient.addColorStop(0, '#1e293b')
      nodeGradient.addColorStop(1, '#0f172a')
      ctx.fillStyle = nodeGradient
      ctx.fill()

      // Node border with glow
      ctx.shadowBlur = isDragging ? 25 : isSelected ? 18 : 12
      ctx.shadowColor = color
      ctx.strokeStyle = color
      ctx.lineWidth = (isSelected || isDragging) ? 4 : 3
      ctx.stroke()

      // Initials (alphanumeric, emoji-safe)
      ctx.shadowBlur = 0
      const initials = cleanInitials(n.label)
      ctx.fillStyle = color
      ctx.font = `${(isSelected || isDragging) ? 'bold' : '600'} ${(isSelected || isDragging) ? 15 : 13}px Inter, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(initials, n.x, n.y)

      // Label + relation subtitle below node
      const displayLabel = n.label.length > 18 ? `${n.label.slice(0, 17)}…` : n.label
      ctx.fillStyle = (isSelected || isDragging) ? '#f1f5f9' : '#cbd5e1'
      ctx.font = `${(isSelected || isDragging) ? '600' : '500'} 13px Inter, sans-serif`
      ctx.fillText(displayLabel, n.x, n.y + r + 17)
      if (n.relation) {
        ctx.fillStyle = '#94a3b8'
        ctx.font = '500 10px Inter, sans-serif'
        ctx.fillText(n.relation, n.x, n.y + r + 32)
      }

      // Status indicator
      ctx.shadowBlur = 0
      if (n.trust_level === 'low') {
        ctx.beginPath()
        ctx.arc(n.x + r - 7, n.y - r + 7, 8, 0, Math.PI * 2)
        ctx.fillStyle = '#ef4444'
        ctx.fill()
        ctx.strokeStyle = '#0f172a'
        ctx.lineWidth = 3
        ctx.stroke()
        ctx.fillStyle = '#fff'
        ctx.font = 'bold 10px Inter, sans-serif'
        ctx.fillText('!', n.x + r - 7, n.y - r + 7)
      } else if (n.enrolled) {
        ctx.beginPath()
        ctx.arc(n.x + r - 7, n.y - r + 7, 7, 0, Math.PI * 2)
        ctx.fillStyle = '#10b981'
        ctx.fill()
        ctx.strokeStyle = '#0f172a'
        ctx.lineWidth = 3
        ctx.stroke()
        ctx.fillStyle = '#fff'
        ctx.font = 'bold 9px Inter, sans-serif'
        ctx.fillText('✓', n.x + r - 7, n.y - r + 7)
      } else if (n.trust_level === 'medium') {
        ctx.beginPath()
        ctx.arc(n.x + r - 7, n.y - r + 7, 7, 0, Math.PI * 2)
        ctx.fillStyle = '#f59e0b'
        ctx.fill()
        ctx.strokeStyle = '#0f172a'
        ctx.lineWidth = 3
        ctx.stroke()
      }

      ctx.restore()
    })
  }, [selected])

  // Canvas setup
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    
    const resize = () => {
      const dpr = window.devicePixelRatio || 1
      canvas.width = canvas.offsetWidth * dpr
      canvas.height = canvas.offsetHeight * dpr
      const ctx = canvas.getContext('2d')!
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])

  // Animation loop
  useEffect(() => {
    const loop = () => {
      simulate()
      draw()
      animRef.current = requestAnimationFrame(loop)
    }
    animRef.current = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(animRef.current)
  }, [simulate, draw])

  // Mouse/Touch handlers
  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current!
    const rect = canvas.getBoundingClientRect()
    const mx = e.clientX - rect.left
    const my = e.clientY - rect.top

    for (const n of nodesRef.current) {
      const dx = mx - n.x
      const dy = my - n.y
      if (Math.sqrt(dx * dx + dy * dy) < 28) {
        dragNodeRef.current = n.id
        onSelect(n.id)
        canvas.style.cursor = 'grabbing'
        e.preventDefault()
        return
      }
    }
    onSelect('')
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current!
    const rect = canvas.getBoundingClientRect()
    mouseRef.current = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top
    }

    if (dragNodeRef.current) {
      canvas.style.cursor = 'grabbing'
    } else {
      let hovering = false
      for (const n of nodesRef.current) {
        const dx = mouseRef.current.x - n.x
        const dy = mouseRef.current.y - n.y
        if (Math.sqrt(dx * dx + dy * dy) < 28) {
          hovering = true
          break
        }
      }
      canvas.style.cursor = hovering ? 'grab' : 'default'
    }
  }

  function handlePointerUp() {
    dragNodeRef.current = null
    if (canvasRef.current) {
      canvasRef.current.style.cursor = 'grab'
    }
  }

  return (
    <canvas
      ref={canvasRef}
      style={{ 
        width: '100%', 
        height: '100%', 
        borderRadius: 12,
        touchAction: 'none',
        cursor: 'grab'
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerUp}
    />
  )
}
