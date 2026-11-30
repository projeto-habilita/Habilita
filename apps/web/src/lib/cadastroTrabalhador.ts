import { consultarJ2, mensagemHttpJ2 } from './j2.ts'
import type { components, paths } from './openapi.generated.ts'

type Cadastro = paths['/trabalhadores']['post']['requestBody']['content']['application/json']
export type Trabalhador = components['schemas']['Trabalhador']
export type TerceirizadaCadastro = Pick<
  components['schemas']['Terceirizada'],
  'id' | 'razaoSocial' | 'ativa'
>
type PaginaTerceirizadas = Pick<components['schemas']['Pagina'], 'proximoCursor'> & {
  itens: TerceirizadaCadastro[]
}
type ObterToken = () => Promise<string>
type DadosFormulario = { nome: string; cpf: string; terceirizadaId: string }
export type ErrosCadastro = Partial<Record<keyof DadosFormulario, string>>

export function cpfValido(valor: string): boolean {
  if (!/^(?:\d{11}|\d{3}\.\d{3}\.\d{3}-\d{2})$/.test(valor)) return false
  const cpf = valor.replace(/[.-]/g, '')
  if (/^(\d)\1{10}$/.test(cpf)) return false

  const digitos = Array.from(cpf, Number)
  function digitoVerificador(tamanho: number) {
    const soma = digitos.slice(0, tamanho).reduce((total, d, i) => total + d * (tamanho + 1 - i), 0)
    const resto = soma % 11
    return resto < 2 ? 0 : 11 - resto
  }
  return digitos[9] === digitoVerificador(9) && digitos[10] === digitoVerificador(10)
}

export function prepararCadastro(
  campos: DadosFormulario,
  papel: 'admin_contratante' | 'terceirizada',
  terceirizadas: readonly TerceirizadaCadastro[],
): { dados: Cadastro } | { erros: ErrosCadastro } {
  const erros: ErrosCadastro = {}
  const nome = campos.nome.trim()
  const cpf = campos.cpf.trim()
  const tamanhoNome = Array.from(nome).length
  if (tamanhoNome < 3 || tamanhoNome > 120) erros.nome = 'Informe um nome de 3 a 120 caracteres.'
  if (!cpfValido(cpf)) erros.cpf = 'Informe um CPF válido.'
  if (
    papel === 'admin_contratante' &&
    !terceirizadas.some((item) => item.id === campos.terceirizadaId)
  )
    erros.terceirizadaId = 'Selecione uma terceirizada da lista.'
  if (Object.keys(erros).length > 0) return { erros }

  const dados: Cadastro = { nome, cpf: cpf.replace(/[.-]/g, '') }
  if (papel === 'admin_contratante') dados.terceirizadaId = campos.terceirizadaId
  return { dados }
}

export function eTrabalhador(valor: unknown): valor is Trabalhador {
  if (typeof valor !== 'object' || valor === null) return false
  const v = valor as Record<string, unknown>
  return (
    typeof v.id === 'string' &&
    typeof v.terceirizadaId === 'string' &&
    typeof v.nome === 'string' &&
    typeof v.cpfMascarado === 'string' &&
    /^\*{3}\.\d{3}\.\d{3}-\*{2}$/.test(v.cpfMascarado) &&
    typeof v.ativo === 'boolean'
  )
}

function ePaginaTerceirizadas(valor: unknown): valor is PaginaTerceirizadas {
  if (typeof valor !== 'object' || valor === null) return false
  const v = valor as Record<string, unknown>
  return (
    Array.isArray(v.itens) &&
    v.itens.every((item: unknown) => {
      if (typeof item !== 'object' || item === null) return false
      const t = item as Record<string, unknown>
      return (
        typeof t.id === 'string' &&
        typeof t.razaoSocial === 'string' &&
        typeof t.ativa === 'boolean'
      )
    }) &&
    (v.proximoCursor == null || (typeof v.proximoCursor === 'string' && v.proximoCursor.length > 0))
  )
}

export async function listarTerceirizadas(obterToken: ObterToken, signal: AbortSignal) {
  const itens = new Map<string, TerceirizadaCadastro>()
  const cursores = new Set<string>()
  let cursor: string | null = null
  do {
    const query = new URLSearchParams({ limite: '50' })
    if (cursor) query.set('cursor', cursor)
    const pagina = await consultarJ2(`/terceirizadas?${query}`, obterToken, ePaginaTerceirizadas, {
      signal,
    })
    for (const item of pagina.itens) itens.set(item.id, item)
    cursor = pagina.proximoCursor ?? null
    if (cursor !== null) {
      if (cursores.has(cursor)) throw new Error('Cursor repetido ao listar terceirizadas')
      cursores.add(cursor)
    }
  } while (cursor !== null)
  return [...itens.values()]
}

function mensagemCadastro(status: number) {
  if (status === 409) return 'Já existe um trabalhador cadastrado com este CPF.'
  if (status === 400 || status === 422)
    return 'Revise o nome, o CPF e a terceirizada. O CPF deve ser válido.'
  return mensagemHttpJ2(status)
}

export function cadastrarTrabalhador(
  dados: Cadastro,
  terceirizadaEsperada: string,
  obterToken: ObterToken,
  signal: AbortSignal,
) {
  return consultarJ2(
    '/trabalhadores',
    obterToken,
    (resposta): resposta is Trabalhador =>
      eTrabalhador(resposta) && resposta.terceirizadaId === terceirizadaEsperada,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dados),
      signal,
    },
    mensagemCadastro,
  )
}
