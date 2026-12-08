const caminhos = {
  contrato: 'M3 8h18v12H3zM8 8V4h8v4M3 13h18m-11 0v2h4v-2',
  pessoa: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2',
  documento: 'M6 3h8l4 4v14H6zM14 3v5h4m-9 4h6m-6 4h6',
  escudo: 'M12 22c5-2.5 8-6 8-11V5l-8-3-8 3v6c0 5 3 8.5 8 11Zm-3-10 2 2 4-4',
  portaria: 'M3 21h18M6 21V4h12v17m-5-8h2',
  predio: 'M3 21h18M6 21V4h12v17M9 8h1m4 0h1m-6 4h1m4 0h1m-3 9v-4',
  seta: 'M4 12h15m-6-6 6 6-6 6',
  chevron: 'm6 9 6 6 6-6',
  menu: 'M4 6h16M4 12h16M4 18h16',
  fechar: 'm6 6 12 12M18 6 6 18',
  check: 'm5 12 4 4L19 6',
  alerta: 'M12 6v7m0 4h.01',
  relogio: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Zm-10-6v6l4 2',
} as const

export type Icone = keyof typeof caminhos

export function IconeLanding({ nome }: { nome: Icone }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={caminhos[nome]} />
    </svg>
  )
}
