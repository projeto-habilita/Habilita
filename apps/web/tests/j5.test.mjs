import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PRAZO_REQUISICAO_MS } from '../src/lib/api.ts'
import { cpfValido } from '../src/lib/cadastroTrabalhador.ts'
import {
  consultarLiberacao,
  consultaExpirada,
  formatarCpf,
  LimitePortaria,
  podeRegistrar,
  registrarAcesso,
} from '../src/lib/j5.ts'

const cpf = '12345678909'
const token = async () => 'token-local-ficticio'
const signal = () => new AbortController().signal
const agora = Date.parse('2026-12-06T13:00:00Z')
const consulta = (resultado) => ({
  consultaId: 'cns_exemplo',
  resultado,
  expiraEm: new Date(agora + 600_000).toISOString(),
  orientacao: 'Procure o SST da contratante.',
})

test('H04 mascara CPF e exige os dois dígitos verificadores', () => {
  assert.equal(formatarCpf('12345'), '123.45')
  assert.equal(formatarCpf(cpf), '123.456.789-09')
  assert.equal(cpfValido(formatarCpf(cpf)), true)
  for (const entrada of ['', '11111111111', '12345678900', '12345678919', cpf + '1', cpf + 'a']) {
    assert.equal(cpfValido(formatarCpf(entrada)), false)
  }
})

for (const resultado of ['LIBERADO', 'BLOQUEADO', 'NAO_CADASTRADO']) {
  test(`H04 consulta autenticada para ${resultado} envia CPF exclusivamente no corpo`, async (t) => {
    const dados = consulta(resultado)
    const trabalhador =
      resultado === 'NAO_CADASTRADO'
        ? undefined
        : { id: 'trb_exemplo', nome: 'Pessoa Fictícia', cpfMascarado: '***.456.789-**', cpf }
    const fetch = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ ...dados, trabalhador, contratos: ['privado'], documentos: ['privado'] }),
    )
    const retorno = await consultarLiberacao(formatarCpf(cpf), token, signal())
    assert.equal(retorno.resultado, resultado)
    assert.equal(retorno.trabalhador?.cpfMascarado, trabalhador?.cpfMascarado)
    assert.doesNotMatch(JSON.stringify(retorno), /12345678909|privado|trb_exemplo/)
    const [url, requisicao] = fetch.mock.calls[0].arguments
    assert.equal(url, '/api/liberacoes/consultas')
    assert.equal(requisicao.method, 'POST')
    assert.equal(requisicao.headers.get('Authorization'), 'Bearer token-local-ficticio')
    assert.equal(requisicao.cache, 'no-store')
    assert.deepEqual(JSON.parse(requisicao.body), { cpf })
  })
}

test('H04 recusa um CPF completo em cpfMascarado sem ecoar dados da resposta', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ...consulta('LIBERADO'), trabalhador: { cpfMascarado: formatarCpf(cpf) } }),
  )
  await assert.rejects(consultarLiberacao(cpf, token, signal()), /resposta inesperada/)
})

test('H18 entrada só é oferecida para liberados e qualquer decisão expira ao fim de dez minutos', () => {
  for (const resultado of ['LIBERADO', 'BLOQUEADO', 'NAO_CADASTRADO']) {
    const dados = consulta(resultado)
    assert.equal(podeRegistrar(dados, 'ENTRADA', agora + 599_999), resultado === 'LIBERADO')
    assert.equal(podeRegistrar(dados, 'BARRADO', agora + 599_999), true)
    assert.equal(consultaExpirada(dados, agora + 600_000), true)
    assert.equal(podeRegistrar(dados, 'ENTRADA', agora + 600_000), false)
    assert.equal(podeRegistrar(dados, 'BARRADO', agora + 600_000), false)
  }
})

for (const decisao of ['ENTRADA', 'BARRADO']) {
  test(`H18 envia e confirma um registro de ${decisao} com HTTP 201`, async (t) => {
    const consultaId = 'cns_exemplo'
    const fetch = t.mock.method(globalThis, 'fetch', async () =>
      Response.json(
        { id: 'ace_exemplo', consultaId, decisao, registradoEm: new Date(agora).toISOString() },
        { status: 201 },
      ),
    )
    assert.equal((await registrarAcesso(consultaId, decisao, token, signal())).decisao, decisao)
    assert.equal(fetch.mock.callCount(), 1)
    const [url, requisicao] = fetch.mock.calls[0].arguments
    assert.equal(url, '/api/acessos')
    assert.equal(requisicao.headers.get('Authorization'), 'Bearer token-local-ficticio')
    assert.deepEqual(JSON.parse(requisicao.body), { consultaId, decisao })
  })
}

test('H18 trata erros definitivos e incertos sem reenviar a escrita nem expor Problem Details', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response())
  for (const [status, mensagem] of [
    [400, /Confira o CPF/],
    [401, /sessão não foi aceita/],
    [403, /não tem permissão/],
    [404, /Consulta indisponível/],
    [409, /expirou ou já tem um acesso registrado/],
    [422, /decisão não é permitida/],
    [500, /temporariamente indisponível.*registrada antes de repetir/],
  ]) {
    fetch.mock.mockImplementation(async () => Response.json({ detail: cpf }, { status }))
    await assert.rejects(registrarAcesso('cns_exemplo', 'ENTRADA', token, signal()), mensagem)
  }
  assert.equal(fetch.mock.callCount(), 7)
})

test('ADR 0008 respeita Retry-After numérico, data HTTP e espera conservadora sem cabeçalho', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: agora })
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response())
  for (const [valor, segundos] of [
    ['17', 17],
    [new Date(agora + 30_000).toUTCString(), 30],
    [undefined, 60],
  ]) {
    fetch.mock.mockImplementation(
      async () =>
        new Response(null, { status: 429, headers: valor ? { 'Retry-After': valor } : {} }),
    )
    await assert.rejects(
      consultarLiberacao(cpf, token, signal()),
      (erro) => erro instanceof LimitePortaria && erro.tentarApos === agora + segundos * 1000,
    )
  }
  assert.equal(fetch.mock.callCount(), 3)
})

test('J5 falha de sessão impede rede e cancelamento descarta a consulta pendente', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => new Promise(() => {}))
  await assert.rejects(
    consultarLiberacao(
      cpf,
      async () => {
        throw new Error('Falha local')
      },
      signal(),
    ),
    /verificar sua sessão/,
  )
  assert.equal(fetch.mock.callCount(), 0)
  const controller = new AbortController()
  const pendente = consultarLiberacao(cpf, token, controller.signal)
  await Promise.resolve()
  controller.abort()
  await assert.rejects(pendente, { name: 'AbortError' })
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true)
})

test('H18 rede e timeout deixam em aberto o resultado do registro sem repetir o POST', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('Falha de rede')
  })
  await assert.rejects(
    registrarAcesso('cns_exemplo', 'BARRADO', token, signal()),
    /Verifique a conexão.*registrada antes de repetir/,
  )
  fetch.mock.mockImplementation(() => new Promise(() => {}))
  const pendente = registrarAcesso('cns_exemplo', 'BARRADO', token, signal())
  await Promise.resolve()
  const falha = assert.rejects(pendente, /demorou demais.*registrada antes de repetir/)
  t.mock.timers.tick(PRAZO_REQUISICAO_MS)
  await falha
  assert.equal(fetch.mock.callCount(), 2)
})
