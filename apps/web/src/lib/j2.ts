import type { Papel } from './permissoes.ts'
import type { components } from './openapi.generated.ts'

export const LIMITE_ARQUIVO = 4_400_000
export const ORIENTACAO_ARQUIVO = 'Envie um PDF ou JPG de até 4,4 MB'

type TipoDocumento = Pick<components['schemas']['TipoDocumento'], 'id' | 'nome'>
type Contrato = Pick<components['schemas']['Contrato'], 'id' | 'identificador' | 'terceirizadaId'>
type PaginaContratos = { itens: Contrato[]; proximoCursor: string | null }
export type DocumentoJ2 = Pick<
  components['schemas']['Documento'],
  'id' | 'trabalhadorId' | 'tipoDocumentoId' | 'validoAte' | 'statusRevisao'
>
type ObterToken = () => Promise<string>

class ErroJ2 extends Error {}

export function podeEditarJ2(papel: Papel): papel is 'admin_contratante' | 'terceirizada' {
  return papel === 'admin_contratante' || papel === 'terceirizada'
}

export function mensagemJ2(erro: unknown): string {
  return erro instanceof ErroJ2
    ? erro.message
    : 'Não foi possível concluir a operação. Tente novamente.'
}

export function mensagemHttpJ2(status: number): string {
  switch (status) {
    case 400:
    case 422:
      return 'Os dados informados não puderam ser aceitos. Revise os campos e tente novamente.'
    case 401:
      return 'Sua sessão não foi aceita. Entre novamente.'
    case 403:
      return 'Seu perfil não tem permissão para realizar esta ação.'
    case 404:
      return 'O registro não está mais disponível para este acesso. Atualize os dados.'
    case 409:
      return 'Este trabalhador já está vinculado ao contrato.'
    case 413:
      return `Arquivo muito grande. ${ORIENTACAO_ARQUIVO}.`
    case 415:
      return `Formato não permitido. ${ORIENTACAO_ARQUIVO}.`
    case 503:
      return 'O serviço está temporariamente indisponível. Tente novamente.'
    default:
      return 'O serviço não conseguiu concluir a solicitação. Tente novamente.'
  }
}

const respostaInesperada = () =>
  new ErroJ2('O serviço retornou uma resposta inesperada. Atualize os dados.')

export async function consultarJ2<T>(
  caminho: string,
  obterToken: ObterToken,
  validar: (dados: unknown) => dados is T,
  opcoes: RequestInit,
  mensagemStatus = mensagemHttpJ2,
): Promise<T> {
  const token = await obterToken().catch(() => {
    throw new ErroJ2(
      'Não foi possível verificar sua sessão. Verifique a conexão ou entre novamente.',
    )
  })
  opcoes.signal?.throwIfAborted()
  const base = import.meta.env?.VITE_API_URL?.trim().replace(/\/+$/, '') || '/api'
  const headers = new Headers(opcoes.headers)
  headers.set('Authorization', `Bearer ${token}`)
  const resposta = await fetch(`${base}${caminho}`, {
    ...opcoes,
    headers,
    cache: 'no-store',
  }).catch(() => {
    throw new ErroJ2('Não foi possível conectar ao serviço. Verifique a conexão e tente novamente.')
  })
  if (!resposta.ok) throw new ErroJ2(mensagemStatus(resposta.status))
  const dados: unknown = await resposta.json().catch(() => {
    throw respostaInesperada()
  })
  if (!validar(dados)) throw respostaInesperada()
  return dados
}

function objeto(dados: unknown): dados is Record<string, unknown> {
  return typeof dados === 'object' && dados !== null
}

function ehContrato(dados: unknown): dados is Contrato {
  return (
    objeto(dados) &&
    typeof dados.id === 'string' &&
    typeof dados.identificador === 'string' &&
    typeof dados.terceirizadaId === 'string'
  )
}

function ehPaginaContratos(dados: unknown): dados is PaginaContratos {
  return (
    objeto(dados) &&
    Array.isArray(dados.itens) &&
    dados.itens.every(ehContrato) &&
    (dados.proximoCursor === null ||
      (typeof dados.proximoCursor === 'string' && dados.proximoCursor.length > 0))
  )
}

export async function listarContratosCompativeis(
  terceirizadaId: string,
  obterToken: ObterToken,
  signal: AbortSignal,
): Promise<Contrato[]> {
  const contratos = new Map<string, Contrato>()
  const cursores = new Set<string>()
  let cursor: string | null = null
  do {
    const query = new URLSearchParams({ limite: '50' })
    if (cursor) query.set('cursor', cursor)
    const pagina = await consultarJ2(`/contratos?${query}`, obterToken, ehPaginaContratos, {
      signal,
    })
    for (const contrato of pagina.itens) {
      if (contrato.terceirizadaId === terceirizadaId) contratos.set(contrato.id, contrato)
    }
    cursor = pagina.proximoCursor
    if (cursor !== null) {
      if (cursores.has(cursor)) throw respostaInesperada()
      cursores.add(cursor)
    }
  } while (cursor !== null)
  return [...contratos.values()]
}

export function vincularTrabalhador(
  contratoId: string,
  trabalhadorId: string,
  obterToken: ObterToken,
  signal: AbortSignal,
) {
  return consultarJ2(
    `/contratos/${encodeURIComponent(contratoId)}/alocacoes`,
    obterToken,
    (dados): dados is { contratoId: string; trabalhadorId: string } =>
      objeto(dados) && dados.contratoId === contratoId && dados.trabalhadorId === trabalhadorId,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trabalhadorId }),
      signal,
    },
  )
}

function ehListaTipos(dados: unknown): dados is { itens: TipoDocumento[] } {
  return (
    objeto(dados) &&
    Array.isArray(dados.itens) &&
    dados.itens.every(
      (item: unknown) =>
        objeto(item) && typeof item.id === 'string' && typeof item.nome === 'string',
    )
  )
}

export async function listarTiposDocumento(obterToken: ObterToken, signal: AbortSignal) {
  const { itens } = await consultarJ2('/tipos-documento', obterToken, ehListaTipos, { signal })
  return itens
}

export function ehDocumentoJ2(dados: unknown): dados is DocumentoJ2 {
  return (
    objeto(dados) &&
    typeof dados.id === 'string' &&
    typeof dados.trabalhadorId === 'string' &&
    typeof dados.tipoDocumentoId === 'string' &&
    typeof dados.validoAte === 'string' &&
    (dados.statusRevisao === 'PENDENTE' ||
      dados.statusRevisao === 'APROVADO' ||
      dados.statusRevisao === 'REJEITADO')
  )
}

export type DadosEnvio = {
  arquivo: File | null
  tipoDocumentoId: string
  validoAte: string
  dataEmissao: string
}

function dataIsoValida(valor: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor) || valor.startsWith('0000')) return false
  const data = new Date(`${valor}T00:00:00Z`)
  return !Number.isNaN(data.getTime()) && data.toISOString().slice(0, 10) === valor
}

export function validarEnvio(dados: DadosEnvio, hoje = new Date().toISOString().slice(0, 10)) {
  if (!dados.tipoDocumentoId) return 'Selecione o tipo de documento.'
  if (!dados.arquivo || dados.arquivo.size === 0)
    return 'Selecione um arquivo que não esteja vazio.'
  if (dados.arquivo.size > LIMITE_ARQUIVO) return mensagemHttpJ2(413)
  if (!dataIsoValida(dados.validoAte)) return 'Informe uma data de validade válida.'
  if (dados.dataEmissao) {
    if (!dataIsoValida(dados.dataEmissao)) return 'Informe uma data de emissão válida.'
    if (dados.dataEmissao > hoje) return 'A data de emissão não pode estar no futuro.'
    if (dados.validoAte < dados.dataEmissao)
      return 'A data de validade não pode ser anterior à data de emissão.'
  }
  return ''
}

export async function formatoArquivo(arquivo: File): Promise<'pdf' | 'jpeg'> {
  const bytes = new Uint8Array(await arquivo.slice(0, 4).arrayBuffer())
  if (bytes[0] === 37 && bytes[1] === 80 && bytes[2] === 68 && bytes[3] === 70) return 'pdf'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpeg'
  throw new ErroJ2(mensagemHttpJ2(415))
}

export async function comprimirJpeg(arquivo: File): Promise<File> {
  let imagem: ImageBitmap
  try {
    imagem = await createImageBitmap(arquivo)
  } catch {
    throw new ErroJ2('Não foi possível abrir o JPG. Selecione uma imagem válida.')
  }
  try {
    const canvas = document.createElement('canvas')
    const escala = Math.min(1, 2000 / Math.max(imagem.width, imagem.height))
    canvas.width = Math.max(1, Math.round(imagem.width * escala))
    canvas.height = Math.max(1, Math.round(imagem.height * escala))
    const contexto = canvas.getContext('2d')
    if (!contexto) throw new ErroJ2('Não foi possível preparar o JPG neste navegador.')
    contexto.drawImage(imagem, 0, 0, canvas.width, canvas.height)
    const jpeg = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.8),
    )
    if (!jpeg || jpeg.type !== 'image/jpeg')
      throw new ErroJ2('Não foi possível preparar o JPG neste navegador.')
    if (jpeg.size > LIMITE_ARQUIVO) throw new ErroJ2(mensagemHttpJ2(413))
    return new File([jpeg], arquivo.name, { type: 'image/jpeg' })
  } finally {
    imagem.close()
  }
}

export async function enviarDocumento(
  trabalhadorId: string,
  dados: DadosEnvio & { arquivo: File },
  obterToken: ObterToken,
  signal: AbortSignal,
) {
  const erro = validarEnvio(dados)
  if (erro) throw new ErroJ2(erro)
  const formato = await formatoArquivo(dados.arquivo)
  const arquivo =
    formato === 'jpeg'
      ? await comprimirJpeg(dados.arquivo)
      : new File([dados.arquivo], dados.arquivo.name, { type: 'application/pdf' })
  const form = new FormData()
  form.set('arquivo', arquivo)
  form.set('tipoDocumentoId', dados.tipoDocumentoId)
  form.set('validoAte', dados.validoAte)
  if (dados.dataEmissao) form.set('dataEmissao', dados.dataEmissao)
  return consultarJ2(
    `/trabalhadores/${encodeURIComponent(trabalhadorId)}/documentos`,
    obterToken,
    (resposta): resposta is DocumentoJ2 =>
      ehDocumentoJ2(resposta) &&
      resposta.trabalhadorId === trabalhadorId &&
      resposta.tipoDocumentoId === dados.tipoDocumentoId &&
      resposta.statusRevisao === 'PENDENTE',
    { method: 'POST', body: form, signal },
  )
}
