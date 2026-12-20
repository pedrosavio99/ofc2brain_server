/**
 * Cliente SenseNova COMPARTILHADO (reserva da Groq/Gemini).
 *
 * Nasceu dentro do modulo Trabalho (so JSON). Veio pra ca para a CONVERSA
 * usar as mesmas chaves e o MESMO estado de descanso: se o Trabalho bateu no
 * limite de uma chave, a Conversa ja sabe e nao gasta tentativa nela.
 *
 * Tres chaves em rodizio, dois modelos.
 *
 * CHAVES HARDCODED DE PROPOSITO: pedido explicito do dono (chaves publicas,
 * de uso livre). Quando der, e so mover para SENSENOVA_API_KEYS (separadas por
 * virgula), que tem prioridade sobre a lista abaixo.
 *
 * Fatos medidos na API (token.sensenova.ai):
 *   - endpoint OpenAI-compativel em /v1/chat/completions, aceita role system
 *     e historico;
 *   - os dois modelos RACIOCINAM: o raciocinio vem em message.reasoning (fora
 *     do content) mas consome max_tokens antes do content. Por isso o teto aqui
 *     soma uma folga. Em JSON, response_format json_object e obrigatorio (sem
 *     ele o content veio vazio); em texto livre NAO se manda;
 *   - contexto de 262k tokens, entao nao precisa encolher o prompt;
 *   - tempos: flash-lite 6 a 13s, flash 17 a 25s (as vezes trava alem de 60s);
 *   - 429 "inference exceeds tpm/rpm limit" sem retry-after.
 *
 * Env opcional: SENSENOVA_API_KEYS, SENSENOVA_BASE_URL, SENSENOVA_MODELS.
 */
const CHAVES_EMBUTIDAS = [
  "sk-9iNOC3iXpcte4AghvUDvlvzn8NxjjHrP",
  "sk-uHRfevRPGEvJUQlsF1GssqADDqomn5Zu",
  "sk-XWAHYhFnoEnBxPzoV1XalEYbKWCMEcPT",
];

// flash-lite primeiro no JSON (Trabalho): sempre 6 a 7s. Em TEXTO a conversa
// prefere o flash (mais natural, mais fiel as regras de estilo) e deixa o lite
// como seguro: ver MODELOS_TEXTO e a fila intercalada em montarFila.
const MODELOS_JSON = ["sensenova-6.8-flash-lite", "sensenova-6.8-flash"];
const MODELOS_TEXTO = ["sensenova-6.8-flash", "sensenova-6.8-flash-lite"];
const FOLGA_RACIOCINIO = 8000;      // tokens extras para o modelo pensar antes de responder
const TIMEOUT_JSON_MS = 35000;      // igual ao que o Trabalho ja usava
const TIMEOUT_TEXTO_MS = 45000;     // resposta longa de conversa
const HEDGE_JSON_MS = 9000;         // sem resposta ate aqui, a proxima tentativa parte em paralelo
// O flash leva 17 a 30s e e o que escreve bem; o lite (13s) e mais seco. So chama o lite se o
// flash passou de 28s (ou falhou): senao o lite ganharia a corrida e a conversa perderia qualidade.
const HEDGE_TEXTO_MS = 28000;
const TETO_TOTAL_PADRAO_MS = 40000; // quem chama passa o que sobrou do orcamento
const DESCANSO_LIMITE_MS = 20000;
const MIN_PARA_TENTAR_MS = 4000;

const descanso = new Map();   // "chave|modelo" -> quando libera
const invalidas = new Set();  // chaves que a API recusou (401/403)
let ponteiro = 0;

const base = () => (process.env.SENSENOVA_BASE_URL || "https://token.sensenova.ai/v1").replace(/\/+$/, "");

export function listaChavesSensenova() {
  const doEnv = (process.env.SENSENOVA_API_KEYS || "").split(",").map((c) => c.trim()).filter(Boolean);
  return doEnv.length ? doEnv : CHAVES_EMBUTIDAS;
}

function listaModelos(texto) {
  const doEnv = (process.env.SENSENOVA_MODELS || "").split(",").map((m) => m.trim()).filter(Boolean);
  if (doEnv.length) return doEnv;
  return texto ? MODELOS_TEXTO : MODELOS_JSON;
}

export const quantasChavesSensenova = () => listaChavesSensenova().length;
export const modelosSensenova = () => listaModelos(false);
export const modelosSensenovaTexto = () => listaModelos(true);

const marca = (chave, modelo) => chave + "|" + modelo;

function emDescanso(chave, modelo) {
  const ate = descanso.get(marca(chave, modelo));
  if (!ate) return false;
  if (Date.now() >= ate) { descanso.delete(marca(chave, modelo)); return false; }
  return true;
}

/** Diagnostico sem segredo: so contagem e estado, nunca a chave. */
export function estadoSensenova() {
  const chaves = listaChavesSensenova();
  return {
    chaves: chaves.length,
    recusadas: chaves.filter((c) => invalidas.has(c)).length,
    modelosJson: listaModelos(false),
    modelosTexto: listaModelos(true),
    emDescanso: chaves.reduce((n, c) => n + [...new Set([...listaModelos(false), ...listaModelos(true)])]
      .filter((m) => emDescanso(c, m)).length, 0),
  };
}

export function extrairJson(texto) {
  const limpo = String(texto || "").replace(/```json/gi, "").replace(/```/g, "").trim();
  const inicio = limpo.indexOf("{");
  const fim = limpo.lastIndexOf("}");
  if (inicio === -1 || fim === -1) return null;
  try { return JSON.parse(limpo.slice(inicio, fim + 1)); } catch { return null; }
}

/** Tira blocos de raciocinio que alguns modelos deixam no content. Puro. */
export function semRaciocinio(texto) {
  return String(texto || "")
    .replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, "")
    .replace(/^[\s\S]*?<\/(think|thinking|reasoning)>/i, "")   // abriu fora do trecho recebido
    .trim();
}

/* So deixa passar o que a API aceita: o historico vem do banco. */
function historicoLimpo(bruto) {
  if (!Array.isArray(bruto)) return [];
  return bruto
    .filter((m) => m && (m.role === "user" || m.role === "assistant"))
    .map((m) => ({ role: m.role, content: String(m.content ?? "") }))
    .filter((m) => m.content.trim());
}

/** Mensagens no formato da API. Pura. */
export function montarMensagens(sistema, prompt, historico) {
  return [
    ...(sistema ? [{ role: "system", content: String(sistema) }] : []),
    ...historicoLimpo(historico),
    { role: "user", content: String(prompt ?? "") },
  ];
}

async function umaChamada(chave, modelo, { mensagens, temperatura, maxTokens, json }, limiteMs, controlador = new AbortController()) {
  const relogio = setTimeout(() => controlador.abort(), Math.min(json ? TIMEOUT_JSON_MS : TIMEOUT_TEXTO_MS, limiteMs));
  try {
    const corpo = {
      model: modelo,
      messages: mensagens,
      temperature: temperatura,
      max_tokens: maxTokens + FOLGA_RACIOCINIO,
    };
    if (json) corpo.response_format = { type: "json_object" };

    const res = await fetch(base() + "/chat/completions", {
      method: "POST",
      signal: controlador.signal,
      headers: { Authorization: "Bearer " + chave, "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
    });

    if (!res.ok) {
      const texto = await res.text();
      const erro = new Error("HTTP " + res.status + " " + texto.slice(0, 160));
      if (res.status === 429 || res.status === 503) erro.limiteAtingido = true;
      if (res.status === 401 || res.status === 403) erro.chaveRuim = true;
      throw erro;
    }

    const dados = await res.json();
    const escolha = dados?.choices?.[0];
    const conteudo = escolha?.message?.content;

    if (json) {
      const obj = extrairJson(conteudo);
      if (!obj) {
        throw new Error(escolha?.finish_reason === "length" ? "raciocinio estourou o limite de tokens" : "resposta fora do formato pedido");
      }
      return obj;
    }
    const texto = semRaciocinio(conteudo);
    if (!texto) {
      throw new Error(escolha?.finish_reason === "length" ? "raciocinio estourou o limite de tokens" : "resposta vazia");
    }
    return texto;
  } finally {
    clearTimeout(relogio);
  }
}

/**
 * Ordem das tentativas. Pura (recebe o ponteiro) pra testar sem rede.
 *   JSON  (Trabalho): o melhor modelo primeiro e, dentro dele, as chaves em rodizio.
 *   TEXTO (Conversa): INTERCALADO. Com as tentativas escalonadas, a ordem
 *         "flash x3 chaves, depois lite x3" faria o lite so partir apos varias
 *         esperas. Intercalando, a segunda tentativa ja e o outro modelo, em
 *         OUTRA chave, e as duas competem: vale a primeira resposta valida.
 */
export function montarFila(chaves, modelos, inicio, intercalar) {
  const n = chaves.length;
  const fila = [];
  if (intercalar) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < modelos.length; j++) {
        const idx = (inicio + i + j) % n;
        fila.push({ modelo: modelos[j], chave: chaves[idx], idx });
      }
    }
    // remove repeticao exata (mesma chave+modelo)
    const vistos = new Set();
    return fila.filter((c) => { const k = marca(c.chave, c.modelo); if (vistos.has(k)) return false; vistos.add(k); return true; });
  }
  for (const modelo of modelos) {
    for (let i = 0; i < n; i++) {
      const idx = (inicio + i) % n;
      fila.push({ modelo, chave: chaves[idx], idx });
    }
  }
  return fila;
}

/**
 * Motor: dispara as tentativas ESCALONADAS. Se a atual nao respondeu em hedgeMs,
 * a proxima parte sem cancelar a anterior e vale a primeira resposta valida.
 * Serial, uma chave travada comia o orcamento todo e o maxDuration da Vercel
 * matava a funcao. Erro de uma tentativa dispara a proxima na hora. Chave no
 * limite descansa; chave recusada sai da fila.
 */
function executar({ mensagens, temperatura, maxTokens, json, tetoTotalMs, hedgeMs, intercalar }) {
  const chaves = listaChavesSensenova();
  const fila = montarFila(chaves, listaModelos(!json), ponteiro, intercalar);
  const prazo = Date.now() + tetoTotalMs;
  const pedido = { mensagens, temperatura, maxTokens, json };

  return new Promise((resolve, reject) => {
    let proximo = 0;
    let emVoo = 0;
    let encerrado = false;
    let ultimoErro = null;
    let relogioEscalonado = null;
    const controladores = new Set();   // pra cancelar as perdedoras quando uma vencer

    const falhar = () => {
      encerrado = true;
      clearTimeout(relogioEscalonado);
      reject(ultimoErro || new Error("todas as chaves e modelos da SenseNova estao em descanso"));
    };

    const lancar = () => {
      if (encerrado) return;
      while (proximo < fila.length &&
             (invalidas.has(fila[proximo].chave) || emDescanso(fila[proximo].chave, fila[proximo].modelo))) proximo++;

      const restante = prazo - Date.now();
      if (proximo >= fila.length || restante < MIN_PARA_TENTAR_MS) {
        if (!emVoo) falhar();   // com tentativa em voo, ela ainda pode resolver
        return;
      }

      const c = fila[proximo++];
      emVoo++;
      const controlador = new AbortController();
      controladores.add(controlador);
      umaChamada(c.chave, c.modelo, pedido, restante, controlador).then((valor) => {
        if (encerrado) return;
        encerrado = true;
        clearTimeout(relogioEscalonado);
        // quem perdeu a corrida nao precisa gastar token nem segurar a funcao
        for (const outro of controladores) if (outro !== controlador) outro.abort();
        ponteiro = c.idx + 1;
        resolve({ valor, modelo: c.modelo, chave: c.idx + 1, totalChaves: chaves.length });
      }).catch((err) => {
        emVoo--;
        if (encerrado) return;   // perdedora cancelada: nao e erro, nao polui o log
        ultimoErro = err;
        if (err.limiteAtingido) {
          descanso.set(marca(c.chave, c.modelo), Date.now() + DESCANSO_LIMITE_MS);
          console.warn("[sensenova] chave " + (c.idx + 1) + "/" + chaves.length + " no limite em " + c.modelo + ".");
        } else if (err.chaveRuim) {
          invalidas.add(c.chave);
          console.error("[sensenova] chave " + (c.idx + 1) + "/" + chaves.length + " recusada. Ignorando ela.");
        } else {
          console.warn("[sensenova] " + c.modelo + " falhou: " + (err.name === "AbortError" ? "timeout" : err.message));
        }
        lancar();   // substituta imediata
      });

      clearTimeout(relogioEscalonado);
      relogioEscalonado = setTimeout(lancar, hedgeMs);
    };

    lancar();
  });
}

/**
 * Compatibilidade com o modulo Trabalho: um prompt so, JSON de volta.
 * @returns {Promise<{json:object, modelo:string}>}
 */
export async function chamarSensenova(prompt, maxTokens = 2000, tetoTotalMs = TETO_TOTAL_PADRAO_MS) {
  const r = await executar({
    mensagens: montarMensagens(null, prompt, []),
    temperatura: 0.2, maxTokens, json: true,
    tetoTotalMs, hedgeMs: HEDGE_JSON_MS, intercalar: false,
  });
  return { json: r.valor, modelo: r.modelo };
}

/**
 * JSON com system e historico. Mesmo formato de retorno do chatJSONDetalhado
 * da Groq, pra ser trocavel.
 * @param {object} [o] { mensagens, temperatura, maxTokens, tetoMs }
 * @returns {Promise<{dados:object, meta:object}>}
 */
export async function chamarSensenovaJSON(sistema, prompt, o = {}) {
  const r = await executar({
    mensagens: montarMensagens(sistema, prompt, o.mensagens),
    temperatura: o.temperatura ?? 0.2, maxTokens: o.maxTokens || 1500, json: true,
    tetoTotalMs: o.tetoMs || TETO_TOTAL_PADRAO_MS, hedgeMs: HEDGE_JSON_MS, intercalar: false,
  });
  return { dados: r.valor, meta: { provedor: "sensenova", modelo: r.modelo, chave: r.chave, totalChaves: r.totalChaves } };
}

/**
 * Texto livre (a fala da conversa). Tentativas intercaladas entre os dois
 * modelos, o flash na frente.
 * @param {object} [o] { mensagens, temperatura, maxTokens, tetoMs }
 * @returns {Promise<{dados:string, meta:object}>}
 */
export async function chamarSensenovaTexto(sistema, prompt, o = {}) {
  const r = await executar({
    mensagens: montarMensagens(sistema, prompt, o.mensagens),
    temperatura: o.temperatura ?? 0.7, maxTokens: o.maxTokens || 3000, json: false,
    tetoTotalMs: o.tetoMs || TETO_TOTAL_PADRAO_MS, hedgeMs: HEDGE_TEXTO_MS, intercalar: true,
  });
  return { dados: r.valor, meta: { provedor: "sensenova", modelo: r.modelo, chave: r.chave, totalChaves: r.totalChaves } };
}
