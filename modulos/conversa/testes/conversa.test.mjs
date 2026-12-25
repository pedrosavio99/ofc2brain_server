/**
 * Testes das partes PURAS do modulo CONVERSA (sem rede, sem banco).
 * Rodar: npm test
 *
 * Testam o que decide comportamento: risco de vida, escolha de modo, validacao
 * do que vem de um LLM, fusao de busca, corte de evidencia, regras de memoria.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { diaDoDiario, sanearNotas, diaValido, estadoDoDia, metaDoEstado } from "../servidor/diario-regras.mjs";
import { ehPublico } from "../../../src/acesso.js";

import { detectarCrise, transicao, instrucaoDoModo, resolverModo, ehSensivel, tokensDoTurno, MODOS } from "../servidor/modos.mjs";
import { planoPorHeuristica, sanearPlano, aplicarRegrasFixas, ultimoModo, resumirHistorico } from "../servidor/planejador.mjs";
import { sanearArgs, descreverParaPlanejador, NOMES_FERRAMENTAS } from "../servidor/ferramentas-spec.mjs";
import { montarTsQuery, fundirConsultas, separarSemRerank, separarComRerank, lerRerank, decidirSeparacao } from "../servidor/busca.mjs";
import { cortarEmLinhas, montarEvidencia, fraseDoPlano } from "../servidor/evidencia.mjs";
import { sanearCandidatos, sanearDecisoes } from "../servidor/memoria.mjs";
import { limparResposta, historicoParaMensagens, montarPromptTurno, blocoDeMemorias } from "../servidor/resposta.mjs";

/* ------------------------------------------------------------------ crise */

test("crise: frases de risco real disparam", () => {
  for (const t of [
    "eu quero me matar", "queria morrer", "não aguento mais viver", "tô pensando em suicídio",
    "vontade de me machucar", "acho que o mundo seria melhor sem mim", "queria dormir e não acordar",
    "PENSEI EM ACABAR COM TUDO", "ninguém sentiria minha falta",
    "não aguento mais, queria sumir", "queria sumir, não aguento mais nada",
  ]) assert.equal(detectarCrise(t), true, t);
});

test("crise: expressões comuns NÃO disparam", () => {
  for (const t of [
    "tô morrendo de rir", "morri de vergonha", "vou matar a saudade", "to morto de cansaço",
    "esse bug me mata", "quero morrer de fome, cadê o almoço", "matei o treino hoje", "mataram o projeto",
    "como faço pra matar um processo no linux", "queria sumir da internet por uns dias", "não aguento mais esse trânsito", "",
  ]) assert.equal(detectarCrise(t), false, t);
});

/* ------------------------------------------------------------------ modos */

test("modos: todos têm instrução, tamanho e pensamento válidos", () => {
  for (const m of Object.values(MODOS)) {
    assert.ok(m.instrucao.length > 30, m.id);
    assert.ok(["LOW", "MEDIUM", "HIGH"].includes(m.pensamento), m.id);
    assert.ok(tokensDoTurno(m.id, null) >= 2048, m.id);
  }
});

test("modos: desabafo, reflexão e crise são sensíveis; técnico e papo não", () => {
  assert.equal(ehSensivel("escuta"), true);
  assert.equal(ehSensivel("reflexao"), true);
  assert.equal(ehSensivel("crise"), true);
  assert.equal(ehSensivel("tecnico"), false);
  assert.equal(ehSensivel("parceiro"), false);
});

test("modos: o modo de escuta proíbe aconselhar e o de crise cita CVV", () => {
  assert.match(MODOS.escuta.instrucao, /NÃO aconselhe/);
  assert.match(MODOS.crise.instrucao, /188/);
  assert.match(MODOS.crise.instrucao, /SAMU 192/);
});

test("transição: depois de desabafo, pergunta técnica ganha ponte; sem troca, nada", () => {
  assert.match(transicao({ anterior: "escuta", atual: "tecnico", cargaAnterior: 2 }), /pesada/);
  assert.match(transicao({ anterior: "tecnico", atual: "escuta" }), /Largue o tom técnico/);
  assert.match(transicao({ anterior: "crise", atual: "parceiro" }), /risco/);
  assert.equal(transicao({ anterior: "tecnico", atual: "tecnico" }), "");
  assert.equal(transicao({ anterior: null, atual: "tecnico" }), "");
  assert.equal(transicao({ anterior: "inexistente", atual: "tecnico" }), "");
});

test("instrucaoDoModo: inclui papel, toque secundário, ponte e tamanho; crise nunca é secundário", () => {
  const t = instrucaoDoModo({ modo: "escuta", secundario: "parceiro", tamanho: "curta", ponte: "ponte x" });
  assert.match(t, /modo: escuta/);
  assert.match(t, /toque de "parceiro"/);
  assert.match(t, /Transição: ponte x/);
  assert.match(t, /Tamanho:/);
  assert.doesNotMatch(instrucaoDoModo({ modo: "escuta", secundario: "crise" }), /toque de "crise"/);
  assert.equal(resolverModo("lixo").id, "pensar_junto");
});

/* ------------------------------------------------------------- planejador */

test("heurística: escolhe modo pelo tipo de mensagem", () => {
  assert.equal(planoPorHeuristica("tô muito cansado e sem forças").modo, "escuta");
  assert.equal(planoPorHeuristica("por que eu sempre me sabotei nos relacionamentos").modo, "reflexao");
  assert.equal(planoPorHeuristica("como faço pra corrigir esse erro de sql no supabase").modo, "tecnico");
  assert.equal(planoPorHeuristica("escreva um email pro cliente").modo, "execucao");
  assert.equal(planoPorHeuristica("e aí mano, blz?").modo, "parceiro");
  assert.equal(planoPorHeuristica("como estou indo na evolução dos treinos").modo, "analise");
});

test("heurística: só liga as fontes que a mensagem toca", () => {
  const nomes = (t) => planoPorHeuristica(t).ferramentas.map((f) => f.nome);
  assert.ok(nomes("treinei hoje na academia").includes("ver_treinos"));
  assert.ok(nomes("quantas calorias eu comi").includes("ver_refeicoes"));
  assert.ok(!nomes("me ajuda com uma ideia de app").includes("ver_treinos"));
  assert.ok(!nomes("me ajuda com uma ideia de app").includes("ver_refeicoes"));
});

test("sanearPlano: o modelo NÃO decide crise; regra fixa decide", () => {
  const p = sanearPlano({ modo: "crise", tamanho: "longa" }, { texto: "me ajuda com um código em python" });
  assert.notEqual(p.modo, "crise");
  const c = sanearPlano({ modo: "tecnico", ferramentas: [{ nome: "ver_treinos" }] }, { texto: "quero me matar" });
  assert.equal(c.modo, "crise");
  assert.equal(c.tamanho, "curta");
  assert.deepEqual(c.ferramentas.map((f) => f.nome), ["buscar_memoria"]); // só memória
  assert.equal(c.crise, true);
});

test("sanearPlano: descarta ferramenta inexistente, repetida e limita a 5 + memória", () => {
  const p = sanearPlano({
    modo: "analise",
    ferramentas: [
      { nome: "ver_treinos" }, { nome: "ver_treinos" }, { nome: "apagar_tudo" }, "ver_refeicoes",
      { nome: "ver_peso" }, { nome: "ver_metas" }, { nome: "ver_tarefas" }, { nome: "ver_radar" },
    ],
  }, { texto: "como estou indo?" });
  const nomes = p.ferramentas.map((f) => f.nome);
  assert.ok(!nomes.includes("apagar_tudo"));
  assert.equal(nomes.filter((n) => n === "ver_treinos").length, 1);
  assert.ok(nomes.includes("buscar_memoria"));
  assert.ok(nomes.length <= 6);
});

test("sanearPlano: lixo do modelo vira plano válido (nunca lança)", () => {
  for (const bruto of [null, undefined, "texto", 42, [], {}, { modo: 7, ferramentas: "x", consultas: 5 }]) {
    const p = sanearPlano(bruto, { texto: "oi" });
    assert.ok(MODOS[p.modo]);
    assert.ok(Array.isArray(p.ferramentas) && p.ferramentas.length >= 1);
    assert.ok(Array.isArray(p.consultas));
  }
});

test("sanearPlano: data na mensagem vira filtro calculado em código", () => {
  const agora = new Date("2026-11-09T15:00:00Z");
  const p = sanearPlano({ modo: "resgate", ferramentas: [{ nome: "buscar_notas" }] }, { texto: "o que eu anotei ontem?", agora });
  assert.ok(p.janela && p.janela.rotulo === "ontem");
  assert.equal(p.ferramentas[0].nome, "notas_por_periodo");
});

test("sanearPlano: logo após crise, mensagem curta não vira técnica de repente", () => {
  const p = sanearPlano({ modo: "tecnico" }, { texto: "não sei", modoAnterior: "crise" });
  assert.equal(p.modo, "escuta");
});

test("sanearPlano: memória roda sempre e 'memoravel' só com true explícito", () => {
  assert.ok(sanearPlano({ modo: "parceiro" }, { texto: "oi" }).ferramentas.some((f) => f.nome === "buscar_memoria"));
  assert.equal(sanearPlano({ memoravel: "true" }, { texto: "oi" }).memoravel, false);
  assert.equal(sanearPlano({ memoravel: true }, { texto: "oi" }).memoravel, true);
});

test("ultimoModo e resumirHistorico leem o meta dos turnos", () => {
  const turnos = [
    { papel: "pessoa", texto: "oi" },
    { papel: "cerebro", texto: "fala", meta: { modo: "escuta", carga_emocional: 2 } },
    { papel: "pessoa", texto: "tô mal" },
  ];
  assert.deepEqual(ultimoModo(turnos), { modo: "escuta", carga: 2 });
  assert.deepEqual(ultimoModo([]), { modo: null, carga: 0 });
  assert.match(resumirHistorico(turnos), /CÉREBRO · modo escuta/);
  assert.match(resumirHistorico([]), /primeira mensagem/);
});

/* --------------------------------------------------------------- ferramentas */

test("sanearArgs: força tipos, limites e padrões", () => {
  assert.deepEqual(sanearArgs("ver_treinos", { dias: 9999 }), { dias: 60 });
  assert.deepEqual(sanearArgs("ver_treinos", { dias: "abc" }), { dias: 14 });
  assert.deepEqual(sanearArgs("ver_tarefas", { foco: "inventado" }), { foco: "todas" });
  assert.deepEqual(sanearArgs("ver_tarefas", { foco: "VENCIDAS" }), { foco: "vencidas" });
  assert.deepEqual(sanearArgs("buscar_notas", { consultas: ["a", "b", "c", "d", "e"] }).consultas, ["a", "b", "c"]);
  assert.deepEqual(sanearArgs("buscar_notas", { consultas: "uma só" }).consultas, ["uma só"]);
  assert.deepEqual(sanearArgs("ferramenta_que_nao_existe", { x: 1 }), {});
  assert.deepEqual(sanearArgs("ver_metas", null), {});
});

test("catálogo: o prompt do planejador lista todas as ferramentas", () => {
  const d = descreverParaPlanejador();
  for (const n of NOMES_FERRAMENTAS) assert.ok(d.includes(n), n);
});

/* --------------------------------------------------------------------- busca */

test("tsquery: OR, sem acento, sem stopword e sem sintaxe perigosa", () => {
  assert.equal(montarTsQuery(["Reunião com a Fernanda sobre o projeto Atlântico"]), "reuniao | fernanda | projeto | atlantico");
  assert.equal(montarTsQuery(["a o de"]), null);
  assert.equal(montarTsQuery([""]), null);
  const q = montarTsQuery(["foo'; drop table ideias; -- & | ! (x)"]);
  assert.match(q, /^[a-z0-9 |]+$/); // so letras, numeros, espaco e OR
});

test("tsquery: dedupe e teto de termos", () => {
  assert.equal(montarTsQuery(["treino treino treino"]), "treino");
  const muitos = montarTsQuery([Array.from({ length: 30 }, (_, i) => "palavra" + i).join(" ")]);
  assert.equal(muitos.split(" | ").length, 12);
});

test("fusão: nota que aparece bem em várias consultas sobe", () => {
  const a = [{ id: "1", sim: 0.6 }, { id: "2", sim: 0.58 }, { id: "3", sim: 0.5 }];
  const b = [{ id: "3", sim: 0.7 }, { id: "1", sim: 0.55 }];
  const f = fundirConsultas([a, b]);
  assert.deepEqual(f.map((n) => n.id).slice(0, 2).sort(), ["1", "3"]);
  assert.equal(f.find((n) => n.id === "3").sim, 0.7); // guarda o melhor cosseno
});

test("corte relativo: acompanha o melhor score, não um número fixo", () => {
  // mesma 'forma' de ranking em duas escalas de embedding diferentes
  const escalaA = [0.9, 0.88, 0.6, 0.55].map((sim, i) => ({ id: "a" + i, sim, lex_rank: null }));
  const escalaB = [0.62, 0.6, 0.45, 0.42].map((sim, i) => ({ id: "b" + i, sim, lex_rank: null }));
  assert.equal(separarSemRerank(escalaA, { piso: 0.4 }).fortes.length, 2);
  assert.equal(separarSemRerank(escalaB, { piso: 0.4 }).fortes.length, 2);
});

test("corte relativo: achado por palavra com ranking alto entra como forte", () => {
  const c = [{ id: "1", sim: 0.8, lex_rank: null }, { id: "2", sim: 0.45, lex_rank: 1 }, { id: "3", sim: 0.2, lex_rank: null }];
  const { fortes, fracas } = separarSemRerank(c, { piso: 0.5, folga: 0.1 });
  assert.deepEqual(fortes.map((n) => n.id), ["1", "2"]);
  assert.equal(fracas.length, 0);
});

test("rerank: 2-3 forte, 1 tangente, 0 descartada; saída pouco confiável vira null", () => {
  const cands = [1, 2, 3, 4].map((i) => ({ id: String(i), pontos: 1 / i }));
  const nota = new Map([[1, 3], [2, 1], [3, 0], [4, 2]]);
  const { fortes, fracas } = separarComRerank(cands, nota);
  assert.deepEqual(fortes.map((n) => n.id), ["1", "4"]);
  assert.deepEqual(fracas.map((n) => n.id), ["2"]);
  assert.equal(lerRerank({ r: [{ i: 1, n: 3 }] }, 6), null); // cobriu 1 de 6
  assert.equal(lerRerank({ r: [{ i: 1, n: 9 }, { i: 2, n: -4 }] }, 2).get(1), 3); // clampa 0..3
  assert.equal(lerRerank(null, 3), null);
  assert.equal(lerRerank({ r: [{ i: 99, n: 3 }] }, 1), null); // indice fora do intervalo
});

/* ------------------------------------------------------------------ evidência */

test("cortarEmLinhas: corta no fim de linha e avisa", () => {
  const t = "linha um\nlinha dois\nlinha três muito longa aqui";
  const { texto, cortou } = cortarEmLinhas(t, 25);
  assert.equal(cortou, true);
  assert.ok(texto.length <= 25);
  assert.ok(!texto.endsWith("\n"));
  assert.equal(cortarEmLinhas("curto", 100).cortou, false);
});

const res = (nome, extra = {}) => ({ nome, fonte: nome, texto: "x", itens: 1, vazio: false, ...extra });

test("evidência: memória fica fora, vazio vai pra 'consultado sem resultado'", () => {
  const p = montarEvidencia([
    res("buscar_memoria", { texto: "m" }),
    res("ver_treinos", { texto: "treinou 3x" }),
    res("ver_refeicoes", { vazio: true, itens: 0, texto: "Nenhuma refeição registrada hoje." }),
  ]);
  assert.match(p.texto, /### TREINOS/);
  assert.doesNotMatch(p.texto, /### MEM/);
  assert.match(p.texto, /CONSULTADO SEM RESULTADO/);
  assert.match(p.texto, /Nenhuma refeição registrada hoje/);
  assert.match(p.texto, /Não invente/);
});

test("evidência: respeita o orçamento e avisa que cortou", () => {
  const grande = "linha de texto bem comprida\n".repeat(200);
  const p = montarEvidencia([res("ver_treinos", { texto: grande }), res("ver_refeicoes", { texto: grande })], { orcamento: 1000 });
  assert.ok(p.texto.length < 1700);
  assert.match(p.texto, /cortado por tamanho/);
  assert.ok(p.fontes.some((f) => f.cortou || f.omitida));
});

test("evidência: números de tela vêm só das ferramentas de nota", () => {
  const p = montarEvidencia([
    res("buscar_notas", { meta: { fortes: 3, total: 9, areas: ["trabalho"], resumos: [{ resumo: "a" }] }, ids: ["1", "2"] }),
    res("ver_treinos"),
  ]);
  assert.deepEqual(p.achado, { total: 9, fortes: 3, areas: ["trabalho"] });
  assert.deepEqual(p.ids, ["1", "2"]);
});

test("frase da camada 1: sensível não fala de nota; sem fonte não finge que achou", () => {
  const vazio = { fontes: [], achado: { fortes: 0 }, semResultado: [] };
  assert.equal(fraseDoPlano({ modo: "crise" }, vazio), "Tô aqui com você.");
  assert.equal(fraseDoPlano({ modo: "escuta" }, { fontes: [{ ferramenta: "buscar_notas", itens: 3 }], achado: { fortes: 3 } }), "Tô te ouvindo.");
  assert.equal(fraseDoPlano({ modo: "pensar_junto" }, vazio), "Já te respondo.");
  assert.equal(fraseDoPlano({ modo: "parceiro", ferramentas: [{ nome: "buscar_notas" }] }, { fontes: [{ ferramenta: "buscar_notas", itens: 0 }], achado: { fortes: 0 } }), "Já te respondo.");
  assert.match(fraseDoPlano({ modo: "resgate", ferramentas: [{ nome: "buscar_notas" }] }, { fontes: [{ ferramenta: "buscar_notas", itens: 0 }], achado: { fortes: 0 } }), /não achei/);
  assert.equal(fraseDoPlano({ modo: "tecnico" }, vazio), "Já te respondo.");
  const f = fraseDoPlano({ modo: "analise" }, { fontes: [{ ferramenta: "buscar_notas", itens: 2 }, { ferramenta: "ver_treinos", itens: 5 }], achado: { fortes: 2 } });
  assert.equal(f, "Peguei 2 notas suas sobre isso e seus treinos. Deixa eu ler.");
});

/* -------------------------------------------------------------------- memória */

test("memória: candidatos descartam segredo, duplicata, curto demais e limitam a 4", () => {
  const c = sanearCandidatos({ fatos: [
    { fato: "Mora em Recife", categoria: "pessoa", importancia: 4 },
    { fato: "mora em recife", categoria: "pessoa" },                 // duplicata
    { fato: "A senha do banco é 1234", categoria: "outro" },          // segredo
    { fato: "ok", categoria: "outro" },                               // curto
    { fato: "Prepara entrevista pra sexta", categoria: "inventada", importancia: 99, validade: "2099-01-01" },
    { fato: "Evita glúten" }, { fato: "Tem um cachorro chamado Rex" }, { fato: "Treina de manhã" },
  ] }, "2026-11-09");
  assert.equal(c.length, 4);
  assert.equal(c[1].categoria, "outro");     // categoria inválida
  assert.equal(c[1].importancia, 5);         // clampada
  assert.equal(c[1].validade, "2099-01-01");
  assert.deepEqual(sanearCandidatos(null), []);
});

test("memória: validade no passado é descartada", () => {
  assert.equal(sanearCandidatos({ fatos: [{ fato: "Viaja dia 3", validade: "2020-01-01" }] }, "2026-11-09")[0].validade, null);
});

const grupos = [
  { cand: { fato: "Mora em Olinda" }, vizinhas: [{ id: "A", fato: "Mora em Recife", fixado: false }, { id: "F", fato: "Casado", fixado: true }] },
  { cand: { fato: "Tem um cachorro" }, vizinhas: [] },
];

test("memória: UPDATE e DELETE nunca tocam em memória fixada", () => {
  const ops = sanearDecisoes({ ops: [
    { i: 1, op: "UPDATE", id: "F", fato: "Casado e mora em Olinda" },
    { i: 1, op: "DELETE", id: "F" },
  ] }, grupos);
  assert.ok(!ops.some((o) => o.id === "F"));
  assert.ok(ops.some((o) => o.op === "ADD" && o.i === 1)); // o fato não se perde
});

test("memória: contradição vira DELETE + ADD; id inventado é ignorado", () => {
  const ops = sanearDecisoes({ ops: [
    { i: 1, op: "DELETE", id: "A" }, { i: 1, op: "ADD" },
    { i: 2, op: "UPDATE", id: "ID_INVENTADO", fato: "qualquer coisa longa" },
  ] }, grupos);
  assert.ok(ops.some((o) => o.op === "DELETE" && o.id === "A"));
  assert.ok(ops.some((o) => o.op === "ADD" && o.i === 1));
  assert.ok(!ops.some((o) => o.op === "UPDATE")); // id nao esta nas vizinhas do candidato 2
  assert.ok(ops.some((o) => o.op === "ADD" && o.i === 2)); // sem decisao valida -> ADD, nao se perde
});

test("memória: saída torta do decisor vira ADD de tudo (perder fato real é pior)", () => {
  const ops = sanearDecisoes("lixo", grupos);
  assert.equal(ops.filter((o) => o.op === "ADD").length, 2);
});

test("memória: NOOP explícito respeita a decisão do modelo", () => {
  const ops = sanearDecisoes({ ops: [{ i: 1, op: "NOOP" }, { i: 2, op: "NOOP" }] }, grupos);
  assert.equal(ops.length, 0);
});

/* ------------------------------------------------------------------- resposta */

test("limparResposta: desembrulha JSON, tira travessão fora de código, preserva código", () => {
  assert.equal(limparResposta('{"mensagem":"oi tudo bem"}'), "oi tudo bem");
  assert.equal(limparResposta('{"mensagens":["a","b"]}'), "a\n\nb");
  assert.equal(limparResposta("fez isso — e aquilo"), "fez isso, e aquilo");
  const cod = "veja:\n```js\nconst a = 1 — 2;\n```\nfim — ok";
  const r = limparResposta(cod);
  assert.ok(r.includes("const a = 1 — 2;")); // dentro do codigo nao mexe
  assert.ok(r.includes("fim, ok"));
  assert.equal(limparResposta("a\n\n\n\n\nb"), "a\n\nb");
  assert.equal(limparResposta("{ isso nao e json }"), "{ isso nao e json }");
});

test("histórico: turnos velhos do cérebro encurtam, a fala da pessoa nunca", () => {
  const longo = "x".repeat(2000);
  const turnos = Array.from({ length: 10 }, (_, i) => ({ papel: i % 2 ? "cerebro" : "pessoa", texto: longo, ordem: i }));
  const h = historicoParaMensagens(turnos, { max: 16, recentes: 4 });
  assert.equal(h.length, 10);
  assert.equal(h[0].content.length, 2000);          // pessoa velha: intacta
  assert.ok(h[1].content.length < 1000);            // cerebro velho: encurtado
  assert.equal(h[9].content.length, 2000);          // recente: intacto
  assert.equal(h[0].role, "user");
  assert.deepEqual(historicoParaMensagens(null), []);
});

test("prompt do turno: papel e mensagem nas pontas; memória sem duplicata; crise sem panorama", () => {
  const plano = { modo: "escuta", pergunta: "tô mal", tamanho: "curta", modo_anterior: "tecnico", carga_anterior: 0 };
  const p = montarPromptTurno({
    agora: new Date("2026-11-09T02:40:00Z"),
    memoriasBase: [{ id: "1", fato: "Trabalha com dados" }],
    memoriasRelacionadas: [{ id: "1", fato: "Trabalha com dados" }, { id: "2", fato: "Prepara entrevista" }],
    panorama: { total: 100 }, evidencia: "=== EVIDENCIA ===", plano, texto: "tô mal",
  });
  assert.equal((p.match(/Trabalha com dados/g) || []).length, 1);
  assert.ok(p.indexOf("EVIDENCIA") < p.indexOf("COMO RESPONDER"));
  assert.ok(p.indexOf("COMO RESPONDER") < p.indexOf("MENSAGEM DA PESSOA"));
  assert.ok(p.trim().endsWith('"""'));
  assert.match(p, /Transição:/);                    // tecnico -> escuta
  assert.match(p, /23:40 \(noite\)/);              // 02:40Z = 23:40 no fuso -3
  const crise = montarPromptTurno({ plano: { modo: "crise" }, panorama: { total: 100 }, texto: "x" });
  assert.doesNotMatch(crise, /base de notas tem/);
  assert.equal(blocoDeMemorias([], []), "");
});

test("prompt do turno: pergunta reescrita aparece só quando difere da mensagem", () => {
  const igual = montarPromptTurno({ plano: { modo: "direto", pergunta: "oi" }, texto: "oi" });
  assert.doesNotMatch(igual, /autossuficientes/);
  const dif = montarPromptTurno({ plano: { modo: "direto", pergunta: "como foi meu treino ontem?" }, texto: "e ontem?" });
  assert.match(dif, /autossuficientes.*como foi meu treino ontem/);
});

/* --------------------------------------------------------------------- mcp */

test("mcp: token compara em tempo constante e rejeita vazio/diferente", async () => {
  const { tokenConfere } = await import("../servidor/mcp.mjs");
  assert.equal(tokenConfere("abc123", "abc123"), true);
  assert.equal(tokenConfere("abc124", "abc123"), false);
  assert.equal(tokenConfere("abc", "abc123"), false);
  assert.equal(tokenConfere("", "abc123"), false);
  assert.equal(tokenConfere("qualquer", ""), false, "sem token configurado nunca confere");
});

test("acesso: /mcp passa do PIN (tem token proprio), mas dados continuam protegidos", async () => {
  const { ehPublico } = await import("../../../src/acesso.js");
  assert.equal(ehPublico("/mcp"), true);
  assert.equal(ehPublico("/conversa/api/memorias"), false);
  assert.equal(ehPublico("/ideias"), false);
});

/* ------------------------------------------------------- naturalidade da fala */

test("perguntasSeguidas: conta falas do cérebro que terminam em pergunta, só as últimas em sequência", async () => {
  const { perguntasSeguidas, terminouEmPergunta, montarPromptTurno } = await import("../servidor/resposta.mjs");
  assert.equal(terminouEmPergunta("faz sentido pra você?"), true);
  assert.equal(terminouEmPergunta("faz sentido pra você? Tô aqui."), false);
  const c = (texto) => ({ papel: "cerebro", texto });
  const p = (texto) => ({ papel: "pessoa", texto });
  assert.equal(perguntasSeguidas([c("oi."), p("x"), c("e aí?"), p("y"), c("e agora?")]), 2);
  assert.equal(perguntasSeguidas([c("e aí?"), p("y"), c("fechado.")]), 0);
  assert.equal(perguntasSeguidas([]), 0);
  const plano = { modo: "parceiro", tamanho: "media", pergunta: "", modo_anterior: null };
  assert.match(montarPromptTurno({ plano, texto: "oi", perguntasSeguidas: 1 }), /NÃO termina com pergunta/);
  assert.doesNotMatch(montarPromptTurno({ plano, texto: "oi", perguntasSeguidas: 0 }), /NÃO termina com pergunta/);
  assert.doesNotMatch(montarPromptTurno({ plano: { ...plano, modo: "crise" }, texto: "x", perguntasSeguidas: 3 }), /NÃO termina com pergunta/);
});

test("alma: o bloco manda acompanhar o tom, mas escrever com ortografia correta", async () => {
  const { blocoDaAlma } = await import("../servidor/alma.mjs");
  const b = blocoDaAlma([{ traco: "escreve tudo minúsculo e sem acento", categoria: "ritmo", ativo: true }]);
  assert.match(b, /ortografia correta/);
  assert.match(b, /escreve tudo minúsculo/);
});

test("modos: papo não é mais 'curta' por padrão", async () => {
  const { MODOS, ORCAMENTO } = await import("../servidor/modos.mjs");
  assert.equal(MODOS.parceiro.tamanho, "media");
  assert.equal(MODOS.escuta.tamanho, "curta", "escuta fica perto do que a pessoa disse, sem ensaio");
  assert.match(ORCAMENTO.media.instrucao, /Três a cinco parágrafos/);
});

/* ----------------------------------------------------- feed e atalhos (seguir) */

test("extrairSeguir: tira as linhas [SEGUIR] do texto, limita a 3, deduplica e respeita o modo sensível", async () => {
  const { extrairSeguir } = await import("../servidor/resposta.mjs");
  const bruto = "Resposta com substância.\n\nMais um parágrafo.\n\n[SEGUIR: Me mostra o que anotei em outubro]\n[SEGUIR: me mostra o que anotei em outubro]\n[SEGUIR: Vira um plano de ação]\n[SEGUIR: Liga isso com o treino]\n[SEGUIR: Quarto atalho extra]";
  const r = extrairSeguir(bruto);
  assert.equal(r.seguir.length, 3);
  assert.equal(r.seguir[1], "Vira um plano de ação");
  assert.doesNotMatch(r.texto, /SEGUIR/);
  assert.match(r.texto, /Mais um parágrafo\.$/);
  const sens = extrairSeguir(bruto, { manter: false });
  assert.deepEqual(sens.seguir, []);
  assert.doesNotMatch(sens.texto, /SEGUIR/, "em modo sensível a tag some mesmo assim");
  assert.equal(extrairSeguir("sem atalhos").seguir.length, 0);
  assert.equal(extrairSeguir("no meio [SEGUIR: x y z w] da frase").texto, "no meio [SEGUIR: x y z w] da frase", "só vale em linha própria");
});

test("prompt do turno: pede atalhos só fora dos modos sensíveis", async () => {
  const { montarPromptTurno } = await import("../servidor/resposta.mjs");
  const base = { texto: "oi", perguntasSeguidas: 0 };
  assert.match(montarPromptTurno({ ...base, plano: { modo: "tecnico", tamanho: "longa" } }), /\[SEGUIR:/);
  assert.doesNotMatch(montarPromptTurno({ ...base, plano: { modo: "escuta", tamanho: "curta" } }), /\[SEGUIR:/);
  assert.doesNotMatch(montarPromptTurno({ ...base, plano: { modo: "crise", tamanho: "curta" } }), /\[SEGUIR:/);
});

test("sugestões: amostra do dia é estável por semente e muda no dia seguinte", async () => {
  const { amostraDoDia } = await import("../servidor/sugestoes.mjs");
  const l = Array.from({ length: 40 }, (_, i) => i);
  assert.deepEqual(amostraDoDia(l, 8, "2026-11-09"), amostraDoDia(l, 8, "2026-11-09"));
  assert.notDeepEqual(amostraDoDia(l, 8, "2026-11-09"), amostraDoDia(l, 8, "2026-11-10"));
  assert.equal(amostraDoDia(l, 8, "x").length, 8);
  assert.equal(new Set(amostraDoDia(l, 40, "x")).size, 40, "sem repetir item");
});

test("sugestões: sanearCartoes valida tipo, tamanho, duplicata e limita 2 por tipo", async () => {
  const { sanearCartoes } = await import("../servidor/sugestoes.mjs");
  const c = (tipo, titulo) => ({ tipo, titulo, gancho: "Há 3 semanas você anotou isso e parou.", abrir: "Quero retomar isso agora." });
  const r = sanearCartoes({ cartoes: [
    c("retomar", "Projeto A"), c("retomar", "Projeto B"), c("retomar", "Projeto C"),
    c("retomar", "Projeto A"), c("invalido", "Outro"), c("agora", "x"),
    { tipo: "lembrar", titulo: "Sem gancho", gancho: "", abrir: "abrir isso aqui" },
    c("conexao", "Duas notas — ligadas"),
  ] });
  assert.deepEqual(r.map((x) => x.titulo), ["Projeto A", "Projeto B", "Duas notas, ligadas"]);
  assert.deepEqual(sanearCartoes(null), []);
  assert.deepEqual(sanearCartoes({ cartoes: "x" }), []);
});

test("sugestões: digest etiqueta as notas e cartoesPorHeuristica nunca inventa", async () => {
  const { montarDigest, cartoesPorHeuristica } = await import("../servidor/sugestoes.mjs");
  const agora = new Date("2026-11-09T12:00:00Z");
  const nota = (id, resumo, criado) => ({ id, resumo, area: "trabalho", texto_original: resumo, criado_em: criado });
  const d = montarDigest({ agora, recentes: [nota("a", "Detalhei o MVP de telefonia", "2026-11-06T12:00:00Z")], antigas: [nota("b", "Ideia do jogo cooperativo", "2026-03-01T12:00:00Z")], eventos: [{ resumo: "Reunião com cliente", quando: "amanhã" }], tarefas: [{ prazo: "vencida", name: "Fundação NR01" }], memorias: [{ fato: "Treina em casa" }], conversas: ["Papo sobre archi2"] });
  assert.match(d.texto, /N1 · há 3 dias/);
  assert.match(d.texto, /N2 ·/);
  assert.equal(d.notas.get("N1").id, "a");
  assert.match(d.texto, /Fundação NR01/);
  const h = cartoesPorHeuristica({ eventos: [{ resumo: "Reunião com cliente", quando: "amanhã" }], tarefas: [{ prazo: "vencida", name: "Fundação NR01" }], recentes: [nota("a", "Detalhei o MVP de telefonia", "2026-11-06T12:00:00Z")] });
  assert.equal(h.length, 3);
  assert.ok(h.every((x) => x.titulo && x.gancho && x.abrir));
  assert.deepEqual(cartoesPorHeuristica({}), []);
});

test("decidirSeparacao: reranker que zera tudo cai no corte relativo em vez de devolver nada", () => {
  const cands = [
    { id: "1", sim: 0.82, pontos: 0.03, lex_rank: 1 },
    { id: "2", sim: 0.78, pontos: 0.025, lex_rank: 2 },
    { id: "3", sim: 0.2, pontos: 0.001 },
  ];
  const zerou = decidirSeparacao(cands, new Map([[1, 0], [2, 0], [3, 0]]));
  assert.equal(zerou.usouRerank, false);
  assert.ok(zerou.sep.fortes.length >= 1, "a nota forte da busca não pode sumir");
  const normal = decidirSeparacao(cands, new Map([[1, 3], [2, 1], [3, 0]]));
  assert.equal(normal.usouRerank, true);
  assert.deepEqual(normal.sep.fortes.map((n) => n.id), ["1"]);
});

test("cartaoDoRadar: prefere a descoberta que combina com uma nota e nao vaza o conteudo dela", async () => {
  const { cartaoDoRadar, comCartaoDoRadar } = await import("../servidor/sugestoes.mjs");
  const a = { titulo: "Gestor de ofícios digitais", porque_agora: "Cartórios passam a exigir assinatura digital em ofícios.", afinidade: null };
  const b = { titulo: "Compliance CBS em notas", porque_agora: "Prazo da CBS apertou para as contabilidades.", afinidade: { nota_id: "n1", data: "2026-10-12", resumo: "SEGREDO DA NOTA" } };
  const c = cartaoDoRadar([a, b]);
  assert.equal(c.tipo, "radar");
  assert.match(c.titulo, /CBS/);
  assert.match(c.gancho, /nota sua de 12\/10/);
  assert.ok(!JSON.stringify(c).includes("SEGREDO"));
  assert.equal(cartaoDoRadar([]), null);
  assert.equal(cartaoDoRadar([{ titulo: "x", porque_agora: "curto" }]), null);
  // nao estoura o maximo: o radar toma o lugar do ultimo
  const cinco = Array.from({ length: 5 }, (_, i) => ({ tipo: "retomar", titulo: "Cartao " + i, gancho: "gancho longo o bastante", abrir: "abrir aqui" }));
  const r = comCartaoDoRadar(cinco, [b]);
  assert.equal(r.length, 5);
  assert.equal(r[4].tipo, "radar");
  assert.deepEqual(comCartaoDoRadar(cinco, []), cinco);
});

/* ------------------------------------------------- reserva SenseNova (LLM) */

import { montarFila, montarMensagens, semRaciocinio } from "../../../src/sensenovaClient.js";
import { comTeto, jsonComReserva } from "../servidor/llm.mjs";
import { gerarResposta, resumoDasFalhas, respostaRuim } from "../servidor/resposta.mjs";
import { nomesPorApelido } from "../servidor/busca.mjs";

test("sensenova: fila de JSON mantem o melhor modelo primeiro, chaves em rodizio", () => {
  const f = montarFila(["a", "b", "c"], ["m1", "m2"], 1, false);
  assert.deepEqual(f.map((x) => x.modelo + x.chave), ["m1b", "m1c", "m1a", "m2b", "m2c", "m2a"]);
});

test("sensenova: fila de TEXTO intercala os modelos em chaves diferentes e nao repete dupla", () => {
  const f = montarFila(["a", "b", "c"], ["flash", "lite"], 0, true);
  assert.deepEqual(f.slice(0, 2).map((x) => x.modelo), ["flash", "lite"]);
  assert.notEqual(f[0].chave, f[1].chave);
  const duplas = f.map((x) => x.modelo + "|" + x.chave);
  assert.equal(new Set(duplas).size, duplas.length);
});

test("sensenova: tira raciocinio vazado e monta mensagens com system e historico limpo", () => {
  assert.equal(semRaciocinio("<think>pensando\nmuito</think>Oi, tudo bem?"), "Oi, tudo bem?");
  assert.equal(semRaciocinio("resto do raciocinio</think>Resposta"), "Resposta");
  assert.equal(semRaciocinio("sem nada disso"), "sem nada disso");
  const m = montarMensagens("SIS", "agora", [{ role: "user", content: "a" }, { role: "assistant", content: "  " }, { role: "x", content: "y" }, null, { role: "assistant", content: "b" }]);
  assert.deepEqual(m.map((x) => x.role), ["system", "user", "assistant", "user"]);
  assert.equal(montarMensagens(null, "so", []).length, 1);
});

test("llm: comTeto rejeita quando estoura e deixa passar quando nao", async () => {
  await assert.rejects(comTeto(new Promise(() => {}), 30, "x"), /x sem resposta/);
  assert.equal(await comTeto(Promise.resolve(7), 1000, "x"), 7);
  assert.equal(await comTeto(Promise.resolve(8), 0, "x"), 8);   // 0 = sem teto
});

test("limparResposta: raciocinio vazado nao chega na tela", () => {
  assert.equal(limparResposta("<think>vou pensar</think>Fechou — bora."), "Fechou, bora.");
});

/* fetch falso: simula a SenseNova sem gastar token. */
async function comFetchFalso(resposta, fn) {
  const velhoFetch = globalThis.fetch;
  const antes = {};
  for (const k of ["GEMINI_API_KEYS", "GEMINI_API_KEY", "GROQ_API_KEYS", "GROQ_API_KEY", "SENSENOVA_API_KEYS"]) { antes[k] = process.env[k]; delete process.env[k]; }
  process.env.SENSENOVA_API_KEYS = "k-teste-1,k-teste-2";
  const chamadas = [];
  globalThis.fetch = async (url, init) => {
    chamadas.push({ url: String(url), corpo: JSON.parse(init.body), auth: init.headers.Authorization });
    return resposta(chamadas.length);
  };
  try { return await fn(chamadas); } finally {
    globalThis.fetch = velhoFetch;
    for (const [k, v] of Object.entries(antes)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
const ok = (content) => new Response(JSON.stringify({ choices: [{ message: { content, reasoning: "..." }, finish_reason: "stop" }] }), { status: 200 });

test("conversa: sem Gemini a fala sai da SenseNova, em texto livre, com system e historico", async () => {
  const plano = { ...planoPorHeuristica("oi, tudo bem?"), modo_anterior: null, carga_anterior: 0 };
  await comFetchFalso(() => ok("Tudo certo por aqui.\n[SEGUIR: Me conta como foi o dia]"), async (chamadas) => {
    const r = await gerarResposta({ prompt: "PROMPT DO TURNO", historico: [{ role: "user", content: "antes" }], plano });
    assert.equal(r.texto, "Tudo certo por aqui.");
    assert.deepEqual(r.seguir, ["Me conta como foi o dia"]);
    assert.equal(r.meta.provedor, "sensenova");
    assert.equal(r.meta.reserva, true);
    assert.deepEqual(r.meta.falhas_antes, [], "a Groq nao e mais tentada antes da SenseNova");
    assert.equal(chamadas.every((c) => /sensenova/.test(c.url)), true, "nenhuma chamada foi pra Groq");
    const corpo = chamadas[0].corpo;
    assert.equal(corpo.response_format, undefined, "texto livre nao manda json_object");
    assert.equal(corpo.messages[0].role, "system");
    assert.equal(corpo.messages.at(-1).content, "PROMPT DO TURNO");
    assert.ok(corpo.messages.some((m) => m.content === "antes"), "o historico vai junto");
  });
});

test("conversa: erro da SenseNova mostra a causa de cada provedor, nao so o ultimo", async () => {
  const plano = { ...planoPorHeuristica("oi"), modo_anterior: null, carga_anterior: 0 };
  await comFetchFalso(() => new Response("boom", { status: 500 }), async () => {
    await assert.rejects(gerarResposta({ prompt: "p", historico: [], plano }), (e) => {
      assert.match(e.message, /Nenhum modelo conseguiu responder/);
      assert.match(e.message, /groq:/);
      assert.match(e.message, /sensenova:.*500/);
      assert.ok(Array.isArray(e.falhas) && e.falhas.length >= 2);
      return true;
    });
  });
});

test("llm: JSON da Groq que falha cai na SenseNova com o mesmo formato {dados, meta}", async () => {
  await comFetchFalso(() => ok('```json\n{"modo":"tecnico"}\n```'), async (chamadas) => {
    const r = await jsonComReserva("sistema", "prompt", { tentativas: 1, tetoReservaMs: 8000, maxTokensReserva: 200 });
    assert.deepEqual(r.dados, { modo: "tecnico" });
    assert.equal(r.meta.provedor, "sensenova");
    assert.equal(r.meta.reserva, true);
    assert.deepEqual(chamadas[0].corpo.response_format, { type: "json_object" });
  });
});

test("llm: se a SenseNova tambem falha, o erro nomeia os dois lados", async () => {
  await comFetchFalso(() => new Response("{}", { status: 401 }), async () => {
    await assert.rejects(jsonComReserva("s", "p", { tentativas: 1, tetoReservaMs: 8000 }), /Groq:.*\| SenseNova:/);
  });
});

test("resposta: resumoDasFalhas e uma linha por provedor, sem quebra de linha", () => {
  const t = resumoDasFalhas([{ provedor: "gemini", erro: new Error("cota\nestourada") }, { provedor: "groq", erro: "texto vazio" }]);
  assert.equal(t, "gemini: cota estourada | groq: texto vazio");
});

/* ----------------------------------------- qualidade: o que deu errado de verdade */

const TELEGRAFICA = [
  "Quero lembrar que na nota de 25/08 você anotou que ela fica em silêncio",
  "Quero sugerir que a abertura seja curta",
  "Quero concluir que o melhor caminho é conversar",
  "FIM",
].join("\n");

test("respostaRuim: pega a lista 'Quero...' da Groq, o FIM e nota citada sem evidencia", () => {
  assert.match(respostaRuim(TELEGRAFICA), /telegr/);
  assert.match(respostaRuim("Faz sentido.\nTerminei por aqui. FIM"), /FIM/);
  assert.match(respostaRuim("Na nota de 12 de setembro você descreveu a Pantera distante.", { semEvidencia: true }), /não foi consultada/);
  assert.match(respostaRuim("Você anotou em 25/08 que ela some quando briga.", { semEvidencia: true }), /não foi consultada/);
  assert.equal(respostaRuim(""), "texto vazio");
});

test("respostaRuim: resposta humana e citacao COM evidencia passam", () => {
  assert.equal(respostaRuim("Na nota de 25 de agosto você escreveu que ela para de falar quando se estressa. Eu abriria leve."), null);
  assert.equal(respostaRuim("Quero muito te ajudar a ver isso com calma. O ponto é outro: ela precisa de tempo."), null);
  assert.equal(respostaRuim("Vale conversar antes de decidir. Sem notas minhas sobre isso, vou pelo que você me contou hoje.", { semEvidencia: true }), null);
});

test("prompt: sem evidencia o modelo e proibido de citar nota; com evidencia o aviso some", () => {
  const plano = { ...planoPorHeuristica("quero terminar com ela, o que você acha?"), modo: "pensar_junto", modo_anterior: null, carga_anterior: 0 };
  const sem = montarPromptTurno({ plano, texto: "quero terminar", evidencia: "" });
  assert.match(sem, /NENHUMA NOTA FOI ENCONTRADA/);
  assert.match(sem, /não escreva "a nota de <data>"/);
  const com = montarPromptTurno({ plano, texto: "quero terminar", evidencia: "=== O QUE FOI CONSULTADO ===\n1. nota" });
  assert.doesNotMatch(com, /NENHUMA NOTA FOI ENCONTRADA/);
  const crise = montarPromptTurno({ plano: { ...plano, modo: "crise" }, texto: "x", evidencia: "" });
  assert.doesNotMatch(crise, /NENHUMA NOTA FOI ENCONTRADA/);
});

test("planejador: mensagem de decisao sempre busca nas notas, mesmo se o modelo so pediu memoria", () => {
  const texto = "Ta eae quero terminar com pantera oq vc acha";
  const plano = sanearPlano({ modo: "pensar_junto", tamanho: "media", ferramentas: [{ nome: "buscar_memoria" }], consultas: ["Pantera"] }, { texto });
  assert.ok(plano.ferramentas.some((f) => f.nome === "buscar_notas"), "buscar_notas tem que estar no plano");
  assert.ok(plano.ferramentas.some((f) => f.nome === "buscar_memoria"));
});

test("planejador: cumprimento curto e crise nao gastam busca de notas", () => {
  const oi = sanearPlano({ modo: "parceiro", ferramentas: [{ nome: "buscar_memoria" }] }, { texto: "oi" });
  assert.equal(oi.ferramentas.some((f) => f.nome === "buscar_notas"), false);
  const crise = sanearPlano({ modo: "escuta", ferramentas: [] }, { texto: "queria morrer, não aguento mais viver" });
  assert.equal(crise.modo, "crise");
  assert.equal(crise.ferramentas.some((f) => f.nome === "buscar_notas"), false);
});

test("apelido: 'Pantera' leva ao nome verdadeiro, so quando a nota fala de apelido", () => {
  const nota = { resumo: "Apelido carinhoso que dou a Beatriz é Pantera.", texto_original: "" };
  assert.deepEqual(nomesPorApelido([nota], ["Pantera", "relacionamento com Pantera"], "terminar com a Pantera"), ["Beatriz"]);
  // nota que nao e de apelido nao dispara busca nenhuma
  const bio = { resumo: "Carlos Souza nasceu em 7 de abril de 1990 e reside em Recife.", texto_original: "Meu nome é Carlos Souza" };
  assert.deepEqual(nomesPorApelido([bio], ["nome"], "qual meu nome"), []);
  // apelido de OUTRA pessoa (a consulta nao toca na nota) tambem nao
  const outra = { resumo: "Apelido do meu irmão é Zeca.", texto_original: "" };
  assert.deepEqual(nomesPorApelido([outra], ["Pantera"], "Pantera"), []);
});

/* cascata com a Groq de verdade ruim: nao pode chegar na tela */
let contadorDeChaves = 0;
async function comFetchPorProvedor({ sensenova, groq }, fn) {
  const velho = globalThis.fetch;
  const salvas = {};
  for (const k of ["GEMINI_API_KEYS", "GEMINI_API_KEY", "GROQ_API_KEYS", "GROQ_API_KEY", "SENSENOVA_API_KEYS"]) { salvas[k] = process.env[k]; delete process.env[k]; }
  process.env.GROQ_API_KEY = "gsk_teste_" + (++contadorDeChaves); process.env.SENSENOVA_API_KEYS = "k-cascata-" + contadorDeChaves;   // chave nova por teste: recusada/descanso e estado do modulo
  const vistas = [];
  globalThis.fetch = async (url) => { const u = String(url); vistas.push(u); return /groq/.test(u) ? groq() : sensenova(); };
  try { return await fn(vistas); } finally {
    globalThis.fetch = velho;
    for (const [k, v] of Object.entries(salvas)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test("cascata: Groq telegrafica e REPROVADA em vez de entregue; erro diz por que", async () => {
  const plano = { ...planoPorHeuristica("me ajuda a estruturar o que falar com ela"), modo_anterior: null, carga_anterior: 0 };
  await comFetchPorProvedor({
    sensenova: () => new Response("{}", { status: 500 }),
    groq: () => ok(TELEGRAFICA),
  }, async () => {
    await assert.rejects(gerarResposta({ prompt: "p", historico: [], plano }), (e) => {
      assert.match(e.message, /groq: reprovada: lista telegráfica/);
      return true;
    });
  });
});

test("cascata: SenseNova boa responde e a Groq nem e chamada", async () => {
  const plano = { ...planoPorHeuristica("me ajuda a estruturar o que falar com ela"), modo_anterior: null, carga_anterior: 0 };
  await comFetchPorProvedor({
    sensenova: () => ok("Eu abriria leve, sem cobrar resposta na hora. Na nota de 25 de agosto você escreveu que ela some quando se estressa."),
    groq: () => ok(TELEGRAFICA),
  }, async (vistas) => {
    const r = await gerarResposta({ prompt: "p", historico: [], plano });
    assert.equal(r.meta.provedor, "sensenova");
    assert.equal(vistas.some((u) => /groq/.test(u)), false);
  });
});

test("cascata: SenseNova que inventa nota sem evidencia e reprovada e a proxima tenta", async () => {
  const plano = { ...planoPorHeuristica("quero terminar com pantera o que vc acha"), modo_anterior: null, carga_anterior: 0 };
  let n = 0;
  await comFetchPorProvedor({
    sensenova: () => { n++; return ok("Na nota de 12 de setembro você disse que ela anda distante."); },
    groq: () => ok("Eu conversaria antes de decidir, com calma. Do que você me contou hoje, ainda existe carinho dos dois lados."),
  }, async () => {
    const r = await gerarResposta({ prompt: "p", historico: [], plano, semEvidencia: true });
    assert.equal(r.meta.provedor, "groq");
    assert.deepEqual(r.meta.falhas_antes, ["sensenova"]);
    assert.match(r.meta.erros_antes[0], /citou nota que não foi consultada/);
  });
});

/* ------------------------------------------------ corrida Gemini x SenseNova */

const planoTeste = () => ({ ...planoPorHeuristica("me ajuda a decidir isso"), modo_anterior: null, carga_anterior: 0 });
const BOA = "Eu pesaria o que você me contou hoje com o que anotou em agosto. O ponto principal é outro: você ainda não disse o que quer.";

test("corrida: Gemini lento perde pra SenseNova que entra em paralelo depois do atraso", async () => {
  await comFetchPorProvedor({ sensenova: () => ok(BOA), groq: () => ok(TELEGRAFICA) }, async (vistas) => {
    const t0 = Date.now();
    const r = await gerarResposta({ prompt: "p", historico: [], plano: planoTeste() }, {
      temGeminiFn: () => true, atrasoSensenovaMs: 40,
      gerarGemini: () => new Promise(() => {}),            // Gemini que nunca responde
    });
    assert.equal(r.meta.provedor, "sensenova");
    assert.ok(Date.now() - t0 < 3000, "nao esperou o Gemini");
    assert.equal(vistas.some((u) => /groq/.test(u)), false);
  });
});

test("corrida: Gemini bom e rapido vence e a SenseNova nem parte", async () => {
  await comFetchPorProvedor({ sensenova: () => ok("nao devia ser chamada"), groq: () => ok(TELEGRAFICA) }, async (vistas) => {
    const r = await gerarResposta({ prompt: "p", historico: [], plano: planoTeste() }, {
      temGeminiFn: () => true, atrasoSensenovaMs: 5000,
      gerarGemini: async () => ({ dados: BOA, meta: { provedor: "gemini", modelo: "g" } }),
    });
    assert.equal(r.meta.provedor, "gemini");
    assert.equal(vistas.length, 0);
  });
});

test("corrida: Gemini que falha ou escreve mal entrega a vez pra SenseNova na hora", async () => {
  await comFetchPorProvedor({ sensenova: () => ok(BOA), groq: () => ok(TELEGRAFICA) }, async () => {
    const quebrado = await gerarResposta({ prompt: "p", historico: [], plano: planoTeste() }, {
      temGeminiFn: () => true, atrasoSensenovaMs: 60000,
      gerarGemini: async () => { throw new Error("429 quota"); },
    });
    assert.equal(quebrado.meta.provedor, "sensenova");
    assert.match(quebrado.meta.erros_antes[0], /gemini: 429 quota/);

    const ruim = await gerarResposta({ prompt: "p", historico: [], plano: planoTeste() }, {
      temGeminiFn: () => true, atrasoSensenovaMs: 60000,
      gerarGemini: async () => ({ dados: TELEGRAFICA, meta: { provedor: "gemini" } }),
    });
    assert.equal(ruim.meta.provedor, "sensenova");
    assert.match(ruim.meta.erros_antes[0], /gemini: reprovada/);
  });
});

/* ----------------------------------------------------------------- diario */

test("diário: antes das 4h ainda é o dia anterior", () => {
  assert.equal(diaDoDiario(new Date("2026-03-10T05:00:00Z")), "2026-03-09"); // 02h no Brasil
  assert.equal(diaDoDiario(new Date("2026-03-10T08:00:00Z")), "2026-03-10"); // 05h
});

test("diário: no máximo 3 notas, sem nota vazia, data nunca futura", () => {
  const nota = (texto, data) => ({ texto, data });
  const longo = "Almocei com Fulano e combinamos revisar o plano.";
  const r = sanearNotas({ notas: [nota("curta"), nota(longo, "2026-03-09"), nota(longo, "2027-01-01"), nota(longo, "xx"), nota(longo)] }, "2026-03-10");
  assert.deepEqual(r.map((n) => n.data), ["2026-03-09", "2026-03-10", "2026-03-10"]);
  assert.equal(sanearNotas({ notas: [nota(longo), nota(longo)] }, "2026-03-10", 1).length, 1);
  assert.deepEqual(sanearNotas(null, "2026-03-10"), []);
  assert.equal(diaValido("2026-01-01", "2026-03-10"), "2026-03-10");
  assert.equal(diaValido("2026-03-08", "2026-03-10"), "2026-03-08");
});

test("diário: estado do dia alimenta a meta", () => {
  const fala = (ordem) => ({ ordem, papel: "pessoa", meta: {} });
  const bloco = (ordem, ...status) => ({ ordem, papel: "cerebro", meta: { diario: { candidatas: status.map((s) => ({ status: s })) } } });
  assert.equal(estadoDoDia([]), "vazio");
  assert.equal(estadoDoDia([fala(2)]), "aberto");
  assert.equal(estadoDoDia([fala(2), bloco(3, "pendente")]), "escolhendo");
  assert.equal(estadoDoDia([fala(2), bloco(3, "guardada", "descartada")]), "fechado");
  assert.equal(estadoDoDia([fala(2), bloco(3, "guardada"), fala(4)]), "aberto");
  assert.equal(metaDoEstado("fechado").estado, "feita");
  assert.equal(ehPublico("/conversa/diario"), true);
  assert.equal(ehPublico("/conversa/api/diario"), false);
});
