const JORNADAS_EXISTENTES = new Set(['#j1-title', '#j2-title', '#j3-title', '#j5-title'])

export function ehLandingPublica(url: URL): boolean {
  // Os links compartilhados antes da landing usavam a raiz e identificavam a jornada pelo hash.
  return (
    url.pathname === '/' && !JORNADAS_EXISTENTES.has(url.hash) && !url.searchParams.get('contrato')
  )
}
