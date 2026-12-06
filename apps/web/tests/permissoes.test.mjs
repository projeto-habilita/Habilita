import assert from 'node:assert/strict'
import { test } from 'node:test'
import { papelValido, permissoesDaInterface } from '../src/lib/permissoes.ts'

const visibilidadeEsperada = [
  ['admin_contratante', true, true, true, true, true, false],
  ['analista_sst', true, false, true, true, true, false],
  ['terceirizada', true, false, true, false, false, false],
  ['porteiro', false, false, false, false, true, true],
]

for (const [
  papel,
  contratos,
  editarContratos,
  trabalhadores,
  filaAprovacao,
  portaria,
  registrarAcesso,
] of visibilidadeEsperada) {
  test(`FE-12 exibe as jornadas autorizadas para ${papel}`, () => {
    assert.equal(papelValido(papel), true)
    assert.deepEqual(permissoesDaInterface(papel), {
      contratos,
      editarContratos,
      trabalhadores,
      filaAprovacao,
      portaria,
      registrarAcesso,
    })
  })
}

test('FE-12 recusa claims ausentes e papéis desconhecidos', () => {
  for (const papel of [undefined, null, '', 'admin', '__proto__', 'toString']) {
    assert.equal(papelValido(papel), false)
  }
})
