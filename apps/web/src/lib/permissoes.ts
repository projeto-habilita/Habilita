// Visibilidade das jornadas implementadas, conforme x-papeis do OpenAPI.
const PERMISSOES_POR_PAPEL = {
  admin_contratante: { trabalhadores: true, filaAprovacao: true },
  analista_sst: { trabalhadores: true, filaAprovacao: true },
  terceirizada: { trabalhadores: true, filaAprovacao: false },
  porteiro: { trabalhadores: false, filaAprovacao: false },
} as const

export type Papel = keyof typeof PERMISSOES_POR_PAPEL

export function papelValido(papel: unknown): papel is Papel {
  return typeof papel === 'string' && Object.hasOwn(PERMISSOES_POR_PAPEL, papel)
}

export function permissoesDaInterface(papel: Papel) {
  return PERMISSOES_POR_PAPEL[papel]
}
