import { useState } from 'react'
import { IconeLanding, type Icone } from './IconeLanding'

const demonstracoes = [
  { id: 'documentos', titulo: 'Gestão documental', icone: 'contrato' },
  { id: 'sst', titulo: 'Análise de SST', icone: 'escudo' },
  { id: 'portaria', titulo: 'Portaria', icone: 'portaria' },
] as const

type Demonstracao = (typeof demonstracoes)[number]['id']
type Tom = 'positivo' | 'atencao' | 'restricao' | 'neutro'

function Estado({ tom, texto, icone }: { tom: Tom; texto: string; icone: Icone }) {
  return (
    <span className={`landing-estado landing-estado--${tom}`}>
      <IconeLanding nome={icone} />
      {texto}
    </span>
  )
}

const documentos = [
  {
    tipo: 'ASO',
    descricao: 'Saúde ocupacional',
    estado: 'Aprovado',
    tom: 'positivo',
    icone: 'check',
  },
  {
    tipo: 'NR-35',
    descricao: 'Trabalho em altura',
    estado: 'Em análise',
    tom: 'atencao',
    icone: 'relogio',
  },
  {
    tipo: 'NR-10',
    descricao: 'Segurança em eletricidade',
    estado: 'Pendente de envio',
    tom: 'restricao',
    icone: 'alerta',
  },
] as const

function DemonstracaoDocumentos() {
  return (
    <>
      <header className="landing-demo__cabecalho">
        <span className="landing-icone">
          <IconeLanding nome="contrato" />
        </span>
        <div>
          <h3>Contrato de demonstração</h3>
          <p>Matriz de exigências · DEMO-01</p>
        </div>
      </header>
      <table className="landing-demo__tabela" aria-label="Exigências do contrato de demonstração">
        <thead>
          <tr>
            <th scope="col">Exigência</th>
            <th scope="col">Estado do documento</th>
          </tr>
        </thead>
        <tbody>
          {documentos.map(({ tipo, descricao, estado, tom, icone }) => (
            <tr key={tipo}>
              <th scope="row">
                <span>{tipo}</span>
                <small>{descricao}</small>
              </th>
              <td>
                <Estado tom={tom} texto={estado} icone={icone} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

const semaforos = [
  {
    tom: 'restricao',
    texto: 'Vermelho',
    descricao: 'Exigência pendente ou vencida',
    icone: 'alerta',
  },
  {
    tom: 'atencao',
    texto: 'Amarelo',
    descricao: 'Exigência próxima do vencimento',
    icone: 'relogio',
  },
  { tom: 'positivo', texto: 'Verde', descricao: 'Exigências atendidas e vigentes', icone: 'check' },
] as const

function DemonstracaoSst() {
  const [aprovado, setAprovado] = useState(false)
  return (
    <>
      <header className="landing-demo__cabecalho">
        <span className="landing-icone">
          <IconeLanding nome="documento" />
        </span>
        <div>
          <h3>Revisão de documento</h3>
          <p>ASO · Trabalhador de demonstração</p>
        </div>
      </header>
      <div className="landing-demo__acao">
        <div role="status" aria-atomic="true">
          {aprovado ? (
            <Estado tom="positivo" texto="Documento aprovado" icone="check" />
          ) : (
            <Estado tom="atencao" texto="Aguardando análise" icone="relogio" />
          )}
        </div>
        <button
          type="button"
          className="landing-botao landing-botao--suave"
          onClick={() => setAprovado(!aprovado)}
        >
          {aprovado ? 'Reiniciar simulação' : 'Simular aprovação'}
        </button>
      </div>
      <ul className="landing-demo__legenda" aria-label="Significado do semáforo">
        {semaforos.map(({ tom, texto, descricao, icone }) => (
          <li key={tom}>
            <Estado tom={tom} texto={texto} icone={icone} />
            <span>{descricao}</span>
          </li>
        ))}
      </ul>
    </>
  )
}

const cenarios = [
  {
    id: 'LIBERADO',
    titulo: 'Liberado',
    tom: 'positivo',
    icone: 'check',
    orientacao: 'Entrada autorizada neste exemplo.',
  },
  {
    id: 'BLOQUEADO',
    titulo: 'Bloqueado',
    tom: 'restricao',
    icone: 'fechar',
    orientacao: 'Entrada barrada neste exemplo. Oriente a pessoa a procurar a contratante.',
  },
  {
    id: 'NAO_CADASTRADO',
    titulo: 'Não cadastrado',
    tom: 'neutro',
    icone: 'alerta',
    orientacao: 'Cadastro não encontrado neste exemplo. Oriente a pessoa a procurar a contratante.',
  },
] as const

function DemonstracaoPortaria() {
  const [cenario, setCenario] = useState<string>(cenarios[0].id)
  const [resultado, setResultado] = useState<(typeof cenarios)[number]>()
  return (
    <>
      <header className="landing-demo__cabecalho">
        <span className="landing-icone">
          <IconeLanding nome="portaria" />
        </span>
        <div>
          <h3>Consulta ilustrativa</h3>
          <p>Demonstração ilustrativa da consulta na Portaria</p>
        </div>
      </header>
      <form
        className="landing-demo__formulario"
        onSubmit={(evento) => {
          evento.preventDefault()
          setResultado(cenarios.find(({ id }) => id === cenario))
        }}
      >
        <label htmlFor="landing-cenario">Cenário de demonstração</label>
        <div>
          <select
            id="landing-cenario"
            value={cenario}
            onChange={(evento) => {
              setCenario(evento.target.value)
              setResultado(undefined)
            }}
          >
            {cenarios.map(({ id, titulo }) => (
              <option key={id} value={id}>
                {titulo}
              </option>
            ))}
          </select>
          <button type="submit" className="landing-botao landing-botao--principal">
            Simular consulta
          </button>
        </div>
      </form>
      <div role="status" aria-atomic="true" className="landing-demo__resultado">
        {resultado && (
          <>
            <Estado tom={resultado.tom} texto={resultado.titulo} icone={resultado.icone} />
            <p>{resultado.orientacao}</p>
          </>
        )}
      </div>
    </>
  )
}

export function Demonstracoes() {
  const [ativa, setAtiva] = useState<Demonstracao>('documentos')
  return (
    <section
      className="landing-secao landing-secao--azul"
      id="funcionalidades"
      tabIndex={-1}
      aria-labelledby="landing-titulo-demonstracoes"
    >
      <div className="landing-limite landing-demo">
        <div className="landing-secao__intro">
          <h2 id="landing-titulo-demonstracoes">Veja o Habilita em ação</h2>
          <p>Explore as prévias interativas com dados fictícios.</p>
          <div className="landing-demo__escolhas" role="group" aria-label="Escolher demonstração">
            {demonstracoes.map(({ id, titulo, icone }) => (
              <button
                key={id}
                type="button"
                aria-pressed={ativa === id}
                aria-controls="landing-painel-demo"
                onClick={() => setAtiva(id)}
              >
                <IconeLanding nome={icone} />
                {titulo}
                <IconeLanding nome="seta" />
              </button>
            ))}
          </div>
        </div>
        <div className="landing-demo__painel" id="landing-painel-demo">
          {ativa === 'documentos' && <DemonstracaoDocumentos />}
          {ativa === 'sst' && <DemonstracaoSst />}
          {ativa === 'portaria' && <DemonstracaoPortaria />}
        </div>
      </div>
    </section>
  )
}
