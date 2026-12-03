import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { getIdToken } from 'firebase/auth'
import {
  enviarDocumento,
  listarContratosCompativeis,
  listarTiposDocumento,
  mensagemJ2,
  ORIENTACAO_ARQUIVO,
  podeEditarJ2,
  vincularTrabalhador,
} from '../lib/j2'
import { ErrorState } from './ErrorState'
import { FormField } from './FormField'
import { LoadingState } from './LoadingState'
import type { SessaoAutenticada } from './LoginPanel'
import { SemaforoTrabalhador } from './SemaforoTrabalhador'

type Props = {
  id: string
  sessao: SessaoAutenticada
  trabalhador: { id: string; nome: string; terceirizadaId: string }
  cadastrando: boolean
  onOcupado: (ocupado: boolean) => void
}

type EstadoLista<T> =
  { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'success'; itens: T[] }

function useOpcoes<T>(
  listar: (token: () => Promise<string>, signal: AbortSignal) => Promise<T[]>,
  sessao: SessaoAutenticada,
) {
  const [estado, setEstado] = useState<EstadoLista<T>>({ kind: 'loading' })
  const [tentativas, setTentativas] = useState(0)
  const { usuario } = sessao

  useEffect(() => {
    const controller = new AbortController()
    void listar(() => getIdToken(usuario), controller.signal).then(
      (itens) => {
        if (!controller.signal.aborted) setEstado({ kind: 'success', itens })
      },
      (erro: unknown) => {
        if (!controller.signal.aborted) setEstado({ kind: 'error', message: mensagemJ2(erro) })
      },
    )
    return () => controller.abort()
  }, [listar, usuario, tentativas])

  function tentarNovamente() {
    setEstado({ kind: 'loading' })
    setTentativas((atual) => atual + 1)
  }

  return { estado, tentarNovamente }
}

export function DetalheTrabalhador(props: Props) {
  if (!podeEditarJ2(props.sessao.papel)) {
    return (
      <SemaforoTrabalhador
        id={props.id}
        sessao={props.sessao}
        trabalhadorId={props.trabalhador.id}
      />
    )
  }
  return <DetalheComEdicao {...props} />
}

function DetalheComEdicao({ id, sessao, trabalhador, cadastrando, onOcupado }: Props) {
  const { id: trabalhadorId, terceirizadaId, nome } = trabalhador
  const [revisao, setRevisao] = useState(0)
  const tipos = useOpcoes(listarTiposDocumento, sessao)

  function atualizar() {
    setRevisao((atual) => atual + 1)
  }

  return (
    <div id={id} tabIndex={-1} className="trabalhadores-panel__detalhe ui-card">
      <SemaforoTrabalhador
        id={`${id}-semaforo`}
        sessao={sessao}
        trabalhadorId={trabalhadorId}
        revisao={revisao}
        tiposDocumento={tipos.estado.kind === 'success' ? tipos.estado.itens : undefined}
      />
      <AcoesTrabalhador
        sessao={sessao}
        trabalhadorId={trabalhadorId}
        terceirizadaId={terceirizadaId}
        nome={nome}
        tipos={tipos}
        cadastrando={cadastrando}
        onOcupado={onOcupado}
        onSucesso={atualizar}
      />
    </div>
  )
}

type Acao = 'vincular' | 'enviar'
type Feedback =
  { acao: Acao; kind: 'loading' } | { acao: Acao; kind: 'error' | 'success'; mensagem: string }

function AcoesTrabalhador({
  sessao,
  trabalhadorId,
  terceirizadaId,
  nome,
  tipos,
  cadastrando,
  onOcupado,
  onSucesso,
}: {
  sessao: SessaoAutenticada
  trabalhadorId: string
  terceirizadaId: string
  nome: string
  tipos: {
    estado: EstadoLista<{ id: string; nome: string }>
    tentarNovamente: () => void
  }
  cadastrando: boolean
  onOcupado: (ocupado: boolean) => void
  onSucesso: () => void
}) {
  const formularioId = useId()
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [contratoId, setContratoId] = useState('')
  const operacao = useRef<AbortController | null>(null)
  const { usuario } = sessao
  const listarContratos = useCallback(
    (token: () => Promise<string>, signal: AbortSignal) =>
      listarContratosCompativeis(terceirizadaId, token, signal),
    [terceirizadaId],
  )
  const contratos = useOpcoes(listarContratos, sessao)
  const ocupado = cadastrando || feedback?.kind === 'loading'

  useEffect(() => () => operacao.current?.abort(), [])

  async function executar(acao: Acao, enviar: (signal: AbortSignal) => Promise<string>) {
    if (operacao.current || cadastrando) return
    const controller = new AbortController()
    operacao.current = controller
    onOcupado(true)
    setFeedback({ acao, kind: 'loading' })
    try {
      const mensagem = await enviar(controller.signal)
      if (controller.signal.aborted) return
      setFeedback({ acao, kind: 'success', mensagem })
      onSucesso()
    } catch (erro) {
      if (!controller.signal.aborted) {
        setFeedback({ acao, kind: 'error', mensagem: mensagemJ2(erro) })
      }
    } finally {
      operacao.current = null
      if (!controller.signal.aborted) onOcupado(false)
    }
  }

  function vincular(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (contratos.estado.kind !== 'success') return
    const contrato = contratos.estado.itens.find((item) => item.id === contratoId)
    if (!contrato) return
    void executar('vincular', async (signal) => {
      await vincularTrabalhador(contrato.id, trabalhadorId, () => getIdToken(usuario), signal)
      if (!signal.aborted) setContratoId('')
      return `${nome} foi vinculado ao contrato ${contrato.identificador}.`
    })
  }

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (operacao.current || cadastrando) return
    const formulario = evento.currentTarget
    const campos = new FormData(formulario)
    const arquivo = campos.get('arquivo')
    function texto(nomeCampo: string) {
      const valor = campos.get(nomeCampo)
      return typeof valor === 'string' ? valor : ''
    }
    if (!(arquivo instanceof File) || !arquivo.name) {
      setFeedback({ acao: 'enviar', kind: 'error', mensagem: 'Selecione um arquivo.' })
      return
    }
    void executar('enviar', async (signal) => {
      const documento = await enviarDocumento(
        trabalhadorId,
        {
          arquivo,
          tipoDocumentoId: texto('tipoDocumentoId'),
          validoAte: texto('validoAte'),
          dataEmissao: texto('dataEmissao'),
        },
        () => getIdToken(usuario),
        signal,
      )
      if (!signal.aborted) formulario.reset()
      return `Documento enviado. Status ${documento.statusRevisao}.`
    })
  }

  function apresentarFeedback(acao: Acao) {
    const resultado = feedback?.acao === acao ? feedback : null
    return (
      <>
        <LoadingState
          active={resultado?.kind === 'loading'}
          message={acao === 'vincular' ? 'Vinculando trabalhador...' : 'Enviando documento...'}
          result={resultado?.kind === 'success' ? resultado.mensagem : undefined}
        />
        {resultado?.kind === 'error' && <p role="alert">{resultado.mensagem}</p>}
      </>
    )
  }

  return (
    <div className="trabalhadores-panel__acoes">
      <section aria-labelledby={`${formularioId}-vinculo`}>
        <h2 id={`${formularioId}-vinculo`} tabIndex={-1}>
          Vincular a contrato
        </h2>
        <LoadingState
          active={contratos.estado.kind === 'loading'}
          message="Carregando contratos..."
        />
        {contratos.estado.kind === 'error' && (
          <ErrorState
            headingLevel={4}
            message={contratos.estado.message}
            onRetry={contratos.tentarNovamente}
            retryLabel="Tentar novamente carregar contratos"
            retryFocusId={`${formularioId}-vinculo`}
          />
        )}
        {contratos.estado.kind === 'success' &&
          (contratos.estado.itens.length === 0 ? (
            <p role="status">Nenhum contrato disponível para a terceirizada deste trabalhador.</p>
          ) : (
            <form onSubmit={vincular}>
              <fieldset disabled={ocupado}>
                <legend className="trabalhadores-panel__legenda">Contrato de {nome}</legend>
                <label htmlFor={`${formularioId}-contrato`}>Contrato</label>
                <select
                  id={`${formularioId}-contrato`}
                  required
                  value={contratoId}
                  onChange={(evento) => setContratoId(evento.target.value)}
                >
                  <option value="">Selecione um contrato</option>
                  {contratos.estado.itens.map((contrato) => (
                    <option key={contrato.id} value={contrato.id}>
                      {contrato.identificador}
                    </option>
                  ))}
                </select>
                <button type="submit">Vincular trabalhador</button>
              </fieldset>
            </form>
          ))}
        {apresentarFeedback('vincular')}
      </section>
      <section aria-labelledby={`${formularioId}-upload`}>
        <h2 id={`${formularioId}-upload`} tabIndex={-1}>
          Enviar documento
        </h2>
        <LoadingState
          active={tipos.estado.kind === 'loading'}
          message="Carregando tipos de documento..."
        />
        {tipos.estado.kind === 'error' && (
          <ErrorState
            headingLevel={4}
            message={tipos.estado.message}
            onRetry={tipos.tentarNovamente}
            retryLabel="Tentar novamente carregar tipos de documento"
            retryFocusId={`${formularioId}-upload`}
          />
        )}
        {tipos.estado.kind === 'success' &&
          (tipos.estado.itens.length === 0 ? (
            <p role="status">Nenhum tipo de documento disponível.</p>
          ) : (
            <form onSubmit={enviar}>
              <fieldset disabled={ocupado}>
                <legend className="trabalhadores-panel__legenda">Documento de {nome}</legend>
                <label htmlFor={`${formularioId}-tipo`}>Tipo de documento</label>
                <select id={`${formularioId}-tipo`} name="tipoDocumentoId" defaultValue="" required>
                  <option value="">Selecione um tipo</option>
                  {tipos.estado.itens.map((tipo) => (
                    <option key={tipo.id} value={tipo.id}>
                      {tipo.nome}
                    </option>
                  ))}
                </select>
                <FormField
                  label="Arquivo"
                  name="arquivo"
                  type="file"
                  accept=".pdf,.jpg,.jpeg,application/pdf,image/jpeg"
                  hint={ORIENTACAO_ARQUIVO}
                  required
                />
                <FormField label="Válido até" name="validoAte" type="date" required />
                <FormField label="Data de emissão (opcional)" name="dataEmissao" type="date" />
                <button type="submit">Enviar documento</button>
              </fieldset>
            </form>
          ))}
        {apresentarFeedback('enviar')}
      </section>
    </div>
  )
}
