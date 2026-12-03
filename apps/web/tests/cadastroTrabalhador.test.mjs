import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  cadastrarTrabalhador,
  cpfValido,
  eTrabalhador,
  listarTerceirizadas,
  prepararCadastro,
} from '../src/lib/cadastroTrabalhador.ts'

// Valores sintéticos usados só para exercitar a validação.
const cpf = '10100000207'
const cpfPontuado = `${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`
const empresa = { id: 'ter_a', razaoSocial: 'Terceirizada de teste', ativa: true }
const campos = { nome: '  Trabalhador de teste  ', cpf: cpfPontuado, terceirizadaId: empresa.id }
const criado = {
  id: 'trb_a',
  nome: campos.nome.trim(),
  cpfMascarado: '***.000.002-**',
  ativo: true,
  terceirizadaId: empresa.id,
}
const token = async () => 'token-ficticio'
const { signal } = new AbortController()

test('FE-05 cadastro valida os dígitos verificadores e o formato do CPF', () => {
  assert.equal(cpfValido(cpf), true)
  assert.equal(cpfValido(cpfPontuado), true)
  for (const invalido of ['', '11111111111', cpf.slice(0, 10), cpf + '0', cpf.slice(0, 10) + '0']) {
    assert.equal(cpfValido(invalido), false)
  }
})

test('FE-05 cadastro exige nome de 3 a 120 caracteres, CPF válido e empresa listada para admin', () => {
  for (const nome of ['  ab ', 'A'.repeat(121)]) {
    const resultado = prepararCadastro(
      { nome, cpf: '123', terceirizadaId: 'outra' },
      'admin_contratante',
      [empresa],
    )
    assert.match(resultado.erros.nome, /3 a 120/)
    assert.match(resultado.erros.cpf, /CPF válido/)
    assert.match(resultado.erros.terceirizadaId, /da lista/)
  }
  for (const nome of ['ABC', 'A'.repeat(120)]) {
    assert.equal(
      prepararCadastro({ ...campos, nome }, 'admin_contratante', [empresa]).dados.nome,
      nome,
    )
  }
})

test('FE-05 cadastro normaliza o formulário e omite a empresa para o perfil terceirizada', () => {
  assert.deepEqual(prepararCadastro(campos, 'admin_contratante', [empresa]), {
    dados: { nome: criado.nome, cpf, terceirizadaId: empresa.id },
  })
  assert.deepEqual(prepararCadastro(campos, 'terceirizada', []), {
    dados: { nome: criado.nome, cpf },
  })
})

test('FE-05 cadastro percorre o catálogo autenticado de terceirizadas', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, opcoes) => {
    assert.equal(opcoes.headers.get('Authorization'), 'Bearer token-ficticio')
    assert.equal(opcoes.signal.aborted, false)
    const consulta = new URL(url, 'https://habilita.example')
    assert.equal(consulta.pathname, '/api/terceirizadas')
    if (consulta.searchParams.has('cursor')) {
      assert.equal(consulta.searchParams.get('cursor'), 'página/2')
      return Response.json({ itens: [empresa], proximoCursor: null })
    }
    return Response.json({ itens: [empresa], proximoCursor: 'página/2' })
  })
  assert.deepEqual(await listarTerceirizadas(token, signal), [empresa])
  assert.equal(fetch.mock.callCount(), 2)
})

test('FE-05 cadastro envia o CPF apenas no JSON autenticado e aceita a resposta mascarada', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, opcoes) => {
    assert.equal(url, '/api/trabalhadores')
    assert.equal(opcoes.method, 'POST')
    assert.equal(opcoes.headers.get('Authorization'), 'Bearer token-ficticio')
    const corpo = JSON.parse(opcoes.body)
    assert.deepEqual(Object.keys(corpo).sort(), ['cpf', 'nome'])
    assert.ok(corpo.cpf === cpf)
    return Response.json(criado, { status: 201 })
  })
  assert.deepEqual(
    await cadastrarTrabalhador({ nome: criado.nome, cpf }, empresa.id, token, signal),
    criado,
  )
  assert.equal(eTrabalhador({ ...criado, cpfMascarado: cpf }), false)
})

test('FE-05 cadastro rejeita uma resposta com trabalhador de outra terceirizada', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(criado, { status: 201 }))
  await assert.rejects(
    cadastrarTrabalhador({ nome: criado.nome, cpf }, 'ter_b', token, signal),
    /inesperada/,
  )
})

for (const [status, mensagem] of [
  [400, /CPF deve ser válido/],
  [422, /CPF deve ser válido/],
  [409, /Já existe um trabalhador cadastrado com este CPF/],
  [403, /não tem permissão/],
]) {
  test(`FE-05 cadastro trata HTTP ${status} sem expor o corpo de erro`, async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ detail: cpf }, { status }))
    await assert.rejects(
      cadastrarTrabalhador({ nome: criado.nome, cpf }, empresa.id, token, signal),
      (erro) => mensagem.test(erro.message) && !erro.message.includes(cpf),
    )
  })
}
