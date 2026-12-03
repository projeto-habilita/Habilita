import { useEffect, useState } from 'react'
import { ErrorState } from './components/ErrorState'
import { LoadingState } from './components/LoadingState'
import { LoginPanel } from './components/LoginPanel'
import { AreaAutenticada } from './components/AreaAutenticada'
import { lerJsonApi, mensagemFalhaApi, requisitarApi } from './lib/api'

type HealthState =
  { kind: 'loading' } | { kind: 'success'; status: string } | { kind: 'error'; message: string }

function isHealthResponse(data: unknown): data is { status: string } {
  return (
    typeof data === 'object' && data !== null && 'status' in data && typeof data.status === 'string'
  )
}

function HealthBlock() {
  const [state, setState] = useState<HealthState>({ kind: 'loading' })
  const [tentativas, setTentativas] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    async function verificarAPI(): Promise<void> {
      try {
        const data = await requisitarApi('/healthz', { signal: controller.signal }, (resposta) =>
          lerJsonApi(resposta, isHealthResponse),
        )
        if (!controller.signal.aborted) {
          setState({ kind: 'success', status: data.status })
        }
      } catch (erro) {
        if (!controller.signal.aborted) {
          setState({ kind: 'error', message: mensagemFalhaApi(erro) })
        }
      }
    }
    void verificarAPI()
    return () => controller.abort()
  }, [tentativas])

  function tentarNovamente() {
    setState({ kind: 'loading' })
    setTentativas((atual) => atual + 1)
  }

  return (
    <section aria-labelledby="api-title" className="app-health">
      <p
        id="api-title"
        tabIndex={-1}
        className={state.kind === 'error' ? undefined : 'ui-visually-hidden'}
      >
        Estado da API
      </p>
      <LoadingState
        active={state.kind === 'loading'}
        message="Verificando conexão com a API..."
        result={state.kind === 'success' ? `API no ar: ${state.status}` : undefined}
      />
      {state.kind === 'error' && (
        <ErrorState
          message={state.message}
          onRetry={tentarNovamente}
          retryLabel="Tentar novamente verificar a API"
          retryFocusId="api-title"
        />
      )}
    </section>
  )
}

export default function App() {
  return <LoginPanel area={AreaAutenticada} saude={<HealthBlock />} />
}
