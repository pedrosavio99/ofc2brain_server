/**
 * LLM com RESERVA para o modulo CONVERSA.
 *
 * Problema: a Groq (e as vezes o Gemini) estoura cota de tokens. Antes, cada
 * etapa que dependia dela degradava em silencio: o planejador virava heuristica
 * (modo e reescrita de busca piores), o rerank virava corte relativo, a
 * memorizacao nao gravava nada, as sugestoes viravam heuristica, a destilacao
 * da alma estourava. Agora todas caem na SenseNova antes de degradar.
 *
 * Contrato igual ao do groqClient ({dados, meta}), entao o chamador troca so
 * o import. meta.provedor diz quem respondeu e meta.reserva=true marca queda.
 *
 * Tempo: cada etapa tem dois tetos separados. tetoGroqMs (quanto esperar a
 * Groq antes de desistir) e tetoReservaMs (quanto a SenseNova pode levar). Quem
 * chama escolhe conforme a latencia que a etapa aguenta.
 *
 * NAO usar na camada /rapida: ela existe pra segurar a conversa por segundos,
 * e a SenseNova leva 6 a 13s (raciocina antes de responder), o mesmo tempo da
 * resposta de verdade.
 */
import { chatJSONDetalhado } from "../../../src/groqClient.js";
import { chamarSensenovaJSON } from "../../../src/sensenovaClient.js";

const TETO_RESERVA_PADRAO_MS = 15000;

/** Corre a promessa contra um relogio. 0/undefined = sem teto. */
export function comTeto(promessa, ms, rotulo) {
  if (!ms) return promessa;
  let relogio;
  const prazo = new Promise((_, rej) => {
    relogio = setTimeout(() => rej(new Error(`${rotulo} sem resposta em ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([promessa, prazo]).finally(() => clearTimeout(relogio));
}

/** Uma linha so, sem quebrar o log. Pura. */
const curto = (e) => String((e && e.message) || e || "erro").replace(/\s+/g, " ").slice(0, 140);

/**
 * JSON: tenta a Groq; se falhar por QUALQUER motivo (cota, 5xx, timeout, JSON
 * torto), tenta a SenseNova. So lanca se as duas falharem.
 * @param {string} sistema
 * @param {string} prompt
 * @param {object} [opcoes] as do chatJSONDetalhado, mais:
 *        tetoGroqMs     espera maxima pela Groq (padrao: sem teto, como antes)
 *        tetoReservaMs  espera maxima pela SenseNova (padrao 15s)
 *        maxTokensReserva  teto de saida na SenseNova (padrao: maxTokens ou 1500)
 * @returns {Promise<{dados:any, meta:object}>}
 */
export async function jsonComReserva(sistema, prompt, opcoes = {}) {
  const { tetoGroqMs = 0, tetoReservaMs = TETO_RESERVA_PADRAO_MS, maxTokensReserva, ...paraGroq } = opcoes;
  let erroGroq;
  try {
    return await comTeto(chatJSONDetalhado(sistema, prompt, paraGroq), tetoGroqMs, "groq");
  } catch (e) {
    erroGroq = e;
    console.warn("[conversa] groq falhou, tentando a SenseNova: " + curto(e));
  }
  try {
    const r = await chamarSensenovaJSON(sistema, prompt, {
      mensagens: paraGroq.mensagens,
      temperatura: paraGroq.temperatura,
      maxTokens: maxTokensReserva || paraGroq.maxTokens || 1500,
      tetoMs: tetoReservaMs,
    });
    return { dados: r.dados, meta: { ...r.meta, reserva: true, motivo_reserva: curto(erroGroq) } };
  } catch (e2) {
    const erro = new Error(`Groq: ${curto(erroGroq)} | SenseNova: ${curto(e2)}`);
    erro.groq = erroGroq; erro.sensenova = e2;
    throw erro;
  }
}
