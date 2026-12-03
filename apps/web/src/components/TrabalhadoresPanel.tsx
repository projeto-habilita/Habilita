import { useEffect, useId, useRef, useState } from 'react'
import { getIdToken } from 'firebase/auth'
import { eTrabalhador, type Trabalhador } from '../lib/cadastroTrabalhador'
import { consultarJ2, mensagemHttpJ2, mensagemJ2, podeEditarJ2 } from '../lib/j2'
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
  if (status >= 500) return mensagemHttpJ2(status)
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
  const cadastroDialog = useRef<HTMLDialogElement>(null)
  const cursor = cursores[indice] ?? null
  const itens = estado.kind === 'success' ? estado.pagina.itens : []
  const trabalhadores =
    indice === 0 && recemCadastrado && !itens.some((item) => item.id === recemCadastrado.id)
      ? [recemCadastrado, ...itens]
      : itens
  const trabalhadorEmDetalhe = trabalhadores.find(({ id }) => id === trabalhadorSelecionado)

  useEffect(() => {
    if (trabalhadorEmDetalhe) document.getElementById(detalheId)?.focus()
  }, [detalheId, trabalhadorEmDetalhe])

  useEffect(() => {
    const controller = new AbortController()

    async function consultar(): Promise<void> {
      try {
        const params = new URLSearchParams({ limite: '20' })
        if (cursor) params.set('cursor', cursor)
        const dados = await consultarJ2(
          `/trabalhadores?${params}`,
          () => getIdToken(sessao.usuario),
          ePaginaTrabalhadores,
          { signal: controller.signal },
          mensagemErro,
        )
        if (!controller.signal.aborted) {
          setEstado({ kind: 'success', pagina: dados })
        }
      } catch (erro) {
        if (!controller.signal.aborted) {
          setEstado({ kind: 'error', message: mensagemJ2(erro) })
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
    <section className="trabalhadores-panel ui-jornada" aria-labelledby="j2-title">
      <div className="trabalhadores-panel__header">
        <div>
          <p className="ui-kicker">Equipe terceirizada</p>
          <h1 id="j2-title" tabIndex={-1}>
            Trabalhadores
          </h1>
          <p className="ui-lead">Consulte trabalhadores, vínculos e pendências documentais.</p>
        </div>
        <div className="ui-actions">
          <button
            type="button"
            onClick={tentarNovamente}
            disabled={estado.kind === 'loading' || ocupado || cadastrando}
          >
            Atualizar
          </button>
          {podeEditarJ2(sessao.papel) && (
            <button
              type="button"
              className="ui-button--primary"
              disabled={ocupado}
              onClick={() => cadastroDialog.current?.showModal()}
            >
              <span aria-hidden="true">+</span> Adicionar trabalhador
            </button>
          )}
        </div>
      </div>

      {podeEditarJ2(sessao.papel) && (
        <dialog
          ref={cadastroDialog}
          className="ui-dialog"
          aria-label="Cadastrar trabalhador"
          onCancel={(evento) => {
            if (cadastrando) evento.preventDefault()
          }}
        >
          <CadastroTrabalhador
            sessao={sessao}
            papel={sessao.papel}
            ocupado={ocupado}
            onOcupado={setCadastrando}
            onCadastro={aposCadastro}
          />
          <button
            type="button"
            disabled={cadastrando}
            onClick={() => cadastroDialog.current?.close()}
          >
            Fechar cadastro
          </button>
        </dialog>
      )}
      <LoadingState active={estado.kind === 'loading'} message="Carregando trabalhadores..." />
      {estado.kind === 'error' && (
        <ErrorState
          message={estado.message}
          onRetry={tentarNovamente}
          retryLabel="Tentar novamente carregar trabalhadores"
          retryFocusId="j2-title"
        />
      )}
      {estado.kind === 'success' && trabalhadores.length === 0 && (
        <p role="status" className="trabalhadores-panel__empty">
          Nenhum trabalhador encontrado nesta página.
        </p>
      )}
      {estado.kind === 'success' && trabalhadores.length > 0 && (
        <div
          className="trabalhadores-panel__table-scroll ui-card"
          role="region"
          aria-label="Tabela de trabalhadores"
          tabIndex={0}
        >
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
                  <tr key={trabalhador.id}>
                    <th scope="row">{trabalhador.nome}</th>
                    <td>{trabalhador.cpfMascarado}</td>
                    <td>{trabalhador.terceirizadaId}</td>
                    <td>
                      <span
                        className={
                          trabalhador.ativo
                            ? 'ui-status ui-status--verde'
                            : 'ui-status ui-status--vermelho'
                        }
                      >
                        <span aria-hidden="true">{trabalhador.ativo ? '✓' : '×'}</span>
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
                        onClick={() => setTrabalhadorSelecionado(expandido ? null : trabalhador.id)}
                      >
                        {acao}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {trabalhadorEmDetalhe && (
        <DetalheTrabalhador
          id={detalheId}
          sessao={sessao}
          trabalhador={trabalhadorEmDetalhe}
          cadastrando={cadastrando}
          onOcupado={setOcupado}
        />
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
