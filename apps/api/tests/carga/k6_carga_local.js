import { check, fail, sleep } from "k6";
import exec from "k6/execution";
import http from "k6/http";
import { textSummary } from "https://jslib.k6.io/k6-summary/0.0.4/index.js";

// =============================================================================
// Guardrails obrigatórios (ADR 0010 e ADR 0012)
// =============================================================================
const ALVO = (__ENV.ALVO || "").trim();
if (ALVO !== "local" && ALVO !== "producao") {
  throw new Error(
    `ABORTADO (ADR 0012): __ENV.ALVO é obrigatório e deve ser "local" ou "producao". Recebido: "${ALVO}".`,
  );
}

const CENARIO = (__ENV.CENARIO || "padrao").trim().toLowerCase();
const CENARIOS_VALIDOS = ["padrao", "portaria_1000", "completo"];
if (!CENARIOS_VALIDOS.includes(CENARIO)) {
  throw new Error(
    `ABORTADO: __ENV.CENARIO inválido ("${CENARIO}"). Valores aceitos: ${CENARIOS_VALIDOS.join(", ")}.`,
  );
}

if (ALVO === "producao" && CENARIO !== "padrao") {
  throw new Error(
    `ABORTADO (ADR 0012): cenário "${CENARIO}" realiza escrita/seed de trabalhadores e só pode rodar com ALVO=local.`,
  );
}

const BASE_URL = (__ENV.BASE_URL || (ALVO === "local" ? "http://127.0.0.1:8000" : ""))
  .trim()
  .replace(/\/+$/, "");

if (!BASE_URL) {
  throw new Error("ABORTADO: __ENV.BASE_URL não informado.");
}

const HOST_MATCH = BASE_URL.match(/^https?:\/\/([^/:?#]+)/i);
const HOSTNAME = HOST_MATCH ? HOST_MATCH[1].toLowerCase() : "";

if (ALVO === "local") {
  if (HOSTNAME !== "127.0.0.1" && HOSTNAME !== "localhost") {
    throw new Error(
      `ABORTADO (ADR 0010 / ADR 0012): ALVO=local só permite host 127.0.0.1 ou localhost. Recebido: "${BASE_URL}".`,
    );
  }
}

const AUTH_EMULATOR_URL = (__ENV.AUTH_EMULATOR_URL || "http://127.0.0.1:9099")
  .trim()
  .replace(/\/+$/, "");
const AUTH_HOST_MATCH = AUTH_EMULATOR_URL.match(/^https?:\/\/([^/:?#]+)/i);
const AUTH_HOSTNAME = AUTH_HOST_MATCH ? AUTH_HOST_MATCH[1].toLowerCase() : "";

if (ALVO === "local" && AUTH_HOSTNAME !== "127.0.0.1" && AUTH_HOSTNAME !== "localhost") {
  throw new Error(
    `ABORTADO (ADR 0010): AUTH_EMULATOR_URL deve apontar para 127.0.0.1 ou localhost. Recebido: "${AUTH_EMULATOR_URL}".`,
  );
}

// Tetos rígidos de produção (ADR 0012): <= 5 VUs, <= 5 req/s, <= 500 reqs totais
const ADR0012_MAX_VUS = 5;
const ADR0012_MAX_RPS = 5;
const ADR0012_MAX_REQS = 500;

const PROD_VUS = Number(__ENV.PROD_VUS || ADR0012_MAX_VUS);
const PROD_RPS = Number(__ENV.PROD_RPS || ADR0012_MAX_RPS);
const PROD_DURATION_S = Number(__ENV.PROD_DURATION_S || 60);
const PROD_ESTIMATED_REQS = PROD_RPS * PROD_DURATION_S;

if (ALVO === "producao") {
  if (
    !Number.isFinite(PROD_VUS) ||
    PROD_VUS < 1 ||
    PROD_VUS > ADR0012_MAX_VUS ||
    !Number.isFinite(PROD_RPS) ||
    PROD_RPS < 1 ||
    PROD_RPS > ADR0012_MAX_RPS ||
    !Number.isFinite(PROD_DURATION_S) ||
    PROD_DURATION_S < 1 ||
    PROD_ESTIMATED_REQS > ADR0012_MAX_REQS
  ) {
    throw new Error(
      `ABORTADO (ADR 0012): parâmetros excedem teto de produção (VUs=${PROD_VUS}<=${ADR0012_MAX_VUS}, RPS=${PROD_RPS}<=${ADR0012_MAX_RPS}, total=${PROD_ESTIMATED_REQS}<=${ADR0012_MAX_REQS}).`,
    );
  }
}

// Parâmetros do cenário Portaria com 1.000 trabalhadores (H04.CA5 / HB-06: p95 <= 800 ms)
const H04_CA5_META_P95_MS = 800;
const PORTARIA_TRABALHADORES = Number(__ENV.PORTARIA_TRABALHADORES || 1000);
const PORTARIA_ALOCADOS = Number(__ENV.PORTARIA_ALOCADOS || 20);
const PORTARIA_RPS = Number(__ENV.PORTARIA_RPS || 8);
const PORTARIA_DURATION_S = Number(__ENV.PORTARIA_DURATION_S || 60);
const PORTARIA_VUS = Number(__ENV.PORTARIA_VUS || 10);
// Pool de porteiros locais dimensionado para manter cada usuário abaixo do rate limit (30/min)
const PORTARIA_PORTEIROS = Number(
  __ENV.PORTARIA_PORTEIROS || Math.max(20, Math.ceil((PORTARIA_RPS * 60) / 25)),
);

if (
  CENARIO !== "padrao" &&
  (!Number.isInteger(PORTARIA_TRABALHADORES) ||
    PORTARIA_TRABALHADORES < 1 ||
    !Number.isFinite(PORTARIA_RPS) ||
    PORTARIA_RPS < 1 ||
    !Number.isFinite(PORTARIA_DURATION_S) ||
    PORTARIA_DURATION_S < 1 ||
    !Number.isInteger(PORTARIA_VUS) ||
    PORTARIA_VUS < 1 ||
    !Number.isInteger(PORTARIA_PORTEIROS) ||
    PORTARIA_PORTEIROS < 1)
) {
  throw new Error(
    `ABORTADO: parâmetros inválidos para cenário ${CENARIO} (trabalhadores=${PORTARIA_TRABALHADORES}, rps=${PORTARIA_RPS}, duracao=${PORTARIA_DURATION_S}, vus=${PORTARIA_VUS}, porteiros=${PORTARIA_PORTEIROS}).`,
  );
}

const SUMMARY_OUT = (__ENV.K6_SUMMARY_OUT || "/out/k6-resumo-cp4.json").trim();

// =============================================================================
// Configuração de execução e thresholds
// =============================================================================
function construirOptions() {
  if (ALVO === "producao") {
    return {
      scenarios: {
        fumaca_producao_adr0012: {
          executor: "constant-arrival-rate",
          rate: PROD_RPS,
          timeUnit: "1s",
          duration: `${PROD_DURATION_S}s`,
          preAllocatedVUs: PROD_VUS,
          maxVUs: PROD_VUS,
        },
      },
      thresholds: {
        http_req_failed: ["rate<0.01"],
        "http_reqs{tipo:leitura}": [`count<=${ADR0012_MAX_REQS}`],
        "http_req_duration{tipo:leitura}": ["p(95)<800"],
      },
    };
  }

  if (CENARIO === "portaria_1000") {
    return {
      setupTimeout: "300s",
      scenarios: {
        portaria_1000_h04_ca5: {
          executor: "constant-arrival-rate",
          exec: "executarPortaria1000",
          rate: PORTARIA_RPS,
          timeUnit: "1s",
          duration: `${PORTARIA_DURATION_S}s`,
          preAllocatedVUs: PORTARIA_VUS,
          maxVUs: Math.max(PORTARIA_VUS * 2, 20),
        },
      },
      thresholds: {
        http_req_failed: ["rate<0.01"],
        "http_req_duration{tipo:portaria}": [`p(95)<=${H04_CA5_META_P95_MS}`],
      },
    };
  }

  if (CENARIO === "completo") {
    return {
      setupTimeout: "300s",
      scenarios: {
        carga_padrao_j1_j3: {
          executor: "constant-vus",
          exec: "default",
          vus: 20,
          duration: "60s",
        },
        portaria_1000_h04_ca5: {
          executor: "constant-arrival-rate",
          exec: "executarPortaria1000",
          rate: PORTARIA_RPS,
          timeUnit: "1s",
          duration: `${PORTARIA_DURATION_S}s`,
          preAllocatedVUs: PORTARIA_VUS,
          maxVUs: Math.max(PORTARIA_VUS * 2, 20),
        },
      },
      thresholds: {
        http_req_failed: ["rate<0.01"],
        "http_req_duration{tipo:leitura}": ["p(95)<800"],
        "http_req_duration{tipo:escrita}": ["p(95)<1500"],
        "http_req_duration{tipo:portaria}": [`p(95)<=${H04_CA5_META_P95_MS}`],
      },
    };
  }

  return {
    vus: 20,
    duration: "60s",
    thresholds: {
      http_req_failed: ["rate<0.01"],
      "http_req_duration{tipo:leitura}": ["p(95)<800"],
      "http_req_duration{tipo:escrita}": ["p(95)<1500"],
    },
  };
}

export const options = construirOptions();

// =============================================================================
// Utilitários locais
// =============================================================================
const PDF_FICTICIO =
  "%PDF-1.4\n% DOCUMENTO FICTICIO — TESTE DE CARGA AUTOMATIZADO HABILITA\n" +
  "1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n";

function autenticarEmulador(email, senha) {
  const url = `${AUTH_EMULATOR_URL}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-habilita-key`;
  const resp = http.post(
    url,
    JSON.stringify({
      email,
      password: senha,
      returnSecureToken: true,
    }),
    { headers: { "Content-Type": "application/json" } },
  );
  if (resp.status !== 200) {
    fail(`Falha ao autenticar '${email}' no Auth Emulator: HTTP ${resp.status} - ${resp.body}`);
  }
  const body = resp.json();
  if (!body || !body.idToken) {
    fail(`Auth Emulator não retornou idToken para '${email}'.`);
  }
  return body.idToken;
}

function garantirPorteiroEmulador(email, senha) {
  const signUpUrl = `${AUTH_EMULATOR_URL}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-habilita-key`;
  let localId = null;

  const respSignUp = http.post(
    signUpUrl,
    JSON.stringify({
      email,
      password: senha,
      returnSecureToken: true,
    }),
    { headers: { "Content-Type": "application/json" } },
  );

  if (respSignUp.status === 200) {
    localId = respSignUp.json("localId");
  } else {
    const signInUrl = `${AUTH_EMULATOR_URL}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-habilita-key`;
    const respSignIn = http.post(
      signInUrl,
      JSON.stringify({
        email,
        password: senha,
        returnSecureToken: true,
      }),
      { headers: { "Content-Type": "application/json" } },
    );
    if (respSignIn.status !== 200) {
      fail(
        `Falha ao criar/obter porteiro sintético '${email}' no Auth Emulator: HTTP ${respSignIn.status} - ${respSignIn.body}`,
      );
    }
    localId = respSignIn.json("localId");
  }

  const updateUrl = `${AUTH_EMULATOR_URL}/identitytoolkit.googleapis.com/v1/accounts:update?key=demo-habilita-key`;
  const respClaims = http.post(
    updateUrl,
    JSON.stringify({
      localId,
      customAttributes: JSON.stringify({
        tenantId: "tnt_alfa",
        papel: "porteiro",
      }),
    }),
    {
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer owner",
      },
    },
  );
  if (respClaims.status !== 200) {
    fail(
      `Falha ao atribuir claims do porteiro sintético '${email}': HTTP ${respClaims.status} - ${respClaims.body}`,
    );
  }

  return autenticarEmulador(email, senha);
}

function gerarCpfFicticio(semente) {
  const base = String(300000000 + (semente % 599999999)).padStart(9, "0");
  const d = base.split("").map((n) => Number(n));
  if (d.every((x) => x === d[0])) {
    d[8] = (d[8] + 1) % 10;
  }
  let s1 = 0;
  for (let i = 0; i < 9; i += 1) {
    s1 += d[i] * (10 - i);
  }
  const r1 = s1 % 11;
  const dv1 = r1 < 2 ? 0 : 11 - r1;
  d.push(dv1);

  let s2 = 0;
  for (let i = 0; i < 10; i += 1) {
    s2 += d[i] * (11 - i);
  }
  const r2 = s2 % 11;
  const dv2 = r2 < 2 ? 0 : 11 - r2;
  d.push(dv2);
  return d.join("");
}

function dataIsoComDeslocamento(dias) {
  const dt = new Date(Date.now() + dias * 24 * 60 * 60 * 1000);
  return dt.toISOString().slice(0, 10);
}

function semearTrabalhadoresPortaria(
  tokenAdmin,
  tokenTerc,
  tokenAnalista,
  contratoCargaId,
  quantidade,
  totalAlocados,
) {
  const headersAdminJson = {
    Authorization: `Bearer ${tokenAdmin}`,
    "Content-Type": "application/json",
  };
  const headersTercJson = {
    Authorization: `Bearer ${tokenTerc}`,
    "Content-Type": "application/json",
  };
  const headersAnalistaJson = {
    Authorization: `Bearer ${tokenAnalista}`,
    "Content-Type": "application/json",
  };

  // Configura exigência de ASO no contrato de carga para exercitar LIBERADO (verde/amarelo) e BLOQUEADO
  const respExig = http.put(
    `${BASE_URL}/contratos/${contratoCargaId}/exigencias`,
    JSON.stringify({ tipoDocumentoIds: ["tdoc_aso"] }),
    { headers: headersAdminJson },
  );
  if (respExig.status !== 200) {
    fail(
      `Falha ao configurar exigências do contrato de carga (${contratoCargaId}): HTTP ${respExig.status} - ${respExig.body}`,
    );
  }

  // Semente deslocada por timestamp para permitir múltiplas rodadas sem colisão de CPF
  const sementeBase = 100000 + (Math.floor(Date.now() / 1000) % 400000) * 1000;
  const cpfsPortaria = [];
  const trabalhadoresCriados = [];
  const tamanhoLote = 50;

  for (let inicio = 0; inicio < quantidade; inicio += tamanhoLote) {
    const fim = Math.min(inicio + tamanhoLote, quantidade);
    const requisicoes = [];
    const cpfsLote = [];

    for (let i = inicio; i < fim; i += 1) {
      const cpf = gerarCpfFicticio(sementeBase + i);
      cpfsLote.push(cpf);
      requisicoes.push([
        "POST",
        `${BASE_URL}/trabalhadores`,
        JSON.stringify({
          nome: `Trabalhador Carga Portaria ${String(i + 1).padStart(4, "0")}`,
          cpf,
        }),
        { headers: headersTercJson },
      ]);
    }

    const respostas = http.batch(requisicoes);
    for (let j = 0; j < respostas.length; j += 1) {
      const resp = respostas[j];
      const cpf = cpfsLote[j];
      if (resp.status === 201) {
        cpfsPortaria.push(cpf);
        trabalhadoresCriados.push({ id: resp.json("id"), cpf });
      } else if (resp.status === 409) {
        cpfsPortaria.push(cpf);
      } else {
        fail(
          `Falha ao semear trabalhador da portaria (${inicio + j + 1}/${quantidade}): HTTP ${resp.status} - ${resp.body}`,
        );
      }
    }
  }

  // Aloca amostra representativa no contrato vigente: metade LIBERADO (verde + amarelo), metade BLOQUEADO
  const limiteAlocacao = Math.min(totalAlocados, trabalhadoresCriados.length);
  const metadeLiberados = Math.ceil(limiteAlocacao / 2);
  const validoVerde = dataIsoComDeslocamento(180);
  const validoAmarelo = dataIsoComDeslocamento(15);

  for (let i = 0; i < limiteAlocacao; i += 1) {
    const trb = trabalhadoresCriados[i];
    if (i < metadeLiberados) {
      const validoAte = i < 2 ? validoAmarelo : validoVerde;
      const respUp = http.post(
        `${BASE_URL}/trabalhadores/${trb.id}/documentos`,
        {
          arquivo: http.file(PDF_FICTICIO, `aso_portaria_${i + 1}.pdf`, "application/pdf"),
          tipoDocumentoId: "tdoc_aso",
          validoAte,
          dataEmissao: dataIsoComDeslocamento(-30),
        },
        { headers: { Authorization: `Bearer ${tokenTerc}` } },
      );
      if (respUp.status !== 201) {
        fail(`Falha no upload de ASO do trabalhador ${trb.id}: HTTP ${respUp.status} - ${respUp.body}`);
      }
      const docId = respUp.json("id");
      const respAprov = http.post(
        `${BASE_URL}/documentos/${docId}/aprovacao`,
        JSON.stringify({ validoAte }),
        { headers: headersAnalistaJson },
      );
      if (respAprov.status !== 200) {
        fail(`Falha ao aprovar ASO ${docId}: HTTP ${respAprov.status} - ${respAprov.body}`);
      }
    }

    const respAloc = http.post(
      `${BASE_URL}/contratos/${contratoCargaId}/alocacoes`,
      JSON.stringify({ trabalhadorId: trb.id }),
      { headers: headersAdminJson },
    );
    if (respAloc.status !== 201 && respAloc.status !== 409) {
      fail(`Falha ao alocar trabalhador ${trb.id}: HTTP ${respAloc.status} - ${respAloc.body}`);
    }
  }

  return {
    cpfsPortaria,
    cpfsNaoCadastrados: [
      gerarCpfFicticio(sementeBase + quantidade + 101),
      gerarCpfFicticio(sementeBase + quantidade + 102),
      gerarCpfFicticio(sementeBase + quantidade + 103),
    ],
  };
}

// =============================================================================
// Setup: autentica via Firebase Auth Emulator e prepara recursos isolados
// =============================================================================
export function setup() {
  if (ALVO === "producao") {
    const tokenProd = (__ENV.FIREBASE_TOKEN || "").trim();
    if (!tokenProd) {
      fail("ALVO=producao requer __ENV.FIREBASE_TOKEN pré-obtido para fumaça de leitura.");
    }
    return {
      alvo: ALVO,
      cenario: CENARIO,
      tokenAdmin: tokenProd,
      tokenTerc: tokenProd,
      tokenAnalista: tokenProd,
      tokenPorteiro: tokenProd,
      tokensPorteiros: [tokenProd],
      contratoCargaId: null,
      trabalhadorCargaId: null,
      cpfsPortaria: [],
      cpfsNaoCadastrados: [],
    };
  }

  const demoPass = (__ENV.DEMO_PASSWORD || "SenhaDemo123!").trim();
  const tokenAdmin = autenticarEmulador("admin.alfa@demo.habilita.test", demoPass);
  const tokenTerc = autenticarEmulador("terceirizada1.alfa@demo.habilita.test", demoPass);
  const tokenAnalista = autenticarEmulador("analista.alfa@demo.habilita.test", demoPass);
  const tokenPorteiro = autenticarEmulador("porteiro.alfa@demo.habilita.test", demoPass);

  // Cria contrato dedicado ao teste de carga para não mutar o seed canônico ctr_alfa_1
  const respCtr = http.post(
    `${BASE_URL}/contratos`,
    JSON.stringify({
      identificador: `CTR-CARGA-${Date.now()}`,
      terceirizadaId: "ter_alfa_1",
      dataInicio: dataIsoComDeslocamento(-30),
      dataFim: dataIsoComDeslocamento(365),
    }),
    {
      headers: {
        Authorization: `Bearer ${tokenAdmin}`,
        "Content-Type": "application/json",
      },
    },
  );
  if (respCtr.status !== 201) {
    fail(`Falha ao preparar contrato de carga no setup: HTTP ${respCtr.status} - ${respCtr.body}`);
  }
  const contratoCargaId = respCtr.json("id");

  // Cria trabalhador dedicado para uploads concorrentes sem inflar coleção de trabalhadores
  let trabalhadorCargaId = null;
  if (CENARIO === "padrao" || CENARIO === "completo") {
    const cpfSetup = gerarCpfFicticio(99991 + (Math.floor(Date.now() / 1000) % 50000));
    const respTrb = http.post(
      `${BASE_URL}/trabalhadores`,
      JSON.stringify({
        nome: "Trabalhador Carga K6",
        cpf: cpfSetup,
      }),
      {
        headers: {
          Authorization: `Bearer ${tokenTerc}`,
          "Content-Type": "application/json",
        },
      },
    );
    if (respTrb.status !== 201) {
      fail(
        `Falha ao preparar trabalhador de carga no setup: HTTP ${respTrb.status} - ${respTrb.body}`,
      );
    }
    trabalhadorCargaId = respTrb.json("id");
  }

  let tokensPorteiros = [tokenPorteiro];
  let cpfsPortaria = [];
  let cpfsNaoCadastrados = [];

  if (CENARIO === "portaria_1000" || CENARIO === "completo") {
    const seedPortaria = semearTrabalhadoresPortaria(
      tokenAdmin,
      tokenTerc,
      tokenAnalista,
      contratoCargaId,
      PORTARIA_TRABALHADORES,
      PORTARIA_ALOCADOS,
    );
    cpfsPortaria = seedPortaria.cpfsPortaria;
    cpfsNaoCadastrados = seedPortaria.cpfsNaoCadastrados;

    // Provisiona pool local de porteiros no Auth Emulator para respeitar rate limit (30/min/usuário)
    tokensPorteiros = [tokenPorteiro];
    for (let i = 1; i < PORTARIA_PORTEIROS; i += 1) {
      const emailPorteiro = `porteiro.carga.${i}@demo.habilita.test`;
      tokensPorteiros.push(garantirPorteiroEmulador(emailPorteiro, demoPass));
    }
  }

  return {
    alvo: ALVO,
    cenario: CENARIO,
    tokenAdmin,
    tokenTerc,
    tokenAnalista,
    tokenPorteiro,
    tokensPorteiros,
    contratoCargaId,
    trabalhadorCargaId,
    cpfsPortaria,
    cpfsNaoCadastrados,
  };
}

// =============================================================================
// Cenário Portaria com 1.000 trabalhadores no tenant (H04.CA5 / HB-06)
// =============================================================================
export function executarPortaria1000(data) {
  const iter = exec.scenario.iterationInTest;
  const token = data.tokensPorteiros[iter % data.tokensPorteiros.length];

  // 90% consultas de CPFs do universo de 1.000 trabalhadores (LIBERADO/BLOQUEADO) e 10% NAO_CADASTRADO
  const consultarNaoCadastrado = iter % 10 === 9 && data.cpfsNaoCadastrados.length > 0;
  const cpf = consultarNaoCadastrado
    ? data.cpfsNaoCadastrados[iter % data.cpfsNaoCadastrados.length]
    : data.cpfsPortaria[iter % data.cpfsPortaria.length];

  const resp = http.post(
    `${BASE_URL}/liberacoes/consultas`,
    JSON.stringify({ cpf }),
    {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      tags: { tipo: "portaria", rota: "POST /liberacoes/consultas" },
    },
  );

  check(resp, {
    "POST /liberacoes/consultas == 200": (r) => r.status === 200,
    "POST /liberacoes/consultas resultado válido": (r) => {
      if (r.status !== 200) {
        return false;
      }
      const res = r.json("resultado");
      return res === "LIBERADO" || res === "BLOQUEADO" || res === "NAO_CADASTRADO";
    },
    "POST /liberacoes/consultas sem vazar CPF bruto (ADR 0008)": (r) =>
      typeof r.body === "string" && !r.body.includes(cpf),
  });
}

// =============================================================================
// Execução padrão por VU (J1-J3 local ou fumaça produção ADR 0012)
// =============================================================================
export default function (data) {
  if (data.alvo === "producao") {
    const hdr = { Authorization: `Bearer ${data.tokenAdmin}` };
    const r = http.get(`${BASE_URL}/me`, {
      headers: hdr,
      tags: { tipo: "leitura", rota: "GET /me" },
    });
    if (r.status === 429 || r.status >= 500) {
      exec.test.abort(`ADR 0012: resposta ${r.status} recebida em produção; abortando.`);
    }
    check(r, { "GET /me 200": (res) => res.status === 200 });
    return;
  }

  const headersAdmin = { Authorization: `Bearer ${data.tokenAdmin}` };
  const headersTerc = { Authorization: `Bearer ${data.tokenTerc}` };
  const headersAnalista = { Authorization: `Bearer ${data.tokenAnalista}` };
  const headersPorteiro = { Authorization: `Bearer ${data.tokenPorteiro}` };

  // 1. Leituras (tag tipo:leitura, threshold p95 < 800 ms)
  const rMe = http.get(`${BASE_URL}/me`, {
    headers: headersPorteiro,
    tags: { tipo: "leitura", rota: "GET /me" },
  });
  check(rMe, { "GET /me (porteiro) == 200": (r) => r.status === 200 });

  const rContratos = http.get(`${BASE_URL}/contratos?limite=20`, {
    headers: headersAdmin,
    tags: { tipo: "leitura", rota: "GET /contratos" },
  });
  check(rContratos, { "GET /contratos == 200": (r) => r.status === 200 });

  const rTrbDetalhe = http.get(`${BASE_URL}/trabalhadores/trb_alfa_1`, {
    headers: headersTerc,
    tags: { tipo: "leitura", rota: "GET /trabalhadores/{id}" },
  });
  check(rTrbDetalhe, { "GET /trabalhadores/trb_alfa_1 == 200": (r) => r.status === 200 });

  const rDocsFila = http.get(`${BASE_URL}/documentos?limite=20`, {
    headers: headersAnalista,
    tags: { tipo: "leitura", rota: "GET /documentos" },
  });
  check(rDocsFila, { "GET /documentos == 200": (r) => r.status === 200 });

  // 2. Escritas (tag tipo:escrita, threshold p95 < 1500 ms)
  // Alterna entre geração de URL assinada, atualização de matriz e upload+aprovação
  const ciclo = __ITER % 3;

  if (ciclo === 0) {
    const rSigned = http.post(`${BASE_URL}/documentos/doc_alfa_1_aso/url-download`, null, {
      headers: headersTerc,
      tags: { tipo: "escrita", rota: "POST /documentos/{id}/url-download" },
    });
    check(rSigned, { "POST /documentos/{id}/url-download == 200": (r) => r.status === 200 });
  } else if (ciclo === 1) {
    const rExig = http.put(
      `${BASE_URL}/contratos/${data.contratoCargaId}/exigencias`,
      JSON.stringify({ tipoDocumentoIds: ["tdoc_aso", "tdoc_nr35"] }),
      {
        headers: {
          ...headersAdmin,
          "Content-Type": "application/json",
        },
        tags: { tipo: "escrita", rota: "PUT /contratos/{id}/exigencias" },
      },
    );
    check(rExig, { "PUT /contratos/{id}/exigencias == 200": (r) => r.status === 200 });
  } else {
    const rUpload = http.post(
      `${BASE_URL}/trabalhadores/${data.trabalhadorCargaId}/documentos`,
      {
        arquivo: http.file(PDF_FICTICIO, "documento_carga.pdf", "application/pdf"),
        tipoDocumentoId: "tdoc_aso",
        validoAte: "2027-12-31",
        dataEmissao: "2026-01-15",
      },
      {
        headers: headersTerc,
        tags: { tipo: "escrita", rota: "POST /trabalhadores/{id}/documentos" },
      },
    );
    const uploadOk = check(rUpload, {
      "POST /trabalhadores/{id}/documentos == 201": (r) => r.status === 201,
    });
    if (uploadOk) {
      const docId = rUpload.json("id");
      const rAprov = http.post(
        `${BASE_URL}/documentos/${docId}/aprovacao`,
        JSON.stringify({ validoAte: "2027-12-31" }),
        {
          headers: {
            ...headersAnalista,
            "Content-Type": "application/json",
          },
          tags: { tipo: "escrita", rota: "POST /documentos/{id}/aprovacao" },
        },
      );
      check(rAprov, { "POST /documentos/{id}/aprovacao == 200": (r) => r.status === 200 });
    }
  }

  sleep(0.2);
}

// =============================================================================
// Resumo estruturado para evidência do CP4 / H04.CA5 (HB-06)
// =============================================================================
export function handleSummary(data) {
  const metricaLeitura = data.metrics["http_req_duration{tipo:leitura}"];
  const metricaEscrita = data.metrics["http_req_duration{tipo:escrita}"];
  const metricaPortaria = data.metrics["http_req_duration{tipo:portaria}"];
  const metricaGlobal = data.metrics.http_req_duration;
  const metricaReqs = data.metrics.http_reqs;
  const metricaFalhas = data.metrics.http_req_failed;

  const p95Leitura =
    metricaLeitura && metricaLeitura.values ? metricaLeitura.values["p(95)"] : null;
  const p95Escrita =
    metricaEscrita && metricaEscrita.values ? metricaEscrita.values["p(95)"] : null;
  const p95Portaria =
    metricaPortaria && metricaPortaria.values ? metricaPortaria.values["p(95)"] : null;
  const p95Global = metricaGlobal && metricaGlobal.values ? metricaGlobal.values["p(95)"] : null;
  const totalReqs = metricaReqs && metricaReqs.values ? metricaReqs.values.count : 0;
  const rps = metricaReqs && metricaReqs.values ? metricaReqs.values.rate : 0;
  const taxaFalhas = metricaFalhas && metricaFalhas.values ? metricaFalhas.values.rate : 0;

  const thresholdsAprovados = Object.values(data.metrics).every((metrica) => {
    if (!metrica || !metrica.thresholds) {
      return true;
    }
    return Object.values(metrica.thresholds).every((t) => t.ok === true);
  });

  const configuracao =
    ALVO === "producao"
      ? {
          adr: "ADR-0012",
          cenario: CENARIO,
          vus: PROD_VUS,
          rps: PROD_RPS,
          duration: `${PROD_DURATION_S}s`,
          tetoRequisicoes: ADR0012_MAX_REQS,
        }
      : CENARIO === "portaria_1000"
        ? {
            cenario: CENARIO,
            requisito: "H04.CA5 / HB-06",
            trabalhadoresTenant: PORTARIA_TRABALHADORES,
            trabalhadoresAlocadosAmostra: PORTARIA_ALOCADOS,
            porteirosPool: PORTARIA_PORTEIROS,
            rps: PORTARIA_RPS,
            vus: PORTARIA_VUS,
            duration: `${PORTARIA_DURATION_S}s`,
            metaP95Ms: H04_CA5_META_P95_MS,
          }
        : CENARIO === "completo"
          ? {
              cenario: CENARIO,
              padrao: { vus: 20, duration: "60s" },
              portaria_1000: {
                requisito: "H04.CA5 / HB-06",
                trabalhadoresTenant: PORTARIA_TRABALHADORES,
                trabalhadoresAlocadosAmostra: PORTARIA_ALOCADOS,
                porteirosPool: PORTARIA_PORTEIROS,
                rps: PORTARIA_RPS,
                vus: PORTARIA_VUS,
                duration: `${PORTARIA_DURATION_S}s`,
                metaP95Ms: H04_CA5_META_P95_MS,
              },
            }
          : { cenario: CENARIO, vus: 20, duration: "60s" };

  const resumo = {
    alvo: ALVO,
    cenario: CENARIO,
    baseUrl: BASE_URL,
    executadoEm: new Date().toISOString(),
    configuracao,
    resumo: {
      totalRequisicoes: totalReqs,
      rps: Number((rps || 0).toFixed(2)),
      taxaErro: Number((taxaFalhas || 0).toFixed(6)),
      p95LeituraMs: p95Leitura !== null ? Number(p95Leitura.toFixed(2)) : null,
      p95EscritaMs: p95Escrita !== null ? Number(p95Escrita.toFixed(2)) : null,
      p95PortariaMs: p95Portaria !== null ? Number(p95Portaria.toFixed(2)) : null,
      metaH04Ca5Ms: CENARIO !== "padrao" ? H04_CA5_META_P95_MS : null,
      p95GlobalMs: p95Global !== null ? Number(p95Global.toFixed(2)) : null,
      thresholdsAprovados,
    },
    metrics: data.metrics,
    root_group: data.root_group,
  };

  return {
    [SUMMARY_OUT]: JSON.stringify(resumo, null, 2),
    stdout: textSummary(data, { indent: " ", enableColors: false }),
  };
}
