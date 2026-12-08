import { getIdToken } from 'firebase/auth'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { mensagemFalhaApi } from '../lib/api'
import { cpfValido } from '../lib/cadastroTrabalhador'
import {
  consultarLiberacao,
  consultaExpirada,
  formatarCpf,
  LimitePortaria,
  podeRegistrar,
  registrarAcesso,
  type ConsultaLiberacao,
  type DecisaoAcesso,
} from '../lib/j5'
import { permissoesDaInterface } from '../lib/permissoes'
import { ErrorState } from './ErrorState'
import { FormField } from './FormField'
import { LoadingState } from './LoadingState'
import type { SessaoAutenticada } from './LoginPanel'
import './PortariaPanel.css'

const RESULTADOS = {
  LIBERADO: { titulo: 'Acesso liberado', estilo: 'liberado', icone: '✓' },
  BLOQUEADO: { titulo: 'Acesso bloqueado', estilo: 'bloqueado', icone: '×' },
  NAO_CADASTRADO: { titulo: 'Trabalhador não cadastrado', estilo: 'desconhecido', icone: '!' },
} as const

type Registro =
  | { tipo: 'enviando' }
  | { tipo: 'confirmado'; decisao: DecisaoAcesso }
  | { tipo: 'falhou'; mensagem: string }

const CAMPO_CPF = 'j5-cpf'

export function PortariaPanel({ sessao }: { sessao: SessaoAutenticada }) {
  const { portaria, registrarAcesso: podeRegistrarAcesso } = permissoesDaInterface(sessao.papel)
  const [cpf, setCpf] = useState('')
  const [erroCpf, setErroCpf] = useState('')
  const [mensagem, setMensagem] = useState('')
  const [erroConsulta, setErroConsulta] = useState('')
  const [consultando, setConsultando] = useState(false)
  const [consulta, setConsulta] = useState<ConsultaLiberacao | null>(null)
  const [expirada, setExpirada] = useState(false)
  const [registro, setRegistro] = useState<Registro | null>(null)
  const [tentarApos, setTentarApos] = useState(0)
  const operacao = useRef<AbortController | null>(null)
  const tituloResultado = useRef<HTMLHeadingElement>(null)
  const obterToken = () => getIdToken(sessao.usuario)

  useEffect(() => () => operacao.current?.abort(), [])

  useEffect(() => {
    if (!consulta) return
    tituloResultado.current?.focus()
    const timer = setTimeout(
      () => setExpirada(true),
      Math.max(0, Date.parse(consulta.expiraEm) - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [consulta])

  useEffect(() => {
    if (!tentarApos) return
    const timer = setTimeout(
      () => setTentarApos(0),
      Math.min(Math.max(0, tentarApos - Date.now()), 2_147_483_647),
    )
    return () => clearTimeout(timer)
  }, [tentarApos])

  useEffect(() => {
    if (erroCpf) document.getElementById(CAMPO_CPF)?.focus()
  }, [erroCpf])

  async function consultar(evento?: FormEvent<HTMLFormElement>) {
    evento?.preventDefault()
    if (!portaria || operacao.current || consulta || tentarApos > Date.now()) return
    if (!cpfValido(cpf)) {
      setErroCpf('Informe um CPF válido com 11 dígitos.')
      document.getElementById(CAMPO_CPF)?.focus()
      return
    }

    const controller = new AbortController()
    operacao.current = controller
    setErroConsulta('')
    setMensagem('')
    setConsultando(true)
    try {
      const resultado = await consultarLiberacao(cpf, obterToken, controller.signal)
      setCpf('')
      setExpirada(consultaExpirada(resultado))
      setConsulta(resultado)
    } catch (erro) {
      if (controller.signal.aborted) return
      if (erro instanceof LimitePortaria) setTentarApos(erro.tentarApos)
      else setErroConsulta(mensagemFalhaApi(erro))
    } finally {
      if (!controller.signal.aborted) {
        operacao.current = null
        setConsultando(false)
      }
    }
  }

  function cancelarConsulta() {
    operacao.current?.abort()
    operacao.current = null
    setConsultando(false)
    setCpf('')
    setMensagem('Consulta cancelada.')
    document.getElementById(CAMPO_CPF)?.focus()
  }

  function novaConsulta() {
    setConsulta(null)
    setRegistro(null)
    setMensagem('')
    document.getElementById(CAMPO_CPF)?.focus()
  }

  async function registrar(decisao: DecisaoAcesso) {
    if (!podeRegistrarAcesso || !consulta || registro || operacao.current) return
    if (!podeRegistrar(consulta, decisao)) {
      if (consultaExpirada(consulta)) setExpirada(true)
      return
    }

    const controller = new AbortController()
    operacao.current = controller
    setRegistro({ tipo: 'enviando' })
    try {
      const acesso = await registrarAcesso(
        consulta.consultaId,
        decisao,
        obterToken,
        controller.signal,
      )
      setRegistro({ tipo: 'confirmado', decisao: acesso.decisao })
    } catch (erro) {
      if (controller.signal.aborted) return
      if (erro instanceof LimitePortaria) setTentarApos(erro.tentarApos)
      setRegistro({ tipo: 'falhou', mensagem: mensagemFalhaApi(erro) })
    } finally {
      if (!controller.signal.aborted) operacao.current = null
    }
  }

  if (!portaria) return null

  const resultado = consulta && RESULTADOS[consulta.resultado]
  const enviando = registro?.tipo === 'enviando'
  const confirmacao =
    registro?.tipo === 'confirmado'
      ? registro.decisao === 'ENTRADA'
        ? 'Entrada registrada.'
        : 'Barramento registrado.'
      : undefined

  return (
    <section className="ui-jornada portaria" aria-labelledby="j5-title">
      <header>
        <h1 id="j5-title" tabIndex={-1}>
          Portaria
        </h1>
        <p className="ui-lead">Consulte a autorização de acesso de um trabalhador pelo CPF.</p>
      </header>

      <section className="ui-card ui-form-card" aria-labelledby="j5-consulta">
        <h2 id="j5-consulta">Consulta de liberação</h2>
        <form noValidate autoComplete="off" onSubmit={(evento) => void consultar(evento)}>
          <FormField
            id={CAMPO_CPF}
            label="CPF"
            hint="Informe os 11 dígitos do CPF."
            error={erroCpf}
            value={cpf}
            placeholder="000.000.000-00"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            required
            readOnly={consultando || Boolean(consulta)}
            onChange={(evento) => {
              setCpf(formatarCpf(evento.target.value))
              setErroCpf('')
              setErroConsulta('')
              setMensagem('')
            }}
          />
          <div className="ui-actions portaria__acoes">
            <button
              type="submit"
              className="ui-button ui-button--primary"
              disabled={consultando || Boolean(consulta) || Boolean(tentarApos)}
            >
              Consultar liberação
            </button>
            {consultando && (
              <button type="button" onClick={cancelarConsulta}>
                Cancelar consulta
              </button>
            )}
          </div>
        </form>
        <LoadingState active={consultando} message="Consultando liberação..." result={mensagem} />
        {tentarApos > 0 && (
          <p className="ui-error" role="alert">
            Limite de consultas atingido. Tente novamente a partir de{' '}
            {new Date(tentarApos).toLocaleTimeString('pt-BR')}.
          </p>
        )}
        {erroConsulta && (
          <ErrorState
            title="Não foi possível consultar a liberação"
            message={erroConsulta}
            onRetry={() => void consultar()}
            retryLabel="Tentar consultar liberação novamente"
            retryFocusId={CAMPO_CPF}
          />
        )}
      </section>

      {!consulta && !consultando && !erroConsulta && !tentarApos && (
        <p className="ui-empty">O resultado da consulta aparece aqui.</p>
      )}
      {consulta && resultado && (
        <section className="ui-card ui-form-card" aria-labelledby="j5-resultado">
          <h2
            id="j5-resultado"
            ref={tituloResultado}
            tabIndex={-1}
            className={`portaria__status portaria__status--${resultado.estilo}`}
          >
            <span aria-hidden="true">{resultado.icone}</span> {resultado.titulo}
          </h2>
          {consulta.trabalhador?.nome && (
            <p>
              <strong>{consulta.trabalhador.nome}</strong>
            </p>
          )}
          {consulta.trabalhador?.cpfMascarado && <p>CPF {consulta.trabalhador.cpfMascarado}</p>}
          <p>{consulta.orientacao}</p>

          <LoadingState active={enviando} message="Registrando acesso..." result={confirmacao} />
          {registro?.tipo === 'falhou' && (
            <p className="ui-error" role="alert">
              {registro.mensagem}
            </p>
          )}
          {expirada && !registro && (
            <p role="status">A consulta expirou. Faça uma nova consulta.</p>
          )}

          <div className="ui-actions portaria__acoes">
            {podeRegistrarAcesso && !expirada && (!registro || enviando) && (
              <>
                {consulta.resultado === 'LIBERADO' && (
                  <button
                    type="button"
                    className="ui-button ui-button--verde"
                    disabled={enviando}
                    onClick={() => void registrar('ENTRADA')}
                  >
                    Registrar entrada
                  </button>
                )}
                <button
                  type="button"
                  className="ui-button ui-button--perigo"
                  disabled={enviando}
                  onClick={() => void registrar('BARRADO')}
                >
                  Registrar barramento
                </button>
              </>
            )}
            <button type="button" disabled={enviando} onClick={novaConsulta}>
              Nova consulta
            </button>
          </div>
        </section>
      )}
    </section>
  )
}
