import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ehLandingPublica } from '../src/lib/rotasWeb.ts'

const abrir = (caminho) => ehLandingPublica(new URL(caminho, 'https://habilita.example'))

test('Landing é pública na raiz e mantém âncoras e parâmetros de navegação', () => {
  for (const caminho of ['/', '/#o-que-e', '/#funcionalidades', '/?utm_source=teste#faq']) {
    assert.equal(abrir(caminho), true, caminho)
  }
})

test('Login, recarga e links legados das jornadas passam pela aplicação com Firebase Auth', () => {
  for (const caminho of [
    '/login',
    '/login/',
    '/login#j2-title',
    '/login#j5-title',
    '/#j1-title',
    '/#j2-title',
    '/#j3-title',
    '/#j5-title',
    '/?contrato=contrato-de-exemplo',
  ]) {
    assert.equal(abrir(caminho), false, caminho)
  }
})
