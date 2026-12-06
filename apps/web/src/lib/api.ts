export const AVISO_DEMORA_MS = 2_000
export const PRAZO_REQUISICAO_MS = 30_000

export class ErroApi extends Error {}

export function mensagemFalhaApi(erro: unknown) {
  return erro instanceof ErroApi
    ? erro.message
    : 'Não foi possível concluir a operação. Tente novamente.'
}

export function respostaInesperada() {
  return new ErroApi('O serviço retornou uma resposta inesperada. Atualize os dados.')
}

const MENSAGEM_CONEXAO = 'Não foi possível conectar ao serviço. Verifique a conexão.'
const MENSAGEM_TIMEOUT = 'O serviço demorou demais para responder.'

function mensagemHttp(status: number) {
  if (status === 401) return 'Sua sessão não foi aceita. Entre novamente.'
  if (status === 403) return 'Seu perfil não tem permissão para realizar esta ação.'
  if (status >= 500) return 'A API está temporariamente indisponível.'
  return 'Não foi possível concluir a solicitação.'
}

function urlApi(caminho: string) {
  const base = import.meta.env?.VITE_API_URL?.trim().replace(/\/+$/, '') || '/api'
  return base + caminho
}

export async function lerJsonApi<T>(
  resposta: Response,
  validar: (valor: unknown) => valor is T,
  erroInesperado = respostaInesperada,
): Promise<T> {
  const corpoIndisponivel = resposta.bodyUsed || resposta.body?.locked
  const dados: unknown = await resposta.json().catch((erro: unknown) => {
    if (erro instanceof SyntaxError) throw erroInesperado()
    if (!corpoIndisponivel && erro instanceof TypeError) throw new ErroApi(MENSAGEM_CONEXAO)
    throw erro
  })
  if (!validar(dados)) throw erroInesperado()
  return dados
}

type Opcoes = RequestInit & {
  obterToken?: () => Promise<string>
  mensagemStatus?: (status: number, resposta: Response) => string
  escrita?: boolean
}

function metodoDeEscrita(metodo = 'GET') {
  return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(metodo.toUpperCase())
}

export async function requisitarApi<T>(
  caminho: string,
  {
    signal: origem,
    obterToken,
    mensagemStatus = mensagemHttp,
    escrita: indicarEscrita,
    ...opcoes
  }: Opcoes,
  ler: (resposta: Response) => T | Promise<T>,
): Promise<T> {
  origem?.throwIfAborted()
  const controller = new AbortController()
  const { signal } = controller
  const cancelar = () => controller.abort(origem?.reason)
  origem?.addEventListener('abort', cancelar, { once: true })

  const escrita = indicarEscrita ?? metodoDeEscrita(opcoes.method)
  let enviada = false
  const conferirResultado = ' Confira se a operação foi registrada antes de repetir.'
  const prazo = setTimeout(() => {
    controller.abort(new ErroApi(MENSAGEM_TIMEOUT))
  }, PRAZO_REQUISICAO_MS)
  let aoAbortar: () => void = () => undefined
  const cancelamento = new Promise<never>((_, rejeitar) => {
    aoAbortar = () => rejeitar(new DOMException('Requisição cancelada.', 'AbortError'))
    signal.addEventListener('abort', aoAbortar, { once: true })
  })

  async function executar() {
    const headers = new Headers(opcoes.headers)
    if (obterToken) {
      let token: string
      try {
        token = await obterToken()
      } catch {
        throw new ErroApi(
          'Não foi possível verificar sua sessão. Verifique a conexão ou entre novamente.',
        )
      }
      // O Firebase pode terminar de obter o token depois que a tentativa já foi cancelada.
      signal.throwIfAborted()
      headers.set('Authorization', `Bearer ${token}`)
    }
    signal.throwIfAborted()
    enviada = true
    const resposta = await fetch(urlApi(caminho), { ...opcoes, headers, signal }).catch(
      (erro: unknown) => {
        if (!(erro instanceof TypeError)) throw erro
        throw new ErroApi(MENSAGEM_CONEXAO + (escrita ? conferirResultado : ''))
      },
    )
    signal.throwIfAborted()
    if (!resposta.ok) {
      const timeoutHttp = resposta.status === 408
      const mensagem = timeoutHttp ? MENSAGEM_TIMEOUT : mensagemStatus(resposta.status, resposta)
      const resultadoIncerto = escrita && (timeoutHttp || resposta.status >= 500)
      throw new ErroApi(mensagem + (resultadoIncerto ? conferirResultado : ''))
    }
    try {
      return await ler(resposta)
    } catch (erro) {
      if (escrita && erro instanceof ErroApi) throw new ErroApi(erro.message + conferirResultado)
      throw erro
    }
  }

  try {
    return await Promise.race([executar(), cancelamento])
  } catch (erro) {
    origem?.throwIfAborted()
    const incerto = escrita && enviada ? conferirResultado : ''
    if (signal.aborted && signal.reason instanceof ErroApi) {
      throw new ErroApi(signal.reason.message + incerto)
    }
    if (incerto && !(erro instanceof ErroApi)) {
      throw new ErroApi('Não foi possível confirmar o resultado.' + incerto, { cause: erro })
    }
    throw erro
  } finally {
    clearTimeout(prazo)
    origem?.removeEventListener('abort', cancelar)
    signal.removeEventListener('abort', aoAbortar)
  }
}
