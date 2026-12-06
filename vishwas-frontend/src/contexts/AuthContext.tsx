import { createContext, useContext, useState, useEffect, type ReactNode } from 'react'
import { apiClient } from '../services/api'

interface User {
  id: string
  email: string
  full_name: string | null
  is_active: boolean
  is_admin: boolean
}

interface AuthContextType {
  user: User | null
  token: string | null
  isAuthenticated: boolean
  isLoading: boolean
  login: (email: string, password: string) => Promise<{ success: boolean; error?: string }>
  register: (email: string, password: string, fullName?: string) => Promise<{ success: boolean; error?: string }>
  logout: () => void
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

const TOKEN_KEY = 'vishwas:auth_token'
const USER_KEY = 'vishwas:user'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [token, setToken] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)

  // Load token and user from localStorage on mount
  useEffect(() => {
    async function initAuth() {
      // Always clear stale localStorage first, then re-validate
      const storedToken = localStorage.getItem(TOKEN_KEY)

      if (storedToken) {
        // Verify the stored token is still valid with the backend
        const userData = await apiClient.getCurrentUser()
        if (userData) {
          // Token valid — restore session
          setToken(storedToken)
          setUser(userData)
          localStorage.setItem(USER_KEY, JSON.stringify(userData))
          console.log('[Auth] ✓ Session restored for', userData.email)
          setIsLoading(false)
          return
        }
        // Token expired/invalid — clear it and auto-login
        console.log('[Auth] Stored token invalid/expired, clearing and re-authenticating')
        localStorage.removeItem(TOKEN_KEY)
        localStorage.removeItem(USER_KEY)
      }

      // No valid token — auto-login
      console.log('[Auth] No valid session, attempting auto-login...')
      await autoLogin()
      setIsLoading(false)
    }

    async function autoLogin() {
      // Primary credentials
      const credentials = [
        { email: 'Shubham21@gmail.com', password: 'Shubham' },
        { email: 'admin@vishwas.local', password: 'admin123' },
        { email: 'demo@example.com', password: 'demo123' },
      ]

      for (const cred of credentials) {
        try {
          console.log(`[Auth] Trying auto-login as ${cred.email}...`)
          const response = await apiClient.login(cred.email, cred.password)
          if (response) {
            const { access_token, user: userData } = response
            setToken(access_token)
            setUser(userData)
            localStorage.setItem(TOKEN_KEY, access_token)
            localStorage.setItem(USER_KEY, JSON.stringify(userData))
            console.log(`[Auth] ✓ Auto-login successful as ${userData.email}`)
            return
          }
        } catch (err) {
          console.warn(`[Auth] Login failed for ${cred.email}:`, err)
        }
      }
      console.error('[Auth] All auto-login attempts failed. User must log in manually.')
    }

    initAuth()
  }, [])

  const login = async (email: string, password: string): Promise<{ success: boolean; error?: string }> => {
    try {
      const response = await apiClient.login(email, password)
      
      if (response) {
        const { access_token, user: userData } = response
        setToken(access_token)
        setUser(userData)
        localStorage.setItem(TOKEN_KEY, access_token)
        localStorage.setItem(USER_KEY, JSON.stringify(userData))
        return { success: true }
      }
      
      return { success: false, error: 'Invalid credentials' }
    } catch (error) {
      console.error('Login error:', error)
      return { success: false, error: error instanceof Error ? error.message : 'Login failed' }
    }
  }

  const register = async (email: string, password: string, fullName?: string): Promise<{ success: boolean; error?: string }> => {
    try {
      const response = await apiClient.register(email, password, fullName)
      
      if (response) {
        const { access_token, user: userData } = response
        setToken(access_token)
        setUser(userData)
        localStorage.setItem(TOKEN_KEY, access_token)
        localStorage.setItem(USER_KEY, JSON.stringify(userData))
        return { success: true }
      }
      
      return { success: false, error: 'Registration failed' }
    } catch (error) {
      console.error('Register error:', error)
      return { success: false, error: error instanceof Error ? error.message : 'Registration failed' }
    }
  }

  const logout = () => {
    setToken(null)
    setUser(null)
    localStorage.removeItem(TOKEN_KEY)
    localStorage.removeItem(USER_KEY)
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated: !!token && !!user,
        isLoading,
        login,
        register,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
