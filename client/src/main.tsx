import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import App from './App'
import { AdminApp } from './components/AdminApp'
import { AdminBar } from './components/AdminBar'
import { isAdminRoute } from './route'
import { PortalApp, portalSlug } from './components/Portal'
import { ToastProvider } from './components/ui'
import './styles.css'
import { startDemo } from 'demo-boot'
import { initTracking, track } from './track'

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(e: Error, info: { componentStack?: string | null }) { track('error', `Render: ${e.message}`.slice(0, 200), { stack: `${e.stack ?? ''}\n${info.componentStack ?? ''}`.slice(0, 800) }) }
  render() { return this.state.failed ? <div style={{ padding: 32, textAlign: 'center' }}><h2>Something went wrong</h2><p>We have been told about it. <button className="btn" onClick={() => location.reload()}>Reload</button></p></div> : this.props.children }
}

const client = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: 1, refetchOnWindowFocus: true } } })

await startDemo()
// installable web app (offline shell); not inside the native app or the dev server
if ('serviceWorker' in navigator && import.meta.env.PROD && !(window as any).Capacitor?.isNativePlatform?.()) navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {})
initTracking()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Boundary>
      <QueryClientProvider client={client}>
        <ToastProvider>{portalSlug() ? <PortalApp slug={portalSlug()!} /> : isAdminRoute() ? <AdminApp /> : <><App /><AdminBar /></>}</ToastProvider>
      </QueryClientProvider>
    </Boundary>
  </StrictMode>,
)
