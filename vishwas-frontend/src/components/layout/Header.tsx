import { MenuIcon, WifiOffIcon, WifiIcon } from 'lucide-react'
import { useBackendStatus } from '../../hooks/useBackendStatus'

interface HeaderProps {
  title: string
  subtitle: string
  onMobileMenuOpen: () => void
}

export function Header({ title, subtitle, onMobileMenuOpen }: HeaderProps) {
  const { isConnected, isChecking } = useBackendStatus()

  return (
    <header className="topbar" role="banner">
      {/* Mobile hamburger */}
      <button
        className="topbar__menu-btn"
        onClick={onMobileMenuOpen}
        aria-label="Open navigation menu"
      >
        <MenuIcon size={20} />
      </button>

      {/* Page title block */}
      <div className="topbar__titles">
        <h1 className="topbar__title">{title}</h1>
        <p className="topbar__subtitle">{subtitle}</p>
      </div>

      {/* Backend connection indicator */}
      <div 
        className={`topbar__status ${isConnected ? 'topbar__status--connected' : ''}`}
        aria-label={`Backend connection status: ${isConnected ? 'Connected' : 'Not connected'}`}
      >
        {isConnected ? (
          <WifiIcon size={14} aria-hidden="true" className="topbar__status-icon" />
        ) : (
          <WifiOffIcon size={14} aria-hidden="true" className="topbar__status-icon" />
        )}
        <span className="topbar__status-label">
          {isChecking ? 'Checking...' : isConnected ? 'Backend connected' : 'Not connected'}
        </span>
      </div>
    </header>
  )
}
