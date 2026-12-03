import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { getIdToken } from 'firebase/auth'
import {
  cadastrarTrabalhador,
  listarTerceirizadas,
  prepararCadastro,
  type ErrosCadastro,
  type TerceirizadaCadastro,
  type Trabalhador,
} from '../lib/cadastroTrabalhador'
import { mensagemJ2 } from '../lib/j2'
import { ErrorState } from './ErrorState'
import { FormField } from './FormField'
import { LoadingState } from './LoadingState'
import type { SessaoAutenticada } from './LoginPanel'

type Catalogo =
  | { kind: 'loading' }
  | { kind: 'error'; mensagem: string }
  | { kind: 'success'; itens: TerceirizadaCadastro[] }
type Estado =
  | { kind: 'idle' | 'loading' | 'success' }
  | { kind: 'error'; mensagem: string; campos?: ErrosCadastro }

export function CadastroTrabalhador({
  sessao,
  papel,
  ocupado,
  onOcupado,
  onCadastro,
}: {
  sessao: SessaoAutenticada
  papel: 'admin_contratante' | 'terceirizada'
  ocupado: boolean
  onOcupado: (ocupado: boolean) => void
  onCadastro: (trabalhador: Trabalhador) => void
}) {
  const id = useId()
  const [catalogo, setCatalogo] = useState<Catalogo>({ kind: 'loading' })
  const [tentativas, setTentativas] = useState(0)
  const [estado, setEstado] = useState<Estado>({ kind: 'idle' })
  const operacao = useRef<AbortController | null>(null)
  const { usuario, terceirizadaId } = sessao
  const administrador = papel === 'admin_contratante'
  const terceirizadas = catalogo.kind === 'success' ? catalogo.itens : []
  const erros = estado.kind === 'error' ? estado.campos : undefined

  useEffect(() => {
    if (!administrador) return
    const controller = new AbortController()
    void listarTerceirizadas(() => getIdToken(usuario), controller.signal).then(
      (itens) => {
        if (!controller.signal.aborted) setCatalogo({ kind: 'success', itens })
      },
      (erro: unknown) => {
        if (!controller.signal.aborted) setCatalogo({ kind: 'error', mensagem: mensagemJ2(erro) })
      },
    )
    return () => controller.abort()
  }, [administrador, tentativas, usuario])

  useEffect(() => () => operacao.current?.abort(), [])

  function recarregarCatalogo() {
    setCatalogo({ kind: 'loading' })
    setTentativas((atual) => atual + 1)
  }

  async function cadastrar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (operacao.current || ocupado) return
    const formulario = evento.currentTarget
    const campos = new FormData(formulario)
    function texto(campo: string) {
      const valor = campos.get(campo)
      return typeof valor === 'string' ? valor : ''
    }
    const resultado = prepararCadastro(
      { nome: texto('nome'), cpf: texto('cpf'), terceirizadaId: texto('terceirizadaId') },
      papel,
      terceirizadas,
    )
    if ('erros' in resultado) {
      setEstado({
        kind: 'error',
        mensagem: 'Confira os campos destacados.',
        campos: resultado.erros,
      })
      return
    }
    const empresa = administrador ? resultado.dados.terceirizadaId : terceirizadaId
    if (!empresa) {
      setEstado({
        kind: 'error',
        mensagem: 'Não foi possível identificar a terceirizada da sessão.',
      })
      return
    }

    const controller = new AbortController()
    operacao.current = controller
    onOcupado(true)
    setEstado({ kind: 'loading' })
    try {
      const trabalhador = await cadastrarTrabalhador(
        resultado.dados,
        empresa,
        () => getIdToken(usuario),
        controller.signal,
      )
      if (controller.signal.aborted) return
      formulario.reset()
      setEstado({ kind: 'success' })
      onCadastro(trabalhador)
    } catch (erro) {
      if (!controller.signal.aborted) setEstado({ kind: 'error', mensagem: mensagemJ2(erro) })
    } finally {
      operacao.current = null
      if (!controller.signal.aborted) onOcupado(false)
    }
  }

  return (
    <section className="trabalhadores-panel__cadastro" aria-labelledby={`${id}-titulo`}>
      <h3 id={`${id}-titulo`} tabIndex={-1}>
        Cadastrar trabalhador
      </h3>
      {administrador && (
        <LoadingState active={catalogo.kind === 'loading'} message="Carregando terceirizadas..." />
      )}
      {administrador && catalogo.kind === 'error' && (
        <ErrorState
          headingLevel={4}
          message={catalogo.mensagem}
          onRetry={recarregarCatalogo}
          retryLabel="Tentar novamente carregar terceirizadas"
          retryFocusId={`${id}-titulo`}
        />
      )}
      {administrador && catalogo.kind === 'success' && terceirizadas.length === 0 && (
        <p role="status">Nenhuma terceirizada disponível para cadastro.</p>
      )}
      <form method="post" noValidate onSubmit={(evento) => void cadastrar(evento)}>
        <fieldset disabled={ocupado || estado.kind === 'loading'}>
          <legend>Dados do trabalhador</legend>
          <FormField
            label="Nome do trabalhador"
            name="nome"
            minLength={3}
            required
            error={erros?.nome}
          />
          <FormField
            label="CPF"
            name="cpf"
            inputMode="numeric"
            autoComplete="off"
            maxLength={14}
            hint="Informe os 11 dígitos, com ou sem pontuação."
            required
            error={erros?.cpf}
          />
          {administrador && terceirizadas.length > 0 && (
            <div className="form-field">
              <label className="form-field__label" htmlFor={`${id}-terceirizada`}>
                Terceirizada <span aria-hidden="true">*</span>
              </label>
              <select
                id={`${id}-terceirizada`}
                name="terceirizadaId"
                aria-invalid={Boolean(erros?.terceirizadaId)}
                aria-describedby={erros?.terceirizadaId ? `${id}-erro-terceirizada` : undefined}
                defaultValue=""
                required
              >
                <option value="">Selecione uma terceirizada</option>
                {terceirizadas.map((empresa) => (
                  <option key={empresa.id} value={empresa.id}>
                    {empresa.razaoSocial}
                  </option>
                ))}
              </select>
              {erros?.terceirizadaId && (
                <p id={`${id}-erro-terceirizada`} className="form-field__error">
                  {erros.terceirizadaId}
                </p>
              )}
            </div>
          )}
          <button type="submit" disabled={administrador && terceirizadas.length === 0}>
            Cadastrar
          </button>
        </fieldset>
      </form>
      <LoadingState
        active={estado.kind === 'loading'}
        message="Cadastrando trabalhador..."
        result={estado.kind === 'success' ? 'Trabalhador cadastrado com sucesso.' : undefined}
      />
      {estado.kind === 'error' && <p role="alert">{estado.mensagem}</p>}
    </section>
  )
}
