/**
 * Regras PURAS do Diario (submodulo da Conversa): que dia e, quantas notas
 * cabem, o que o modelo devolveu que presta e em que pe esta a meta do dia.
 */
const FUSO_MIN = Number(process.env.FUSO_MINUTOS ?? -180); // America/Sao_Paulo
const DIA_MS = 86400000;

export const MAX_NOTAS = 3;
/* Antes das 4h da manha voce ainda esta contando o dia anterior. */
export const VIRADA_H = 4;
/* Ate quantos dias atras da pra fechar um diario esquecido ou datar um fato. */
export const JANELA_DIAS = 7;
export const JANELA_FATO_DIAS = 30;

export function diaDoDiario(agora = new Date()) {
  return new Date(agora.getTime() + FUSO_MIN * 60000 - VIRADA_H * 3600000).toISOString().slice(0, 10);
}

export const somarDias = (dia, n) =>
  new Date(Date.parse(dia + "T12:00:00Z") + n * DIA_MS).toISOString().slice(0, 10);

export const dataBr = (dia) => dia.split("-").reverse().join("/");

export const tituloDoDia = (dia) => "Diário " + dia;

/** Dia pedido pela tela: so dentro da janela. Fora disso, hoje. */
export function diaValido(pedido, hoje) {
  const d = String(pedido || "");
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= hoje && d >= somarDias(hoje, -JANELA_DIAS) ? d : hoje;
}

/** Data do acontecimento. Invalida, futura ou velha demais vira o dia do diario. */
export function dataDoFato(data, dia) {
  const d = String(data || "");
  const real = /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + "T12:00:00Z")) && somarDias(d, 0) === d;
  return real && d <= dia && d >= somarDias(dia, -JANELA_FATO_DIAS) ? d : dia;
}

/** O que o modelo devolveu -> candidatas limpas, no maximo `vagas`. */
export function sanearNotas(dados, dia, vagas = MAX_NOTAS) {
  const lista = Array.isArray(dados && dados.notas) ? dados.notas : [];
  return lista
    .map((n) => ({
      texto: String((n && n.texto) || "").trim().slice(0, 2000),
      data: dataDoFato(n && n.data, dia),
    }))
    .filter((n) => n.texto.length >= 20)
    .slice(0, Math.max(0, Math.min(vagas, MAX_NOTAS)))
    .map((n, i) => ({ id: `${dia}-${Date.now().toString(36)}-${i}`, ...n, status: "pendente" }));
}

/** Ultimo bloco de notas gravado nos turnos do dia (ou null). */
export function blocoDoDia(turnos) {
  for (let i = turnos.length - 1; i >= 0; i--) {
    const b = turnos[i].meta && turnos[i].meta.diario;
    if (b && Array.isArray(b.candidatas)) return { ...b, ordem: turnos[i].ordem };
  }
  return null;
}

/**
 * "vazio"     nada contado
 * "aberto"    contou coisa que ainda nao virou nota
 * "escolhendo" notas separadas, esperando voce decidir
 * "fechado"   tudo decidido
 */
export function estadoDoDia(turnos) {
  const bloco = blocoDoDia(turnos);
  const desde = bloco ? bloco.ordem : 0;
  if (turnos.some((t) => t.papel === "pessoa" && t.ordem > desde)) return "aberto";
  if (!bloco) return "vazio";
  return bloco.candidatas.some((c) => c.status === "pendente") ? "escolhendo" : "fechado";
}

export function metaDoEstado(estado) {
  const base = { titulo: "Diário", link: "/conversa/diario" };
  if (estado === "fechado") return { ...base, estado: "feita", detalhe: "Dia registrado" };
  if (estado === "escolhendo") return { ...base, estado: "andamento", detalhe: "Falta escolher as notas" };
  if (estado === "aberto") return { ...base, estado: "andamento", detalhe: "Falta encerrar o dia" };
  return { ...base, estado: "pendente", detalhe: "Como foi o seu dia?" };
}
