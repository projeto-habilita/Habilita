import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AVISO_DEMORA_MS, PRAZO_REQUISICAO_MS, lerJsonApi, requisitarApi } from '../src/lib/api.ts'

const nuncaResponde = () => new Promise(() => {})
const validar = (dados) => dados?.status === 'ok'
const ler = (resposta) => lerJsonApi(resposta, validar)
const caminho = '/healthz'

test('FE-07 aceita resposta imediata e resposta após o aviso, antes do timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'ok' }))
  assert.deepEqual(await requisitarApi(caminho, {}, ler), { status: 'ok' })

  const resposta = Promise.withResolvers()
  fetch.mock.mockImplementation(() => resposta.promise)
  const consulta = requisitarApi(caminho, {}, ler)
  t.mock.timers.tick(AVISO_DEMORA_MS + 1)
  resposta.resolve(Response.json({ status: 'ok' }))
  assert.deepEqual(await consulta, { status: 'ok' })
})

test('FE-09 timeout no token encerra a espera e o token tardio não dispara a rede', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fetch = t.mock.method(globalThis, 'fetch', nuncaResponde)
  const token = Promise.withResolvers()
  const consulta = requisitarApi(caminho, { method: 'PUT', obterToken: () => token.promise }, ler)
  const falha = assert.rejects(consulta, { message: 'O serviço demorou demais para responder.' })
  t.mock.timers.tick(PRAZO_REQUISICAO_MS)
  await falha
  token.resolve('token-ficticio')
  await token.promise
  await Promise.resolve()
  assert.equal(fetch.mock.callCount(), 0)
})

test('FE-09 timeout do HTTP cancela a rede e a próxima tentativa pode recuperar', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const respostaAntiga = Promise.withResolvers()
  const dadosRecentes = { status: 'ok', tentativa: 'recente' }
  let resultado
  const fetch = t.mock.method(globalThis, 'fetch', () => respostaAntiga.promise)
  const consulta = requisitarApi(caminho, {}, ler).then((dados) => {
    resultado = dados
    return dados
  })
  const falha = assert.rejects(consulta, /demorou demais/)
  t.mock.timers.tick(PRAZO_REQUISICAO_MS)
  await falha
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true)
  fetch.mock.mockImplementation(async () => Response.json(dadosRecentes))
  resultado = await requisitarApi(caminho, {}, ler)
  const respostaAtrasada = Response.json({ status: 'ok', tentativa: 'antiga' })
  respostaAntiga.resolve(respostaAtrasada)
  await respostaAntiga.promise
  await Promise.resolve()
  assert.deepEqual(resultado, dadosRecentes)
  assert.equal(respostaAtrasada.bodyUsed, false)
  assert.equal(fetch.mock.callCount(), 2)
})

test('FE-09 timeout durante a leitura do corpo dá orientação segura em uma escrita', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const leituraIniciada = Promise.withResolvers()
  const restanteDoCorpo = Promise.withResolvers()
  const corpo = new ReadableStream(
    {
      async pull(controller) {
        leituraIniciada.resolve()
        controller.enqueue(new TextEncoder().encode(await restanteDoCorpo.promise))
        controller.close()
      },
    },
    { highWaterMark: 0 },
  )
  const resposta = new Response(corpo)
  const fetch = t.mock.method(globalThis, 'fetch', async () => resposta)
  const operacao = requisitarApi(caminho, { method: 'POST' }, ler)
  const falha = assert.rejects(operacao, /demorou demais.*registrada antes de repetir/)
  await leituraIniciada.promise
  assert.equal(resposta.bodyUsed, true)
  t.mock.timers.tick(PRAZO_REQUISICAO_MS)
  await falha
  restanteDoCorpo.resolve('{"status":"ok"}')
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true)
  assert.equal(fetch.mock.callCount(), 1)
})

test('FE-09 cancelar durante autenticação ou HTTP impede dados atrasados', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', nuncaResponde)
  for (const fase of ['token', 'http']) {
    const controller = new AbortController()
    const consulta = requisitarApi(
      caminho,
      {
        method: 'DELETE',
        signal: controller.signal,
        obterToken: fase === 'token' ? nuncaResponde : undefined,
      },
      ler,
    )
    controller.abort()
    await assert.rejects(consulta, { name: 'AbortError' })
  }
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true)
})

test('FE-09 classifica 408 como resultado incerto somente em escritas', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 408 }))

  for (const method of ['POST', 'PUT', 'patch', 'DELETE']) {
    await assert.rejects(
      requisitarApi(caminho, { method }, ler),
      /demorou demais.*registrada antes de repetir/,
    )
  }
  for (const method of ['GET', 'HEAD']) {
    await assert.rejects(requisitarApi(caminho, { method }, ler), {
      message: 'O serviço demorou demais para responder.',
    })
  }
  fetch.mock.mockImplementation(async () => new Response(null, { status: 403 }))
  await assert.rejects(requisitarApi(caminho, { method: 'PATCH' }, ler), {
    message: 'Seu perfil não tem permissão para realizar esta ação.',
  })
  assert.equal(fetch.mock.callCount(), 7)
})

test('FE-09 diferencia conexão, problema de sessão, JSON inválido e falhas HTTP', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('detalhe privado')
  })
  await assert.rejects(requisitarApi(caminho, {}, ler), /verifique a conexão/i)
  await assert.rejects(
    requisitarApi(caminho, { obterToken: () => Promise.reject(new Error()) }, ler),
    /verificar sua sessão/,
  )
  for (const [status, mensagem] of [
    [401, /sessão não foi aceita/],
    [403, /não tem permissão/],
    [503, /temporariamente indisponível/],
  ]) {
    fetch.mock.mockImplementation(async () => new Response('detalhe privado', { status }))
    await assert.rejects(requisitarApi(caminho, {}, ler), mensagem)
  }
  fetch.mock.mockImplementation(async () => new Response('<html>detalhe privado</html>'))
  await assert.rejects(requisitarApi(caminho, {}, ler), /resposta inesperada/)
})

test('FE-09 preserva defeitos de programação fora das etapas de transporte', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'ok' }))
  const defeito = new TypeError('Erro no validador')
  const lerComDefeito = (resposta) =>
    lerJsonApi(resposta, () => {
      throw defeito
    })
  await assert.rejects(requisitarApi(caminho, {}, lerComDefeito), (erro) => erro === defeito)
  await assert.rejects(
    requisitarApi(caminho, { method: 'POST', escrita: true }, lerComDefeito),
    (erro) => erro.cause === defeito && /registrada antes de repetir/.test(erro.message),
  )
})
