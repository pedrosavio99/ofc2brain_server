/**
 * DIARIO: perguntas simples sobre o dia, pra capturar o que voce esquece de
 * anotar, e no fim ate 3 notas detalhadas que VOCE aprova antes de entrarem
 * na base.
 *
 *   GET  /api/diario?dia=        turnos, notas e dias anteriores sem fechar
 *   POST /api/diario/responder   { texto, dia }
 *   POST /api/diario/encerrar    { dia }
 *   POST /api/diario/nota        { dia, id, acao: guardar|descartar, texto?, data? }
 */
import * as banco from "./banco.mjs";
import { ErroHttp } from "./banco.mjs";
import { buscarDiario, criarDiario, turnosDoDiario } from "./diario-banco.mjs";
import {
  MAX_NOTAS, JANELA_DIAS, diaDoDiario, somarDias, dataBr, diaValido, dataDoFato,
  sanearNotas, blocoDoDia, estadoDoDia,
} from "./diario-regras.mjs";
import { jsonComReserva, comTeto } from "./llm.mjs";
import { gerarJSONDetalhado, temGemini } from "../../../src/geminiClient.js";
import { chamarSensenovaJSON } from "../../../src/sensenovaClient.js";
import { chatJSONDetalhado } from "../../../src/groqClient.js";
import { criarIdeiaAutomaticamente } from "../../../src/ideasService.js";

export const PERGUNTA_INICIAL = "Como foi o seu dia? Conta do jeito que vier: o que fez, quem viu, o que ficou na cabeça.";

const SEGUIR = [
  "Teve alguma conversa ou pessoa que marcou o dia?",
  "E como você estava: sono, corpo, humor?",
  "Alguma coisa pequena que você acha que vai esquecer até semana que vem?",
  "Ficou alguma decisão, ideia ou pendência no ar?",
];

const SISTEMA_PERGUNTA = `Você conduz o diário de uma pessoa. O objetivo é registrar o que aconteceu na vida dela e que ela costuma esquecer de anotar.
Responda à última mensagem com no máximo uma frase curta de reação e UMA pergunta simples e concreta.
Prefira puxar o que ficou vago (quem, onde, o que foi dito, como terminou, como ela se sentiu). Se o assunto já está claro, pergunte sobre outra parte do dia (pessoas, corpo e sono, humor, decisões, pequenas coisas).
Não aconselhe, não interprete, não repita pergunta já feita. Português do Brasil falado, sem travessão.
Responda SOMENTE com JSON: {"mensagem": "..."}`;

const sistemaNotas = (dia, vagas) => `Você transforma o diário de um dia em notas para a base pessoal da pessoa. O dia do diário é ${dia}.
Escolha no máximo ${vagas} nota(s), só o que vale lembrar daqui a meses: acontecimentos, pessoas, decisões, estado físico e emocional, coisas que começaram ou terminaram. Junte o que é do mesmo assunto. Lista vazia só quando as falas não têm fato nenhum (só cumprimento ou "nada demais").
Cada nota:
- primeira pessoa, reunindo TODOS os detalhes que a pessoa deu sobre o assunto: nomes, lugares, horários, o que foi dito, causa, como terminou
- REGRA MAIS IMPORTANTE: cada frase precisa ter apoio direto numa fala dela. Sentimento, opinião, reação, clima, ambiente, intenção e consequência só entram se ela disse com palavras. Se ela falou pouco sobre o assunto, a nota tem uma ou duas frases, e está certo assim
- ERRADO: a fala é "almocei com Fulano, ele vai se mudar" e a nota diz "fiquei surpreso" ou "a conversa foi pesada". CERTO: "Almocei com Fulano. Ele contou que vai se mudar."
- troque "hoje", "ontem", "semana passada" por datas (dd/mm/aaaa) ou descrições que façam sentido fora de hoje; não comece a nota com a data do próprio diário
- "data" é o dia em que o fato aconteceu (AAAA-MM-DD); se ela não indicar outro, ${dia}
As perguntas do diário são só contexto: nada que aparece apenas nelas é fato.
Responda SOMENTE com JSON: {"notas": [{"texto": "...", "data": "AAAA-MM-DD"}]}`;

/* Qualidade primeiro: Gemini, SenseNova e a Groq por ultimo. Os tetos somam
   menos que os 60s da funcao na Vercel. */
async function perguntarModelo(sistema, prompt, maxTokens, temperatura) {
  if (temGemini()) {
    try {
      return (await comTeto(gerarJSONDetalhado(sistema, prompt, { temperatura, maxTokens, pensamento: "LOW" }), 25000, "gemini")).dados;
    } catch (e) { console.warn("[diario] gemini falhou: " + String(e.message).slice(0, 140)); }
  }
  try {
    return (await chamarSensenovaJSON(sistema, prompt, { temperatura, maxTokens, tetoMs: 20000 })).dados;
  } catch (e) { console.warn("[diario] sensenova falhou: " + String(e.message).slice(0, 140)); }
  return (await comTeto(chatJSONDetalhado(sistema, prompt, { temperatura, maxTokens }), 10000, "groq")).dados;
}

const transcricao = (turnos) => turnos
  .filter((t) => !(t.meta && t.meta.diario))
  .map((t) => `${t.papel === "pessoa" ? "PESSOA" : "PERGUNTA"}: ${t.texto}`)
  .join("\n")
  .slice(-24000);

async function carregar(dia) {
  const conversa = await buscarDiario(dia);
  return { conversa, turnos: conversa ? await turnosDoDiario(conversa.id) : [] };
}

/** Dias anteriores que ficaram sem encerrar ou sem escolher as notas. */
async function atrasados(hoje) {
  const dias = Array.from({ length: JANELA_DIAS }, (_, i) => somarDias(hoje, -(i + 1)));
  const estados = await Promise.all(dias.map(async (d) => ({ dia: d, estado: estadoDoDia((await carregar(d)).turnos) })));
  return estados.filter((e) => e.estado === "aberto" || e.estado === "escolhendo");
}

async function ver(dia, hoje) {
  const [{ turnos }, atras] = await Promise.all([carregar(dia), atrasados(hoje)]);
  const bloco = blocoDoDia(turnos);
  return {
    dia, hoje,
    pergunta: PERGUNTA_INICIAL,
    estado: estadoDoDia(turnos),
    turnos: turnos.filter((t) => !(t.meta && t.meta.diario)).map((t) => ({ papel: t.papel, texto: t.texto })),
    notas: bloco ? bloco.candidatas : [],
    atrasados: atras.filter((a) => a.dia !== dia),
  };
}

async function responder(dia, texto) {
  let { conversa, turnos } = await carregar(dia);
  if (!conversa) conversa = await criarDiario(dia);
  let ordem = turnos.length ? turnos[turnos.length - 1].ordem : 0;

  const gravar = async (papel, conteudo) => {
    const { turno } = await banco.inserirTurno({ conversaId: conversa.id, ordem: ++ordem, papel, texto: conteudo, meta: { modo: "diario" } });
    turnos.push(turno);
  };
  if (!turnos.length) await gravar("cerebro", PERGUNTA_INICIAL);
  await gravar("pessoa", texto);

  let mensagem = "";
  try {
    const dados = await perguntarModelo(SISTEMA_PERGUNTA, transcricao(turnos), 2048, 0.6);
    mensagem = String((dados && dados.mensagem) || "").trim().slice(0, 600);
  } catch (e) { console.warn("[diario] sem modelo pra pergunta: " + String(e.message).slice(0, 140)); }
  // o que voce contou ja esta salvo: sem modelo, a conversa segue com pergunta fixa
  if (!mensagem) mensagem = SEGUIR[turnos.filter((t) => t.papel === "pessoa").length % SEGUIR.length];
  await gravar("cerebro", mensagem);
  return { mensagem };
}

async function encerrar(dia) {
  const { conversa, turnos } = await carregar(dia);
  if (!turnos.some((t) => t.papel === "pessoa")) throw new ErroHttp(400, "Conte alguma coisa do dia antes de encerrar.");

  const bloco = blocoDoDia(turnos);
  const decididas = bloco ? bloco.candidatas.filter((c) => c.status !== "pendente") : [];
  if (estadoDoDia(turnos) !== "aberto") return { notas: bloco.candidatas };

  const guardadas = decididas.filter((c) => c.status === "guardada");
  const vagas = MAX_NOTAS - guardadas.length;
  let novas = [];
  if (vagas > 0) {
    const jaGuardado = guardadas.length
      ? "\n\nJÁ VIRARAM NOTA (não repita):\n" + guardadas.map((c) => "- " + c.texto).join("\n")
      : "";
    let dados;
    try {
      const pedir = () => perguntarModelo(sistemaNotas(dia, vagas), transcricao(turnos) + jaGuardado, 8192, 0.1);
      dados = await pedir();
      // o modelo leve as vezes devolve lista vazia num dia cheio: uma segunda chance
      const contado = turnos.filter((t) => t.papel === "pessoa").reduce((n, t) => n + t.texto.length, 0);
      if (!guardadas.length && contado > 150 && !sanearNotas(dados, dia, vagas).length) dados = await pedir();
    } catch (e) {
      console.warn("[diario] sem modelo pras notas: " + String(e.message).slice(0, 200));
      throw new ErroHttp(503, "Os modelos estão indisponíveis agora. O que você contou está salvo, tente encerrar de novo daqui a pouco.");
    }
    novas = sanearNotas(dados, dia, vagas);
  }

  const candidatas = [...decididas, ...novas];
  const ultima = turnos[turnos.length - 1].ordem;
  await banco.inserirTurno({
    conversaId: conversa.id, ordem: ultima + 1, papel: "cerebro",
    texto: `Separei ${novas.length} nota(s) do dia ${dataBr(dia)}.`,
    meta: { modo: "diario", diario: { candidatas } },
  });
  return { notas: candidatas };
}

async function decidir(dia, { id, acao, texto, data }) {
  if (acao !== "guardar" && acao !== "descartar") throw new ErroHttp(400, "Ação inválida.");
  const { conversa, turnos } = await carregar(dia);
  const bloco = blocoDoDia(turnos);
  const nota = bloco && bloco.candidatas.find((c) => c.id === id);
  if (!nota) throw new ErroHttp(404, "Nota não encontrada.");
  if (nota.status !== "pendente") return { nota };

  if (acao === "descartar") {
    nota.status = "descartada";
  } else {
    nota.texto = String(texto || nota.texto).trim().slice(0, 2000);
    nota.data = dataDoFato(data || nota.data, dia);
    /* criado_em = dia do fato: e por ele que "o que aconteceu semana passada"
       filtra. No proprio dia mantem a hora real. */
    const ideia = await criarIdeiaAutomaticamente(`Diário de ${dataBr(nota.data)}. ${nota.texto}`, {
      criadoEm: nota.data === diaDoDiario() ? null : `${nota.data}T12:00:00-03:00`,
      tagsExtras: ["diario"],
      tipo: "ideia",
      analisar: async (sistema, prompt) => (await jsonComReserva(sistema, prompt, {
        raciocinio: "low", tetoGroqMs: 20000, tetoReservaMs: 25000,
      })).dados,
    });
    nota.status = "guardada";
    nota.ideia_id = ideia.id;
  }
  await banco.mesclarMetaTurno(conversa.id, bloco.ordem, { diario: { candidatas: bloco.candidatas } });
  return { nota };
}

/** Rotas /diario*. Devolve undefined se a rota nao e daqui. */
export async function rotearDiario(metodo, rota, url, corpo) {
  if (rota !== "/diario" && !rota.startsWith("/diario/")) return undefined;
  const hoje = diaDoDiario();
  const dia = diaValido(metodo === "GET" ? url.searchParams.get("dia") : corpo.dia, hoje);

  if (metodo === "GET" && rota === "/diario") return ver(dia, hoje);
  if (metodo === "POST" && rota === "/diario/responder") {
    const texto = String(corpo.texto || "").trim().slice(0, 6000);
    if (!texto) throw new ErroHttp(400, "Texto vazio.");
    return responder(dia, texto);
  }
  if (metodo === "POST" && rota === "/diario/encerrar") return encerrar(dia);
  if (metodo === "POST" && rota === "/diario/nota") return decidir(dia, corpo);
  return undefined;
}
