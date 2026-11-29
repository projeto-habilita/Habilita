import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { FirebaseError } from 'firebase/app'
import {
  getIdTokenResult,
  onIdTokenChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth'
import { auth } from '../lib/firebase'
import { FormField } from './FormField'
import './LoginPanel.css'

export type Papel = 'admin_contratante' | 'analista_sst' | 'terceirizada' | 'porteiro'

export type SessaoAutenticada = {
  usuario: User
  email: string
  papel: Papel
  tenantId: string
  terceirizadaId?: string
}

type LoginPanelProps = {
  children: (sessao: SessaoAutenticada) => ReactNode
}

function papelValido(papel: unknown): papel is Papel {
  return (
    papel === 'admin_contratante' ||
    papel === 'analista_sst' ||
    papel === 'terceirizada' ||
    papel === 'porteiro'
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

export function LoginPanel({ children }: LoginPanelProps) {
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
      <section aria-labelledby="login-title" className="login-panel">
        <h2 id="login-title">Acesso ao Habilita</h2>
        <p role="alert">
          Firebase Auth não configurado neste ambiente. É necessário definir as variáveis
          VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN e VITE_FIREBASE_PROJECT_ID no build.
        </p>
      </section>
    )
  }

  if (verificando) {
    return (
      <section aria-label="Autenticação" className="login-panel" aria-live="polite">
        <p>Verificando autenticação...</p>
      </section>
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
      <>
        <section aria-labelledby="session-title" className="login-panel">
          <h2 id="session-title">Sessão autenticada</h2>
          <p role="status">Login realizado com sucesso.</p>
          <dl className="login-panel__details">
            <dt>Usuário</dt>
            <dd>{sessao.email}</dd>
            <dt>Perfil</dt>
            <dd>{sessao.papel}</dd>
          </dl>
          {erro && <p role="alert">{erro}</p>}
          <button type="button" onClick={() => void sair()} disabled={enviando}>
            {enviando ? 'Saindo...' : 'Sair'}
          </button>
        </section>
        <Fragment key={escopo}>{children(sessao)}</Fragment>
      </>
    )
  }

  return (
    <section aria-labelledby="login-title" className="login-panel">
      <h2 id="login-title">Acesso ao Habilita</h2>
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
        <button type="submit" disabled={enviando}>
          {enviando ? 'Entrando...' : 'Entrar'}
        </button>
      </form>
    </section>
  )
}
