import { useId, useState, type FormEvent } from 'react'
import type { TerceirizadaCadastro } from '../lib/cadastroTrabalhador'
import { criarContrato, errosNovoContrato, type Contrato } from '../lib/j1'
import { ErrorState } from './ErrorState'
import { FormField } from './FormField'
import { LoadingState } from './LoadingState'
import { useGravacaoContrato, type EstadoConsulta } from './useContratos'

export function CadastroContrato({
  obterToken,
  estado,
  recarregar,
  onCriado,
  onVoltar,
}: {
  obterToken: () => Promise<string>
  estado: EstadoConsulta<TerceirizadaCadastro[]>
  recarregar: () => void
  onCriado: (contrato: Contrato) => void
  onVoltar: () => void
}) {
  const titulo = useId()
  const empresaId = useId()
  const [erros, setErros] = useState<ReturnType<typeof errosNovoContrato>>({})
  const { gravar, salvando, erro } = useGravacaoContrato()
  const empresas = estado.kind === 'success' ? estado.dados : []

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (estado.kind !== 'success') return
    const formulario = new FormData(evento.currentTarget)
    function texto(campo: string) {
      const valor = formulario.get(campo)
      return typeof valor === 'string' ? valor : ''
    }
    const campos = {
      identificador: texto('identificador').trim(),
      terceirizadaId: texto('terceirizadaId'),
      dataInicio: texto('dataInicio'),
      dataFim: texto('dataFim'),
    }
    const falhas = errosNovoContrato(campos, empresas)
    setErros(falhas)
    if (Object.keys(falhas).length > 0) return
    void gravar((signal) => criarContrato(campos, obterToken, signal), onCriado)
  }

  return (
    <section aria-labelledby={titulo} className="ui-card ui-form-card">
      <h2 id={titulo} tabIndex={-1} data-j1-titulo>
        Novo contrato
      </h2>
      <button type="button" disabled={salvando} onClick={onVoltar}>
        Voltar aos contratos
      </button>
      <LoadingState active={estado.kind === 'loading'} message="Carregando terceirizadas..." />
      {estado.kind === 'error' && (
        <ErrorState
          title="Não foi possível carregar as terceirizadas"
          message={estado.mensagem}
          onRetry={recarregar}
          retryLabel="Tentar novamente carregar as terceirizadas"
          retryFocusId={titulo}
        />
      )}
      {estado.kind === 'success' && empresas.length === 0 && (
        <p role="status">Nenhuma terceirizada disponível para criar um contrato.</p>
      )}
      {estado.kind === 'success' && empresas.length > 0 && (
        <form noValidate onSubmit={enviar}>
          <fieldset disabled={salvando}>
            <legend>Dados do contrato</legend>
            <FormField
              label="Identificador do contrato"
              name="identificador"
              maxLength={40}
              required
              error={erros.identificador}
            />
            <div className="form-field">
              <label htmlFor={empresaId} className="form-field__label">
                Terceirizada <span aria-hidden="true">*</span>
              </label>
              <select
                id={empresaId}
                name="terceirizadaId"
                defaultValue=""
                required
                className="form-field__input"
                aria-invalid={Boolean(erros.terceirizadaId)}
                aria-describedby={erros.terceirizadaId ? `${empresaId}-erro` : undefined}
              >
                <option value="">Selecione uma terceirizada</option>
                {empresas.map((empresa) => (
                  <option key={empresa.id} value={empresa.id}>
                    {empresa.razaoSocial}
                  </option>
                ))}
              </select>
              {erros.terceirizadaId && (
                <p id={`${empresaId}-erro`} className="form-field__error">
                  {erros.terceirizadaId}
                </p>
              )}
            </div>
            <div className="contratos-panel__periodo">
              <FormField
                label="Data inicial"
                name="dataInicio"
                type="date"
                required
                error={erros.dataInicio}
              />
              <FormField
                label="Data final"
                name="dataFim"
                type="date"
                required
                error={erros.dataFim}
              />
            </div>
            <button type="submit" className="ui-button--primary">
              Criar contrato
            </button>
          </fieldset>
        </form>
      )}
      {Object.keys(erros).length > 0 && <p role="alert">Confira os campos destacados.</p>}
      <LoadingState active={salvando} message="Criando contrato..." />
      {erro && <p role="alert">{erro}</p>}
    </section>
  )
}
