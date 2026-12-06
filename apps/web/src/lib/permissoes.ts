// Visibilidade das jornadas implementadas, conforme x-papeis do OpenAPI.
const PERMISSOES_POR_PAPEL = {
  admin_contratante: {
    contratos: true,
    editarContratos: true,
    trabalhadores: true,
    filaAprovacao: true,
    portaria: true,
    registrarAcesso: false,
  },
  analista_sst: {
    contratos: true,
    editarContratos: false,
    trabalhadores: true,
    filaAprovacao: true,
    portaria: true,
    registrarAcesso: false,
  },
  terceirizada: {
    contratos: true,
    editarContratos: false,
    trabalhadores: true,
    filaAprovacao: false,
    portaria: false,
    registrarAcesso: false,
  },
  porteiro: {
    contratos: false,
    editarContratos: false,
    trabalhadores: false,
    filaAprovacao: false,
    portaria: true,
    registrarAcesso: true,
  },
} as const

export type Papel = keyof typeof PERMISSOES_POR_PAPEL

export function papelValido(papel: unknown): papel is Papel {
  return typeof papel === 'string' && Object.hasOwn(PERMISSOES_POR_PAPEL, papel)
}

export function permissoesDaInterface(papel: Papel) {
  return PERMISSOES_POR_PAPEL[papel]
}
