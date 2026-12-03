import { useEffect, useState } from 'react'
import { getIdToken } from 'firebase/auth'
import { consultarJ2, ehDocumentoJ2, mensagemJ2, type DocumentoJ2 } from '../lib/j2'
import type { SessaoAutenticada } from './LoginPanel'
import { ErrorState } from './ErrorState'
import { LoadingState } from './LoadingState'
import './SemaforoTrabalhador.css'

type Alocacao = {
  contratoId: string
  semaforo: 'VERDE' | 'AMARELO' | 'VERMELHO'
  pendencias: Array<{ tipoNome: string; motivo: string }>
}
type DadosTrabalhador = {
  id: string
  nome: string
  alocacoes: Alocacao[]
  documentos: DocumentoJ2[]
}
type Estado =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'success'; dados: DadosTrabalhador }

function ehAlocacao(value: unknown): value is Alocacao {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v.contratoId === 'string' &&
    (v.semaforo === 'VERDE' || v.semaforo === 'AMARELO' || v.semaforo === 'VERMELHO') &&
    Array.isArray(v.pendencias) &&
    v.pendencias.every((p: unknown) => {
      if (!p || typeof p !== 'object') return false
      const item = p as Record<string, unknown>
      return typeof item.tipoNome === 'string' && typeof item.motivo === 'string'
    })
  )
}

function ehDetalhe(value: unknown): value is DadosTrabalhador {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v.id === 'string' &&
    typeof v.nome === 'string' &&
    Array.isArray(v.alocacoes) &&
    v.alocacoes.every(ehAlocacao) &&
    Array.isArray(v.documentos) &&
    v.documentos.every(ehDocumentoJ2)
  )
}

const ESTADOS = {
  VERDE: { icon: '✅', label: 'Verde — regular' },
  AMARELO: { icon: '⚠️', label: 'Amarelo — atenção' },
  VERMELHO: { icon: '⛔', label: 'Vermelho — pendências' },
} as const

export function SemaforoTrabalhador({
  id,
  sessao,
  trabalhadorId,
  revisao = 0,
  tiposDocumento = [],
}: {
  id: string
  sessao: SessaoAutenticada
  trabalhadorId: string
  revisao?: number
  tiposDocumento?: ReadonlyArray<{ id: string; nome: string }>
}) {
  const [estado, setEstado] = useState<Estado>({ kind: 'loading' })
  const [tentativas, setTentativas] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    async function carregar() {
      setEstado({ kind: 'loading' })
      try {
        const caminho = `/trabalhadores/${encodeURIComponent(trabalhadorId)}`
        const dados = await consultarJ2(
          caminho,
          () => getIdToken(sessao.usuario),
          (valor): valor is DadosTrabalhador => ehDetalhe(valor) && valor.id === trabalhadorId,
          { signal: controller.signal },
        )
        if (controller.signal.aborted) return
        setEstado({ kind: 'success', dados })
      } catch (erro) {
        if (!controller.signal.aborted) setEstado({ kind: 'error', message: mensagemJ2(erro) })
      }
    }
    void carregar()
    return () => controller.abort()
  }, [sessao.usuario, trabalhadorId, tentativas, revisao])

  return (
    <section id={id} className="semaforo-trabalhador" aria-labelledby={`${id}-titulo`}>
      <h3 id={`${id}-titulo`} tabIndex={-1}>
        {estado.kind === 'success' ? `Semáforo: ${estado.dados.nome}` : 'Semáforo do trabalhador'}
      </h3>
      <LoadingState
        active={estado.kind === 'loading'}
        message="Carregando semáforo e documentos..."
      />
      {estado.kind === 'error' && (
        <ErrorState
          headingLevel={4}
          message={estado.message}
          onRetry={() => {
            setEstado({ kind: 'loading' })
            setTentativas((n) => n + 1)
          }}
          retryLabel="Tentar novamente carregar o semáforo"
          retryFocusId={`${id}-titulo`}
        />
      )}
      {estado.kind === 'success' && (
        <>
          {estado.dados.alocacoes.length === 0 && (
            <p role="status">Este trabalhador não possui alocações em contratos.</p>
          )}
          {estado.dados.alocacoes.map((alocacao) => (
            <div className="semaforo-trabalhador__alocacao" key={alocacao.contratoId}>
              <p>
                <strong>Contrato:</strong> {alocacao.contratoId}
              </p>
              <p
                className={`semaforo-trabalhador__estado semaforo-trabalhador__${alocacao.semaforo.toLowerCase()}`}
              >
                <span aria-hidden="true">{ESTADOS[alocacao.semaforo].icon}</span>{' '}
                <strong>{ESTADOS[alocacao.semaforo].label}</strong>
              </p>
              {alocacao.pendencias.length > 0 && (
                <ul>
                  {alocacao.pendencias.map((pendencia, i) => (
                    <li key={`${pendencia.tipoNome}-${i}`}>
                      {pendencia.tipoNome}: {pendencia.motivo}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
          <h4>Documentos enviados</h4>
          {estado.dados.documentos.length === 0 ? (
            <p role="status">Nenhum documento enviado.</p>
          ) : (
            <ul>
              {estado.dados.documentos.map((documento) => (
                <li key={documento.id}>
                  {tiposDocumento.find((tipo) => tipo.id === documento.tipoDocumentoId)?.nome ??
                    documento.tipoDocumentoId}
                  {' — '}
                  <strong>{documento.statusRevisao}</strong>
                  {' — válido até '}
                  <time dateTime={documento.validoAte}>
                    {documento.validoAte.split('-').reverse().join('/')}
                  </time>
                </li>
              ))}
            </ul>
          )}
          <button type="button" onClick={() => setTentativas((n) => n + 1)}>
            Atualizar detalhes
          </button>
        </>
      )}
    </section>
  )
}
