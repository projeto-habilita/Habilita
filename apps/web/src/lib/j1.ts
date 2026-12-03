import type { components, operations } from './openapi.generated.ts'
import { consultarJ2, mensagemHttpJ2, mensagemJ2 } from './j2.ts'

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

class ResultadoIncerto extends Error {}

export function mensagemJ1(erro: unknown) {
  return erro instanceof ResultadoIncerto ? erro.message : mensagemJ2(erro)
}

export function listarContratos(
  cursor: string | null,
  obterToken: ObterToken,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ limite: '20' })
  if (cursor) params.set('cursor', cursor)
  return consultarJ2(`/contratos?${params}`, obterToken, ehPagina, { signal }, mensagemStatus)
}

export function obterContrato(id: string, obterToken: ObterToken, signal: AbortSignal) {
  return consultarJ2(
    `/contratos/${encodeURIComponent(id)}`,
    obterToken,
    (valor): valor is Contrato => ehContrato(valor) && valor.id === id,
    { signal },
    mensagemStatus,
  )
}

async function gravarContrato(
  caminho: string,
  method: 'POST' | 'PUT',
  payload: NovoContrato | Matriz,
  obterToken: ObterToken,
  signal: AbortSignal,
  validar = ehContrato,
) {
  let rejeicaoDefinitiva = false
  try {
    return await consultarJ2(
      caminho,
      obterToken,
      validar,
      {
        method,
        body: JSON.stringify(payload),
        headers: { 'Content-Type': 'application/json' },
        signal,
      },
      (status) => {
        rejeicaoDefinitiva = status >= 400 && status < 500 && status !== 408
        return mensagemStatus(status)
      },
    )
  } catch (erro) {
    if (signal.aborted || rejeicaoDefinitiva) throw erro
    throw new ResultadoIncerto(
      'Não foi possível confirmar a gravação. Consulte os contratos antes de enviar novamente.',
      { cause: erro },
    )
  }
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
    { tipoDocumentoIds },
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
