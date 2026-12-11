import { lazy, Suspense } from 'react'
import { AuthProvider } from './auth/AuthProvider'
import { useAuth } from './auth/useAuth'
import { authScreen } from './auth/screen'
import './App.css'

const LoginPage = lazy(() => import('./components/LoginPage'))
const Workspace = lazy(() => import('./components/Workspace'))
const SetupEncryption = lazy(() => import('./components/SetupEncryption'))
const RecoveryUnlock = lazy(() => import('./components/RecoveryUnlock'))
const UnlockPage = lazy(() => import('./components/UnlockPage'))
const PublicShare = lazy(() => import('./components/PublicShare'))

function LoadingScreen({ label = '正在加载…' }: { label?: string }) {
  return <main className="app-loading" aria-live="polite"><span className="loading-mark">CH</span><p>{label}</p></main>
}

function AppContent() {
  const { status, user, masterKey } = useAuth()
  const screen = authScreen(status, user, masterKey)

  if (screen === 'loading') return <LoadingScreen label="正在恢复会话…" />
  if (screen === 'login') return <Suspense fallback={<LoadingScreen />}><LoginPage /></Suspense>
  if (screen === 'setup') return <Suspense fallback={<LoadingScreen />}><SetupEncryption mode="password" /></Suspense>
  if (screen === 'recovery') return <Suspense fallback={<LoadingScreen />}><RecoveryUnlock /></Suspense>
  if (screen === 'unlock') return <Suspense fallback={<LoadingScreen />}><UnlockPage /></Suspense>
  return <Suspense fallback={<LoadingScreen />}><Workspace /></Suspense>
}

function App() {
  if (window.location.pathname.startsWith('/s/')) {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <PublicShare token={window.location.pathname.slice(3).split('/')[0]} />
      </Suspense>
    )
  }
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  )
}

export default App
