import { useCallback, useEffect, useRef, useState } from 'react'
import { getIdToken } from 'firebase/auth'
import { listarTerceirizadas } from '../lib/cadastroTrabalhador'
import { formatarDataContrato, listarContratos, type Contrato } from '../lib/j1'
import { permissoesDaInterface } from '../lib/permissoes'
import { CadastroContrato } from './CadastroContrato'
import { DetalheContrato } from './DetalheContrato'
import { ErrorState } from './ErrorState'
import { LoadingState } from './LoadingState'
import type { SessaoAutenticada } from './LoginPanel'
import { useConsultaContratos } from './useContratos'
import './ContratosPanel.css'

type Tela = { kind: 'lista' } | { kind: 'cadastro' } | { kind: 'detalhe'; id: string }

function telaInicial(): Tela {
  const id = new URLSearchParams(window.location.search).get('contrato')
  return id ? { kind: 'detalhe', id } : { kind: 'lista' }
}

export function ContratosPanel({ sessao }: { sessao: SessaoAutenticada }) {
  const [tela, setTela] = useState(telaInicial)
  const [cursores, setCursores] = useState<Array<string | null>>([null])
  const [pagina, setPagina] = useState(0)
  const [sucesso, setSucesso] = useState('')
  const painel = useRef<HTMLElement>(null)
  const moverFoco = useRef(false)
  const podeEditar = permissoesDaInterface(sessao.papel).editarContratos
  const podeConsultarEmpresas = podeEditar || sessao.papel === 'analista_sst'
  const obterToken = useCallback(() => getIdToken(sessao.usuario), [sessao.usuario])
  const cursor = cursores[pagina] ?? null
  const carregar = useCallback(
    (signal: AbortSignal) => listarContratos(cursor, obterToken, signal),
    [cursor, obterToken],
  )
  const carregarEmpresas = useCallback(
    (signal: AbortSignal) => listarTerceirizadas(obterToken, signal),
    [obterToken],
  )
  const lista = useConsultaContratos(carregar, tela.kind === 'lista')
  const empresas = useConsultaContratos(carregarEmpresas, podeConsultarEmpresas)
  const nomes = new Map(
    empresas.estado.kind === 'success'
      ? empresas.estado.dados.map((empresa) => [empresa.id, empresa.razaoSocial])
      : [],
  )
  const nomeEmpresa = (id: string) => nomes.get(id) ?? id

  useEffect(() => {
    if (moverFoco.current) painel.current?.querySelector<HTMLElement>('[data-j1-titulo]')?.focus()
    moverFoco.current = false
  }, [tela])

  function abrir(proxima: Tela) {
    const url = new URL(window.location.href)
    if (proxima.kind === 'detalhe') url.searchParams.set('contrato', proxima.id)
    else url.searchParams.delete('contrato')
    window.history.replaceState(window.history.state, '', url)
    moverFoco.current = true
    setTela(proxima)
  }

  function voltar() {
    setSucesso('')
    lista.recarregar()
    abrir({ kind: 'lista' })
  }

  function aposCriacao(contrato: Contrato) {
    setCursores([null])
    setPagina(0)
    setSucesso('Contrato criado com sucesso.')
    abrir({ kind: 'detalhe', id: contrato.id })
  }

  function paginar(delta: number, proximo?: string) {
    if (proximo) setCursores((atuais) => [...atuais.slice(0, pagina + 1), proximo])
    painel.current?.querySelector<HTMLElement>('#j1-title')?.focus()
    setPagina((atual) => atual + delta)
  }

  return (
    <section ref={painel} aria-labelledby="j1-title" className="contratos-panel ui-jornada">
      <header className="contratos-panel__cabecalho">
        <div>
          <p className="ui-kicker">Gestão de contratos</p>
          <h1 id="j1-title" tabIndex={-1} data-j1-titulo={tela.kind === 'lista' ? '' : undefined}>
            Contratos
          </h1>
          <p className="ui-lead">Consulte contratos e configure a matriz de exigências.</p>
        </div>
        {podeEditar && tela.kind === 'lista' && (
          <button
            type="button"
            className="ui-button ui-button--primary"
            onClick={() => abrir({ kind: 'cadastro' })}
          >
            <span aria-hidden="true">+</span> Novo contrato
          </button>
        )}
      </header>
      <div role="status">{sucesso}</div>
      {podeConsultarEmpresas &&
        empresas.estado.kind === 'error' &&
        (tela.kind === 'detalhe' ||
          (tela.kind === 'lista' &&
            lista.estado.kind === 'success' &&
            lista.estado.dados.itens.length > 0)) && (
          <div>
            <p role="status">
              Não foi possível carregar os nomes das terceirizadas. Os contratos exibem o
              identificador da empresa.
            </p>
            <button
              type="button"
              onClick={() => {
                painel.current?.querySelector<HTMLElement>('[data-j1-titulo]')?.focus()
                empresas.recarregar()
              }}
            >
              Recarregar nomes das terceirizadas
            </button>
          </div>
        )}
      {tela.kind === 'lista' && (
        <>
          <LoadingState
            active={lista.estado.kind === 'loading'}
            message="Carregando contratos..."
          />
          {lista.estado.kind === 'error' && (
            <ErrorState
              title="Não foi possível carregar os contratos"
              message={lista.estado.mensagem}
              onRetry={lista.recarregar}
              retryLabel="Tentar novamente carregar os contratos"
              retryFocusId="j1-title"
            />
          )}
          {lista.estado.kind === 'success' && (
            <>
              {lista.estado.dados.itens.length === 0 ? (
                <p role="status" className="ui-empty">
                  Nenhum contrato encontrado nesta página.
                </p>
              ) : (
                <ul className="contratos-panel__grade" aria-label="Contratos cadastrados">
                  {lista.estado.dados.itens.map((contrato) => (
                    <li className="ui-card contratos-panel__cartao" key={contrato.id}>
                      <span
                        className={contrato.vigente ? 'ui-status ui-status--verde' : 'ui-status'}
                      >
                        <span aria-hidden="true">{contrato.vigente ? '✓' : '−'}</span>
                        {contrato.vigente ? 'Vigente' : 'Não vigente'}
                      </span>
                      <div>
                        <h2>{contrato.identificador}</h2>
                        <p>{nomeEmpresa(contrato.terceirizadaId)}</p>
                      </div>
                      <dl>
                        <div>
                          <dt>Vigência</dt>
                          <dd>
                            {formatarDataContrato(contrato.dataInicio)} —{' '}
                            {formatarDataContrato(contrato.dataFim)}
                          </dd>
                        </div>
                        <div>
                          <dt>Versão da matriz</dt>
                          <dd>{contrato.versaoMatriz}</dd>
                        </div>
                      </dl>
                      <button
                        type="button"
                        aria-label={`Ver detalhes e matriz de ${contrato.identificador}`}
                        onClick={() => abrir({ kind: 'detalhe', id: contrato.id })}
                      >
                        Ver detalhes e matriz <span aria-hidden="true">→</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <nav aria-label="Paginação de contratos" className="contratos-panel__paginacao">
                <button type="button" disabled={pagina === 0} onClick={() => paginar(-1)}>
                  Anterior
                </button>
                <span>Página {pagina + 1}</span>
                <button
                  type="button"
                  disabled={
                    !lista.estado.dados.proximoCursor ||
                    cursores.slice(0, pagina + 1).includes(lista.estado.dados.proximoCursor)
                  }
                  onClick={() => {
                    if (lista.estado.kind === 'success' && lista.estado.dados.proximoCursor) {
                      paginar(1, lista.estado.dados.proximoCursor)
                    }
                  }}
                >
                  Próxima
                </button>
              </nav>
            </>
          )}
        </>
      )}
      {tela.kind === 'cadastro' && podeEditar && (
        <CadastroContrato
          obterToken={obterToken}
          estado={empresas.estado}
          recarregar={empresas.recarregar}
          onCriado={aposCriacao}
          onVoltar={voltar}
        />
      )}
      {tela.kind === 'detalhe' && (
        <DetalheContrato
          key={tela.id}
          id={tela.id}
          obterToken={obterToken}
          podeEditar={podeEditar}
          nomeEmpresa={nomeEmpresa}
          onVoltar={voltar}
        />
      )}
    </section>
  )
}
