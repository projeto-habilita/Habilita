import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { EntradaWeb } from './EntradaWeb'
import { ehLandingPublica } from './lib/rotasWeb'
import './index.css'

const rootElement = document.getElementById('root')
if (rootElement === null) {
  throw new Error('Elemento #root não encontrado no index.html')
}

const url = new URL(window.location.href)
if (url.pathname === '/' && !ehLandingPublica(url)) {
  // Preserve o destino legado e mantenha as próximas recargas na aplicação autenticada.
  url.pathname = '/login'
  window.history.replaceState(window.history.state, '', url)
}

createRoot(rootElement).render(
  <StrictMode>
    <EntradaWeb url={url} />
  </StrictMode>,
)
