import { useState, useEffect } from 'react'
import { apiClient } from '../services/api'

export function useBackendStatus() {
  const [isConnected, setIsConnected] = useState(false)
  const [isChecking, setIsChecking] = useState(true)

  useEffect(() => {
    let mounted = true
    let intervalId: number

    async function checkHealth() {
      try {
        const health = await apiClient.checkHealth()
        if (mounted) {
          setIsConnected(health !== null && health.status === 'ok')
          setIsChecking(false)
        }
      } catch {
        if (mounted) {
          setIsConnected(false)
          setIsChecking(false)
        }
      }
    }

    // Check immediately
    checkHealth()

    // Then check every 30 seconds
    intervalId = window.setInterval(checkHealth, 30000)

    return () => {
      mounted = false
      if (intervalId) clearInterval(intervalId)
    }
  }, [])

  return { isConnected, isChecking }
}
