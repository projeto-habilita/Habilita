import type { components, operations } from './openapi.generated.ts'
import { lerJsonApi, requisitarApi } from './api.ts'
import { mensagemHttpJ2 } from './j2.ts'

export { mensagemFalhaApi as mensagemJ1 } from './api.ts'

export type Contrato = components['schemas']['Contrato']
type NovoContrato = components['schemas']['NovoContrato']
type Matriz = operations['definirMatrizExigencias']['requestBody']['content']['application/json']
type ObterToken = () => Promise<string>
type Pagina = { itens: Contrato[]; proximoCursor: string | null }

function objeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null
}

function ehContrato(valor: unknown): valor is Contrato {
  return (
    objeto(valor) &&
    typeof valor.id === 'string' &&
    typeof valor.identificador === 'string' &&
    typeof valor.terceirizadaId === 'string' &&
    typeof valor.dataInicio === 'string' &&
    typeof valor.dataFim === 'string' &&
    typeof valor.vigente === 'boolean' &&
    typeof valor.versaoMatriz === 'number' &&
    Array.isArray(valor.exigencias) &&
    valor.exigencias.every(
      (tipo: unknown) =>
        objeto(tipo) &&
        typeof tipo.id === 'string' &&
        typeof tipo.nome === 'string' &&
        typeof tipo.validadeMeses === 'number',
    )
  )
}

function ehPagina(valor: unknown): valor is Pagina {
  return (
    objeto(valor) &&
    Array.isArray(valor.itens) &&
    valor.itens.every(ehContrato) &&
    (valor.proximoCursor === null || typeof valor.proximoCursor === 'string')
  )
}

function mensagemStatus(status: number) {
  if (status === 404) return 'O registro não foi encontrado ou está fora do seu acesso.'
  if (status === 409) return 'A API identificou um conflito. Confira os dados do contrato.'
  return mensagemHttpJ2(status)
}

export function listarContratos(
  cursor: string | null,
  obterToken: ObterToken,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ limite: '20' })
  if (cursor) params.set('cursor', cursor)
  return requisitarApi(
    `/contratos?${params}`,
    { obterToken, signal, mensagemStatus, cache: 'no-store' },
    (resposta) => lerJsonApi(resposta, ehPagina),
  )
}

export function obterContrato(id: string, obterToken: ObterToken, signal: AbortSignal) {
  return requisitarApi(
    `/contratos/${encodeURIComponent(id)}`,
    { obterToken, signal, mensagemStatus, cache: 'no-store' },
    (resposta) =>
      lerJsonApi(resposta, (valor): valor is Contrato => ehContrato(valor) && valor.id === id),
  )
}

function gravarContrato(
  caminho: string,
  method: 'POST' | 'PUT',
  payload: NovoContrato | Matriz,
  obterToken: ObterToken,
  signal: AbortSignal,
  validar = ehContrato,
) {
  return requisitarApi(
    caminho,
    {
      method,
      body: JSON.stringify(payload),
      headers: { 'Content-Type': 'application/json' },
      obterToken,
      signal,
      mensagemStatus,
      cache: 'no-store',
    },
    (resposta) => lerJsonApi(resposta, validar),
  )
}

export function criarContrato(payload: NovoContrato, obterToken: ObterToken, signal: AbortSignal) {
  return gravarContrato('/contratos', 'POST', payload, obterToken, signal)
}

export function salvarMatriz(
  id: string,
  tipoDocumentoIds: string[],
  obterToken: ObterToken,
  signal: AbortSignal,
) {
  return gravarContrato(
    `/contratos/${encodeURIComponent(id)}/exigencias`,
    'PUT',
    { tipoDocumentoIds: [...new Set(tipoDocumentoIds)] },
    obterToken,
    signal,
    (valor): valor is Contrato => ehContrato(valor) && valor.id === id,
  )
}

function dataValida(valor: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor) || valor.startsWith('0000')) return false
  const data = new Date(`${valor}T00:00:00Z`)
  return !Number.isNaN(data.getTime()) && data.toISOString().slice(0, 10) === valor
}

export function errosNovoContrato(dados: NovoContrato, empresas: readonly { id: string }[]) {
  const erros: Partial<Record<keyof NovoContrato, string>> = {}
  if (!dados.identificador.trim() || dados.identificador.trim().length > 40) {
    erros.identificador = 'Informe um identificador de 1 a 40 caracteres.'
  }
  if (!empresas.some(({ id }) => id === dados.terceirizadaId)) {
    erros.terceirizadaId = 'Selecione uma terceirizada do catálogo.'
  }
  if (!dataValida(dados.dataInicio)) erros.dataInicio = 'Informe uma data inicial válida.'
  if (!dataValida(dados.dataFim)) erros.dataFim = 'Informe uma data final válida.'
  if (!erros.dataInicio && !erros.dataFim && dados.dataFim < dados.dataInicio) {
    erros.dataFim = 'A data final deve ser igual ou posterior à data inicial.'
  }
  return erros
}

export function formatarDataContrato(data: string) {
  return data.split('-').reverse().join('/')
}
