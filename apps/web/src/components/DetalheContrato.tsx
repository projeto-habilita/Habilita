import { useCallback, useId, useState, type FormEvent } from 'react'
import { listarTiposDocumento } from '../lib/j2'
import { formatarDataContrato, obterContrato, salvarMatriz, type Contrato } from '../lib/j1'
import { ErrorState } from './ErrorState'
import { LoadingState } from './LoadingState'
import { useConsultaContratos, useGravacaoContrato } from './useContratos'

type ObterToken = () => Promise<string>

function ContratoCarregado({
  inicial,
  obterToken,
  podeEditar,
  nomeEmpresa,
}: {
  inicial: Contrato
  obterToken: ObterToken
  podeEditar: boolean
  nomeEmpresa: (id: string) => string
}) {
  const [contrato, setContrato] = useState(inicial)
  return (
    <>
      <dl className="contratos-panel__dados">
        <div>
          <dt>Identificador</dt>
          <dd>{contrato.identificador}</dd>
        </div>
        <div>
          <dt>Terceirizada</dt>
          <dd>{nomeEmpresa(contrato.terceirizadaId)}</dd>
        </div>
        <div>
          <dt>Vigência</dt>
          <dd>
            {formatarDataContrato(contrato.dataInicio)} a {formatarDataContrato(contrato.dataFim)}
          </dd>
        </div>
        <div>
          <dt>Situação</dt>
          <dd>{contrato.vigente ? 'Vigente' : 'Não vigente'}</dd>
        </div>
      </dl>
      <h3>Matriz de exigências</h3>
      <p>Versão da matriz {contrato.versaoMatriz}</p>
      {contrato.exigencias.length === 0 ? (
        <p role="status">Nenhum documento exigido neste contrato.</p>
      ) : (
        <ul aria-label="Documentos exigidos" className="ui-dados-lista">
          {contrato.exigencias.map((tipo) => (
            <li key={tipo.id}>
              <strong>{tipo.nome}</strong>
              <span>Validade: {tipo.validadeMeses} meses</span>
            </li>
          ))}
        </ul>
      )}
      {podeEditar && (
        <EditorMatriz contrato={contrato} obterToken={obterToken} onSalva={setContrato} />
      )}
    </>
  )
}

function idsExigidos(contrato: Contrato) {
  return contrato.exigencias.map(({ id }) => id)
}

function EditorMatriz({
  contrato,
  obterToken,
  onSalva,
}: {
  contrato: Contrato
  obterToken: ObterToken
  onSalva: (contrato: Contrato) => void
}) {
  const titulo = useId()
  const [selecionados, setSelecionados] = useState(() => idsExigidos(contrato))
  const [sucesso, setSucesso] = useState('')
  const carregar = useCallback(
    (signal: AbortSignal) => listarTiposDocumento(obterToken, signal),
    [obterToken],
  )
  const { estado, recarregar } = useConsultaContratos(carregar)
  const { gravar, erro, salvando } = useGravacaoContrato()

  function mudarTipo(id: string, marcado: boolean) {
    setSucesso('')
    setSelecionados((atuais) => {
      if (!marcado) return atuais.filter((atual) => atual !== id)
      return atuais.includes(id) ? atuais : [...atuais, id]
    })
  }

  function salvar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (selecionados.length < 1 || selecionados.length > 20) return
    setSucesso('')
    void gravar(
      (signal) => salvarMatriz(contrato.id, selecionados, obterToken, signal),
      (atualizado) => {
        setSelecionados(idsExigidos(atualizado))
        onSalva(atualizado)
        setSucesso('Matriz de exigências salva.')
      },
    )
  }

  const catalogo = estado.kind === 'success' ? estado.dados : []
  const tipos = [
    ...new Map([...contrato.exigencias, ...catalogo].map((tipo) => [tipo.id, tipo])).values(),
  ]
  const alterou =
    selecionados.length !== contrato.exigencias.length ||
    contrato.exigencias.some(({ id }) => !selecionados.includes(id))

  return (
    <section aria-labelledby={titulo} className="ui-card ui-form-card">
      <h3 id={titulo} tabIndex={-1}>
        Editar exigências
      </h3>
      <LoadingState active={estado.kind === 'loading'} message="Carregando tipos de documento..." />
      {estado.kind === 'error' && (
        <ErrorState
          title="Não foi possível carregar os tipos de documento"
          message={estado.mensagem}
          onRetry={recarregar}
          retryLabel="Tentar novamente carregar os tipos de documento"
          retryFocusId={titulo}
        />
      )}
      {estado.kind === 'success' && tipos.length === 0 && (
        <p role="status">Nenhum tipo de documento disponível para montar a matriz.</p>
      )}
      {estado.kind === 'success' && tipos.length > 0 && (
        <form onSubmit={salvar}>
          <fieldset disabled={salvando}>
            <legend>Tipos de documento exigidos</legend>
            <p>Selecione de 1 a 20 tipos de documento.</p>
            <div className="contratos-panel__tipos">
              {tipos.map((tipo) => {
                const marcado = selecionados.includes(tipo.id)
                return (
                  <label key={tipo.id}>
                    <input
                      type="checkbox"
                      checked={marcado}
                      disabled={!marcado && selecionados.length >= 20}
                      onChange={(evento) => mudarTipo(tipo.id, evento.currentTarget.checked)}
                    />
                    {tipo.nome}
                  </label>
                )
              })}
            </div>
            <button
              type="submit"
              className="ui-button--primary"
              disabled={!alterou || selecionados.length < 1}
            >
              Salvar matriz
            </button>
          </fieldset>
        </form>
      )}
      <LoadingState active={salvando} message="Salvando matriz de exigências..." />
      {erro && <p role="alert">{erro}</p>}
      <p role="status">{sucesso}</p>
    </section>
  )
}

export function DetalheContrato({
  id,
  obterToken,
  podeEditar,
  nomeEmpresa,
  onVoltar,
}: {
  id: string
  obterToken: ObterToken
  podeEditar: boolean
  nomeEmpresa: (id: string) => string
  onVoltar: () => void
}) {
  const titulo = useId()
  const carregar = useCallback(
    (signal: AbortSignal) => obterContrato(id, obterToken, signal),
    [id, obterToken],
  )
  const { estado, recarregar } = useConsultaContratos(carregar)
  return (
    <section aria-labelledby={titulo} className="ui-card ui-form-card">
      <h2 id={titulo} tabIndex={-1} data-j1-titulo>
        Detalhe do contrato
      </h2>
      <button type="button" onClick={onVoltar}>
        Voltar aos contratos
      </button>
      <LoadingState active={estado.kind === 'loading'} message="Carregando contrato..." />
      {estado.kind === 'error' && (
        <ErrorState
          message={estado.mensagem}
          onRetry={recarregar}
          retryLabel="Tentar novamente carregar o contrato"
          retryFocusId={titulo}
        />
      )}
      {estado.kind === 'success' && (
        <ContratoCarregado
          inicial={estado.dados}
          obterToken={obterToken}
          podeEditar={podeEditar}
          nomeEmpresa={nomeEmpresa}
        />
      )}
    </section>
  )
}
