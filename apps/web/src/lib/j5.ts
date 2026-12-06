import { ErroApi, lerJsonApi, requisitarApi } from './api.ts'
import type { components, operations } from './openapi.generated'

export type ConsultaLiberacao = components['schemas']['ResultadoLiberacao']
type Acesso = components['schemas']['Acesso']
export type DecisaoAcesso = Acesso['decisao']
type ConsultaPayload =
  operations['consultarLiberacao']['requestBody']['content']['application/json']
type AcessoPayload = operations['registrarAcesso']['requestBody']['content']['application/json']

export function formatarCpf(valor: string) {
  if (!/^[0-9.\s-]*$/.test(valor)) return valor
  const digitos = valor.replace(/\D/g, '')
  if (digitos.length > 11) return valor
  return digitos
    .replace(/^(\d{3})(?=\d)/, '$1.')
    .replace(/^(\d{3}\.\d{3})(?=\d)/, '$1.')
    .replace(/^(\d{3}\.\d{3}\.\d{3})(?=\d)/, '$1-')
}

export function consultaExpirada(consulta: ConsultaLiberacao, agora = Date.now()) {
  return Date.parse(consulta.expiraEm) <= agora
}

export function podeRegistrar(
  consulta: ConsultaLiberacao,
  decisao: DecisaoAcesso,
  agora = Date.now(),
) {
  return (
    !consultaExpirada(consulta, agora) &&
    (decisao === 'BARRADO' || consulta.resultado === 'LIBERADO')
  )
}

export class LimitePortaria extends ErroApi {
  readonly tentarApos: number

  constructor(tentarApos: number) {
    super('Limite de consultas atingido. Aguarde para tentar novamente.')
    this.tentarApos = tentarApos
  }
}

function mensagemPortaria(status: number, resposta: Response) {
  if (status === 429) {
    const agora = Date.now()
    const valor = resposta.headers.get('Retry-After')?.trim() ?? ''
    const prazo = /^\d+$/.test(valor) ? agora + Number(valor) * 1000 : Date.parse(valor)
    // Em chamadas entre origens o servidor pode não expor o cabeçalho ao navegador.
    throw new LimitePortaria(Number.isFinite(prazo) ? Math.max(agora, prazo) : agora + 60_000)
  }
  if (status === 400) return 'Confira o CPF ou faça uma nova consulta para registrar o acesso.'
  if (status === 401) return 'Sua sessão não foi aceita. Entre novamente.'
  if (status === 403) return 'Seu perfil não tem permissão para realizar esta ação.'
  if (status === 404) return 'Consulta indisponível. Faça uma nova consulta.'
  if (status === 409) return 'A consulta expirou ou já tem um acesso registrado.'
  if (status === 422)
    return 'A solicitação é inválida ou a decisão não é permitida para esta consulta.'
  if (status >= 500) return 'A API está temporariamente indisponível.'
  return 'Não foi possível concluir a solicitação.'
}

function objeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor)
}

const idValido = (valor: unknown) =>
  typeof valor === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(valor)
const dataValida = (valor: unknown) =>
  typeof valor === 'string' && Number.isFinite(Date.parse(valor))

function resumoValido(valor: unknown) {
  return (
    valor === undefined ||
    (objeto(valor) &&
      (valor.nome === undefined || typeof valor.nome === 'string') &&
      (valor.cpfMascarado === undefined ||
        (typeof valor.cpfMascarado === 'string' &&
          /^\*{3}\.\d{3}\.\d{3}-\*{2}$/.test(valor.cpfMascarado))))
  )
}

function consultaValida(valor: unknown): valor is ConsultaLiberacao {
  return (
    objeto(valor) &&
    idValido(valor.consultaId) &&
    dataValida(valor.expiraEm) &&
    typeof valor.orientacao === 'string' &&
    resumoValido(valor.trabalhador) &&
    (valor.resultado === 'LIBERADO' ||
      valor.resultado === 'BLOQUEADO' ||
      (valor.resultado === 'NAO_CADASTRADO' && valor.trabalhador === undefined))
  )
}

function postPortaria<T>(
  caminho: string,
  dados: ConsultaPayload | AcessoPayload,
  obterToken: () => Promise<string>,
  signal: AbortSignal,
  escrita: boolean,
  validar: (valor: unknown) => valor is T,
) {
  return requisitarApi(
    caminho,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dados),
      cache: 'no-store',
      obterToken,
      signal,
      escrita,
      mensagemStatus: mensagemPortaria,
    },
    (resposta) => lerJsonApi(resposta, validar),
  )
}

export async function consultarLiberacao(
  cpf: string,
  obterToken: () => Promise<string>,
  signal: AbortSignal,
) {
  const { consultaId, resultado, trabalhador, orientacao, expiraEm } = await postPortaria(
    '/liberacoes/consultas',
    { cpf: cpf.replace(/\D/g, '') },
    obterToken,
    signal,
    false,
    consultaValida,
  )
  return {
    consultaId,
    resultado,
    orientacao,
    expiraEm,
    trabalhador: trabalhador && { nome: trabalhador.nome, cpfMascarado: trabalhador.cpfMascarado },
  }
}

export function registrarAcesso(
  consultaId: string,
  decisao: DecisaoAcesso,
  obterToken: () => Promise<string>,
  signal: AbortSignal,
) {
  return postPortaria(
    '/acessos',
    { consultaId, decisao },
    obterToken,
    signal,
    true,
    (valor): valor is Acesso =>
      objeto(valor) &&
      idValido(valor.id) &&
      valor.consultaId === consultaId &&
      valor.decisao === decisao &&
      dataValida(valor.registradoEm),
  )
}
