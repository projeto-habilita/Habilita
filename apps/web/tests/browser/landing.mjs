import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

// Execute com Node e Playwright Core disponível, apontando para o Vite local e o seed de emulação.
const { chromium } = await import(process.env.HABILITA_PLAYWRIGHT ?? 'playwright-core')
const base = new URL(process.env.HABILITA_E2E_URL ?? 'http://127.0.0.1:16173')
const email = process.env.HABILITA_E2E_EMAIL
const senha = process.env.HABILITA_E2E_SENHA
const capturas = process.env.HABILITA_E2E_CAPTURAS

assert.match(base.hostname, /^(localhost|127\.0\.0\.1)$/)
assert.match(email ?? '', /@demo\.habilita\.test$/)
assert.ok(senha, 'Informe a senha da conta de demonstração dos emuladores')

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const titulo = 'Da contratação à portaria. Segurança em cada etapa.'

try {
  if (capturas) await mkdir(capturas, { recursive: true })
  const desktop = await browser.newPage({
    viewport: { width: 1440, height: 960 },
    reducedMotion: 'reduce',
  })
  const requisicoesExternas = []
  desktop.on('request', (request) => {
    const url = new URL(request.url())
    if (url.origin !== base.origin || /^\/api\//.test(url.pathname)) {
      requisicoesExternas.push(url.pathname)
    }
  })

  await desktop.goto(base.href)
  await desktop.getByRole('heading', { name: titulo }).waitFor()
  if (capturas) {
    await desktop.screenshot({ path: join(capturas, 'landing-desktop.png'), fullPage: true })
    await desktop.screenshot({ path: join(capturas, 'landing-desktop-hero.png') })
  }
  await desktop.keyboard.press('Tab')
  assert.equal(
    await desktop.evaluate(() => document.activeElement.textContent),
    'Pular para o conteúdo',
  )
  await desktop.keyboard.press('Enter')
  await desktop.waitForURL('**/#conteudo-publico')
  assert.equal(await desktop.evaluate(() => document.activeElement.id), 'conteudo-publico')
  await desktop.getByRole('link', { name: 'Conhecer o Habilita' }).click()
  await desktop.waitForURL('**/#o-que-e')
  assert.equal(await desktop.evaluate(() => document.activeElement.id), 'o-que-e')
  await desktop.reload()
  await desktop.getByRole('heading', { name: 'O que é o Habilita?' }).waitFor()
  await desktop.getByRole('navigation').getByText('Perguntas frequentes', { exact: true }).click()
  await desktop.waitForURL('**/#faq')
  const pergunta = desktop
    .locator('summary')
    .getByText('Como é realizado o acesso?', { exact: true })
  await pergunta.focus()
  await desktop.keyboard.press('Enter')
  assert.ok((await pergunta.locator('xpath=..').getAttribute('open')) !== null)
  await desktop.keyboard.press('Space')
  assert.equal(await pergunta.locator('xpath=..').getAttribute('open'), null)

  await desktop.getByRole('link', { name: 'Funcionalidades' }).click()
  await desktop.waitForURL('**/#funcionalidades')
  const painel = desktop.locator('#landing-painel-demo')
  const matriz = painel.getByRole('table', { name: 'Exigências do contrato de demonstração' })
  for (const tipo of ['ASO', 'NR-35', 'NR-10'])
    await matriz.getByRole('rowheader', { name: new RegExp(tipo) }).waitFor()
  await desktop.getByRole('button', { name: 'Análise de SST' }).click()
  await painel.getByText('Aguardando análise').waitFor()
  await painel.getByRole('button', { name: 'Simular aprovação' }).click()
  await painel.getByRole('status').getByText('Documento aprovado').waitFor()
  await painel.getByRole('button', { name: 'Reiniciar simulação' }).click()
  await painel.getByRole('status').getByText('Aguardando análise').waitFor()
  for (const semaforo of ['Vermelho', 'Amarelo', 'Verde']) {
    await painel.getByText(semaforo, { exact: true }).waitFor()
  }

  await desktop.getByRole('button', { name: 'Portaria' }).click()
  await painel.getByText('Demonstração ilustrativa da consulta na Portaria').waitFor()
  assert.equal(await painel.locator('input').count(), 0)
  for (const [value, label] of [
    ['LIBERADO', 'Liberado'],
    ['BLOQUEADO', 'Bloqueado'],
    ['NAO_CADASTRADO', 'Não cadastrado'],
  ]) {
    await painel.getByLabel('Cenário de demonstração').selectOption(value)
    await painel.getByRole('button', { name: 'Simular consulta' }).click()
    await painel.getByRole('status').getByText(label, { exact: true }).waitFor()
  }
  assert.doesNotMatch(
    await painel.innerText(),
    /\b\d{11}\b|\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|[^\s@]+@[^\s@]+\.[a-z]+/i,
  )
  assert.deepEqual(requisicoesExternas, [])
  console.log(
    'Landing pública, recarga, âncoras, FAQ, demonstrações locais e navegação por teclado',
  )

  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  })
  await mobile.goto(base.href)
  await mobile.getByRole('heading', { name: titulo }).waitFor()
  if (capturas) {
    await mobile.screenshot({ path: join(capturas, 'landing-mobile.png'), fullPage: true })
    await mobile.screenshot({ path: join(capturas, 'landing-mobile-hero.png') })
  }
  const menu = mobile.getByRole('button', { name: 'Abrir menu' })
  await menu.focus()
  await mobile.keyboard.press('Enter')
  assert.equal(
    await mobile.getByRole('button', { name: 'Fechar menu' }).getAttribute('aria-expanded'),
    'true',
  )
  await mobile.keyboard.press('Tab')
  assert.equal(await mobile.evaluate(() => document.activeElement.textContent), 'O que é')
  await mobile.keyboard.press('Escape')
  assert.equal(await menu.getAttribute('aria-expanded'), 'false')
  assert.equal(
    await mobile.evaluate(() => document.activeElement.getAttribute('aria-label')),
    'Abrir menu',
  )
  await menu.click()
  await mobile.getByRole('navigation').getByRole('link', { name: 'Como funciona' }).click()
  await mobile.waitForURL('**/#como-funciona')
  assert.equal(await menu.getAttribute('aria-expanded'), 'false')
  for (const width of [320, 390, 768, 1440]) {
    await mobile.setViewportSize({ width, height: 844 })
    assert.ok(
      await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `Overflow em ${width}px`,
    )
  }
  await mobile.close()
  console.log('Menu móvel por teclado, Escape, foco, âncoras e larguras 320–1440 px')

  await desktop.getByRole('link', { name: 'Entrar', exact: true }).click()
  await desktop.waitForURL('**/login')
  await desktop.getByRole('heading', { name: 'Entrar na plataforma' }).waitFor()
  await desktop.reload()
  await desktop.getByRole('heading', { name: 'Entrar na plataforma' }).waitFor()
  await desktop.getByLabel('E-mail').fill(email)
  await desktop.getByLabel('Senha').fill(senha)
  await desktop.getByRole('button', { name: 'Entrar', exact: true }).click()
  await desktop.getByRole('button', { name: 'Sair', exact: true }).waitFor()
  await desktop.getByLabel('Contratos cadastrados').waitFor()
  await desktop.getByRole('link', { name: 'Trabalhadores' }).click()
  await desktop.getByLabel('Tabela de trabalhadores').waitFor()
  await desktop.getByRole('link', { name: 'Fila de aprovação' }).click()
  await desktop.getByRole('heading', { name: 'Pendentes de análise' }).waitFor()
  await desktop.reload()
  await desktop.getByRole('heading', { name: 'Pendentes de análise' }).waitFor()
  await desktop.goto(new URL('/#j2-title', base).href)
  await desktop.waitForURL('**/login#j2-title')
  await desktop.getByLabel('Tabela de trabalhadores').waitFor()

  await desktop.goto(base.href)
  await desktop.getByRole('heading', { name: titulo }).waitFor()
  await desktop.getByRole('link', { name: 'Acessar plataforma' }).click()
  await desktop.waitForURL('**/login')
  await desktop.getByLabel('Contratos cadastrados').waitFor()
  await desktop.getByRole('button', { name: 'Sair', exact: true }).click()
  await desktop.getByRole('heading', { name: 'Entrar na plataforma' }).waitFor()
  await desktop.reload()
  await desktop.getByRole('heading', { name: 'Entrar na plataforma' }).waitFor()
  console.log('Firebase Auth Emulator, sessão em recarga e links diretos, saída e jornadas J1–J3')
} finally {
  await browser.close()
}
