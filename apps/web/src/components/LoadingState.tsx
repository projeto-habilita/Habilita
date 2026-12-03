import { useEffect, useState } from 'react'
import { AVISO_DEMORA_MS } from '../lib/api'
import './LoadingState.css'

function Indicador({ message }: { message: string }) {
  const [demorado, setDemorado] = useState(false)

  useEffect(() => {
    const aviso = setTimeout(() => setDemorado(true), AVISO_DEMORA_MS)
    return () => clearTimeout(aviso)
  }, [])

  return (
    <div className="loading-state">
      <span className="loading-state__spinner" aria-hidden="true" />

      <span className="loading-state__message">
        {message}
        {demorado && (
          <span className="loading-state__detail">O serviço está demorando para responder.</span>
        )}
      </span>
    </div>
  )
}

export function LoadingState({
  active,
  message,
  result,
}: {
  active: boolean
  message: string
  result?: string
}) {
  return (
    <div role="status" aria-atomic="true">
      {active ? <Indicador key={message} message={message} /> : result && <p>{result}</p>}
    </div>
  )
}
