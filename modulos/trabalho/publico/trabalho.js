/* Modulo TRABALHO - tela.
   Mesma gramatica visual e mesmos padroes do app.js do Segundo Cerebro:
   um estado, um render, delegacao de evento no documento, sheet pros
   detalhes e toast pros avisos. Nada aqui toca o app principal. */

var BASE = "/trabalho/api";

/* ============================================================
   Estado
   ============================================================ */
var S = {
  tasks: [], prazos: {}, atividade: {}, usuario: null,
  /* Vista inicial: por status, so o que mexeu nos ultimos 7 dias. E o que mais se usa. */
  filtroPrazo: "", periodo: 7, fechadas: false, subtarefas: true,
  agrupar: "status", busca: "",
  quem: "eu", membros: [], projeto: "", truncado: false,
  respProjeto: "todos", quemCarregado: "eu",
  selecionadas: new Set(), visiveis: [],
  detalhes: new Map(), somenteLeitura: false, temGroq: false,
  carregando: true, carregadoEm: 0, doCache: false, erro: null,
  dailyHoras: 48, dailyUltima: null,
  statusOcultos: new Set(),
  planoUltimo: null, planoJanela: 48, planoNaDaily: false,
};

/* ============================================================
   Status ocultos (so na aba Status)
   ============================================================ */
var CHAVE_STATUS = "2brain-trabalho-status-ocultos";

function lerStatusOcultos() {
  try { return new Set(JSON.parse(localStorage.getItem(CHAVE_STATUS) || "[]")); }
  catch (e) { return new Set(); }
}
function salvarStatusOcultos() {
  try { localStorage.setItem(CHAVE_STATUS, JSON.stringify(Array.from(S.statusOcultos))); }
  catch (e) {}
}
S.statusOcultos = lerStatusOcultos();

/* Os status vem das tarefas que ja estao na mao, nao de rota nova: o filtro e de
   cliente e responde na hora, sem gastar requisicao no ClickUp.
   A contagem e sobre S.tasks inteiro, ignorando o proprio ocultamento, senao o
   chip apagado mostraria zero e voce nao saberia quanto esta escondendo. */
function statusDisponiveis() {
  var mapa = new Map();
  S.tasks.forEach(function (t) {
    var k = t.status || "sem status";
    if (!mapa.has(k)) mapa.set(k, { nome: k, cor: corHex(t.statusColor), n: 0 });
    mapa.get(k).n++;
  });
  return Array.from(mapa.values()).sort(function (a, b) { return a.nome.localeCompare(b.nome, "pt-BR"); });
}

var $ = function (s) { return document.querySelector(s); };

/* Na aba Projeto o servidor traz as tarefas de todo mundo e quem filtra o responsavel
   e o cliente (S.respProjeto), instantaneo. Nas outras abas vale Minhas/Equipe. */
function quemEfetivo() { return S.agrupar === "projeto" ? "todos" : S.quem; }

function idEu() { return S.usuario && S.usuario.id != null ? String(S.usuario.id) : ""; }

function porResponsavel(lista) {
  if (S.agrupar !== "projeto" || S.respProjeto === "todos") return lista;
  var alvo = S.respProjeto === "eu" ? idEu() : S.respProjeto;
  return lista.filter(function (t) { return (t.assigneesIds || []).indexOf(alvo) !== -1; });
}

function garantirMembros() {
  if (S.membros.length) return;
  api("/membros").then(function (r) { S.membros = r.membros || []; render(); }).catch(function () {});
}

var esc = function (s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
};

/* ============================================================
   Vocabulario
   ============================================================ */
var PRAZOS = [
  { chave: "", rotulo: "Todas" },
  { chave: "vencida", rotulo: "Vencidas", perigo: true },
  { chave: "hoje", rotulo: "Hoje" },
  { chave: "semana", rotulo: "7 dias" },
  { chave: "depois", rotulo: "Adiante" },
  { chave: "sem-prazo", rotulo: "Sem prazo" },
];
var NOME_PRAZO = {
  vencida: "Vencidas", hoje: "Vencem hoje", semana: "Próximos 7 dias",
  depois: "Mais adiante", "sem-prazo": "Sem prazo",
};
/* Cores do prazo saem dos tokens do app, entao acompanham o tema. */
var COR_PRAZO = {
  vencida: "var(--perigo)", hoje: "var(--alerta)", semana: "var(--acento)",
  depois: "var(--texto-3)", "sem-prazo": "var(--separador)",
};
var PERIODOS = [
  { chave: 0, rotulo: "Qualquer data", conta: "todas" },
  { chave: 7, rotulo: "Últimos 7 dias", conta: "d7" },
  { chave: 30, rotulo: "Últimos 30 dias", conta: "d30" },
];

/* ============================================================
   Rede
   ============================================================ */
function api(caminho, opcoes) {
  opcoes = opcoes || {};
  var cabecalhos = { "Content-Type": "application/json", "x-clickup-local": "1" };
  for (var k in (opcoes.headers || {})) cabecalhos[k] = opcoes.headers[k];
  return fetch(BASE + caminho, Object.assign({}, opcoes, { headers: cabecalhos })).then(function (res) {
    return res.json().catch(function () { return { erro: "Resposta ilegível do servidor" }; })
      .then(function (dados) {
        if (!res.ok) {
          var e = new Error(dados.erro || "Falhou");
          e.dica = dados.dica || "";
          throw e;
        }
        return dados;
      });
  });
}

/* ============================================================
   Utilidades
   ============================================================ */
function dataCurta(ms) {
  var d = new Date(ms);
  return String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0");
}
function desdeQuando(ms) {
  if (!ms) return "";
  var dias = Math.floor((Date.now() - ms) / 86400000);
  if (dias <= 0) return "mexida hoje";
  if (dias === 1) return "mexida ontem";
  if (dias < 30) return "mexida há " + dias + " dias";
  var meses = Math.floor(dias / 30);
  return "parada há " + meses + (meses === 1 ? " mês" : " meses");
}
function hora(ms) {
  return new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}
/* Markdown minimo, so o que aparece em descricao de tarefa do ClickUp. */
function markdown(texto) {
  var html = esc(texto);
  html = html.replace(/```([\s\S]*?)```/g, function (m, c) { return "<code>" + c.trim() + "</code>"; });
  html = html.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  html = html.replace(/^#{1,6}\s+(.+)$/gm, "<strong>$1</strong>");
  html = html.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  html = html.replace(/(^|\s)(https?:\/\/[^\s<]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  return html;
}
function corHex(c) { return /^#[0-9a-f]{6}$/i.test(c || "") ? c : "#8B90A0"; }

var toastTimer = null;
function toast(msg) {
  var t = $("#toast");
  t.textContent = msg;
  t.classList.add("visivel");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.classList.remove("visivel"); }, 2600);
}

/* Copia com reserva.
   navigator.clipboard so existe em contexto seguro, https ou localhost. Aberto
   pelo celular no IP da maquina o objeto nem existe, e a chamada morria calada.
   Entao: tenta a API moderna, cai no execCommand, e em qualquer caso avisa. */
function copiar(texto, aviso) {
  function reserva() {
    var area = document.createElement("textarea");
    area.value = texto;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "0";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, texto.length);  // iOS ignora select() sozinho
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(area);
    toast(ok ? aviso : "Nao consegui copiar aqui. Abra por https ou localhost.");
    return ok;
  }
  if (!navigator.clipboard || !navigator.clipboard.writeText) return reserva();
  navigator.clipboard.writeText(texto)
    .then(function () { toast(aviso); })
    .catch(reserva);
}

/* ============================================================
   Sheet
   ============================================================ */
function abrirSheet(titulo, html) {
  $("#sheetTitulo").textContent = titulo;
  $("#sheetCorpo").innerHTML = html;
  $("#sheet").classList.add("aberto");
  $("#cortina").classList.add("aberta");
}
function fecharSheet() {
  $("#sheet").classList.remove("aberto");
  $("#cortina").classList.remove("aberta");
}
$("#btnFechaSheet").addEventListener("click", fecharSheet);
$("#cortina").addEventListener("click", fecharSheet);
document.addEventListener("keydown", function (ev) {
  if (ev.key === "Escape") fecharSheet();
  if (ev.key === "/" && ["INPUT", "TEXTAREA"].indexOf(document.activeElement.tagName) === -1) {
    ev.preventDefault();
    $("#campoBusca").focus();
  }
});

/* ============================================================
   Filtros
   ============================================================ */
function chip(rotulo, ativo, atributo, valor, extra, n) {
  return '<button class="chip' + (ativo ? " ativo" : "") + (extra ? " " + extra : "") +
    '" ' + atributo + '="' + esc(valor) + '">' + esc(rotulo) +
    (n == null ? "" : '<span class="n">' + n + "</span>") + "</button>";
}

var CHECK = '<svg class="marca" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';

function renderFiltros() {
  if (S.erro) { $("#filtros").innerHTML = ""; return; }

  var total = 0;
  for (var k in S.prazos) total += S.prazos[k];

  var linhaPrazo = PRAZOS.map(function (p) {
    var n = p.chave ? (S.prazos[p.chave] || 0) : total;
    return chip(p.rotulo, S.filtroPrazo === p.chave, "data-prazo", p.chave, p.perigo ? "perigo" : "", n);
  }).join("");

  var linhaPeriodo = PERIODOS.map(function (p) {
    return chip(p.rotulo, S.periodo === p.chave, "data-periodo", String(p.chave), "", S.atividade[p.conta] == null ? 0 : S.atividade[p.conta]);
  }).join("");

  var linhaOpcoes =
    '<button class="chip' + (S.fechadas ? " ativo" : "") + '" data-liga="fechadas">' +
      (S.fechadas ? CHECK : "") + "Concluídas</button>" +
    '<button class="chip' + (S.subtarefas ? " ativo" : "") + '" data-liga="subtarefas">' +
      (S.subtarefas ? CHECK : "") + "Subtarefas</button>" +
    '<button class="chip" data-marcar-visiveis="1">Marcar visíveis</button>';

  /* So na aba Status: filtro que continua agindo numa aba onde voce nao ve os
     controles e armadilha. */
  var blocoStatus = "";
  if (S.agrupar === "status") {
    var listaSt = statusDisponiveis();
    var ocultas = listaSt.reduce(function (a, s) {
      return a + (S.statusOcultos.has(s.nome) ? s.n : 0);
    }, 0);
    var chipsSt = listaSt.map(function (s) {
      var off = S.statusOcultos.has(s.nome);
      return '<button class="chip tr-chip-status' + (off ? " apagado" : "") +
        '" data-status-alvo="' + esc(s.nome) + '" aria-pressed="' + (!off) + '">' +
        '<span class="ponto" style="background:' + s.cor + '"></span>' +
        esc(s.nome) + '<span class="n">' + s.n + "</span></button>";
    }).join("");
    blocoStatus =
      '<p class="tr-rot-filtro">Status na vista' +
        (ocultas ? '<span class="tr-ocultas">' + ocultas + " oculta(s)</span>" : "") + "</p>" +
      '<div class="faixa-chips"><div class="chips">' + chipsSt +
        (S.statusOcultos.size ? '<button class="chip" data-status-todos="1">Mostrar todos</button>' : "") +
      "</div></div>";
  }

  /* So na aba Equipe: de quem sao as tarefas. Em Minhas isso nao existe. */
  var blocoPessoa = "";
  if (S.agrupar !== "projeto" && S.quem !== "eu") {
    var chipsPessoa = chip("Todos", S.quem === "todos", "data-pessoa", "todos", "", null) +
      S.membros.map(function (m) { return chip(m.nome, S.quem === m.id, "data-pessoa", m.id, "", null); }).join("");
    blocoPessoa = '<p class="tr-rot-filtro">Pessoa</p>' +
      '<div class="faixa-chips"><div class="chips">' + chipsPessoa + "</div></div>" +
      (S.truncado ? '<p class="tr-recado">Muitas tarefas: mostrei as mais recentes. Escolha uma pessoa ou use o filtro de 7 dias para ver tudo.</p>' : "");
  }

  /* So na aba Projeto: escolher um projeto mostra as tarefas dele e nada mais. */
  var blocoProjeto = "";
  if (S.agrupar === "projeto") {
    var doResp = porResponsavel(S.tasks);
    var mapaProj = new Map();
    doResp.forEach(function (t) {
      var k = t.folder || t.list || "Sem projeto";
      mapaProj.set(k, (mapaProj.get(k) || 0) + 1);
    });
    var chipsResp = chip("Todos", S.respProjeto === "todos", "data-resp", "todos", "", null) +
      chip("Atribuídas a mim", S.respProjeto === "eu", "data-resp", "eu", "", null) +
      S.membros.filter(function (m) { return m.id !== idEu(); }).map(function (m) {
        return chip(m.nome, S.respProjeto === m.id, "data-resp", m.id, "", null);
      }).join("");
    var chipsProj = chip("Todos", !S.projeto, "data-projeto", "", "", doResp.length) +
      Array.from(mapaProj.keys()).sort(function (a, b) { return a.localeCompare(b, "pt-BR"); })
        .map(function (k) { return chip(k, S.projeto === k, "data-projeto", k, "", mapaProj.get(k)); }).join("");
    blocoProjeto = '<p class="tr-rot-filtro">Responsável</p>' +
      '<div class="faixa-chips"><div class="chips">' + chipsResp + "</div></div>" +
      '<p class="tr-rot-filtro">Projeto</p>' +
      '<div class="faixa-chips"><div class="chips">' + chipsProj + "</div></div>" +
      (S.truncado ? '<p class="tr-recado">Muitas tarefas: mostrei as mais recentes. Use o filtro de 7 dias para ver tudo.</p>' : "");
  }

  $("#filtros").innerHTML =
    blocoPessoa +
    blocoProjeto +
    blocoStatus +
    '<p class="tr-rot-filtro">Prazo</p>' +
    '<div class="faixa-chips"><div class="chips">' + linhaPrazo + "</div></div>" +
    '<p class="tr-rot-filtro">Última mexida</p>' +
    '<div class="faixa-chips"><div class="chips">' + linhaPeriodo + "</div></div>" +
    '<p class="tr-rot-filtro">Mostrar</p>' +
    '<div class="faixa-chips"><div class="chips">' + linhaOpcoes + "</div></div>";
}

/* ============================================================
   Lista
   ============================================================ */
function chaveGrupo(t) {
  if (S.agrupar === "prazo") return NOME_PRAZO[t.prazo] || t.prazo;
  if (S.agrupar === "status") return t.status;
  if (S.agrupar === "projeto") return t.folder || t.list || "Sem projeto";
  if (S.agrupar === "space") return t.space || "Sem espaço";
  return t.list || "Sem lista";
}
function corGrupo(t) {
  if (S.agrupar === "prazo") return COR_PRAZO[t.prazo] || "var(--separador)";
  if (S.agrupar === "status") return corHex(t.statusColor);
  return "var(--acento)";
}

function selosDaTarefa(t) {
  var cor = corHex(t.statusColor);
  var selos = ['<span class="selo-tipo" style="color:' + cor + ';background:' + cor + '22">' + esc(t.status) + "</span>"];
  if (t.dueDate) {
    var classe = t.prazo === "vencida" ? " vencida" : t.prazo === "hoje" ? " hoje" : "";
    var verbo = t.prazo === "vencida" ? "venceu" : "vence";
    selos.push('<span class="selo-prazo' + classe + '">' + verbo + " " + dataCurta(t.dueDate) + "</span>");
  }
  if (t.priority === "urgent" || t.priority === "high") {
    selos.push('<span class="selo-prazo prio">' + esc(t.priority) + "</span>");
  }
  return selos.join("");
}

function cartao(t) {
  var caminho = [t.space, t.folder, t.list].filter(Boolean)
    .map(function (p) { return "<span>" + esc(p) + "</span>"; }).join("");
  if (t.subtarefa) caminho += "<span>subtarefa</span>";

  var pe = [];
  t.tags.slice(0, 3).forEach(function (tag) { pe.push('<span class="tag">' + esc(tag) + "</span>"); });
  if (t.updated) pe.push("<span>" + esc(desdeQuando(t.updated)) + "</span>");
  if (quemEfetivo() !== "eu" && t.assignees.length) pe.unshift("<span>👤 " + esc(t.assignees.join(", ")) + "</span>");

  var marcada = S.selecionadas.has(t.id);
  return '<div class="nota tr-tarefa' + (marcada ? " marcada" : "") + '" style="--cor-area:' + corGrupo(t) + '">' +
    '<button class="tr-marcar" data-sel="' + esc(t.id) + '" aria-pressed="' + marcada + '" aria-label="Selecionar para a ordem de execução">' + CHECK + "</button>" +
    '<button class="tr-corpo" data-abrir="' + esc(t.id) + '">' +
      '<p class="tr-titulo">' + esc(t.name) + "</p>" +
      (caminho ? '<p class="tr-caminho">' + caminho + "</p>" : "") +
      '<div class="tr-selos">' + selosDaTarefa(t) + "</div>" +
      (pe.length ? '<div class="tr-pe">' + pe.join("") + "</div>" : "") +
    "</button>" +
  "</div>";
}

function esqueletos() {
  var um = '<div class="esqueleto"><div class="linha"></div><div class="linha"></div><div class="linha"></div></div>';
  return '<div class="lista">' + um + um + um + um + "</div>";
}

function filtradas() {
  var lista = porResponsavel(S.tasks);
  if (S.agrupar === "status" && S.statusOcultos.size) {
    lista = lista.filter(function (t) { return !S.statusOcultos.has(t.status || "sem status"); });
  }
  if (S.agrupar === "projeto" && S.projeto) {
    lista = lista.filter(function (t) { return (t.folder || t.list || "Sem projeto") === S.projeto; });
  }
  var termo = S.busca.toLowerCase().trim();
  if (!termo) return lista;
  return lista.filter(function (t) {
    return [t.name, t.list, t.folder, t.space, t.status, t.id, t.customId, t.tags.join(" "), t.assignees.join(" ")]
      .join(" ").toLowerCase().indexOf(termo) !== -1;
  });
}

function render() {
  var escondeQuem = S.agrupar === "projeto";
  if ($("#abasQuem").hidden && !escondeQuem) requestAnimationFrame(moverIndicadores);
  $("#abasQuem").hidden = escondeQuem;
  atualizarResumo();
  renderFiltros();
  var alvo = $("#conteudo");

  if (S.erro) {
    alvo.innerHTML = '<div class="tr-aviso"><strong>' + esc(S.erro.message) + "</strong>" +
      "<p>" + esc(S.erro.dica || "Confira o CLICKUP_API_TOKEN e tente atualizar.") + "</p></div>";
    S.visiveis = [];
    return pintarBarraSel();
  }
  if (S.carregando) { alvo.innerHTML = esqueletos(); return; }

  var tasks = filtradas();
  S.visiveis = tasks.map(function (t) { return t.id; });

  if (!tasks.length) {
    alvo.innerHTML = '<div class="vazio"><span class="emoji">🗂️</span>' +
      "<h3>Nada por aqui</h3><p>Nenhuma tarefa bate com esse filtro.</p></div>";
    return pintarBarraSel();
  }

  var grupos = new Map();
  tasks.forEach(function (t) {
    var k = chaveGrupo(t);
    if (!grupos.has(k)) grupos.set(k, { cor: corGrupo(t), itens: [] });
    grupos.get(k).itens.push(t);
  });

  var html = "";
  grupos.forEach(function (g, nome) {
    html += '<section class="tr-grupo">' +
      '<div class="tr-grupo-rot"><span class="bolinha" style="background:' + g.cor + '"></span>' +
        esc(nome) + '<span class="conta">' + g.itens.length + "</span></div>" +
      '<div class="lista">' + g.itens.map(cartao).join("") + "</div>" +
    "</section>";
  });
  alvo.innerHTML = html;

  // anima so quando a vista muda de verdade, senao filtrar faz tudo re-animar
  var chave = [S.agrupar, S.quem, S.projeto, S.respProjeto, S.busca, S.filtroPrazo, S.periodo, S.fechadas, S.subtarefas,
    Array.from(S.statusOcultos).sort().join(",")].join("|");
  if (chave !== render._vista) {
    render._vista = chave;
    alvo.querySelectorAll(".lista").forEach(function (l) { l.classList.add("animar"); });
    setTimeout(function () {
      alvo.querySelectorAll(".lista.animar").forEach(function (l) { l.classList.remove("animar"); });
    }, 400);
  }
  pintarBarraSel();
}

function atualizarResumo() {
  var alvo = $("#resumoTopo");
  if (S.erro) return (alvo.textContent = "Não consegui falar com o ClickUp.");
  if (S.carregando) return (alvo.textContent = "Carregando…");
  var vencidas = S.prazos.vencida || 0;
  var hoje = S.prazos.hoje || 0;
  var quem = S.usuario && S.usuario.nome ? S.usuario.nome + " · " : "";
  alvo.textContent = quem + S.tasks.length + " tarefa(s), " + vencidas + " vencida(s), " +
    hoje + " para hoje · " + hora(S.carregadoEm) + (S.doCache ? " (cache)" : "");
}

/* ============================================================
   Selecao
   ============================================================ */
function pintarBarraSel() {
  var n = S.selecionadas.size;
  $("#barraPlano").hidden = n === 0;
  // Esconder um status nao desmarca nada. Sem este aviso, "3 selecionadas" com duas
  // invisiveis parece bug.
  var fora = 0;
  S.selecionadas.forEach(function (id) { if (S.visiveis.indexOf(id) === -1) fora++; });
  $("#contagemSel").textContent = (n === 1 ? "1 selecionada" : n + " selecionadas") +
    (fora ? " · " + fora + " fora da vista" : "");
}

/* ============================================================
   Copiar a tarefa inteira
   ============================================================ */
function dataHora(ms) {
  if (!ms) return "";
  var d = new Date(Number(ms));
  return d.toLocaleDateString("pt-BR") + " " + hora(d.getTime());
}

/* Markdown puro, com todos os ids: da tarefa, das subtarefas e de cada comentario.
   E o que cola bem em outra ferramenta, em issue, em prompt de IA. */
function tarefaEmTexto(t, d) {
  d = d || {};
  var desc = String(d.description || t.description || "").trim();
  var L = [];
  L.push("# " + t.name, "");
  L.push("- ID: " + t.id + (t.customId ? " (custom: " + t.customId + ")" : ""));
  if (t.url) L.push("- URL: " + t.url);
  L.push("- Status: " + t.status);
  if (t.priority) L.push("- Prioridade: " + t.priority);
  if (t.dueDate) L.push("- Prazo: " + new Date(t.dueDate).toLocaleDateString("pt-BR"));
  if (t.assignees && t.assignees.length) L.push("- Responsáveis: " + t.assignees.join(", "));
  var onde = [t.space, t.folder, t.list].filter(Boolean).join(" > ");
  if (onde) L.push("- Onde: " + onde + (t.listId ? " (lista " + t.listId + ")" : ""));
  if (t.tags && t.tags.length) L.push("- Tags: " + t.tags.join(", "));
  if (t.created) L.push("- Criada: " + dataHora(t.created));
  if (t.updated) L.push("- Atualizada: " + dataHora(t.updated));
  L.push("", "## Descrição", "", desc || "(sem descrição)");

  if (d.subtasks && d.subtasks.length) {
    L.push("", "## Subtarefas (" + d.subtasks.length + ")", "");
    d.subtasks.forEach(function (s) {
      L.push("- [" + (s.fechada ? "x" : " ") + "] " + s.name + " (id: " + s.id + (s.status ? ", " + s.status : "") + ")");
    });
  }

  var cs = d.comentarios || [];
  L.push("", "## Comentários (" + cs.length + ")");
  if (d.comentariosErro) L.push("", "(não consegui ler os comentários: " + d.comentariosErro + ")");
  cs.forEach(function (c) {
    L.push("", "### " + (c.userNome || "?") + " · " + dataHora(c.em) + " (comentário " + c.id + ")", "", String(c.texto || "").trim());
  });
  return L.join("\n").trim() + "\n";
}

function tarefaEmJson(t, d) {
  d = d || {};
  var out = {};
  for (var k in t) out[k] = t[k];
  out.description = String(d.description || t.description || "");
  out.subtasks = d.subtasks || [];
  out.comentarios = d.comentarios || [];
  return JSON.stringify(out, null, 2);
}

/* ============================================================
   Detalhe da tarefa
   ============================================================ */
function corpoDetalhe(id) {
  var t = null;
  S.tasks.forEach(function (x) { if (x.id === id) t = x; });
  if (!t) return "";
  var d = S.detalhes.get(id);
  var texto = String((d && d.description) || t.description || "").trim();

  var blocos = "";

  blocos += '<div class="grupo"><div class="detalhe-bloco">' +
    '<p class="detalhe-rot">Onde vive</p>' +
    '<p class="detalhe-txt">' + esc([t.space, t.folder, t.list].filter(Boolean).join(" › ") || "sem lista") + "</p>" +
    '</div><div class="detalhe-bloco">' +
    '<p class="detalhe-rot">Situação</p>' +
    '<div class="tr-selos">' + selosDaTarefa(t) +
      (t.assignees.length ? '<span class="tag">👤 ' + esc(t.assignees.join(", ")) + "</span>" : "") +
      (t.updated ? '<span class="tag">' + esc(desdeQuando(t.updated)) + "</span>" : "") +
    "</div></div>" +
    '<div class="detalhe-bloco"><p class="detalhe-rot">Descrição</p>' +
      (texto ? '<div class="tr-desc">' + markdown(texto) + "</div>"
             : '<p class="tr-desc tr-vazio-txt">' + (d ? "Essa tarefa não tem descrição." : "Buscando descrição…") + "</p>") +
    "</div>" +
    (d && d.subtasks && d.subtasks.length
      ? '<div class="detalhe-bloco"><p class="detalhe-rot">Subtarefas</p><ul class="tr-filhas">' +
        d.subtasks.map(function (s) { return '<li class="' + (s.fechada ? "feita" : "") + '">' + esc(s.name) + "</li>"; }).join("") +
        "</ul></div>"
      : "") +
  "</div>";

  if (d) {
    var cs = d.comentarios || [];
    blocos += '<div class="detalhe-bloco" style="margin-top:16px"><p class="detalhe-rot">Comentários (' + cs.length + ")</p>" +
      (d.comentariosErro ? '<p class="tr-recado ruim">Não consegui ler os comentários: ' + esc(d.comentariosErro) + "</p>" : "") +
      (cs.length
        ? '<div class="tr-comentarios">' + cs.map(function (c) {
            return '<div class="tr-coment"><p class="tr-coment-cab"><strong>' + esc(c.userNome || "?") + "</strong> · " +
              esc(dataHora(c.em)) + "</p>" +
              '<div class="tr-desc">' + markdown(c.texto) + "</div></div>";
          }).join("") + "</div>"
        : (d.comentariosErro ? "" : '<p class="tr-desc tr-vazio-txt">Sem comentários.</p>')) +
    "</div>";
  }

  blocos += '<div class="tr-acoes" style="margin-top:16px">' +
    '<button class="btn" data-copiar-tudo="' + esc(id) + '"' + (d ? "" : " disabled") + ">" +
      (d ? "Copiar tarefa inteira" : "Carregando…") + "</button>" +
    '<button class="btn btn-suave" data-copiar-json="' + esc(id) + '"' + (d ? "" : " disabled") + ">Copiar JSON</button>" +
    '<button class="btn btn-suave" data-copiar="' + esc(id) + '">Copiar [CU-' + esc(id) + "]</button>" +
    (t.url ? '<a class="btn btn-suave" href="' + esc(t.url) + '" target="_blank" rel="noopener">Abrir no ClickUp</a>' : "") +
  "</div>";

  if (S.somenteLeitura) {
    blocos += '<p class="tr-recado">Modo somente leitura. Tire READ_ONLY=1 do .env para comentar e mudar status por aqui.</p>';
  } else {
    var opcoes = (d && d.statuses && d.statuses.opcoes) || [];
    blocos += '<div style="margin-top:16px">' +
      '<p class="detalhe-rot">Agir na tarefa</p>' +
      '<textarea class="campo" id="txt-' + esc(id) + '" placeholder="Escrever um comentário na tarefa"></textarea>' +
      '<div class="tr-linha-acao">' +
        '<button class="btn" data-comentar="' + esc(id) + '">Comentar</button>' +
        (opcoes.length
          ? '<select class="campo" id="st-' + esc(id) + '" aria-label="Novo status">' +
            opcoes.map(function (s) {
              return '<option value="' + esc(s.nome) + '"' + (s.nome === t.status ? " selected" : "") + ">" + esc(s.nome) + "</option>";
            }).join("") + "</select>" +
            '<button class="btn btn-suave" data-status="' + esc(id) + '">Mudar status</button>'
          : "") +
      "</div>" +
      '<p class="tr-recado" id="recado-' + esc(id) + '"></p>' +
    "</div>";
  }

  blocos += '<div style="height:12px"></div>';
  return blocos;
}

/* Busca descricao, subtarefas, comentarios e status validos, e repinta o sheet se
   ele ainda estiver nessa tarefa. Separada porque tambem roda depois de mudar status. */
function carregarDetalhe(id, nome) {
  return api("/tasks/" + encodeURIComponent(id)).then(function (detalhe) {
    if (S.somenteLeitura) return detalhe;
    return api("/tasks/" + encodeURIComponent(id) + "/statuses")
      .then(function (st) { detalhe.statuses = st; return detalhe; })
      .catch(function () { return detalhe; });
  }).then(function (detalhe) {
    S.detalhes.set(id, detalhe);
    if ($("#sheet").classList.contains("aberto") && $("#sheetTitulo").textContent === nome) {
      $("#sheetCorpo").innerHTML = corpoDetalhe(id);
    }
  }).catch(function () { /* fica com a descricao curta que veio na listagem */ });
}

function abrirTarefa(id) {
  var t = null;
  S.tasks.forEach(function (x) { if (x.id === id) t = x; });
  if (!t) return;
  abrirSheet(t.name, corpoDetalhe(id));
  if (!S.detalhes.has(id)) carregarDetalhe(id, t.name);
}

function recado(id, texto, tipo) {
  var alvo = document.getElementById("recado-" + id);
  if (!alvo) return;
  alvo.textContent = texto;
  alvo.className = "tr-recado" + (tipo ? " " + tipo : "");
}

function enviarComentario(id, botao) {
  var campo = document.getElementById("txt-" + id);
  var texto = (campo.value || "").trim();
  if (!texto) return recado(id, "Escreva alguma coisa antes.", "ruim");
  botao.disabled = true;
  recado(id, "Enviando…");
  api("/tasks/" + encodeURIComponent(id) + "/comment", { method: "POST", body: JSON.stringify({ texto: texto }) })
    .then(function () {
      var d = S.detalhes.get(id);
      if (d) {
        d.comentarios = (d.comentarios || []).concat([{
          id: "", userNome: (S.usuario && S.usuario.nome) || "você", em: Date.now(), texto: texto,
        }]);
        $("#sheetCorpo").innerHTML = corpoDetalhe(id);
      }
      recado(id, "Comentário postado no ClickUp.", "bom");
      toast("Comentário postado");
    })
    .catch(function (e) { recado(id, e.message + (e.dica ? " " + e.dica : ""), "ruim"); })
    .then(function () { botao.disabled = false; });
}

function enviarStatus(id, botao) {
  var escolha = document.getElementById("st-" + id);
  if (!escolha) return;
  var status = escolha.value;
  botao.disabled = true;
  recado(id, "Mudando…");
  api("/tasks/" + encodeURIComponent(id) + "/status", { method: "PUT", body: JSON.stringify({ status: status }) })
    .then(function (r) {
      S.tasks.forEach(function (x) { if (x.id === id) x.status = r.status; });
      toast("Status agora é " + r.status);
      return carregar();
    })
    .then(function () {
      // carregar() limpa os detalhes; busca de novo pro selo e os botoes de copiar voltarem
      var t = null;
      S.tasks.forEach(function (x) { if (x.id === id) t = x; });
      if (t) return carregarDetalhe(id, t.name);
    })
    .then(function () {
      recado(id, "Status atualizado.", "bom");
    })
    .catch(function (e) { recado(id, e.message + (e.dica ? " " + e.dica : ""), "ruim"); })
    .then(function () { botao.disabled = false; });
}

/* ============================================================
   Ordem de execucao
   ============================================================ */
/* O corpo sai numa funcao propria porque o rodape repinta sozinho quando voce troca
   a janela de horas, sem refazer o POST /plano. */
function corpoPlano(p) {
  var fonte = p.fonte === "groq"
    ? "Ordem sugerida pela Groq, modelo " + p.modelo
    : "Ordem montada localmente, sem IA";
  var itens = p.tarefas.map(function (t) {
    var titulo = t.url
      ? '<a href="' + esc(t.url) + '" target="_blank" rel="noopener">' + esc(t.name) + "</a>"
      : esc(t.name);
    return "<li><div><strong>" + titulo + "</strong>" +
      (t.list ? '<span class="motivo">' + esc(t.list) + "</span>" : "") +
      '<span class="motivo">' + esc(t.motivo) + "</span></div></li>";
  }).join("");

  /* JANELAS e a mesma lista que a daily usa, e a rota /daily so aceita 24, 48 ou 72.
     Escolher aqui nao muda a ordem: so diz com qual janela abrir a daily depois. */
  var chipsJanela = JANELAS.map(function (h) {
    return '<button class="chip' + (S.planoJanela === h ? " ativo" : "") +
      '" data-plano-horas="' + h + '">' + h + "h</button>";
  }).join("");

  return '<div class="insight-fonte"><span>' + esc(fonte) + ". Gerado às " + hora(p.geradoEm) + ".</span></div>" +
    (p.resumo ? '<p class="detalhe-txt" style="margin:0 0 16px;font-size:15px">' + esc(p.resumo) + "</p>" : "") +
    '<ol class="tr-plano">' + itens + "</ol>" +
    '<div class="tr-plano-pe">' +
      '<p class="tr-rot-filtro">Levar para a daily</p>' +
      '<div class="faixa-chips"><div class="chips">' + chipsJanela + "</div></div>" +
      '<p class="tr-desc">Estas ' + p.tarefas.length + ' tarefa(s) entram no bloco Proximas da daily, ' +
        'com o motivo desta ordem. O bloco Feito continua saindo dos seus comentarios.</p>' +
      '<div class="tr-acoes" style="margin-top:12px">' +
        '<button class="btn" data-plano-daily="1">Usar na daily</button>' +
      "</div>" +
    "</div><div style=\"height:14px\"></div>";
}

function gerarPlano() {
  var ids = Array.from(S.selecionadas);
  if (!ids.length) return;
  abrirSheet("Ordem de execução",
    '<div class="cartao-insight"><div class="pensando">' +
    '<span class="pontinhos"><i></i><i></i><i></i></span>' +
    (S.temGroq ? "Perguntando para a Groq…" : "Montando a ordem…") + "</div></div>");

  api("/plano", { method: "POST", body: JSON.stringify({ ids: ids }) })
    .then(function (p) {
      S.planoUltimo = p;
      abrirSheet("Ordem de execução", corpoPlano(p));
    })
    .catch(function (e) {
      abrirSheet("Ordem de execução",
        '<div class="tr-aviso"><strong>' + esc(e.message) + "</strong><p>" + esc(e.dica || "") + "</p></div>");
    });
}

/* ============================================================
   Daily
   ============================================================ */
var JANELAS = [24, 48, 72];

/* Troca o bloco Proximas pela ordem que voce escolheu a dedo no modal.
   Substituicao no CLIENTE, depois da resposta chegar: a rota /daily, o prompt da Groq
   e o bloco Feito continuam exatamente como sao. "Refazer" volta pro palpite da IA. */
function aplicarPlanoNaDaily(d) {
  if (!S.planoNaDaily || !S.planoUltimo) return d;
  d.proximas = S.planoUltimo.tarefas.map(function (t) {
    return {
      id: t.id, name: t.name, url: t.url, list: t.list, motivo: t.motivo,
      status: t.status, prazo: t.prazo, dueDate: t.dueDate,
    };
  });
  d.proximasFonte = "plano";
  return d;
}

/* Texto puro pro botao copiar. O que vai pro Slack nao pode ter tag. */
function dailyEmTexto(d) {
  var linhas = ["Daily - ultimas " + d.horas + "h", ""];
  if (d.resumo) linhas.push(d.resumo, "");
  if (d.feito && d.feito.length) {
    linhas.push("Feito:");
    d.feito.forEach(function (f) {
      linhas.push("- " + f.task);
      (f.pontos || []).forEach(function (p) { linhas.push("  . " + p); });
    });
    linhas.push("");
  }
  if (d.proximas && d.proximas.length) {
    linhas.push(d.proximasFonte === "plano" ? "Proximas (ordem escolhida):" : "Proximas:");
    d.proximas.forEach(function (p) {
      linhas.push("- " + p.name + (p.list ? " [" + p.list + "]" : ""));
      if (p.motivo) linhas.push("  por que: " + p.motivo);
      if (p.url) linhas.push("  " + p.url);
    });
  }
  return linhas.join("\n").trim();
}

function corpoDaily(d) {
  var fonte = d.fonte === "groq"
    ? "Daily escrita pela Groq, modelo " + d.modelo
    : "Groq indisponivel, daily montada localmente";

  var seletor = '<div class="faixa-chips"><div class="chips">' +
    JANELAS.map(function (h) {
      return '<button class="chip' + (d.horas === h ? " ativo" : "") + '" data-daily-horas="' + h + '">' + h + "h</button>";
    }).join("") + "</div></div>";

  var feito = (d.feito && d.feito.length)
    ? '<ul class="tr-daily-feito">' + d.feito.map(function (f) {
        return "<li><strong>" + esc(f.task) + "</strong>" +
          ((f.pontos && f.pontos.length)
            ? "<ul>" + f.pontos.map(function (p) { return "<li>" + esc(p) + "</li>"; }).join("") + "</ul>"
            : "") + "</li>";
      }).join("") + "</ul>"
    : '<p class="tr-desc tr-vazio-txt">Nenhum comentario seu nessa janela. Nada para relatar.</p>';

  var proximas = (d.proximas && d.proximas.length)
    ? '<ol class="tr-plano">' + d.proximas.map(function (p) {
        var titulo = p.url
          ? '<a href="' + esc(p.url) + '" target="_blank" rel="noopener">' + esc(p.name) + "</a>"
          : esc(p.name);
        return "<li><div><strong>" + titulo + "</strong>" +
          (p.list ? '<span class="motivo">' + esc(p.list) + "</span>" : "") +
          '<span class="motivo">' + esc(p.motivo) + "</span></div></li>";
      }).join("") + "</ol>"
    : '<p class="tr-desc tr-vazio-txt">Nenhuma tarefa aberta para sugerir.</p>';

  return '<div class="insight-fonte"><span>' + esc(fonte) + ". Gerado as " + hora(d.geradoEm) +
      ", " + d.comentarios + " comentario(s) em " + d.tarefasVarridas + " tarefa(s)." +
      (d.falhas ? " " + d.falhas + " tarefa(s) sem leitura de comentario." : "") + "</span></div>" +
    seletor +
    (d.resumo ? '<p class="detalhe-txt" style="margin:14px 0 18px;font-size:15px">' + esc(d.resumo) + "</p>" : "") +
    '<p class="detalhe-rot">Feito</p>' + feito +
    '<p class="detalhe-rot" style="margin-top:18px">Proximas' +
      (d.proximasFonte === "plano" ? '<span class="tr-ocultas">sua ordem de execução</span>' : "") +
    "</p>" + proximas +
    '<div class="tr-acoes" style="margin-top:18px">' +
      '<button class="btn" data-daily-copiar="1">Copiar daily</button>' +
      '<button class="btn btn-suave" data-daily-refazer="1">Refazer</button>' +
      (d.proximasFonte === "plano"
        ? '<button class="btn btn-suave" data-daily-semplano="1">Voltar à sugestão da IA</button>'
        : "") +
    "</div><div style=\"height:14px\"></div>";
}

function gerarDaily(horas, forcar) {
  S.dailyHoras = horas;
  abrirSheet("Daily",
    '<div class="cartao-insight"><div class="pensando">' +
    '<span class="pontinhos"><i></i><i></i><i></i></span>' +
    "Lendo seus comentarios das ultimas " + horas + "h" +
    (S.temGroq ? " e perguntando para a Groq" : "") + "\u2026</div></div>");

  var qs = "?horas=" + horas + (forcar ? "&atualizar=1" : "");
  api("/daily" + qs)
    .then(function (d) {
      S.dailyUltima = aplicarPlanoNaDaily(d);
      abrirSheet("Daily", corpoDaily(S.dailyUltima));
    })
    .catch(function (e) {
      abrirSheet("Daily",
        '<div class="tr-aviso"><strong>' + esc(e.message) + "</strong><p>" + esc(e.dica || "") + "</p></div>");
    });
}

/* ============================================================
   Opcoes
   ============================================================ */
function abrirOpcoes() {
  api("/health").then(function (h) {
    var linhas =
      '<div class="grupo"><button class="item" data-daily-abrir="1">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
          '<rect x="3" y="4.5" width="18" height="16" rx="3"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4M7.5 14h5"/></svg>' +
        '<div class="item-txt"><strong>Gerar daily</strong>' +
        "<span>Resumo dos seus comentarios e o que pegar agora</span></div></button></div>" +
      '<div class="grupo">' +
        '<div class="item"><div class="item-txt"><strong>Token do ClickUp</strong>' +
          "<span>" + (h.tokenConfigurado ? "configurado" : "faltando") + "</span></div></div>" +
        '<div class="item"><div class="item-txt"><strong>Groq</strong>' +
          "<span>" + (h.groq ? esc(h.groqModelo) + " · " + (h.groqChaves || 1) + " chave(s)" : "sem chave, a ordem sai por heurística") + "</span></div></div>" +
        '<div class="item"><div class="item-txt"><strong>Escrita</strong>' +
          "<span>" + (h.somenteLeitura ? "somente leitura" : "comentário e status liberados") + "</span></div></div>" +
        '<div class="item"><div class="item-txt"><strong>Onde roda</strong>' +
          "<span>" + esc(h.ondeRoda) + (h.mock ? " · modo MOCK" : "") + "</span></div></div>" +
      "</div>" +
      '<a class="btn btn-largo btn-suave" href="/" style="text-decoration:none">Voltar ao Segundo cérebro</a>' +
      '<div style="height:14px"></div>';
    abrirSheet("Módulo Trabalho", linhas);
  }).catch(function (e) {
    abrirSheet("Módulo Trabalho", '<div class="tr-aviso"><strong>' + esc(e.message) + "</strong><p>" + esc(e.dica || "") + "</p></div>");
  });
}

/* ============================================================
   Carga
   ============================================================ */
function carregar() {
  S.erro = null;
  if (!S.tasks.length) S.carregando = true;
  render();

  var qs = new URLSearchParams({
    closed: S.fechadas ? "1" : "0",
    subtasks: S.subtarefas ? "1" : "0",
  });
  if (S.filtroPrazo) qs.set("due", S.filtroPrazo);
  if (S.periodo) qs.set("atividade", String(S.periodo));
  var quemPedido = quemEfetivo();
  if (quemPedido !== "eu") qs.set("quem", quemPedido);

  return api("/tasks?" + qs.toString()).then(function (d) {
    S.tasks = d.tasks;
    S.prazos = d.prazos || {};
    S.atividade = d.atividade || {};
    S.usuario = d.usuario;
    S.somenteLeitura = d.somenteLeitura;
    S.temGroq = Boolean(d.groq);
    S.truncado = Boolean(d.truncado);
    S.quemCarregado = d.quem || quemPedido;
    S.carregadoEm = d.carregadoEm;
    S.doCache = d.cache;
    S.detalhes.clear();
    Array.from(S.selecionadas).forEach(function (id) {
      if (!d.tasks.some(function (t) { return t.id === id; })) S.selecionadas.delete(id);
    });
    S.carregando = false;
    render();
  }).catch(function (e) {
    S.carregando = false;
    S.erro = e;
    render();
  });
}

/* ============================================================
   Eventos
   ============================================================ */
document.addEventListener("click", function (ev) {
  var alvo;

  if ((alvo = ev.target.closest("[data-prazo]"))) {
    S.filtroPrazo = alvo.dataset.prazo;
    return carregar();
  }
  if ((alvo = ev.target.closest("[data-periodo]"))) {
    S.periodo = Number(alvo.dataset.periodo);
    return carregar();
  }
  if ((alvo = ev.target.closest("[data-liga]"))) {
    if (alvo.dataset.liga === "fechadas") S.fechadas = !S.fechadas;
    else S.subtarefas = !S.subtarefas;
    return carregar();
  }
  if (ev.target.closest("[data-marcar-visiveis]")) {
    S.visiveis.forEach(function (id) { S.selecionadas.add(id); });
    return render();
  }
  if ((alvo = ev.target.closest("[data-sel]"))) {
    var id = alvo.dataset.sel;
    if (S.selecionadas.has(id)) S.selecionadas.delete(id);
    else S.selecionadas.add(id);
    var cartaoEl = alvo.closest(".tr-tarefa");
    var marcado = S.selecionadas.has(id);
    alvo.setAttribute("aria-pressed", String(marcado));
    if (cartaoEl) cartaoEl.classList.toggle("marcada", marcado);
    return pintarBarraSel();
  }
  if ((alvo = ev.target.closest("[data-status-alvo]"))) {
    var st = alvo.dataset.statusAlvo;
    if (S.statusOcultos.has(st)) S.statusOcultos.delete(st);
    else S.statusOcultos.add(st);
    salvarStatusOcultos();
    return render();
  }
  if (ev.target.closest("[data-status-todos]")) {
    S.statusOcultos.clear();
    salvarStatusOcultos();
    return render();
  }
  if ((alvo = ev.target.closest("[data-plano-horas]"))) {
    S.planoJanela = Number(alvo.dataset.planoHoras);
    if (S.planoUltimo) abrirSheet("Ordem de execução", corpoPlano(S.planoUltimo));
    return;
  }
  if (ev.target.closest("[data-plano-daily]")) {
    if (!S.planoUltimo) return;
    S.planoNaDaily = true;
    return gerarDaily(S.planoJanela, false);
  }
  // Abrir pelo menu e pedir daily normal: nao carrega plano de outra hora sem querer.
  if (ev.target.closest("[data-daily-abrir]")) {
    S.planoNaDaily = false;
    return gerarDaily(S.dailyHoras, false);
  }
  if (ev.target.closest("[data-daily-semplano]")) {
    S.planoNaDaily = false;
    return gerarDaily(S.dailyHoras, false);
  }
  if ((alvo = ev.target.closest("[data-daily-horas]"))) return gerarDaily(Number(alvo.dataset.dailyHoras), false);
  if (ev.target.closest("[data-daily-refazer]")) {
    S.planoNaDaily = false;
    return gerarDaily(S.dailyHoras, true);
  }
  if (ev.target.closest("[data-daily-copiar]")) {
    if (!S.dailyUltima) return;
    copiar(dailyEmTexto(S.dailyUltima), "Daily copiada");
    return;
  }
  if ((alvo = ev.target.closest("[data-abrir]"))) return abrirTarefa(alvo.dataset.abrir);
  if ((alvo = ev.target.closest("[data-comentar]"))) return enviarComentario(alvo.dataset.comentar, alvo);
  if ((alvo = ev.target.closest("[data-status]"))) return enviarStatus(alvo.dataset.status, alvo);
  if ((alvo = ev.target.closest("[data-copiar-tudo], [data-copiar-json]"))) {
    var idc = alvo.dataset.copiarTudo || alvo.dataset.copiarJson;
    var tc = null;
    S.tasks.forEach(function (x) { if (x.id === idc) tc = x; });
    var dc = S.detalhes.get(idc);
    if (!tc || !dc) return toast("Ainda carregando a tarefa");
    if (alvo.dataset.copiarJson) return copiar(tarefaEmJson(tc, dc), "JSON copiado");
    return copiar(tarefaEmTexto(tc, dc), "Tarefa copiada com comentários e ids");
  }
  if ((alvo = ev.target.closest("[data-pessoa]"))) {
    S.quem = alvo.dataset.pessoa;
    return carregar();
  }
  if ((alvo = ev.target.closest("[data-resp]"))) {
    S.respProjeto = alvo.dataset.resp;
    S.projeto = "";
    return render();
  }
  if ((alvo = ev.target.closest("[data-projeto]"))) {
    S.projeto = alvo.dataset.projeto;
    return render();
  }
  if ((alvo = ev.target.closest("[data-quem-aba]"))) {
    var aba = alvo.dataset.quemAba;
    if ((aba === "eu") === (S.quem === "eu")) return;
    S.quem = aba === "eu" ? "eu" : "todos";
    $("#abasQuem").querySelectorAll("button").forEach(function (x) { x.classList.toggle("ativo", x === alvo); });
    moverIndicadores();
    if (aba === "equipe") garantirMembros();
    return carregar();
  }
  if ((alvo = ev.target.closest("[data-copiar]"))) {
    copiar("[CU-" + alvo.dataset.copiar + "]", "Copiado");
    return;
  }
});

$("#btnPlano").addEventListener("click", gerarPlano);
$("#btnLimparSel").addEventListener("click", function () {
  S.selecionadas.clear();
  render();
});
$("#btnAtualizar").addEventListener("click", function () { carregar(); });
$("#btnOpcoes").addEventListener("click", abrirOpcoes);

var buscaTimer = null;
$("#campoBusca").addEventListener("input", function (ev) {
  var v = ev.target.value;
  $("#caixaBusca").classList.toggle("tem-texto", Boolean(v));
  clearTimeout(buscaTimer);
  buscaTimer = setTimeout(function () { S.busca = v; render(); }, 180);
});
$("#btnLimpar").addEventListener("click", function () {
  $("#campoBusca").value = "";
  $("#caixaBusca").classList.remove("tem-texto");
  S.busca = "";
  render();
});

/* Segmentados: mesma mecanica do app principal, um indicador por nav. */
function moverIndicadorDe(nav, ind) {
  var ativo = nav.querySelector("button.ativo");
  if (!ativo) return;
  ind.style.width = ativo.offsetWidth + "px";
  ind.style.transform = "translateX(" + (ativo.offsetLeft - 2) + "px)";
}
function moverIndicadores() {
  moverIndicadorDe($("#abasGrupo"), $("#indicadorGrupo"));
  moverIndicadorDe($("#abasQuem"), $("#indicadorQuem"));
}
$("#abasGrupo").querySelectorAll("button").forEach(function (b) {
  b.addEventListener("click", function () {
    S.agrupar = b.dataset.grupo;
    $("#abasGrupo").querySelectorAll("button").forEach(function (x) {
      x.classList.toggle("ativo", x === b);
    });
    moverIndicadores();
    if (S.agrupar === "projeto") garantirMembros();
    // Projeto precisa das tarefas de todo mundo; so refaz a busca se o escopo mudou
    if (quemEfetivo() !== S.quemCarregado) carregar(); else render();
  });
});
window.addEventListener("resize", moverIndicadores);
requestAnimationFrame(moverIndicadores);

var _rolou = false;
addEventListener("scroll", function () {
  var agora = scrollY > 28;
  if (agora === _rolou) return;
  _rolou = agora;
  $("#barra").classList.toggle("rolou", agora);
}, { passive: true });

carregar();
