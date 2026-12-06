import { lazy, Suspense } from 'react'
import { LandingPage } from './components/landing/LandingPage'
import { ehLandingPublica } from './lib/rotasWeb'

const App = lazy(() => import('./App'))

export function EntradaWeb({ url }: { url: URL }) {
  if (ehLandingPublica(url)) return <LandingPage />

  return (
    <Suspense fallback={<p role="status">Carregando a plataforma...</p>}>
      <App />
    </Suspense>
  )
}
