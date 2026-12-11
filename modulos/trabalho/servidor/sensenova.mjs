/**
 * Modulo TRABALHO - reserva SenseNova.
 *
 * Entra quando a Groq nao consegue responder (limite, contexto grande demais,
 * 4xx/5xx, timeout). Tres chaves em rodizio, dois modelos em cascata.
 *
 * CHAVES HARDCODED DE PROPOSITO: pedido explicito do dono, em emergencia,
 * enquanto nao da para colocar nas variaveis de ambiente. Quando der, e so
 * mover para SENSENOVA_API_KEYS (separadas por virgula), que tem prioridade
 * sobre a lista abaixo. Nao copie este arquivo para repositorio publico.
 *
 * Fatos medidos na API (token.sensenova.ai):
 *   - endpoint OpenAI-compativel em /v1/chat/completions;
 *   - os dois modelos RACIOCINAM: o "reasoning" consome max_tokens antes do
 *     "content". Por isso o teto aqui e generoso e response_format json_object
 *     e obrigatorio (sem ele o content veio vazio);
 *   - contexto de 262k tokens, entao nao precisa encolher o prompt;
 *   - 429 "inference exceeds tpm/rpm limit" sem retry-after.
 *
 * Env opcional: SENSENOVA_API_KEYS, SENSENOVA_BASE_URL, SENSENOVA_MODELS.
 */
const CHAVES_EMBUTIDAS = [
  "sk-9iNOC3iXpcte4AghvUDvlvzn8NxjjHrP",
  "sk-uHRfevRPGEvJUQlsF1GssqADDqomn5Zu",
  "sk-XWAHYhFnoEnBxPzoV1XalEYbKWCMEcPT",
];

// flash-lite primeiro: nas 3 chaves respondeu sempre em 6 a 7s. O flash e mais forte,
// mas oscilou de 17s a travado alem de 60s, o que estoura o maxDuration da Vercel.
const MODELOS_PADRAO = ["sensenova-6.8-flash-lite", "sensenova-6.8-flash"];
const FOLGA_RACIOCINIO = 8000;      // tokens extras para o modelo pensar antes de responder
// Medido: flash-lite 6 a 7s, flash 17s ou travado. Tudo cabe no maxDuration de 60s
// da Vercel (ver vercel.json) porque o teto total vem do chamador.
const TIMEOUT_TENTATIVA_MS = 35000;
const HEDGE_MS = 9000;              // sem resposta ate aqui, a proxima chave parte em paralelo
const TETO_TOTAL_PADRAO_MS = 40000; // quem chama passa o que sobrou do orcamento
const DESCANSO_LIMITE_MS = 20000;

const descanso = new Map();   // "chave|modelo" -> quando libera
const invalidas = new Set();  // chaves que a API recusou (401/403)
let ponteiro = 0;

const base = () => (process.env.SENSENOVA_BASE_URL || "https://token.sensenova.ai/v1").replace(/\/+$/, "");

function listaChaves() {
  const doEnv = (process.env.SENSENOVA_API_KEYS || "").split(",").map((c) => c.trim()).filter(Boolean);
  return doEnv.length ? doEnv : CHAVES_EMBUTIDAS;
}

function listaModelos() {
  const doEnv = (process.env.SENSENOVA_MODELS || "").split(",").map((m) => m.trim()).filter(Boolean);
  return doEnv.length ? doEnv : MODELOS_PADRAO;
}

export const quantasChavesSensenova = () => listaChaves().length;
export const modelosSensenova = () => listaModelos();

const marca = (chave, modelo) => chave + "|" + modelo;

function emDescanso(chave, modelo) {
  const ate = descanso.get(marca(chave, modelo));
  if (!ate) return false;
  if (Date.now() >= ate) { descanso.delete(marca(chave, modelo)); return false; }
  return true;
}

function extrairJson(texto) {
  const limpo = String(texto || "").replace(/```json/gi, "").replace(/```/g, "").trim();
  const inicio = limpo.indexOf("{");
  const fim = limpo.lastIndexOf("}");
  if (inicio === -1 || fim === -1) return null;
  try { return JSON.parse(limpo.slice(inicio, fim + 1)); } catch { return null; }
}

async function umaChamada(chave, modelo, prompt, maxTokens, limiteMs) {
  const controlador = new AbortController();
  const relogio = setTimeout(() => controlador.abort(), Math.min(TIMEOUT_TENTATIVA_MS, limiteMs));
  try {
    const res = await fetch(base() + "/chat/completions", {
      method: "POST",
      signal: controlador.signal,
      headers: { Authorization: "Bearer " + chave, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: modelo,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.2,
        max_tokens: maxTokens + FOLGA_RACIOCINIO,
        response_format: { type: "json_object" },
      }),
    });

    if (!res.ok) {
      const corpo = await res.text();
      const erro = new Error("HTTP " + res.status + " " + corpo.slice(0, 160));
      if (res.status === 429 || res.status === 503) erro.limiteAtingido = true;
      if (res.status === 401 || res.status === 403) erro.chaveRuim = true;
      throw erro;
    }

    const dados = await res.json();
    const escolha = dados?.choices?.[0];
    const json = extrairJson(escolha?.message?.content);
    if (!json) {
      const motivo = escolha?.finish_reason === "length" ? "raciocinio estourou o limite de tokens" : "resposta fora do formato pedido";
      throw new Error(motivo);
    }
    return json;
  } finally {
    clearTimeout(relogio);
  }
}

/**
 * Fila de candidatos: o melhor modelo primeiro e, dentro de cada um, as chaves
 * em rodizio. As tentativas sao ESCALONADAS: se a atual nao respondeu em
 * HEDGE_MS, a proxima ja parte sem cancelar a anterior, e vale a primeira
 * resposta valida. Serial, uma chave travada comia o orcamento todo e o
 * maxDuration da Vercel matava a funcao antes da heuristica de reserva.
 * Erro de uma tentativa dispara a proxima na hora. Chave no limite descansa;
 * chave recusada sai da fila.
 * @returns {Promise<{json:object, modelo:string}>}
 */
export function chamarSensenova(prompt, maxTokens = 2000, tetoTotalMs = TETO_TOTAL_PADRAO_MS) {
  const chaves = listaChaves();
  const fila = [];
  for (const modelo of listaModelos()) {
    for (let i = 0; i < chaves.length; i++) {
      const idx = (ponteiro + i) % chaves.length;
      fila.push({ modelo, chave: chaves[idx], idx });
    }
  }

  const prazo = Date.now() + tetoTotalMs;

  return new Promise((resolve, reject) => {
    let proximo = 0;
    let emVoo = 0;
    let encerrado = false;
    let ultimoErro = null;
    let relogioEscalonado = null;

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
      if (proximo >= fila.length || restante < 4000) {
        if (!emVoo) falhar();   // com tentativa em voo, ela ainda pode resolver
        return;
      }

      const c = fila[proximo++];
      emVoo++;
      umaChamada(c.chave, c.modelo, prompt, maxTokens, restante).then((json) => {
        if (encerrado) return;
        encerrado = true;
        clearTimeout(relogioEscalonado);
        ponteiro = c.idx + 1;
        resolve({ json, modelo: c.modelo });
      }).catch((err) => {
        emVoo--;
        ultimoErro = err;
        if (err.limiteAtingido) {
          descanso.set(marca(c.chave, c.modelo), Date.now() + DESCANSO_LIMITE_MS);
          console.warn("[trabalho] SenseNova chave " + (c.idx + 1) + "/" + chaves.length + " no limite em " + c.modelo + ".");
        } else if (err.chaveRuim) {
          invalidas.add(c.chave);
          console.error("[trabalho] SenseNova chave " + (c.idx + 1) + "/" + chaves.length + " recusada. Ignorando ela.");
        } else {
          console.warn("[trabalho] SenseNova " + c.modelo + " falhou: " + err.message);
        }
        lancar();   // substituta imediata
      });

      clearTimeout(relogioEscalonado);
      relogioEscalonado = setTimeout(lancar, HEDGE_MS);
    };

    lancar();
  });
}
