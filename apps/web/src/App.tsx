import { useEffect, useState } from 'react'
import { ErrorState } from './components/ErrorState'
import { LoadingState } from './components/LoadingState'
import { LoginPanel } from './components/LoginPanel'
import { TrabalhadoresPanel } from './components/TrabalhadoresPanel'
import { AprovacoesPanel } from './components/AprovacoesPanel'
import { lerJsonApi, mensagemFalhaApi, requisitarApi } from './lib/api'
import { permissoesDaInterface } from './lib/permissoes'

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
    <section aria-labelledby="api-title">
      <h2 id="api-title" tabIndex={-1}>
        Estado da API
      </h2>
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
  return (
    <main>
      <h1>Habilita</h1>
      <HealthBlock />
      <LoginPanel>
        {(sessao) => {
          const permissoes = permissoesDaInterface(sessao.papel)
          return (
            <>
              {permissoes.trabalhadores && <TrabalhadoresPanel sessao={sessao} />}
              {permissoes.filaAprovacao && <AprovacoesPanel sessao={sessao} />}
              {!permissoes.trabalhadores && !permissoes.filaAprovacao && (
                <p role="status">
                  Seu perfil não tem acesso às jornadas de trabalhadores e aprovação.
                </p>
              )}
            </>
          )
        }}
      </LoginPanel>
    </main>
  )
}
