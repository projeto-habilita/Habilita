import { useEffect, useRef, useState, type FormEvent } from 'react'
import { getIdToken } from 'firebase/auth'
import { ErroApi, lerJsonApi, mensagemFalhaApi, requisitarApi } from '../lib/api'
import type { SessaoAutenticada } from './LoginPanel'
import { ErrorState } from './ErrorState'
import { LoadingState } from './LoadingState'
import './AprovacoesPanel.css'

type Documento = {
  id: string
  trabalhadorId: string
  tipoDocumentoId: string
  validoAte: string
  statusRevisao: 'PENDENTE' | 'APROVADO' | 'REJEITADO'
  enviadoEm: string
}

type Pagina = { itens: Documento[]; proximoCursor: string | null }
type Estado =
  { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'success'; pagina: Pagina }

type Acao = 'aprovacao' | 'rejeicao' | 'visualizacao'
const MENSAGENS_ACAO: Record<Acao, string> = {
  aprovacao: 'Aprovando documento...',
  rejeicao: 'Rejeitando documento...',
  visualizacao: 'Gerando link de visualização...',
}

function ehDocumento(valor: unknown): valor is Documento {
  if (!valor || typeof valor !== 'object') return false
  const item = valor as Record<string, unknown>
  return (
    typeof item.id === 'string' &&
    typeof item.trabalhadorId === 'string' &&
    typeof item.tipoDocumentoId === 'string' &&
    typeof item.validoAte === 'string' &&
    typeof item.enviadoEm === 'string' &&
    (item.statusRevisao === 'PENDENTE' ||
      item.statusRevisao === 'APROVADO' ||
      item.statusRevisao === 'REJEITADO')
  )
}

function ehPagina(valor: unknown): valor is Pagina {
  if (!valor || typeof valor !== 'object') return false
  const pagina = valor as Record<string, unknown>
  return (
    Array.isArray(pagina.itens) &&
    pagina.itens.every(ehDocumento) &&
    (pagina.proximoCursor === null || typeof pagina.proximoCursor === 'string')
  )
}

function mensagemErro(status: number): string {
  if (status === 401)
    return 'A API não aceitou a sessão (HTTP 401). Se persistir após entrar novamente, contate o suporte.'
  if (status === 403) return 'Seu perfil não pode revisar documentos.'
  if (status === 404) return 'O documento não foi encontrado ou está fora do seu acesso.'
  if (status === 409) return 'Este documento já foi revisado. Atualize a fila.'
  if (status >= 500) return 'A API está temporariamente indisponível.'
  return `Não foi possível concluir a operação (HTTP ${status}).`
}

function ehLink(valor: unknown): valor is { url: string } {
  return !!valor && typeof valor === 'object' && 'url' in valor && typeof valor.url === 'string'
}

export function AprovacoesPanel({ sessao }: { sessao: SessaoAutenticada }) {
  const [estado, setEstado] = useState<Estado>({ kind: 'loading' })
  const [cursores, setCursores] = useState<Array<string | null>>([null])
  const [indice, setIndice] = useState(0)
  const [atualizacoes, setAtualizacoes] = useState(0)
  const [selecionado, setSelecionado] = useState<string | null>(null)
  const [motivo, setMotivo] = useState('')
  const [acaoEmAndamento, setAcaoEmAndamento] = useState<Acao | null>(null)
  const [erroAcao, setErroAcao] = useState('')
  const [sucesso, setSucesso] = useState('')
  const [urlVisualizacao, setUrlVisualizacao] = useState('')
  const acaoPendente = useRef<AbortController | null>(null)
  const dialogRejeicao = useRef<HTMLDialogElement>(null)
  const tituloRevisao = useRef<HTMLHeadingElement>(null)
  const cursor = cursores[indice] ?? null
  const ocupado = acaoEmAndamento !== null

  useEffect(() => () => acaoPendente.current?.abort(), [])

  useEffect(() => {
    if (selecionado) tituloRevisao.current?.focus()
  }, [selecionado])

  useEffect(() => {
    const controller = new AbortController()
    async function carregar(): Promise<void> {
      try {
        const params = new URLSearchParams({ status: 'PENDENTE', limite: '20' })
        if (cursor) params.set('cursor', cursor)
        const dados = await requisitarApi(
          `/documentos?${params}`,
          {
            obterToken: () => getIdToken(sessao.usuario),
            cache: 'no-store',
            signal: controller.signal,
            mensagemStatus: (status) =>
              status === 403
                ? 'Seu perfil não pode consultar a fila de aprovação.'
                : mensagemErro(status),
          },
          (resposta) => lerJsonApi(resposta, ehPagina),
        )
        if (!controller.signal.aborted) {
          setEstado({ kind: 'success', pagina: dados })
        }
      } catch (erro) {
        if (!controller.signal.aborted) {
          setEstado({ kind: 'error', message: mensagemFalhaApi(erro) })
        }
      }
    }
    void carregar()
    return () => controller.abort()
  }, [sessao.usuario, cursor, atualizacoes])

  function atualizar() {
    setEstado({ kind: 'loading' })
    setErroAcao('')
    setSucesso('')
    setAtualizacoes((numero) => numero + 1)
  }

  function selecionar(id: string) {
    setSelecionado(id === selecionado ? null : id)
    setMotivo('')
    setErroAcao('')
    setSucesso('')
    setUrlVisualizacao('')
  }

  function requisitar<T>(
    caminho: string,
    signal: AbortSignal,
    ler: (resposta: Response) => T | Promise<T>,
    escrita: boolean,
    corpo?: { motivo: string },
  ): Promise<T> {
    return requisitarApi(
      caminho,
      {
        method: 'POST',
        signal,
        obterToken: () => getIdToken(sessao.usuario),
        mensagemStatus: mensagemErro,
        escrita,
        headers: corpo ? { 'Content-Type': 'application/json' } : undefined,
        body: corpo ? JSON.stringify(corpo) : undefined,
      },
      ler,
    )
  }

  async function revisar(acao: 'aprovacao' | 'rejeicao') {
    if (!selecionado || acaoPendente.current) return
    const justificativa = motivo.trim()
    if (acao === 'rejeicao' && (justificativa.length < 10 || justificativa.length > 500)) {
      setErroAcao('Informe uma justificativa entre 10 e 500 caracteres.')
      return
    }
    setAcaoEmAndamento(acao)
    const controller = new AbortController()
    acaoPendente.current = controller
    setErroAcao('')
    setSucesso('')
    try {
      await requisitar(
        `/documentos/${encodeURIComponent(selecionado)}/${acao}`,
        controller.signal,
        () => undefined,
        true,
        acao === 'rejeicao' ? { motivo: justificativa } : undefined,
      )
      if (controller.signal.aborted) return
      setSucesso(acao === 'aprovacao' ? 'Documento aprovado.' : 'Documento rejeitado.')
      setSelecionado(null)
      setMotivo('')
      setUrlVisualizacao('')
      setCursores([null])
      setIndice(0)
      setEstado({ kind: 'loading' })
      setAtualizacoes((numero) => numero + 1)
    } catch (erro) {
      if (!controller.signal.aborted) {
        setErroAcao(mensagemFalhaApi(erro))
      }
    } finally {
      acaoPendente.current = null
      if (!controller.signal.aborted) setAcaoEmAndamento(null)
    }
  }

  async function obterVisualizacao() {
    if (!selecionado || acaoPendente.current) return
    setAcaoEmAndamento('visualizacao')
    const controller = new AbortController()
    acaoPendente.current = controller
    setErroAcao('')
    setUrlVisualizacao('')
    try {
      const dados = await requisitar(
        `/documentos/${encodeURIComponent(selecionado)}/url-download`,
        controller.signal,
        (resposta) =>
          lerJsonApi(resposta, ehLink, () => new ErroApi('A API retornou um link inválido.')),
        false,
      )
      if (controller.signal.aborted) return
      if (!URL.canParse(dados.url)) {
        setErroAcao('A API retornou um link inválido.')
        return
      }
      const link = new URL(dados.url)
      if (!['http:', 'https:'].includes(link.protocol)) {
        setErroAcao('O link do documento utiliza um protocolo não permitido.')
        return
      }
      setUrlVisualizacao(link.href)
    } catch (erro) {
      if (!controller.signal.aborted) {
        setErroAcao(mensagemFalhaApi(erro))
      }
    } finally {
      acaoPendente.current = null
      if (!controller.signal.aborted) setAcaoEmAndamento(null)
    }
  }

  function enviarRejeicao(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    dialogRejeicao.current?.close()
    void revisar('rejeicao')
  }

  return (
    <section className="aprovacoes-panel ui-jornada" aria-labelledby="j3-title">
      <div className="aprovacoes-panel__header">
        <div>
          <p className="ui-kicker">Análise documental</p>
          <h1 id="j3-title" tabIndex={-1}>
            Fila de aprovação
          </h1>
          <p className="ui-lead">
            Visualize e decida sobre documentos enviados pelas terceirizadas.
          </p>
        </div>
        <button type="button" onClick={atualizar} disabled={ocupado || estado.kind === 'loading'}>
          Atualizar
        </button>
      </div>

      <div role="status">{sucesso && <p className="aprovacoes-panel__success">{sucesso}</p>}</div>
      <LoadingState
        active={estado.kind === 'loading'}
        message="Carregando documentos pendentes..."
      />
      {estado.kind === 'error' && (
        <ErrorState
          message={estado.message}
          onRetry={atualizar}
          retryLabel="Tentar novamente carregar a fila de aprovação"
          retryFocusId="j3-title"
        />
      )}
      {estado.kind === 'success' && (
        <div className="aprovacoes-panel__grade">
          <section className="ui-card aprovacoes-panel__fila" aria-labelledby="fila-pendentes">
            <h2 id="fila-pendentes">Pendentes de análise</h2>
            {estado.pagina.itens.length === 0 ? (
              <p role="status" className="aprovacoes-panel__empty">
                Não há documentos pendentes nesta página.
              </p>
            ) : (
              <ul aria-label={`Documentos aguardando revisão — página ${indice + 1}`}>
                {estado.pagina.itens.map((documento) => (
                  <li key={documento.id}>
                    <button
                      className="aprovacoes-panel__item"
                      type="button"
                      disabled={ocupado}
                      onClick={() => selecionar(documento.id)}
                      aria-expanded={selecionado === documento.id}
                      aria-controls="painel-revisao"
                    >
                      <span className="aprovacoes-panel__documento" aria-hidden="true">
                        <svg
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.7"
                        >
                          <path d="M5 3h9l5 5v13H5zM14 3v5h5M8 12h8m-8 4h8" />
                        </svg>
                      </span>
                      <span>
                        <strong>{documento.tipoDocumentoId}</strong>
                        <span>Trabalhador {documento.trabalhadorId}</span>
                        <span>Válido até {documento.validoAte.split('-').reverse().join('/')}</span>
                      </span>
                      <span aria-hidden="true">→</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <div id="painel-revisao" className="ui-card aprovacoes-panel__review">
            {selecionado && estado.pagina.itens.some((item) => item.id === selecionado) ? (
              <>
                <h2 ref={tituloRevisao} tabIndex={-1}>
                  Revisão do documento
                </h2>
                <p>Confira o arquivo antes de aprovar ou rejeitar.</p>
                <button type="button" onClick={() => void obterVisualizacao()} disabled={ocupado}>
                  Gerar link de visualização
                </button>
                <LoadingState
                  active={ocupado}
                  message={acaoEmAndamento ? MENSAGENS_ACAO[acaoEmAndamento] : ''}
                />
                {urlVisualizacao && (
                  <p>
                    <a href={urlVisualizacao} target="_blank" rel="noopener noreferrer">
                      Abrir arquivo em outra aba (link temporário)
                    </a>
                  </p>
                )}
                {erroAcao && (
                  <p role="alert" className="aprovacoes-panel__error">
                    {erroAcao}
                  </p>
                )}
                <div className="aprovacoes-panel__actions">
                  <button
                    type="button"
                    className="ui-button--verde"
                    onClick={() => void revisar('aprovacao')}
                    disabled={ocupado}
                  >
                    Confirmar aprovação
                  </button>
                  <button
                    type="button"
                    className="ui-button--perigo"
                    onClick={() => dialogRejeicao.current?.showModal()}
                    disabled={ocupado}
                  >
                    Rejeitar documento
                  </button>
                </div>
                <dialog
                  ref={dialogRejeicao}
                  className="ui-dialog"
                  aria-labelledby="titulo-rejeicao"
                >
                  <h3 id="titulo-rejeicao">Rejeitar documento</h3>
                  <form onSubmit={enviarRejeicao}>
                    <label htmlFor="motivo-rejeicao">
                      Motivo da rejeição (10 a 500 caracteres)
                    </label>
                    <textarea
                      id="motivo-rejeicao"
                      value={motivo}
                      onChange={(event) => setMotivo(event.target.value)}
                      minLength={10}
                      maxLength={500}
                      required
                      disabled={ocupado}
                      rows={3}
                    />
                    <div className="ui-actions">
                      <button type="button" onClick={() => dialogRejeicao.current?.close()}>
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        className="ui-button--perigo"
                        disabled={ocupado || motivo.trim().length < 10}
                      >
                        Confirmar rejeição
                      </button>
                    </div>
                  </form>
                </dialog>
              </>
            ) : (
              <div className="aprovacoes-panel__placeholder">
                <span className="aprovacoes-panel__documento" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                    <path d="M5 3h9l5 5v13H5zM14 3v5h5M8 12h8m-8 4h8" />
                  </svg>
                </span>
                <h2>Selecione um documento</h2>
                <p>Escolha um item da fila para visualizar e revisar.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {estado.kind === 'success' && (
        <nav
          className="aprovacoes-panel__pagination"
          aria-label="Paginação de documentos pendentes"
        >
          <button
            type="button"
            disabled={indice === 0 || ocupado}
            onClick={() => {
              setSelecionado(null)
              setIndice((atual) => atual - 1)
              setEstado({ kind: 'loading' })
            }}
          >
            Anterior
          </button>
          <span>Página {indice + 1}</span>
          <button
            type="button"
            disabled={!estado.pagina.proximoCursor || ocupado}
            onClick={() => {
              if (estado.pagina.proximoCursor) {
                setCursores((lista) => [...lista.slice(0, indice + 1), estado.pagina.proximoCursor])
                setSelecionado(null)
                setIndice((atual) => atual + 1)
                setEstado({ kind: 'loading' })
              }
            }}
          >
            Próxima
          </button>
        </nav>
      )}
    </section>
  )
}
