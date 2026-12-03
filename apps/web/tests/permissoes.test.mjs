import assert from 'node:assert/strict'
import { test } from 'node:test'
import { papelValido, permissoesDaInterface } from '../src/lib/permissoes.ts'

const visibilidadeEsperada = [
  ['admin_contratante', true, true, true, true],
  ['analista_sst', true, false, true, true],
  ['terceirizada', true, false, true, false],
  ['porteiro', false, false, false, false],
]

for (const [
  papel,
  contratos,
  editarContratos,
  trabalhadores,
  filaAprovacao,
] of visibilidadeEsperada) {
  test(`FE-12 exibe as jornadas autorizadas para ${papel}`, () => {
    assert.equal(papelValido(papel), true)
    assert.deepEqual(permissoesDaInterface(papel), {
      contratos,
      editarContratos,
      trabalhadores,
      filaAprovacao,
    })
  })
}

test('FE-12 recusa claims ausentes e papéis desconhecidos', () => {
  for (const papel of [undefined, null, '', 'admin', '__proto__', 'toString']) {
    assert.equal(papelValido(papel), false)
  }
})
