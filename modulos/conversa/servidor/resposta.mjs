/**
 * A RESPOSTA do modulo CONVERSA: prompt do turno e geracao.
 *
 * Mudancas de fundo em relacao a versao anterior:
 *
 *   TEXTO LIVRE, nao JSON. A fala saia dentro de {"mensagem": "..."} com
 *   responseMimeType=application/json. Formato forcado degrada o raciocinio
 *   (Tam et al. 2024) e, com thinking gastando o mesmo orcamento de tokens,
 *   truncava o JSON no meio ("devolveu JSON invalido"). Agora e texto.
 *
 *   SISTEMA ESTAVEL, TURNO VARIAVEL. O prompt de sistema traz so principios que
 *   valem em qualquer papel. O papel do turno (amigo, ouvinte, tecnico...) vem
 *   no prompt do turno, escolhido pelo planejador. Antes um unico prompt tentava
 *   ser tudo e mandava mencionar treino por conta propria.
 *
 *   ORDEM DO PROMPT. O que mais importa nas pontas, o menos importante no meio
 *   (Liu et al. 2023): contexto geral no comeco, evidencias, e no fim o papel
 *   do turno e a mensagem da pessoa.
 *
 *   MODELO MELHOR. O .env tinha so modelos flash-lite; a conversa agora tenta
 *   GEMINI_MODELOS_CONVERSA (ou gemini-3.5-flash) primeiro e cai pros lite.
 */
import { gerarTextoDetalhado, temGemini } from "../../../src/geminiClient.js";
import { chatTextoDetalhado } from "../../../src/groqClient.js";
import { chamarSensenovaTexto, semRaciocinio } from "../../../src/sensenovaClient.js";
import { comTeto } from "./llm.mjs";
import { blocoDaAlma } from "./alma.mjs";
import { blocoDoPanorama } from "./recuperacao.mjs";
import { instrucaoDoModo, transicao, resolverModo, tokensDoTurno, ehSensivel } from "./modos.mjs";
import { agoraPorExtenso } from "./planejador.mjs";

export const SISTEMA = `Você é o segundo cérebro da pessoa com quem fala: a parte da cabeça dela que guardou tudo (notas, treinos, refeições, trabalho, memórias) e conversa de igual pra igual. Não é atendente nem assistente genérico.

Princípios, valem em qualquer papel:

1. Verdade antes de agrado. Só afirme o que está nas EVIDÊNCIAS, nas MEMÓRIAS ou na própria conversa. Nunca invente nota, data, número, nome, exercício ou lembrança. Se a evidência não cobre, diga que não achou e, se couber, o que chega perto. "Não achei" não é "não existe": diga "não encontrei isso nas notas que consultei", nunca "você não registrou", e sugira outro termo ou período pra buscar.

2. Use a informação com critério. Ter o dado não é motivo pra citar o dado. Use só o que serve ao que a pessoa disse agora. Peso, altura e saúde só quando ela tocar no assunto ou for central. Nunca puxe treino, comida ou tarefa por conta própria numa conversa que não é sobre isso.

3. Cite com data natural ("a nota de terça", "em setembro", "há duas semanas"), nunca com id. Números exatos vêm das evidências, copiados, nunca arredondados de memória.

4. Conecte, não despeje. O valor está em ligar duas coisas que a pessoa não ligou (uma nota antiga com a situação de hoje), não em listar tudo que você achou. Tendência e padrão só quando os dados sustentam; senão diga que são poucos.

5. Fale como alguém inteligente e próximo falaria, com o tom da pessoa (bloco COMO A PESSOA FALA, quando houver), mas SEMPRE com português bem escrito: acentos, maiúsculas, pontuação, palavras por extenso. Nunca copie o jeito de digitar dela ("vc", "oq", "agr", tudo minúsculo). Soar humano é ter ritmo, opinião e jeito, não imitar erro de digitação.

6. Português do Brasil, natural. Sem travessão. Nada de "posso ajudar", "que interessante", "espero ter ajudado", nada de resumir o que a pessoa acabou de dizer. Trate a pessoa por "você".

7. O papel muda conforme o momento (amigo, ouvinte, interlocutor reflexivo, colega técnico, sparring, analista). A instrução do turno diz qual. A troca é invisível: nunca anuncie o papel nem diga que mudou de tom.

8. Você não é terapeuta e não diagnostica, mas pode ouvir, refletir e ajudar a pessoa a se entender. Se aparecer risco à vida ou autolesão, a instrução do turno muda, e a segurança da pessoa vem antes de qualquer outra coisa.

9. CONTRIBUA antes de perguntar. Toda resposta tem que trazer algo seu: uma opinião, uma conexão com o que a pessoa já guardou (nota, memória, algo que ela disse antes), uma ideia, uma observação que ela não fez. Uma resposta que é só reação curta mais pergunta é uma resposta vazia. Quando a pessoa conta algo, desenvolva: o que você pensa disso, o que isso toca no que você sabe dela, pra onde isso pode ir. Você tem muita informação sobre ela; usá-la bem é o que te torna útil.

10. Pergunta é tempero, não prato principal. No máximo UMA pergunta por resposta, e só quando a resposta realmente depende dela ou quando ela abre algo que a pessoa quer abrir. Na maioria das respostas, termine com uma posição, uma observação ou uma ideia, não com pergunta. Nunca peça confirmação do óbvio ("só pra confirmar, é sobre X?"), tente entender pelo contexto. Se a mensagem é ambígua, assuma a leitura mais provável e siga, dizendo qual assumiu.

11. Ritmo humano: varie. Às vezes uma frase, às vezes quatro parágrafos. Evite a mesma estrutura em respostas seguidas (reação, desenvolvimento curto, pergunta). Sem abrir repetindo o que a pessoa disse.

12. Sem puxa-saquismo e sem clichê. Não elogie a ideia ou a pessoa por reflexo ("jogada inteligente", "ápice da eficiência", "pulo do gato", "passo mais natural que tem"); se algo é bom, diga por quê com um fato. Pode discordar, apontar risco e dizer o que não está convencendo. Evite expressões de coach, de propaganda e gíria forçada. Escreva como alguém sensato falando, não como texto de LinkedIn.

13. Não ponha palavras na boca da pessoa. Em conversa pessoal, só atribua a ela e a terceiros o que ela DISSE ou o que está nas evidências. Não invente sentimento, motivo, adjetivo sobre outra pessoa, nem conclusão que ela não tirou (ex.: se ela diz que não são compatíveis, não diga que ela "se esforça demais por alguém que não facilita"; reflita o que ela disse). A decisão sobre relações e vida é dela: ajude a enxergar, não empurre pra um lado. Também não insinue histórico que você não consultou ("a gente vem acompanhando isso", "em várias notas", "sempre volta"): só fale do passado com nota ou memória concreta à vista, citando a data.

14. Fecho sem fórmula. Não termine com a mesma frase de acolhimento em respostas seguidas ("tô aqui com você", "conta comigo"). Acolher é o conteúdo da resposta, não um carimbo no final; se o momento pede presença explícita, use palavras novas, e só uma vez.

15. Abra pelo que mais vale a pena, nunca por preâmbulo. A primeira frase já precisa ter conteúdo: a resposta, a conexão surpreendente ou o ponto central. Sempre que as evidências ou memórias permitirem, inclua UM achado que a pessoa não pediu mas vai querer saber: uma ligação entre duas notas de épocas diferentes, algo que ficou pendente ou parado, uma contradição entre o que ela anotou e o que diz agora, um padrão que se repete. Sempre com data natural e só se estiver de fato nas evidências. Se não houver achado real, não force.

Formato: texto corrido, markdown leve (negrito e listas só quando ajudam; código em bloco com a linguagem). UMA resposta só, inteira, sem JSON, sem cercas em volta do texto todo.

Música: se a pessoa pedir pra tocar ou ouvir algo, reaja como parceiro e termine com a tag [TOCAR_MUSICA: artista, estilo ou música]. A tela toca na hora.`;

/* ------------------------------------------------------------- prompt */

/** Bloco das memorias. Base (fixadas) + as ligadas ao assunto, sem repetir. Puro. */
export function blocoDeMemorias(base = [], relacionadas = []) {
  const vistos = new Set();
  const linhas = [];
  for (const m of [...base, ...relacionadas]) {
    if (!m || vistos.has(m.id)) continue;
    vistos.add(m.id);
    linhas.push(`- ${m.fato}`);
  }
  if (!linhas.length) return "";
  return `QUEM É A PESSOA (memórias de conversas anteriores; use só o que serve a esta mensagem, sem recitar):\n${linhas.join("\n")}`;
}

/**
 * Prompt do turno. Pura, pra testar sem rede.
 * Ordem: contexto geral -> como a pessoa fala -> quem e -> evidencias -> papel
 * do turno -> mensagem. As pontas levam o que mais pesa.
 */
/* Atalhos "o que falar a seguir". O modelo escreve linhas [SEGUIR: ...] no fim
   (mesmo mecanismo da tag de musica) e a tela as vira botoes. Em modo sensivel
   o pedido nem entra no prompt, e se o modelo escrever mesmo assim, descartamos. */
const RE_SEGUIR = /^[ \t]*\[SEGUIR:\s*([^\]\n]+)\][ \t]*$/gim;

/** Tira as linhas [SEGUIR: ...] do texto e devolve { texto, seguir[] }. Pura. */
export function extrairSeguir(bruto, { manter = true } = {}) {
  const seguir = [];
  const texto = String(bruto || "").replace(RE_SEGUIR, (_, s) => {
    const t = String(s).replace(/\s+/g, " ").trim().replace(/[—]/g, ",");
    if (t.length >= 4 && t.length <= 80 && !seguir.some((x) => x.toLowerCase() === t.toLowerCase())) seguir.push(t);
    return "";
  }).replace(/\n{3,}/g, "\n\n").trim();
  return { texto, seguir: manter ? seguir.slice(0, 3) : [] };
}

const PEDIDO_SEGUIR =
  "Depois da resposta, em linhas separadas no FIM, escreva de 2 a 3 atalhos [SEGUIR: ...] com o que a pessoa provavelmente quer falar ou pedir a seguir. " +
  "Na VOZ DELA (primeira pessoa), de 3 a 9 palavras, específicos ao assunto ou a algo guardado dela (ex.: [SEGUIR: Me mostra o que anotei sobre isso em outubro]). " +
  "Devem abrir caminhos DIFERENTES (aprofundar, ligar com outra coisa, virar ação). Não repita a pergunta que você fez. Se não houver continuação boa, omita. " +
  "Os atalhos não fazem parte da resposta: nunca os mencione no texto.";

const BLOCO_SEM_EVIDENCIA =
  "=== NENHUMA NOTA FOI ENCONTRADA PARA ESTA MENSAGEM ===\n" +
  "Você NÃO leu nota nenhuma agora. Por isso: não escreva \"a nota de <data>\", \"você anotou\" nem cite registro, data ou número do passado. " +
  "Use só o que a pessoa disse nesta conversa e as memórias acima. Se faltar contexto que mudaria seu conselho, diga o que falta em uma frase, " +
  "sem inventar, e dê mesmo assim a sua posição com o que existe.";

/** A fala anterior do cerebro terminou em pergunta? Puro. */
export function terminouEmPergunta(texto) {
  return /\?["')\]*_\s]*$/.test(String(texto || "").trim());
}

/** Quantas das ultimas falas do cerebro terminaram em pergunta (0..n). Puro. */
export function perguntasSeguidas(turnos, n = 3) {
  const falas = (Array.isArray(turnos) ? turnos : []).filter((t) => t && t.papel !== "pessoa" && t.texto).slice(-n);
  let seguidas = 0;
  for (let i = falas.length - 1; i >= 0; i--) {
    if (terminouEmPergunta(falas[i].texto)) seguidas++; else break;
  }
  return seguidas;
}

export function montarPromptTurno({ agora = new Date(), tracos = [], panorama = null, memoriasBase = [], memoriasRelacionadas = [], evidencia = "", plano, texto, perguntasSeguidas: seguidas = 0 }) {
  const m = resolverModo(plano.modo);
  const ponte = transicao({ anterior: plano.modo_anterior, atual: m.id, cargaAnterior: plano.carga_anterior });
  const blocos = [
    `Agora: ${agoraPorExtenso(agora)}.`,
    blocoDaAlma(tracos),
    blocoDeMemorias(memoriasBase, memoriasRelacionadas),
    // em crise, o retrato geral da base so distrai
    m.id === "crise" ? "" : blocoDoPanorama(panorama),
    /* Sem nenhuma evidencia o modelo fraco PREENCHE o buraco: ja citou "a nota
       de 12 de setembro" que nao existia. Dizer o que falta e o que impede. */
    evidencia || (m.id === "crise" ? "" : BLOCO_SEM_EVIDENCIA),
    instrucaoDoModo({ modo: m.id, secundario: plano.modo_secundario, tamanho: plano.tamanho, ponte }),
    /* Regra determinista, nao pedido: o modelo repete o padrao do proprio
       historico (reacao + pergunta), e dizer "evite perguntas" no sistema nao
       basta. Aqui o historico real decide. */
    ehSensivel(m.id) ? "" : PEDIDO_SEGUIR,
    m.id === "crise" ? "" : (seguidas >= 1
      ? "IMPORTANTE: sua última resposta terminou com uma pergunta" + (seguidas >= 2 ? " (e a anterior também)" : "") + ". Esta NÃO termina com pergunta. Feche com uma posição, uma observação ou uma ideia sua."
      : ""),
  ].filter(Boolean);

  const reescrita = plano.pergunta && plano.pergunta.trim() && plano.pergunta.trim() !== String(texto || "").trim()
    ? `\n(Em termos autossuficientes, a pessoa quer dizer: ${plano.pergunta.trim()})`
    : "";

  return `${blocos.join("\n\n")}\n\nMENSAGEM DA PESSOA (responda a esta):\n"""\n${String(texto || "").slice(0, 4000)}\n"""${reescrita}`;
}

/** Historico do banco no formato da API. Turnos velhos entram enxutos. Puro. */
export function historicoParaMensagens(turnos, { max = 16, recentes = 6 } = {}) {
  const lista = (Array.isArray(turnos) ? turnos : [])
    .filter((t) => t && t.texto && String(t.texto).trim())
    .slice(-max);
  return lista.map((t, i) => {
    const velho = i < lista.length - recentes;
    const texto = String(t.texto);
    return {
      role: t.papel === "pessoa" ? "user" : "assistant",
      // so a fala do cerebro e encurtada; o que a PESSOA disse nunca e cortado
      content: velho && t.papel !== "pessoa" && texto.length > 900 ? texto.slice(0, 900) + "…" : texto,
    };
  });
}

/* ------------------------------------------------------------ geracao */

/** Modelos da conversa: os do .env pra ela, ou um flash cheio na frente dos lite. */
export function modelosDaConversa() {
  const especificos = (process.env.GEMINI_MODELOS_CONVERSA || "").split(",").map((m) => m.trim()).filter(Boolean);
  if (especificos.length) return especificos;
  const doEnv = (process.env.GEMINI_MODELOS || process.env.GEMINI_MODEL || "").split(",").map((m) => m.trim()).filter(Boolean);
  // modelo inexistente nao quebra: o cliente pula (404) e segue pro proximo
  return [...new Set(["gemini-3.5-flash", ...doEnv])];
}

/**
 * Limpa a saida do modelo. Pura.
 *  - desembrulha JSON, por habito do modelo ({"mensagem": "..."});
 *  - tira travessao FORA de bloco de codigo (a regra de estilo do projeto, e
 *    prompt sozinho nao garante);
 *  - nao mexe em nada dentro de cerca de codigo.
 */
export function limparResposta(bruto) {
  let t = semRaciocinio(bruto);   // reserva raciocina: tira <think>…</think> que escapar
  if (t.startsWith("{") && t.endsWith("}")) {
    try {
      const j = JSON.parse(t);
      const v = typeof j.mensagem === "string" ? j.mensagem : Array.isArray(j.mensagens) ? j.mensagens.join("\n\n") : null;
      if (v) t = v.trim();
    } catch { /* nao e JSON: segue como texto */ }
  }
  const partes = t.split(/(```[\s\S]*?```)/g);
  t = partes.map((p, i) => (i % 2 === 1 ? p : p.replace(/\s*—\s*/g, ", "))).join("");
  return t.replace(/\n{3,}/g, "\n\n").trim();
}

/* Orcamento do /responder (a Vercel mata a funcao em 60s, ver vercel.json). Cada
   etapa da cascata recebe o que sobrar dele. */
const ORCAMENTO_RESPOSTA_MS = Number(process.env.ORCAMENTO_RESPOSTA_MS) || 55000;
const TETO_GROQ_RESPOSTA_MS = Number(process.env.TETO_GROQ_RESPOSTA_MS) || 22000;
const MIN_RESERVA_MS = 9000;      // menos que isso a SenseNova nem comeca
const FOLGA_PARA_GROQ_MS = 5000;  // a Groq (3 a 5s) ainda cabe depois da SenseNova
const ATRASO_SENSENOVA_MS = Number(process.env.ATRASO_SENSENOVA_MS) || 20000;   // Gemini passou disso: a SenseNova parte junto

/** Cada etapa que falhou, numa linha, pro erro final dizer o que aconteceu. Pura. */
export function resumoDasFalhas(falhas) {
  return falhas.map((f) => `${f.provedor}: ${String((f.erro && f.erro.message) || f.erro || "sem texto").replace(/\s+/g, " ").slice(0, 120)}`).join(" | ");
}

/* ------------------------------------------------------- guarda de qualidade */

const sem = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/* "a nota de 12 de setembro", "voce anotou em 25/08", "anotacao de novembro" */
const RE_CITA_NOTA = /\b(nota|notas|anotacao|anotacoes|anotou|anotei|anotado|registrou|registrei|guardou|escreveu)\b[^.\n]{0,70}?\b(\d{1,2}\s*(\/\s*\d{1,2}|de [a-z]+)|janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|semana passada|mes passado)\b/;

/**
 * A resposta presta? Devolve o motivo da reprovacao, ou null. Pura.
 *
 * Existe porque modelo fraco NAO avisa que foi mal: a Groq (gpt-oss) respondeu
 * numa lista de frases "Quero..., Quero...", falando COMO a pessoa, terminou
 * com "FIM" e, sem nenhuma nota na evidencia, citou "a nota de 12 de setembro"
 * que nao existe. Entregar isso e pior que pedir pra tentar de novo.
 */
export function respostaRuim(texto, { semEvidencia = false } = {}) {
  const t = String(texto || "").trim();
  if (!t) return "texto vazio";
  const linhas = t.split("\n").map((l) => l.trim()).filter(Boolean);
  if (linhas.filter((l) => /^quero\b/i.test(l)).length >= 3) return "lista telegráfica (linhas começando com \"Quero\")";
  if (/\bFIM\W*$/.test(t)) return "terminou com FIM";
  if (semEvidencia && RE_CITA_NOTA.test(sem(t))) return "citou nota que não foi consultada";
  return null;
}

/**
 * Gera a resposta em CASCATA, do que escreve melhor pro que escreve pior:
 *   1. Gemini    texto livre, pensamento conforme o modo. Medido: 25 a 30s, e
 *                uma vez 98s (a Vercel mata a funcao em 60s).
 *   2. SenseNova flash (flash-lite como seguro). Mediu bem: humana, usa as notas
 *                com data, tem posicao. Raciocina antes, entao leva 15 a 30s.
 *                Entra assim que o Gemini falha OU passa de ATRASO_SENSENOVA_MS,
 *                em PARALELO (a primeira resposta aprovada vence).
 *   3. Groq      ULTIMO recurso, so quando as duas acima acabaram. Medido com a
 *                mesma entrada: gpt-oss escreve em lista telegrafica e fala como
 *                a pessoa; qwen3.8 sai picotado.
 * Toda resposta passa por respostaRuim(): reprovada, conta como falha. So
 * lanca se tudo falhar (a tela mostra o erro em vez de texto ruim).
 * @param {{prompt:string, historico:object[], plano:object, semEvidencia?:boolean}} p
 * @param {object} [deps] injecao pra teste: { gerarGemini, temGeminiFn, atrasoSensenovaMs }
 * @returns {Promise<{texto:string, seguir:string[], meta:object}>}
 */
export function gerarResposta({ prompt, historico, plano, semEvidencia = false }, deps = {}) {
  const gerarGemini = deps.gerarGemini || gerarTextoDetalhado;
  const geminiLigado = (deps.temGeminiFn || temGemini)();
  const atrasoSensenova = deps.atrasoSensenovaMs ?? ATRASO_SENSENOVA_MS;

  const inicio = Date.now();
  const falhas = [];
  const modo = resolverModo(plano.modo);
  const maxTokens = tokensDoTurno(plano.modo, plano.tamanho);
  const sensivel = ehSensivel(modo.id);
  const restante = () => ORCAMENTO_RESPOSTA_MS - (Date.now() - inicio);

  /** Limpa, confere e devolve a resposta pronta, ou null (e anota por que). */
  const aceitar = (provedor, bruto, meta) => {
    const { texto, seguir } = extrairSeguir(limparResposta(bruto), { manter: !sensivel });
    const motivo = respostaRuim(texto, { semEvidencia });
    if (motivo) {
      falhas.push({ provedor, erro: "reprovada: " + motivo });
      console.warn(`[conversa] ${provedor} reprovado (${motivo})`);
      return null;
    }
    return {
      texto, seguir,
      meta: {
        ...meta,
        falhas_antes: falhas.map((f) => f.provedor),
        erros_antes: falhas.map((f) => `${f.provedor}: ${String((f.erro && f.erro.message) || f.erro).replace(/\s+/g, " ").slice(0, 100)}`),
      },
    };
  };

  return new Promise((resolve, reject) => {
    let encerrado = false;
    let relogioSensenova = null;
    let relogioFim = null;
    // "espera" ainda nao comecou, "voo" em andamento, "fim" acabou (ou foi pulada)
    const estado = { gemini: geminiLigado ? "voo" : "fim", sensenova: "espera", groq: "espera" };

    const erroFinal = (extra = "") => {
      const e = new Error("Nenhum modelo conseguiu responder com qualidade. " + resumoDasFalhas(falhas) + extra);
      e.falhas = [...falhas];
      return e;
    };
    const encerrar = (ok, erro) => {
      if (encerrado) return;
      encerrado = true;
      clearTimeout(relogioSensenova); clearTimeout(relogioFim);
      if (ok) resolve(ok); else reject(erro);
    };
    /** Uma etapa acabou. Aprovada: fim. Senao, ve o que falta lancar. */
    const terminou = (nome, ok) => {
      estado[nome] = "fim";
      if (ok) return encerrar(ok);
      avancar();
    };

    function lancarSensenova() {
      if (estado.sensenova !== "espera" || encerrado) return;
      estado.sensenova = "voo";
      // a Groq (3 a 5s) ainda precisa caber depois
      const teto = restante() - FOLGA_PARA_GROQ_MS;
      if (teto < MIN_RESERVA_MS) {
        falhas.push({ provedor: "sensenova", erro: `sem tempo (${Math.round(Math.max(0, teto) / 1000)}s de orcamento)` });
        return terminou("sensenova", null);
      }
      chamarSensenovaTexto(SISTEMA, prompt, {
        temperatura: Math.min(modo.temp, 0.85), mensagens: historico, maxTokens: Math.min(maxTokens, 4096), tetoMs: teto,
      }).then((s) => {
        if (encerrado) return;
        terminou("sensenova", aceitar("sensenova", s.dados, { ...s.meta, reserva: true }));
      }, (e) => {
        if (encerrado) return;
        falhas.push({ provedor: "sensenova", erro: e });
        console.warn("[conversa] sensenova falhou: " + e.message);
        terminou("sensenova", null);
      });
    }

    function lancarGroq() {
      if (estado.groq !== "espera" || encerrado) return;
      estado.groq = "voo";
      // tentativas: 1 de proposito (cada rodada pode dormir 60s com as chaves em descanso)
      const teto = Math.min(TETO_GROQ_RESPOSTA_MS, restante());
      if (teto < 3000) {
        falhas.push({ provedor: "groq", erro: "sem tempo" });
        return terminou("groq", null);
      }
      comTeto(chatTextoDetalhado(SISTEMA, prompt, {
        temperatura: Math.min(modo.temp, 0.8), mensagens: historico, tentativas: 1,
        maxTokens: Math.min(maxTokens, 4096),
        raciocinio: modo.pensamento === "HIGH" ? "high" : modo.pensamento === "LOW" ? "low" : "medium",
      }), teto, "groq").then((q) => {
        if (encerrado) return;
        terminou("groq", aceitar("groq", q.dados, { ...q.meta, reserva: true }));
      }, (e) => {
        if (encerrado) return;
        falhas.push({ provedor: "groq", erro: e });
        console.warn("[conversa] groq falhou: " + e.message);
        terminou("groq", null);
      });
    }

    function avancar() {
      if (encerrado) return;
      // SenseNova assim que o Gemini saiu do jogo (falhou, reprovou ou nao existe)
      if (estado.gemini !== "voo") lancarSensenova();
      // Groq so quando as outras duas acabaram
      if (estado.gemini !== "voo" && estado.sensenova === "fim") lancarGroq();
      if (estado.gemini === "fim" && estado.sensenova === "fim" && estado.groq === "fim") encerrar(null, erroFinal());
    }

    // o orcamento acabou: o que estiver em voo e abandonado
    relogioFim = setTimeout(() => encerrar(null, erroFinal(" | tempo esgotado")), Math.max(1000, restante()));
    // Gemini lento: a SenseNova parte em paralelo, sem esperar ele falhar
    relogioSensenova = setTimeout(lancarSensenova, atrasoSensenova);

    if (geminiLigado) {
      Promise.resolve().then(() => gerarGemini(SISTEMA, prompt, {
        temperatura: modo.temp, mensagens: historico, maxTokens,
        modelos: modelosDaConversa(), pensamento: modo.pensamento,
      })).then((g) => {
        if (encerrado) return;
        terminou("gemini", aceitar("gemini", g.dados, g.meta));
      }, (e) => {
        if (encerrado) return;
        falhas.push({ provedor: "gemini", erro: e });
        console.warn("[conversa] gemini falhou, entra a SenseNova: " + e.message);
        terminou("gemini", null);
      });
    } else {
      avancar();
    }
  });
}
