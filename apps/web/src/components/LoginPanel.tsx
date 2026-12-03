import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type FormEvent,
  type ReactNode,
} from 'react'
import { FirebaseError } from 'firebase/app'
import {
  getIdTokenResult,
  onIdTokenChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth'
import { auth } from '../lib/firebase'
import { papelValido, type Papel } from '../lib/permissoes'
import { FormField } from './FormField'
import { MarcaHabilita } from './MarcaHabilita'
import './LoginPanel.css'

export type SessaoAutenticada = {
  usuario: User
  email: string
  papel: Papel
  tenantId: string
  terceirizadaId?: string
}

export type ControlesSessao = {
  sair: () => void
  enviando: boolean
  erro: string
}

export type AreaSessaoProps = {
  sessao: SessaoAutenticada
  controles: ControlesSessao
  saude: ReactNode
}

type LoginPanelProps = {
  area: ComponentType<AreaSessaoProps>
  saude: ReactNode
}

function TelaAcesso({ children, saude }: { children: ReactNode; saude: ReactNode }) {
  return (
    <main className="acesso">
      <div className="acesso__marca">
        <MarcaHabilita />
        <div>
          <h1>Segurança começa com informação em dia.</h1>
          <p>Acompanhe a conformidade documental de trabalhadores e contratos.</p>
        </div>
      </div>
      <div className="acesso__painel">
        {children}
        {saude}
      </div>
    </main>
  )
}

async function obterSessao(usuario: User): Promise<SessaoAutenticada> {
  const resultado = await getIdTokenResult(usuario)
  const { papel, tenantId, terceirizadaId } = resultado.claims

  if (
    !papelValido(papel) ||
    typeof tenantId !== 'string' ||
    !tenantId.trim() ||
    (papel === 'terceirizada' && (typeof terceirizadaId !== 'string' || !terceirizadaId.trim()))
  ) {
    throw new Error('claims-ausentes')
  }

  return {
    usuario,
    email: usuario.email ?? 'Usuário autenticado',
    papel,
    tenantId,
    terceirizadaId: typeof terceirizadaId === 'string' ? terceirizadaId : undefined,
  }
}

function mensagemAutenticacao(erro: unknown): string {
  if (erro instanceof FirebaseError) {
    switch (erro.code) {
      case 'auth/invalid-email':
        return 'Informe um e-mail válido.'
      case 'auth/invalid-credential':
      case 'auth/user-not-found':
      case 'auth/wrong-password':
        return 'E-mail ou senha inválidos.'
      case 'auth/user-disabled':
        return 'Esta conta está desativada.'
      case 'auth/network-request-failed':
        return 'Não foi possível conectar ao serviço de autenticação.'
      case 'auth/too-many-requests':
        return 'Muitas tentativas de acesso. Tente novamente mais tarde.'
      default:
        return 'Não foi possível autenticar. Tente novamente.'
    }
  }
  return 'Não foi possível concluir a autenticação.'
}

export function LoginPanel({ area: Area, saude }: LoginPanelProps) {
  const [email, setEmail] = useState('')
  const [senha, setSenha] = useState('')
  const [sessao, setSessao] = useState<SessaoAutenticada | null>(null)
  const [verificando, setVerificando] = useState(true)
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState('')
  const versaoAutenticacao = useRef(0)
  const bloqueiaSessao = useRef(false)

  useEffect(() => {
    const instancia = auth
    if (!instancia) return

    let ativo = true
    const unsubscribe = onIdTokenChanged(
      instancia,
      (usuario) => {
        if (!ativo || usuario !== instancia.currentUser) return
        const versao = ++versaoAutenticacao.current
        if (!usuario) {
          setSessao(null)
          setVerificando(false)
          return
        }

        if (bloqueiaSessao.current) return
        setSessao((atual) => (atual?.usuario === usuario ? atual : null))
        const callbackVigente = () =>
          ativo &&
          !bloqueiaSessao.current &&
          versao === versaoAutenticacao.current &&
          instancia.currentUser === usuario

        void (async () => {
          try {
            const proximaSessao = await obterSessao(usuario)
            if (!callbackVigente()) return
            setSessao(proximaSessao)
            setErro('')
          } catch {
            if (!callbackVigente()) return
            setSessao(null)
            setErro('Conta sem permissões válidas no Habilita.')
            await signOut(instancia).catch(() => undefined)
          } finally {
            if (ativo && versao === versaoAutenticacao.current) setVerificando(false)
          }
        })()
      },
      () => {
        if (!ativo) return
        versaoAutenticacao.current += 1
        setSessao(null)
        setErro('Não foi possível restaurar a sessão.')
        setVerificando(false)
      },
    )

    return () => {
      ativo = false
      versaoAutenticacao.current += 1
      unsubscribe()
    }
  }, [])

  async function entrar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!auth) return
    setErro('')
    setEnviando(true)
    try {
      bloqueiaSessao.current = false
      await signInWithEmailAndPassword(auth, email.trim(), senha)
      setSenha('')
    } catch (error) {
      setErro(mensagemAutenticacao(error))
    } finally {
      setEnviando(false)
    }
  }

  async function sair() {
    if (!auth) return
    setErro('')
    setEnviando(true)
    bloqueiaSessao.current = true
    versaoAutenticacao.current += 1
    setSessao(null)
    setEmail('')
    try {
      await signOut(auth)
      bloqueiaSessao.current = false
    } catch {
      setErro('Não foi possível concluir o logout. Recarregue a página e tente novamente.')
    } finally {
      setEnviando(false)
    }
  }

  if (!auth) {
    return (
      <TelaAcesso saude={saude}>
        <section aria-labelledby="login-title" className="login-panel">
          <h2 id="login-title">Acesso ao Habilita</h2>
          <p role="alert">
            Firebase Auth não configurado neste ambiente. É necessário definir as variáveis
            VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN e VITE_FIREBASE_PROJECT_ID no build.
          </p>
        </section>
      </TelaAcesso>
    )
  }

  if (verificando) {
    return (
      <TelaAcesso saude={saude}>
        <section aria-label="Autenticação" className="login-panel" aria-live="polite">
          <p>Verificando autenticação...</p>
        </section>
      </TelaAcesso>
    )
  }

  if (sessao) {
    const escopo = JSON.stringify([
      sessao.usuario.uid,
      sessao.tenantId,
      sessao.papel,
      sessao.terceirizadaId,
    ])
    return (
      <Area
        key={escopo}
        sessao={sessao}
        controles={{ sair: () => void sair(), enviando, erro }}
        saude={saude}
      />
    )
  }

  return (
    <TelaAcesso saude={saude}>
      <section aria-labelledby="login-title" className="login-panel">
        <p className="ui-kicker">Acesso à plataforma</p>
        <h2 id="login-title">Entrar na plataforma</h2>
        <p>Entre com as credenciais do seu perfil para acessar o sistema.</p>
        <form onSubmit={(event) => void entrar(event)}>
          <FormField
            id="login-email"
            name="email"
            type="email"
            label="E-mail"
            autoComplete="username"
            placeholder="Digite seu e-mail"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
            disabled={enviando}
          />
          <FormField
            id="login-password"
            name="password"
            type="password"
            label="Senha"
            autoComplete="current-password"
            placeholder="Digite sua senha"
            value={senha}
            onChange={(event) => setSenha(event.target.value)}
            required
            disabled={enviando}
          />
          {erro && (
            <p role="alert" className="login-panel__error">
              {erro}
            </p>
          )}
          <button type="submit" className="ui-button ui-button--primary" disabled={enviando}>
            {enviando ? 'Entrando...' : 'Entrar'}
          </button>
        </form>
      </section>
    </TelaAcesso>
  )
}
