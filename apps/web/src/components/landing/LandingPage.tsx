import { useRef, useState } from 'react'
import { MarcaHabilita } from '../MarcaHabilita'
import { Demonstracoes } from './Demonstracoes'
import { IconeLanding } from './IconeLanding'
import './LandingPage.css'

const links = [
  { id: 'o-que-e', titulo: 'O que é' },
  { id: 'funcionalidades', titulo: 'Funcionalidades' },
  { id: 'como-funciona', titulo: 'Como funciona' },
  { id: 'faq', titulo: 'Perguntas frequentes' },
] as const

const fluxo = [
  { titulo: 'Contrato', detalhe: 'Matriz de exigências', icone: 'contrato' },
  { titulo: 'Trabalhador', detalhe: 'Vínculo ao contrato', icone: 'pessoa' },
  { titulo: 'Documentos', detalhe: 'Envio e vigência', icone: 'documento' },
  { titulo: 'Aprovação SST', detalhe: 'Revisão e conformidade', icone: 'escudo' },
  { titulo: 'Portaria', detalhe: 'Decisão de acesso', icone: 'portaria' },
] as const

const beneficios = [
  {
    titulo: 'Contratos e exigências',
    detalhe: 'Defina a matriz de documentos por contrato e consulte as exigências em um só lugar.',
    icone: 'contrato',
  },
  {
    titulo: 'Controle e aprovação documental',
    detalhe: 'Organize os documentos dos trabalhadores e acompanhe o andamento da análise de SST.',
    icone: 'documento',
  },
  {
    titulo: 'Conformidade e acesso',
    detalhe:
      'Use o semáforo para identificar pendências e acompanhar o que pode afetar a liberação.',
    icone: 'escudo',
  },
] as const

const perfis = [
  {
    titulo: 'Administrador da contratante',
    detalhe: 'Gerencia contratos e configura a matriz de exigências de cada operação.',
    icone: 'contrato',
  },
  {
    titulo: 'Empresa terceirizada',
    detalhe: 'Cadastra seus trabalhadores, vincula ao contrato e envia os documentos exigidos.',
    icone: 'predio',
  },
  {
    titulo: 'Analista de SST',
    detalhe: 'Revisa, aprova ou rejeita os documentos e acompanha a conformidade.',
    icone: 'escudo',
  },
  {
    titulo: 'Porteiro',
    detalhe:
      'Na jornada de Portaria em revisão, consulta a liberação e registra a decisão de acesso.',
    icone: 'portaria',
  },
] as const

const etapas = [
  {
    titulo: 'Configure o contrato',
    detalhe: 'Crie o contrato e defina a matriz de exigências documentais.',
  },
  {
    titulo: 'Vincule os trabalhadores',
    detalhe: 'Cadastre e vincule os trabalhadores e envie seus documentos.',
  },
  {
    titulo: 'Revise a documentação',
    detalhe: 'Analise os arquivos e acompanhe a conformidade pelo semáforo.',
  },
  {
    titulo: 'Apoie a decisão na Portaria',
    detalhe: 'Na jornada em revisão, consulte a liberação e registre o acesso.',
  },
]

const perguntas = [
  {
    titulo: 'O que é o Habilita?',
    resposta:
      'É uma plataforma B2B para acompanhar a conformidade documental de Segurança e Saúde no Trabalho de trabalhadores terceirizados vinculados a contratos.',
  },
  {
    titulo: 'Quem pode utilizar o sistema?',
    resposta:
      'Equipes da contratante, empresas terceirizadas e profissionais de SST com uma conta autorizada. O perfil de porteiro está previsto para a jornada de Portaria, em revisão.',
  },
  {
    titulo: 'Como funcionam os perfis?',
    resposta:
      'O administrador configura contratos e exigências. A terceirizada cuida do cadastro e dos documentos de seus trabalhadores. O analista revisa a documentação. O porteiro tem um perfil voltado à decisão de acesso.',
  },
  {
    titulo: 'Como é realizada a aprovação documental?',
    resposta:
      'O analista de SST seleciona um documento pendente na fila de aprovação, confere o arquivo e registra a aprovação ou a rejeição. A rejeição exige uma justificativa.',
  },
  {
    titulo: 'O que significam os semáforos?',
    resposta:
      'Verde indica exigências atendidas e vigentes. Amarelo indica uma exigência próxima do vencimento. Vermelho indica uma pendência, como um documento obrigatório ausente ou vencido.',
  },
  {
    titulo: 'Como funciona a consulta na Portaria?',
    resposta:
      'Na jornada em revisão, a Portaria consulta o CPF e recebe uma indicação de liberação, bloqueio ou ausência de cadastro. A resposta é resumida e não apresenta o conteúdo dos documentos. A prévia desta página usa somente cenários fictícios.',
  },
  {
    titulo: 'O sistema funciona em celulares?',
    resposta:
      'A página pública, o login e as jornadas web têm layouts adaptados a telas menores. O acesso é feito pelo navegador.',
  },
  {
    titulo: 'Como é realizado o acesso?',
    resposta:
      'Use o botão Entrar e informe o e-mail e a senha da conta autorizada pela sua organização. O Habilita carrega as jornadas permitidas para o seu perfil.',
  },
]

function Cabecalho() {
  const [aberto, setAberto] = useState(false)
  const botao = useRef<HTMLButtonElement>(null)

  return (
    <header
      className="landing-cabecalho"
      onKeyDown={(evento) => {
        if (evento.key === 'Escape' && aberto) {
          setAberto(false)
          botao.current?.focus()
        }
      }}
    >
      <div className="landing-limite landing-cabecalho__linha">
        <a href="#inicio" className="landing-marca" onClick={() => setAberto(false)}>
          <MarcaHabilita />
        </a>
        <button
          ref={botao}
          type="button"
          className="landing-cabecalho__menu"
          aria-expanded={aberto}
          aria-controls="landing-nav"
          aria-label={aberto ? 'Fechar menu' : 'Abrir menu'}
          onClick={() => setAberto(!aberto)}
        >
          <IconeLanding nome={aberto ? 'fechar' : 'menu'} />
        </button>
        <nav aria-label="Navegação principal" id="landing-nav" data-aberta={aberto}>
          {links.map(({ id, titulo }) => (
            <a key={id} href={`#${id}`} onClick={() => setAberto(false)}>
              {titulo}
            </a>
          ))}
        </nav>
        <a
          href="/login"
          className="landing-botao landing-botao--principal landing-cabecalho__entrar"
        >
          Entrar <IconeLanding nome="seta" />
        </a>
      </div>
    </header>
  )
}

export function LandingPage() {
  return (
    <div className="landing">
      <a href="#conteudo-publico" className="landing-pular">
        Pular para o conteúdo
      </a>
      <Cabecalho />
      <main id="conteudo-publico" tabIndex={-1}>
        <section
          id="inicio"
          tabIndex={-1}
          className="landing-hero"
          aria-labelledby="landing-titulo"
        >
          <div className="landing-limite landing-hero__grade">
            <div className="landing-hero__texto">
              <p className="landing-hero__categoria">
                <IconeLanding nome="escudo" /> Gestão documental de SST
              </p>
              <h1 id="landing-titulo">
                Da contratação à portaria. <span>Segurança em cada etapa.</span>
              </h1>
              <p className="landing-hero__descricao">
                O Habilita conecta empresas, trabalhadores e profissionais de SST para organizar
                documentos, acompanhar pendências e apoiar decisões de acesso com segurança.
              </p>
              <div className="landing-hero__acoes">
                <a href="/login" className="landing-botao landing-botao--principal">
                  Acessar plataforma <IconeLanding nome="seta" />
                </a>
                <a href="#o-que-e" className="landing-botao landing-botao--contorno">
                  Conhecer o Habilita
                </a>
              </div>
            </div>
            <figure className="landing-fluxo">
              <figcaption>
                <IconeLanding nome="escudo" /> Fluxo de conformidade
              </figcaption>
              <ol>
                {fluxo.map(({ titulo, detalhe, icone }) => (
                  <li key={titulo}>
                    <span className="landing-fluxo__icone">
                      <IconeLanding nome={icone} />
                    </span>
                    <span>
                      <strong>{titulo}</strong>
                      <small>{detalhe}</small>
                    </span>
                  </li>
                ))}
              </ol>
            </figure>
          </div>
        </section>

        <section
          className="landing-secao landing-secao--branca"
          id="o-que-e"
          tabIndex={-1}
          aria-labelledby="landing-titulo-sobre"
        >
          <div className="landing-limite">
            <div className="landing-secao__intro">
              <h2 id="landing-titulo-sobre">O que é o Habilita?</h2>
              <p>
                Uma plataforma de conformidade documental de Segurança e Saúde no Trabalho para
                empresas que contratam serviços terceirizados.
              </p>
            </div>
            <ul className="landing-cards landing-cards--tres">
              {beneficios.map(({ titulo, detalhe, icone }) => (
                <li key={titulo} className="landing-card">
                  <span className="landing-icone">
                    <IconeLanding nome={icone} />
                  </span>
                  <h3>{titulo}</h3>
                  <p>{detalhe}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="landing-secao" aria-labelledby="landing-titulo-perfis">
          <div className="landing-limite">
            <div className="landing-secao__intro">
              <h2 id="landing-titulo-perfis">Para quem é</h2>
              <p>Cada perfil tem acesso às tarefas do seu papel.</p>
            </div>
            <ul className="landing-cards landing-cards--quatro">
              {perfis.map(({ titulo, detalhe, icone }) => (
                <li key={titulo} className="landing-card">
                  <span className="landing-icone">
                    <IconeLanding nome={icone} />
                  </span>
                  <h3>{titulo}</h3>
                  <p>{detalhe}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <Demonstracoes />

        <section
          className="landing-secao landing-secao--branca"
          id="como-funciona"
          tabIndex={-1}
          aria-labelledby="landing-titulo-etapas"
        >
          <div className="landing-limite">
            <div className="landing-secao__intro">
              <h2 id="landing-titulo-etapas">Como funciona</h2>
              <p>Da configuração do contrato à decisão de acesso.</p>
            </div>
            <ol className="landing-etapas">
              {etapas.map(({ titulo, detalhe }, indice) => (
                <li key={titulo}>
                  <span aria-hidden="true" className="landing-etapas__numero">
                    {indice + 1}
                  </span>
                  <div>
                    <h3>{titulo}</h3>
                    <p>{detalhe}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section
          className="landing-secao"
          id="faq"
          tabIndex={-1}
          aria-labelledby="landing-titulo-faq"
        >
          <div className="landing-limite landing-faq">
            <div className="landing-secao__intro">
              <h2 id="landing-titulo-faq">Perguntas frequentes</h2>
            </div>
            <div className="landing-faq__itens">
              {perguntas.map(({ titulo, resposta }) => (
                <details key={titulo} name="perguntas-habilita">
                  <summary>
                    {titulo}
                    <IconeLanding nome="chevron" />
                  </summary>
                  <p>{resposta}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="landing-cta" aria-labelledby="landing-titulo-cta">
          <div className="landing-limite landing-cta__linha">
            <h2 id="landing-titulo-cta">
              Mais controle documental. <span>Mais segurança em cada decisão.</span>
            </h2>
            <a href="/login" className="landing-botao landing-botao--principal">
              Entrar no Habilita <IconeLanding nome="seta" />
            </a>
          </div>
        </section>
      </main>
      <footer className="landing-rodape">
        <div className="landing-limite landing-rodape__linha">
          <div>
            <a href="#inicio" className="landing-marca">
              <MarcaHabilita />
            </a>
            <p>Conformidade documental de SST para operações com terceirizados.</p>
          </div>
          <p>Projeto do ciclo B2B do AI LAB / Makers.</p>
        </div>
      </footer>
    </div>
  )
}
