import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { permissoesDaInterface, type Papel } from '../lib/permissoes'
import { AprovacoesPanel } from './AprovacoesPanel'
import { ContratosPanel } from './ContratosPanel'
import type { AreaSessaoProps } from './LoginPanel'
import { MarcaHabilita } from './MarcaHabilita'
import { PortariaPanel } from './PortariaPanel'
import { TrabalhadoresPanel } from './TrabalhadoresPanel'

const JORNADAS = [
  {
    permissao: 'contratos',
    id: 'j1-title',
    titulo: 'Contratos',
    Painel: ContratosPanel,
  },
  {
    permissao: 'trabalhadores',
    id: 'j2-title',
    titulo: 'Trabalhadores',
    Painel: TrabalhadoresPanel,
  },
  {
    permissao: 'filaAprovacao',
    id: 'j3-title',
    titulo: 'Fila de aprovação',
    Painel: AprovacoesPanel,
  },
  {
    permissao: 'portaria',
    id: 'j5-title',
    titulo: 'Portaria',
    Painel: PortariaPanel,
  },
] as const

const PERFIS: Record<Papel, string> = {
  admin_contratante: 'Admin. da contratante',
  analista_sst: 'Analista SST',
  terceirizada: 'Terceirizada',
  porteiro: 'Porteiro',
}

function IconeJornada({ jornada }: { jornada: (typeof JORNADAS)[number]['permissao'] }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      {jornada === 'contratos' ? (
        <path d="M3 8h18v12H3zM8 8V4h8v4M3 13h18m-11 0v2h4v-2" />
      ) : jornada === 'trabalhadores' ? (
        <path d="M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M9.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM21 21v-2a4 4 0 0 0-3-3.9M16 3.2a4 4 0 0 1 0 7.6" />
      ) : jornada === 'portaria' ? (
        <path d="M4 21h16M6 21V4h12v17m-5-8h2" />
      ) : (
        <path d="m5 12 4 4L19 6" />
      )}
    </svg>
  )
}

export function AreaAutenticada({ sessao, controles, saude }: AreaSessaoProps) {
  const permissoes = permissoesDaInterface(sessao.papel)
  const disponiveis = JORNADAS.filter(({ permissao }) => permissoes[permissao])
  const [hash, setHash] = useState(() => window.location.hash.slice(1))
  const [menuAberto, setMenuAberto] = useState(false)
  const menu = useRef<HTMLButtonElement>(null)
  const moverFoco = useRef(false)
  const ativa = disponiveis.find(({ id }) => id === hash) ?? disponiveis[0]
  const Painel = ativa?.Painel
  const idAtivo = ativa?.id

  useEffect(() => {
    function sincronizar() {
      moverFoco.current = true
      setHash(window.location.hash.slice(1))
    }
    window.addEventListener('hashchange', sincronizar)
    return () => window.removeEventListener('hashchange', sincronizar)
  }, [])

  useEffect(() => {
    if (idAtivo && moverFoco.current) document.getElementById(idAtivo)?.focus()
    moverFoco.current = false
  }, [idAtivo])

  function navegar(evento: MouseEvent<HTMLAnchorElement>, id: string) {
    if (evento.ctrlKey || evento.metaKey || evento.shiftKey || evento.altKey) return
    evento.preventDefault()
    setMenuAberto(false)
    if (id === idAtivo) {
      document.getElementById(id)?.focus()
      return
    }
    moverFoco.current = true
    const destino = new URL(window.location.href)
    if (id === 'j1-title') destino.searchParams.delete('contrato')
    destino.hash = id
    window.history.pushState(window.history.state, '', destino)
    setHash(id)
  }

  const perfil = PERFIS[sessao.papel]
  const iniciais = perfil
    .split(/[ .]+/)
    .slice(0, 2)
    .map((parte) => parte[0])
    .join('')

  return (
    <div
      className="app-shell"
      onKeyDown={(evento) => {
        if (evento.key === 'Escape' && menuAberto) {
          setMenuAberto(false)
          menu.current?.focus()
        }
      }}
    >
      <a
        className="app-skip"
        href="#conteudo"
        onClick={(evento) => {
          evento.preventDefault()
          document.getElementById('conteudo')?.focus()
        }}
      >
        Ir ao conteúdo
      </a>
      <aside className={menuAberto ? 'app-sidebar app-sidebar--aberta' : 'app-sidebar'}>
        <MarcaHabilita />
        {disponiveis.length > 0 && (
          <nav id="navegacao-jornadas" aria-label="Jornadas do Habilita">
            <p className="ui-kicker">Gestão SST</p>
            {disponiveis.map(({ id, titulo, permissao }) => (
              <a
                key={id}
                href={`#${id}`}
                aria-current={id === idAtivo ? 'page' : undefined}
                onClick={(evento) => navegar(evento, id)}
              >
                <IconeJornada jornada={permissao} />
                {titulo}
              </a>
            ))}
          </nav>
        )}
      </aside>
      <header className="app-header">
        <div className="app-breadcrumb">
          {disponiveis.length > 0 && (
            <button
              ref={menu}
              type="button"
              className="ui-button app-menu"
              aria-expanded={menuAberto}
              aria-controls="navegacao-jornadas"
              aria-label={menuAberto ? 'Fechar menu' : 'Abrir menu'}
              onClick={() => setMenuAberto(!menuAberto)}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
                <path d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
          )}
          <span className="app-breadcrumb__marca">
            Habilita <span aria-hidden="true">/</span>
          </span>
          <span>{ativa?.titulo ?? 'Perfil'}</span>
        </div>
        <div className="app-profile">
          <span className="app-profile__avatar" aria-hidden="true">
            {iniciais}
          </span>
          <span className="app-profile__identidade">
            <strong>{perfil}</strong>
            <span className="app-profile__email">{sessao.email}</span>
          </span>
          <button
            type="button"
            className="ui-button"
            onClick={controles.sair}
            disabled={controles.enviando}
          >
            {controles.enviando ? 'Saindo...' : 'Sair'}
          </button>
        </div>
      </header>
      <main className="app-content" id="conteudo" tabIndex={-1}>
        {controles.erro && (
          <p className="ui-error" role="alert">
            {controles.erro}
          </p>
        )}
        {saude}
        {Painel ? (
          <Painel key={sessao.usuario.uid} sessao={sessao} />
        ) : (
          <section className="ui-card">
            <h1>Perfil</h1>
            <p role="status">Seu perfil não tem acesso às jornadas disponíveis.</p>
          </section>
        )}
      </main>
    </div>
  )
}
