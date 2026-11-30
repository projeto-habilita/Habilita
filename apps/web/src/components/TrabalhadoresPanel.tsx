import { Fragment, useEffect, useId, useState } from 'react'
import { getIdToken } from 'firebase/auth'
import { eTrabalhador, type Trabalhador } from '../lib/cadastroTrabalhador'
import { podeEditarJ2 } from '../lib/j2'
import { CadastroTrabalhador } from './CadastroTrabalhador'
import { ErrorState } from './ErrorState'
import { LoadingState } from './LoadingState'
import { DetalheTrabalhador } from './DetalheTrabalhador'
import type { SessaoAutenticada } from './LoginPanel'
import './TrabalhadoresPanel.css'

type PaginaTrabalhadores = {
  itens: Trabalhador[]
  proximoCursor: string | null
}

type Estado =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'success'; pagina: PaginaTrabalhadores }

function ePaginaTrabalhadores(valor: unknown): valor is PaginaTrabalhadores {
  if (typeof valor !== 'object' || valor === null) return false
  const v = valor as Record<string, unknown>
  return (
    Array.isArray(v.itens) &&
    v.itens.every(eTrabalhador) &&
    (v.proximoCursor === null || typeof v.proximoCursor === 'string')
  )
}

function mensagemErro(status: number): string {
  if (status === 401)
    return 'A API não aceitou a sessão (HTTP 401). Se persistir após entrar novamente, contate o suporte.'
  if (status === 403) return 'Seu perfil não tem permissão para listar trabalhadores.'
  if (status === 503) return 'A API está temporariamente indisponível. Tente novamente.'
  return `Não foi possível listar os trabalhadores (HTTP ${status}).`
}

export function TrabalhadoresPanel({ sessao }: { sessao: SessaoAutenticada }) {
  const [estado, setEstado] = useState<Estado>({ kind: 'loading' })
  const [cursores, setCursores] = useState<Array<string | null>>([null])
  const [indice, setIndice] = useState(0)
  const [tentativas, setTentativas] = useState(0)
  const [trabalhadorSelecionado, setTrabalhadorSelecionado] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const [cadastrando, setCadastrando] = useState(false)
  const [recemCadastrado, setRecemCadastrado] = useState<Trabalhador | null>(null)
  const detalheId = useId()
  const cursor = cursores[indice] ?? null
  const itens = estado.kind === 'success' ? estado.pagina.itens : []
  const trabalhadores =
    indice === 0 && recemCadastrado && !itens.some((item) => item.id === recemCadastrado.id)
      ? [recemCadastrado, ...itens]
      : itens

  useEffect(() => {
    const controller = new AbortController()

    async function consultar(): Promise<void> {
      try {
        const token = await getIdToken(sessao.usuario)
        if (controller.signal.aborted) return

        const base = import.meta.env.VITE_API_URL?.trim().replace(/\/+$/, '') ?? ''
        const url = new URL(
          base ? `${base}/trabalhadores` : '/api/trabalhadores',
          window.location.origin,
        )
        url.searchParams.set('limite', '20')
        if (cursor) url.searchParams.set('cursor', cursor)

        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok) {
          if (!controller.signal.aborted) {
            setEstado({ kind: 'error', message: mensagemErro(response.status) })
          }
          return
        }

        const dados: unknown = await response.json()
        if (controller.signal.aborted) return
        if (!ePaginaTrabalhadores(dados)) {
          setEstado({ kind: 'error', message: 'A API retornou uma lista em formato inesperado.' })
          return
        }
        setEstado({ kind: 'success', pagina: dados })
      } catch {
        if (!controller.signal.aborted) {
          setEstado({
            kind: 'error',
            message: 'Não foi possível conectar à API. Verifique sua conexão e tente novamente.',
          })
        }
      }
    }

    void consultar()
    return () => controller.abort()
  }, [sessao.usuario, cursor, tentativas])

  function tentarNovamente() {
    setEstado({ kind: 'loading' })
    setTentativas((valor) => valor + 1)
  }

  function aposCadastro(trabalhador: Trabalhador) {
    setRecemCadastrado(trabalhador)
    setTrabalhadorSelecionado(null)
    setCursores([null])
    setIndice(0)
    tentarNovamente()
  }

  function proximaPagina(proximoCursor: string) {
    setCursores((atual) => [...atual.slice(0, indice + 1), proximoCursor])
    setIndice((atual) => atual + 1)
    setEstado({ kind: 'loading' })
  }

  function paginaAnterior() {
    if (indice <= 0) return
    setIndice((atual) => atual - 1)
    setEstado({ kind: 'loading' })
  }

  return (
    <section className="trabalhadores-panel" aria-labelledby="j2-title">
      <div className="trabalhadores-panel__header">
        <div>
          <p className="trabalhadores-panel__eyebrow">Jornada J2</p>
          <h2 id="j2-title">Trabalhadores</h2>
          <p>Dados consultados diretamente na API do Habilita.</p>
        </div>
        <button
          type="button"
          onClick={tentarNovamente}
          disabled={estado.kind === 'loading' || ocupado || cadastrando}
        >
          Atualizar
        </button>
      </div>

      {podeEditarJ2(sessao.papel) && (
        <CadastroTrabalhador
          sessao={sessao}
          papel={sessao.papel}
          ocupado={ocupado}
          onOcupado={setCadastrando}
          onCadastro={aposCadastro}
        />
      )}
      {estado.kind === 'loading' && <LoadingState message="Carregando trabalhadores..." />}
      {estado.kind === 'error' && <ErrorState message={estado.message} onRetry={tentarNovamente} />}
      {estado.kind === 'success' && trabalhadores.length === 0 && (
        <p role="status" className="trabalhadores-panel__empty">
          Nenhum trabalhador encontrado nesta página.
        </p>
      )}
      {estado.kind === 'success' && trabalhadores.length > 0 && (
        <div className="trabalhadores-panel__table-scroll">
          <table>
            <caption>Trabalhadores cadastrados — página {indice + 1}</caption>
            <thead>
              <tr>
                <th scope="col">Nome</th>
                <th scope="col">CPF</th>
                <th scope="col">Terceirizada</th>
                <th scope="col">Situação</th>
                <th scope="col">Detalhes</th>
              </tr>
            </thead>
            <tbody>
              {trabalhadores.map((trabalhador) => {
                const expandido = trabalhadorSelecionado === trabalhador.id
                const acao = expandido ? 'Fechar detalhes' : 'Ver detalhes'

                return (
                  <Fragment key={trabalhador.id}>
                    <tr>
                      <td>{trabalhador.nome}</td>
                      <td>{trabalhador.cpfMascarado}</td>
                      <td>{trabalhador.terceirizadaId}</td>
                      <td>
                        <span className={trabalhador.ativo ? 'status-ativo' : 'status-inativo'}>
                          {trabalhador.ativo ? 'Ativo' : 'Inativo'}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          aria-label={`${acao} de ${trabalhador.nome}`}
                          aria-expanded={expandido}
                          aria-controls={expandido ? detalheId : undefined}
                          disabled={ocupado || cadastrando}
                          onClick={() =>
                            setTrabalhadorSelecionado(expandido ? null : trabalhador.id)
                          }
                        >
                          {acao}
                        </button>
                      </td>
                    </tr>
                    {expandido && (
                      <tr>
                        <td colSpan={5}>
                          <DetalheTrabalhador
                            id={detalheId}
                            sessao={sessao}
                            trabalhador={trabalhador}
                            cadastrando={cadastrando}
                            onOcupado={setOcupado}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {estado.kind === 'success' && (
        <nav className="trabalhadores-panel__pagination" aria-label="Paginação de trabalhadores">
          <button
            type="button"
            onClick={paginaAnterior}
            disabled={indice === 0 || ocupado || cadastrando}
          >
            Anterior
          </button>
          <span>Página {indice + 1}</span>
          <button
            type="button"
            disabled={!estado.pagina.proximoCursor || ocupado || cadastrando}
            onClick={() => {
              if (estado.pagina.proximoCursor) proximaPagina(estado.pagina.proximoCursor)
            }}
          >
            Próxima
          </button>
        </nav>
      )}
    </section>
  )
}
