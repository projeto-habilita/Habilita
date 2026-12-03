import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  consultarJ2,
  enviarDocumento,
  formatoArquivo,
  LIMITE_ARQUIVO,
  listarContratosCompativeis,
  listarTiposDocumento,
  mensagemJ2,
  podeEditarJ2,
  validarEnvio,
  vincularTrabalhador,
} from '../src/lib/j2.ts'

const token = async () => 'token-ficticio'
const { signal } = new AbortController()
const pdf = new File(['%PDF-1.4\nDocumento fictício'], 'teste.pdf', { type: 'application/pdf' })
const dados = {
  arquivo: pdf,
  tipoDocumentoId: 'tipo_teste',
  validoAte: '2027-01-01',
  dataEmissao: '',
}
const documento = {
  id: 'doc_teste',
  trabalhadorId: 'trb_teste',
  tipoDocumentoId: dados.tipoDocumentoId,
  validoAte: dados.validoAte,
  statusRevisao: 'PENDENTE',
}
const grande = 'Arquivo muito grande. Envie um PDF ou JPG de até 4,4 MB.'
const invalido = 'Formato não permitido. Envie um PDF ou JPG de até 4,4 MB.'

test('FE-05 oferece vínculo e upload aos perfis autorizados pelo OpenAPI', () => {
  for (const papel of ['admin_contratante', 'terceirizada']) assert.equal(podeEditarJ2(papel), true)
  for (const papel of ['analista_sst', 'porteiro']) assert.equal(podeEditarJ2(papel), false)
})

test('FE-05 busca as páginas seguintes e filtra pela terceirizada do trabalhador', async (t) => {
  const compativel = { id: 'ct_a', terceirizadaId: 'emp_a', identificador: 'Contrato A' }
  const incompativel = { id: 'ct_b', terceirizadaId: 'emp_b', identificador: 'Contrato B' }
  const fetch = t.mock.method(globalThis, 'fetch', async (url, opcoes) => {
    assert.equal(opcoes.headers.get('Authorization'), 'Bearer token-ficticio')
    assert.equal(opcoes.signal.aborted, false)
    const consulta = new URL(url, 'https://habilita.example').searchParams
    assert.equal(consulta.has('terceirizadaId'), false)
    return consulta.has('cursor')
      ? Response.json({ itens: [compativel, incompativel], proximoCursor: null })
      : Response.json({ itens: [incompativel], proximoCursor: 'próxima/página+' })
  })
  assert.deepEqual(await listarContratosCompativeis('emp_a', token, signal), [compativel])
  assert.equal(fetch.mock.callCount(), 2)
  const [segundaPagina] = fetch.mock.calls[1].arguments
  assert.equal(
    new URL(segundaPagina, 'https://habilita.example').searchParams.get('cursor'),
    'próxima/página+',
  )
})

test('FE-05 impede repetição de páginas quando a API devolve o mesmo cursor', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ itens: [], proximoCursor: 'ciclo' }),
  )
  await assert.rejects(listarContratosCompativeis('emp_a', token, signal), /resposta inesperada/)
})

test('FE-05 envia apenas o ID do trabalhador no JSON do vínculo', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, opcoes) => {
    assert.ok(url.endsWith('/contratos/ct%20a/alocacoes'))
    assert.equal(opcoes.method, 'POST')
    assert.deepEqual(JSON.parse(opcoes.body), { trabalhadorId: 'trb_teste' })
    assert.equal(opcoes.headers.get('Content-Type'), 'application/json')
    return Response.json({ contratoId: 'ct a', trabalhadorId: 'trb_teste' }, { status: 201 })
  })
  await vincularTrabalhador('ct a', 'trb_teste', token, signal)
})

test('FE-05 valida campos, datas e a fronteira de 4.400.000 bytes', () => {
  const arquivoNoLimite = new File([new Uint8Array(LIMITE_ARQUIVO)], 'limite.pdf')
  const arquivoAcima = new File([new Uint8Array(LIMITE_ARQUIVO + 1)], 'acima.pdf')
  assert.equal(validarEnvio({ ...dados, arquivo: arquivoNoLimite }), '')
  assert.equal(validarEnvio({ ...dados, arquivo: arquivoAcima }), grande)
  assert.match(validarEnvio({ ...dados, arquivo: null }), /arquivo/)
  assert.match(validarEnvio({ ...dados, tipoDocumentoId: '' }), /tipo de documento/)
  assert.match(validarEnvio({ ...dados, validoAte: '2027-02-29' }), /data de validade válida/)
  assert.match(validarEnvio({ ...dados, dataEmissao: '2027-01-02' }, '2027-01-01'), /futuro/)
  assert.match(validarEnvio({ ...dados, dataEmissao: '2027-01-02' }, '2027-01-03'), /anterior/)
})

test('FE-05 identifica PDF e JPG pelo conteúdo do arquivo', async () => {
  assert.equal(await formatoArquivo(pdf), 'pdf')
  const jpeg = new File([Uint8Array.of(255, 216, 255, 224)], 'foto.jpeg')
  assert.equal(await formatoArquivo(jpeg), 'jpeg')
  const renomeado = new File(['arquivo inválido'], 'renomeado.pdf', { type: 'application/pdf' })
  await assert.rejects(formatoArquivo(renomeado), { message: invalido })
})

test('FE-05 lista tipos e envia PDF como multipart autenticado, com retorno PENDENTE', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, opcoes) => {
    if (url.endsWith('/tipos-documento')) {
      return Response.json({ itens: [{ id: dados.tipoDocumentoId, nome: 'Tipo fictício' }] })
    }
    assert.ok(url.endsWith('/trabalhadores/trb_teste/documentos'))
    assert.equal(opcoes.method, 'POST')
    assert.equal(opcoes.headers.get('Authorization'), 'Bearer token-ficticio')
    assert.equal(opcoes.headers.has('Content-Type'), false)
    assert.ok(opcoes.body instanceof FormData)
    assert.equal(opcoes.body.get('arquivo').type, 'application/pdf')
    assert.equal(await opcoes.body.get('arquivo').text(), await pdf.text())
    assert.equal(opcoes.body.get('tipoDocumentoId'), dados.tipoDocumentoId)
    assert.equal(opcoes.body.get('validoAte'), dados.validoAte)
    assert.equal(opcoes.body.has('dataEmissao'), false)
    return Response.json(documento, { status: 201 })
  })
  assert.equal((await listarTiposDocumento(token, signal))[0].nome, 'Tipo fictício')
  assert.equal((await enviarDocumento('trb_teste', dados, token, signal)).statusRevisao, 'PENDENTE')
})

test('FE-09 distingue o HTTP 409 do upload duplicado do vínculo existente', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ detail: 'Detalhe interno' }, { status: 409 }),
  )
  await assert.rejects(enviarDocumento('trb_teste', dados, token, signal), {
    message:
      'Este arquivo já foi enviado para este trabalhador e tipo de documento e aguarda revisão.',
  })
  await assert.rejects(vincularTrabalhador('ct_a', 'trb_teste', token, signal), {
    message: 'Este trabalhador já está vinculado ao contrato.',
  })
  assert.equal(fetch.mock.callCount(), 2)
})

test('FE-09 consultarJ2 propaga o cancelamento externo ao fetch', async (t) => {
  const origem = new AbortController()
  const iniciada = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', (_url, opcoes) => {
    iniciada.resolve(opcoes.signal)
    return new Promise((_resolve, rejeitar) => {
      opcoes.signal.addEventListener('abort', () => rejeitar(opcoes.signal.reason), { once: true })
    })
  })
  const consulta = consultarJ2('/trabalhadores', token, Array.isArray, { signal: origem.signal })
  const sinalHttp = await iniciada.promise
  assert.equal(sinalHttp.aborted, false)
  const motivo = new DOMException('Consulta substituída.', 'AbortError')
  const falha = assert.rejects(consulta, (erro) => erro === motivo)
  origem.abort(motivo)
  await falha
  assert.equal(sinalHttp.aborted, true)
  assert.equal(sinalHttp.reason, motivo)
})

for (const [status, mensagem] of [
  [413, grande],
  [415, invalido],
  [401, 'Sua sessão não foi aceita. Entre novamente.'],
  [403, 'Seu perfil não tem permissão para realizar esta ação.'],
]) {
  test(`FE-10 exibe a mensagem amigável para HTTP ${status}`, async (t) => {
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ detail: 'Detalhe técnico interno' }, { status }),
    )
    await assert.rejects(enviarDocumento('trb_teste', dados, token, signal), (erro) => {
      assert.equal(mensagemJ2(erro), mensagem)
      return true
    })
  })
}

test('FE-10 trata conexão interrompida e respostas inesperadas sem detalhes técnicos', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('Falha interna simulada')
  })
  await assert.rejects(enviarDocumento('trb_teste', dados, token, signal), /verifique a conexão/i)
  for (const corpo of ['<html>erro interno</html>', '{"statusRevisao":"APROVADO"}']) {
    fetch.mock.mockImplementation(async () => new Response(corpo, { status: 201 }))
    await assert.rejects(enviarDocumento('trb_teste', dados, token, signal), /resposta inesperada/)
  }
  assert.doesNotMatch(mensagemJ2(new Error('mensagem técnica')), /mensagem técnica/)
})
