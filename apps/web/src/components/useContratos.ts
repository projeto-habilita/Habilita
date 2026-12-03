import { useEffect, useRef, useState } from 'react'
import { mensagemJ1 } from '../lib/j1'

export type EstadoConsulta<T> =
  { kind: 'loading' } | { kind: 'error'; mensagem: string } | { kind: 'success'; dados: T }

export function useConsultaContratos<T>(
  carregar: (signal: AbortSignal) => Promise<T>,
  ativo = true,
) {
  const [tentativa, setTentativa] = useState(0)
  const [resposta, setResposta] = useState<{
    carregar: typeof carregar
    tentativa: number
    estado: EstadoConsulta<T>
  } | null>(null)

  useEffect(() => {
    if (!ativo) return
    const controller = new AbortController()
    function concluir(estado: EstadoConsulta<T>) {
      if (!controller.signal.aborted) setResposta({ carregar, tentativa, estado })
    }
    void carregar(controller.signal).then(
      (dados) => concluir({ kind: 'success', dados }),
      (erro: unknown) => concluir({ kind: 'error', mensagem: mensagemJ1(erro) }),
    )
    return () => controller.abort()
  }, [ativo, carregar, tentativa])

  const estado: EstadoConsulta<T> =
    ativo && resposta?.tentativa === tentativa && resposta.carregar === carregar
      ? resposta.estado
      : { kind: 'loading' }
  return { estado, recarregar: () => setTentativa((atual) => atual + 1) }
}

export function useGravacaoContrato() {
  const pendente = useRef<AbortController | null>(null)
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState('')

  useEffect(() => () => pendente.current?.abort(), [])

  async function gravar<T>(
    enviar: (signal: AbortSignal) => Promise<T>,
    concluir: (dados: T) => void,
  ) {
    if (pendente.current) return
    const controller = new AbortController()
    pendente.current = controller
    setSalvando(true)
    setErro('')
    try {
      const dados = await enviar(controller.signal)
      if (!controller.signal.aborted) concluir(dados)
    } catch (falha) {
      if (!controller.signal.aborted) setErro(mensagemJ1(falha))
    } finally {
      pendente.current = null
      if (!controller.signal.aborted) setSalvando(false)
    }
  }

  return { gravar, salvando, erro }
}
