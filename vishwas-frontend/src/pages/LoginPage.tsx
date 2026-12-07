import { useState, type FormEvent } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { Shield, AlertCircle, User, Mail, Lock } from 'lucide-react'

export function LoginPage() {
  const { login, register } = useAuth()
  const [isRegisterMode, setIsRegisterMode] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fullName, setFullName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setIsLoading(true)

    try {
      const result = isRegisterMode
        ? await register(email, password, fullName || undefined)
        : await login(email, password)

      if (!result.success) {
        setError(result.error || 'Authentication failed')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred')
    } finally {
      setIsLoading(false)
    }
  }

  const toggleMode = () => {
    setIsRegisterMode(!isRegisterMode)
    setError(null)
    setFullName('')
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#090D16] bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.12),transparent_55%)]">
      <div className="w-full max-w-md p-8 page-transition">
        {/* Logo and Header */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl mb-4 bg-emerald-500/15 border border-emerald-500/40 shadow-lg shadow-emerald-500/10">
            <Shield className="w-8 h-8 text-emerald-400" />
          </div>
          <h1 className="text-3xl font-bold text-slate-50 tracking-wider mb-2">VISHWAS</h1>
          <p className="text-slate-400 text-sm">Voice Intelligence System for Heightened Awareness &amp; Security</p>
        </div>

        {/* Auth Card */}
        <div className="bg-[#101827]/95 backdrop-blur-lg rounded-xl shadow-2xl p-8 border border-[#223047]">
          <h2 className="text-2xl font-semibold text-white mb-6 text-center">
            {isRegisterMode ? 'Create Account' : 'Sign In'}
          </h2>

          {error && (
            <div className="mb-4 p-3 bg-red-500/20 border border-red-500/50 rounded-lg flex items-start gap-2">
              <AlertCircle className="w-5 h-5 text-red-400 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-red-200">{error}</p>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {isRegisterMode && (
              <div>
                <label htmlFor="fullName" className="block text-sm font-medium text-slate-200 mb-2">
                  Full Name (Optional)
                </label>
                <div className="relative">
                  <User className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                  <input
                    type="text"
                    id="fullName"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full pl-10 pr-4 py-2 bg-white/10 border border-white/20 rounded-lg text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                    placeholder="John Doe"
                  />
                </div>
              </div>
            )}

            <div>
              <label htmlFor="email" className="block text-sm font-medium text-slate-200 mb-2">
                Email Address
              </label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                <input
                  type="email"
                  id="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  className="w-full pl-10 pr-4 py-2 bg-white/10 border border-white/20 rounded-lg text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  placeholder="you@example.com"
                />
              </div>
            </div>

            <div>
              <label htmlFor="password" className="block text-sm font-medium text-slate-200 mb-2">
                Password
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                <input
                  type="password"
                  id="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={6}
                  className="w-full pl-10 pr-4 py-2 bg-white/10 border border-white/20 rounded-lg text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  placeholder="••••••••"
                />
              </div>
              {isRegisterMode && (
                <p className="mt-1 text-xs text-slate-400">Minimum 6 characters</p>
              )}
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-2.5 bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold rounded-lg transition-all shadow-lg shadow-emerald-600/20 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              {isLoading ? 'Please wait...' : isRegisterMode ? 'Create Account' : 'Sign In'}
            </button>
          </form>

          <div className="mt-6 text-center">
            <button
              type="button"
              onClick={toggleMode}
              className="text-sm text-emerald-400 hover:text-emerald-300 transition-colors"
            >
              {isRegisterMode
                ? 'Already have an account? Sign in'
                : "Don't have an account? Create one"}
            </button>
          </div>

          {/* Demo Account Quick Fill */}
          {!isRegisterMode && (
            <div className="mt-6 p-3.5 bg-emerald-500/10 border border-emerald-500/30 rounded-lg space-y-2">
              <p className="text-xs text-emerald-200 text-center">
                <strong>Demo Account:</strong> admin@vishwas.local / admin123
              </p>
              <button
                type="button"
                onClick={() => {
                  setEmail('admin@vishwas.local')
                  setPassword('admin123')
                }}
                className="w-full py-1.5 text-xs font-medium text-emerald-300 border border-emerald-500/30 rounded-md hover:bg-emerald-500/15 transition-colors"
              >
                Fill Demo Credentials
              </button>
            </div>
          )}
        </div>

        <p className="text-center text-xs text-slate-400 mt-6">
          Protected by end-to-end encryption
        </p>
      </div>
    </div>
  )
}
