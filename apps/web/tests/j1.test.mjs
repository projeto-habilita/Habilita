import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  criarContrato,
  errosNovoContrato,
  listarContratos,
  mensagemJ1,
  obterContrato,
  salvarMatriz,
} from '../src/lib/j1.ts'

const obterToken = async () => 'token-ficticio'
const { signal } = new AbortController()
const dados = {
  identificador: 'Contrato de teste',
  terceirizadaId: 'ter_teste',
  dataInicio: '2026-01-01',
  dataFim: '2027-01-01',
}
const contrato = { id: 'ctr_teste', ...dados, vigente: true, versaoMatriz: 0, exigencias: [] }
const documento = { id: 'tipo_teste', nome: 'ASO', validadeMeses: 12 }

test('H01 valida identificador, terceirizada do catálogo e datas reais em ordem', () => {
  const empresas = [{ id: dados.terceirizadaId }]
  assert.deepEqual(errosNovoContrato(dados, empresas), {})
  assert.deepEqual(
    Object.keys(
      errosNovoContrato(
        {
          identificador: ' '.repeat(41),
          terceirizadaId: 'fora-do-catalogo',
          dataInicio: '2026-02-29',
          dataFim: '',
        },
        empresas,
      ),
    ),
    ['identificador', 'terceirizadaId', 'dataInicio', 'dataFim'],
  )
  assert.ok(errosNovoContrato({ ...dados, dataFim: '2025-12-31' }, empresas).dataFim)
})

test('H01 lista contratos autorizados com cursor opaco e preserva a página vazia', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, opcoes) => {
    const consulta = new URL(url, 'https://habilita.example')
    assert.equal(consulta.pathname, '/api/contratos')
    assert.equal(opcoes.headers.get('Authorization'), 'Bearer token-ficticio')
    assert.equal(consulta.searchParams.has('terceirizadaId'), false)
    assert.equal(consulta.searchParams.get('limite'), '20')
    if (consulta.searchParams.has('cursor')) {
      assert.equal(consulta.searchParams.get('cursor'), 'cursor/+')
      return Response.json({ itens: [], proximoCursor: null })
    }
    return Response.json({ itens: [contrato], proximoCursor: 'cursor/+' })
  })
  const primeira = await listarContratos(null, obterToken, signal)
  assert.deepEqual(primeira.itens, [contrato])
  assert.deepEqual(await listarContratos(primeira.proximoCursor, obterToken, signal), {
    itens: [],
    proximoCursor: null,
  })
  assert.equal(fetch.mock.callCount(), 2)
})

test('H01 aciona nova consulta após falha da listagem sem repetir automaticamente', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  await assert.rejects(listarContratos('pagina', obterToken, signal), /indisponível/)
  assert.equal(fetch.mock.callCount(), 1)
  fetch.mock.mockImplementation(async () =>
    Response.json({ itens: [contrato], proximoCursor: null }),
  )
  assert.deepEqual((await listarContratos('pagina', obterToken, signal)).itens, [contrato])
  assert.equal(fetch.mock.callCount(), 2)
})

test('H01 cria o contrato com o payload OpenAPI e carrega seu detalhe', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, opcoes) => {
    if (opcoes.method === 'POST') {
      assert.equal(url, '/api/contratos')
      assert.deepEqual(JSON.parse(opcoes.body), dados)
      assert.equal(opcoes.headers.get('Content-Type'), 'application/json')
      return Response.json(contrato, { status: 201 })
    }
    assert.equal(url, '/api/contratos/ctr_teste')
    return Response.json(contrato)
  })
  const criado = await criarContrato(dados, obterToken, signal)
  assert.deepEqual(await obterContrato(criado.id, obterToken, signal), criado)
  assert.equal(fetch.mock.callCount(), 2)
})

test('H01 envia toda a matriz selecionada e relê a versão persistida pelo servidor', async (t) => {
  let persistido = contrato
  const fetch = t.mock.method(globalThis, 'fetch', async (url, opcoes) => {
    if (opcoes.method === 'PUT') {
      assert.equal(url, '/api/contratos/ctr_teste/exigencias')
      assert.deepEqual(JSON.parse(opcoes.body), { tipoDocumentoIds: [documento.id] })
      persistido = { ...contrato, versaoMatriz: 1, exigencias: [documento] }
    } else {
      assert.equal(url, '/api/contratos/ctr_teste')
    }
    return Response.json(persistido)
  })
  const matriz = await salvarMatriz(contrato.id, [documento.id], obterToken, signal)
  assert.equal(matriz.versaoMatriz, 1)
  assert.deepEqual((await obterContrato(contrato.id, obterToken, signal)).exigencias, [documento])
  assert.equal(fetch.mock.callCount(), 2)
})

test('H01 sinaliza 403 e 404 sem expor o conteúdo da resposta', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ detail: 'Detalhe interno' }, { status: 403 }),
  )
  await assert.rejects(criarContrato(dados, obterToken, signal), /não tem permissão/)
  fetch.mock.mockImplementation(async () => new Response(null, { status: 404 }))
  await assert.rejects(obterContrato('fora-do-escopo', obterToken, signal), /fora do seu acesso/)
})

test('H01 orienta a conferência após falha incerta e não reenvia a gravação', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  const conferir = (erro) =>
    /consulte os contratos antes de enviar novamente/i.test(mensagemJ1(erro))
  await assert.rejects(salvarMatriz(contrato.id, [documento.id], obterToken, signal), conferir)
  assert.equal(fetch.mock.callCount(), 1)
  fetch.mock.mockImplementation(async () => {
    throw new TypeError('Rede interrompida')
  })
  await assert.rejects(criarContrato(dados, obterToken, signal), conferir)
  assert.equal(fetch.mock.callCount(), 2)
})
