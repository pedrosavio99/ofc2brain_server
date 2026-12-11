/* Modulo TRABALHO - tela.
   Tres vistas, uma pergunta cada:
     Minhas   - o que eu preciso fazer?
     Equipe   - como esta o andamento de todo mundo?
     Projetos - o que ha neste projeto, e o que e meu?
   Um estado, um render, delegacao de evento no documento, sheet pros detalhes e
   gaveta lateral pra escolher projeto. Os filtros rodam no CLIENTE: trocar de
   status, periodo ou responsavel e instantaneo, sem ir ao ClickUp. */

var BASE = "/trabalho/api";

/* ============================================================
   Estado
   ============================================================ */
var CHAVE_LAYOUT = "2brain-trabalho-layout";
var CHAVE_PROJETO = "2brain-trabalho-projeto";

function lerJson(chave, padrao) {
  try { return JSON.parse(localStorage.getItem(chave) || "") || padrao; } catch (e) { return padrao; }
}
function guardarJson(chave, valor) {
  try { localStorage.setItem(chave, JSON.stringify(valor)); } catch (e) {}
}

var S = {
  vista: "minhas",                 // minhas | equipe | projetos
  tasks: [],                       // tarefas da vista atual, ainda sem filtro
  minhasTasks: [],                 // sempre as minhas: alimenta a gaveta e o achar()
  usuario: null,
  /* Vista inicial: por status, so o que mexeu nos ultimos 7 dias. */
  periodo: 7, filtroPrazo: "", fechadas: false, subtarefas: true,
  agrupar: "status",
  layout: lerJson(CHAVE_LAYOUT, "") || (window.matchMedia && matchMedia("(min-width: 900px)").matches ? "quadro" : "lista"),
  busca: "", statusSel: new Set(),
  resp: "todos",                   // projetos: todos | eu | id
  projeto: "", projetoNome: "", projetoEspaco: "",
  pessoa: "", diasEquipe: 7,       // equipe: pessoa aberta e janela
  catalogo: null, catalogoErro: "", buscaProj: "",
  truncado: false, reqId: 0,
  selecionadas: new Set(), visiveis: [],
  detalhes: new Map(), somenteLeitura: false, temGroq: false,
  carregando: true, carregadoEm: 0, doCache: false, erro: null,
  dailyHoras: 48, dailyUltima: null,
  planoUltimo: null, planoJanela: 48, planoNaDaily: false,
};

(function () {
  var p = lerJson(CHAVE_PROJETO, null);
  if (p && p.id) { S.projeto = p.id; S.projetoNome = p.nome || ""; S.projetoEspaco = p.espaco || ""; }
})();

var $ = function (s) { return document.querySelector(s); };

var esc = function (s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
};

/* ============================================================
   Vocabulario
   ============================================================ */
var PESO_PRAZO = { vencida: 0, hoje: 1, semana: 2, depois: 3, "sem-prazo": 4 };
var NOME_PRAZO = {
  vencida: "Vencidas", hoje: "Vencem hoje", semana: "Próximos 7 dias",
  depois: "Mais adiante", "sem-prazo": "Sem prazo",
};
var TILES_PRAZO = [
  { chave: "vencida", rotulo: "Vencidas", tom: "perigo" },
  { chave: "hoje", rotulo: "Hoje", tom: "alerta" },
  { chave: "semana", rotulo: "Próx. 7d", tom: "" },
  { chave: "sem-prazo", rotulo: "S/ prazo", tom: "" },
];
/* Cores do prazo saem dos tokens do app, entao acompanham o tema. */
var COR_PRAZO = {
  vencida: "var(--perigo)", hoje: "var(--alerta)", semana: "var(--acento)",
  depois: "var(--texto-3)", "sem-prazo": "var(--separador)",
};
var PERIODOS = [
  { chave: 7, rotulo: "7 dias" },
  { chave: 30, rotulo: "30 dias" },
  { chave: 0, rotulo: "Tudo" },
];
var AGRUPAMENTOS = [
  { chave: "status", rotulo: "Status" },
  { chave: "prazo", rotulo: "Prazo" },
  { chave: "projeto", rotulo: "Projeto" },
  { chave: "space", rotulo: "Espaço" },
  { chave: "list", rotulo: "Lista" },
];

/* ============================================================
   Dados derivados
   ============================================================ */
function fechada(t) { return t.statusType === "closed" || t.statusType === "done"; }

function achar(id) {
  var achada = null;
  [S.tasks, S.minhasTasks].forEach(function (lista) {
    if (!achada) lista.forEach(function (x) { if (x.id === id) achada = x; });
  });
  return achada;
}

function idEu() { return S.usuario && S.usuario.id != null ? String(S.usuario.id) : ""; }

/* Projeto = pasta, ou a lista quando ela nao esta em pasta. */
function projetoDe(t) {
  return {
    id: t.folderId ? "f:" + t.folderId : (t.listId ? "l:" + t.listId : ""),
    nome: t.folder || t.list || "Sem projeto",
    espaco: t.space || "",
  };
}

/* Fechada conta pela data em que fechou; aberta, pela ultima mexida. */
function noPeriodo(t, dias) {
  if (!dias) return true;
  var ref = fechada(t) && t.fechadaEm ? t.fechadaEm : (t.updated || t.created || 0);
  return ref >= Date.now() - dias * 86400000;
}

function respAtual() {
  if (S.vista === "projetos") return S.resp;
  if (S.vista === "equipe") return S.pessoa || "todos";
  return "todos";
}
function temResp(t, r) {
  if (r === "todos") return true;
  var ids = t.assigneesIds || [];
  if (r === "sem") return !ids.length;
  return ids.indexOf(r === "eu" ? idEu() : r) !== -1;
}

function ordemPrazo(a, b) {
  var d = PESO_PRAZO[a.prazo] - PESO_PRAZO[b.prazo];
  if (d !== 0) return d;
  if (a.dueDate && b.dueDate) return a.dueDate - b.dueDate;
  return (b.updated || 0) - (a.updated || 0);
}

/* O filtro inteiro num lugar so. `ignorar` tira UMA dimensao da conta: e assim que cada
   chip mostra quantas tarefas voce teria se o escolhesse, sem zerar o proprio grupo. */
function passa(t, ignorar) {
  if (!S.fechadas && fechada(t)) return false;
  if (!S.subtarefas && t.subtarefa) return false;
  if (ignorar !== "prazo" && S.filtroPrazo && t.prazo !== S.filtroPrazo) return false;
  if (ignorar !== "periodo" && S.vista !== "equipe" && !noPeriodo(t, S.periodo)) return false;
  if (ignorar !== "resp" && !temResp(t, respAtual())) return false;
  if (ignorar !== "status" && S.statusSel.size && !S.statusSel.has(t.status || "sem status")) return false;
  var termo = S.busca.toLowerCase().trim();
  if (termo) {
    var palheiro = [t.name, t.list, t.folder, t.space, t.status, t.id, t.customId, t.tags.join(" "), t.assignees.join(" ")]
      .join(" ").toLowerCase();
    if (palheiro.indexOf(termo) === -1) return false;
  }
  return true;
}

function filtradas(ignorar) {
  return S.tasks.filter(function (t) { return passa(t, ignorar); }).sort(ordemPrazo);
}

function statusDisponiveis() {
  var mapa = new Map();
  filtradas("status").forEach(function (t) {
    var k = t.status || "sem status";
    if (!mapa.has(k)) mapa.set(k, { nome: k, cor: corHex(t.statusColor), n: 0, rank: rankStatus(t) });
    mapa.get(k).n++;
  });
  return Array.from(mapa.values()).sort(function (a, b) {
    return a.rank - b.rank || a.nome.localeCompare(b.nome, "pt-BR");
  });
}
/* Ordem natural do fluxo: aberto, em andamento, concluido, fechado. */
function rankStatus(t) {
  return t.statusType === "open" ? 0 : t.statusType === "done" ? 2 : t.statusType === "closed" ? 3 : 1;
}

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
$("#cortina").addEventListener("click", function () { fecharSheet(); fecharGaveta(); });
document.addEventListener("keydown", function (ev) {
  if (ev.key === "Escape") { fecharSheet(); fecharGaveta(); }
  if (ev.key === "/" && ["INPUT", "TEXTAREA"].indexOf(document.activeElement.tagName) === -1) {
    ev.preventDefault();
    $("#campoBusca").focus();
  }
});

/* ============================================================
   Filtros e controles
   ============================================================ */
function chip(rotulo, ativo, atributo, valor, extra, n) {
  return '<button class="chip' + (ativo ? " ativo" : "") + (extra ? " " + extra : "") +
    '" ' + atributo + '="' + esc(valor) + '">' + esc(rotulo) +
    (n == null ? "" : '<span class="n">' + n + "</span>") + "</button>";
}
/* Uma linha de filtro: rotulo pequeno e chips na mesma faixa, pra nao empilhar altura. */
function linha(rotulo, html) {
  return '<div class="faixa-chips tr-linha"><div class="chips"><span class="tr-rot-inline">' + rotulo + "</span>" + html + "</div></div>";
}

var CHECK = '<svg class="marca" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';

function tilesPrazo() {
  var cont = {};
  filtradas("prazo").forEach(function (t) { if (!fechada(t)) cont[t.prazo] = (cont[t.prazo] || 0) + 1; });
  return '<div class="tr-tiles">' + TILES_PRAZO.map(function (p) {
    return '<button class="tr-tile ' + p.tom + (S.filtroPrazo === p.chave ? " ativo" : "") +
      '" data-prazo="' + p.chave + '" aria-pressed="' + (S.filtroPrazo === p.chave) + '">' +
      "<b>" + (cont[p.chave] || 0) + "</b><span>" + p.rotulo + "</span></button>";
  }).join("") + "</div>";
}

function chipsPeriodo() {
  var base = filtradas("periodo");
  return linha("Mexidas em", PERIODOS.map(function (p) {
    var n = base.filter(function (t) { return noPeriodo(t, p.chave); }).length;
    return chip(p.rotulo, S.periodo === p.chave, "data-periodo", String(p.chave), "", n);
  }).join(""));
}

function chipsStatus() {
  var lista = statusDisponiveis();
  var vistos = {};
  lista.forEach(function (s) { vistos[s.nome] = true; });
  // status escolhido que ficou com zero precisa continuar visivel, senao nao tem como desmarcar
  S.statusSel.forEach(function (nome) { if (!vistos[nome]) lista.push({ nome: nome, cor: "#8B90A0", n: 0 }); });
  var total = filtradas("status").length;
  return linha("Status",
    chip("Todos", !S.statusSel.size, "data-status-todos", "1", "", total) +
    lista.map(function (s) {
      var on = S.statusSel.has(s.nome);
      return '<button class="chip tr-chip-status' + (on ? " ativo" : "") + '" data-status-alvo="' + esc(s.nome) +
        '" aria-pressed="' + on + '"><span class="ponto" style="background:' + s.cor + '"></span>' +
        esc(s.nome) + '<span class="n">' + s.n + "</span></button>";
    }).join(""));
}

function blocoCtrl(n) {
  var opcoes = AGRUPAMENTOS.map(function (a) {
    return '<option value="' + a.chave + '"' + (S.agrupar === a.chave ? " selected" : "") + ">" + a.rotulo + "</option>";
  }).join("");
  return '<div class="tr-ctrl">' +
    '<label class="tr-agrupar"><span>Agrupar</span><select class="campo" id="selAgrupar">' + opcoes + "</select></label>" +
    '<div class="tr-alt" role="group" aria-label="Aparência">' +
      '<button class="' + (S.layout === "quadro" ? "ativo" : "") + '" data-layout="quadro">Quadro</button>' +
      '<button class="' + (S.layout === "lista" ? "ativo" : "") + '" data-layout="lista">Lista</button></div>' +
    '<button class="chip' + (S.fechadas ? " ativo" : "") + '" data-liga="fechadas">' + (S.fechadas ? CHECK : "") + "Concluídas</button>" +
    '<button class="chip' + (S.subtarefas ? " ativo" : "") + '" data-liga="subtarefas">' + (S.subtarefas ? CHECK : "") + "Subtarefas</button>" +
    '<span class="tr-espaco"></span>' +
    '<button class="chip" data-marcar-visiveis="1">Marcar todas</button>' +
    '<button class="btn tr-copiar-lista" data-copiar-lista="1"' + (n ? "" : " disabled") + ">Copiar " + n + " tarefa" + (n === 1 ? "" : "s") + "</button>" +
  "</div>";
}

/* Quem aparece como filtro de responsavel, e quantas tarefas cada um tem na vista. */
function chipsResponsavel() {
  var base = filtradas("resp");
  var pessoas = new Map();
  var semDono = 0, minhas = 0;
  base.forEach(function (t) {
    var ids = t.assigneesIds || [];
    if (!ids.length) semDono++;
    ids.forEach(function (id, i) {
      if (id === idEu()) minhas++;
      else {
        if (!pessoas.has(id)) pessoas.set(id, { id: id, nome: t.assignees[i] || id, n: 0 });
        pessoas.get(id).n++;
      }
    });
  });
  var outras = Array.from(pessoas.values()).sort(function (a, b) { return b.n - a.n || a.nome.localeCompare(b.nome, "pt-BR"); });
  return linha("Responsável",
    chip("Todos", S.resp === "todos", "data-resp", "todos", "", base.length) +
    chip("Atribuídas a mim", S.resp === "eu", "data-resp", "eu", "", minhas) +
    outras.map(function (p) { return chip(p.nome, S.resp === p.id, "data-resp", p.id, "", p.n); }).join("") +
    (semDono ? chip("Sem responsável", S.resp === "sem", "data-resp", "sem", "", semDono) : ""));
}

var SVG_PASTA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 012-2h4l2 2.5h8a2 2 0 012 2V17a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>';

function botaoProjeto() {
  return '<button class="tr-proj-botao" data-gaveta="1">' + SVG_PASTA +
    '<span class="tr-proj-txt"><small>Projeto</small><strong>' +
      esc(S.projeto ? S.projetoNome : "Escolher um projeto") + "</strong>" +
      (S.projeto && S.projetoEspaco ? "<em>" + esc(S.projetoEspaco) + "</em>" : "") + "</span>" +
    '<span class="tr-proj-trocar">' + (S.projeto ? "Trocar" : "Abrir") + "</span></button>";
}

function renderFiltros() {
  if (S.erro) return "";
  if (S.vista === "equipe") return filtrosEquipe();
  var visiveis = filtradas().length;

  if (S.vista === "projetos") {
    if (!S.projeto) return botaoProjeto();
    if (S.carregando) return botaoProjeto();
    return botaoProjeto() + chipsResponsavel() + tilesPrazo() + chipsPeriodo() + chipsStatus() + blocoCtrl(visiveis);
  }
  return tilesPrazo() + chipsPeriodo() + chipsStatus() + blocoCtrl(visiveis);
}

/* ============================================================
   Lista
   ============================================================ */
function infoGrupo(t) {
  if (S.agrupar === "prazo") {
    return { nome: NOME_PRAZO[t.prazo] || t.prazo, cor: COR_PRAZO[t.prazo] || "var(--separador)", rank: PESO_PRAZO[t.prazo] };
  }
  if (S.agrupar === "status") return { nome: t.status || "sem status", cor: corHex(t.statusColor), rank: rankStatus(t) };
  if (S.agrupar === "projeto") return { nome: projetoDe(t).nome, cor: "var(--acento)", rank: 0 };
  if (S.agrupar === "space") return { nome: t.space || "Sem espaço", cor: "var(--acento)", rank: 0 };
  return { nome: t.list || "Sem lista", cor: "var(--acento)", rank: 0 };
}

function selosDaTarefa(t) {
  var cor = corHex(t.statusColor);
  var selos = ['<span class="selo-tipo" style="color:' + cor + ';background:' + cor + '22">' + esc(t.status) + "</span>"];
  if (t.dueDate && !fechada(t)) {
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
  if (S.vista !== "minhas" && t.assignees.length) pe.push('<span class="tr-quem">👤 ' + esc(t.assignees.join(", ")) + "</span>");
  t.tags.slice(0, 3).forEach(function (tag) { pe.push('<span class="tag">' + esc(tag) + "</span>"); });
  if (t.updated) pe.push("<span>" + esc(desdeQuando(t.updated)) + "</span>");

  var marcada = S.selecionadas.has(t.id);
  var cor = S.agrupar === "prazo" ? (COR_PRAZO[t.prazo] || "var(--separador)") : corHex(t.statusColor);
  return '<div class="nota tr-tarefa' + (marcada ? " marcada" : "") + (fechada(t) ? " concluida" : "") + '" style="--cor-area:' + cor + '">' +
    '<button class="tr-marcar" data-sel="' + esc(t.id) + '" aria-pressed="' + marcada + '" aria-label="Selecionar tarefa">' + CHECK + "</button>" +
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

function gruposDe(tasks) {
  var grupos = new Map();
  tasks.forEach(function (t) {
    var g = infoGrupo(t);
    if (!grupos.has(g.nome)) grupos.set(g.nome, { nome: g.nome, cor: g.cor, rank: g.rank, itens: [] });
    grupos.get(g.nome).itens.push(t);
  });
  return Array.from(grupos.values()).sort(function (a, b) {
    return a.rank - b.rank || a.nome.localeCompare(b.nome, "pt-BR");
  });
}

/* A ordem que voce ve na tela, achatada. E a ordem do "copiar". */
function ordenarPorGrupo(tasks) {
  return gruposDe(tasks).reduce(function (acc, g) { return acc.concat(g.itens); }, []);
}

function gruposHtml(tasks) {
  return '<div class="tr-grupos tr-modo-' + S.layout + '">' + gruposDe(tasks).map(function (g) {
    return '<section class="tr-grupo">' +
      '<div class="tr-grupo-rot"><span class="bolinha" style="background:' + g.cor + '"></span>' +
        esc(g.nome) + '<span class="conta">' + g.itens.length + "</span></div>" +
      '<div class="lista">' + g.itens.map(cartao).join("") + "</div>" +
    "</section>";
  }).join("") + "</div>";
}

function htmlLista() {
  var tasks = filtradas();
  S.visiveis = tasks.map(function (t) { return t.id; });
  if (!tasks.length) {
    return '<div class="vazio"><span class="emoji">🗂️</span><h3>Nada por aqui</h3>' +
      "<p>Nenhuma tarefa bate com esses filtros. Tente \"Tudo\" no período ou limpe o status.</p></div>";
  }
  return gruposHtml(tasks);
}

/* ============================================================
   Equipe: o andamento geral
   ============================================================ */
function ativoHa(ms) {
  if (!ms) return "sem atividade";
  var min = Math.floor((Date.now() - ms) / 60000);
  if (min < 60) return "ativo agora há pouco";
  var h = Math.floor(min / 60);
  if (h < 24) return "ativo há " + h + "h";
  var d = Math.floor(h / 24);
  return d === 1 ? "ativo ontem" : "ativo há " + d + " dias";
}

function agregarEquipe() {
  var corte = Date.now() - S.diasEquipe * 86400000;
  var mapa = new Map();
  var tot = { abertas: 0, vencidas: 0, concl: 0, semDono: 0 };

  S.tasks.forEach(function (t) {
    var feita = fechada(t);
    var conclRecente = feita && (t.fechadaEm || t.updated || 0) >= corte;
    var ids = t.assigneesIds && t.assigneesIds.length ? t.assigneesIds : ["sem"];
    if (!feita) { tot.abertas++; if (t.prazo === "vencida") tot.vencidas++; if (ids[0] === "sem") tot.semDono++; }
    if (conclRecente) tot.concl++;

    ids.forEach(function (id, i) {
      var p = mapa.get(id);
      if (!p) {
        p = { id: id, nome: id === "sem" ? "Sem responsável" : (t.assignees[i] || id),
          abertas: 0, vencidas: 0, hoje: 0, concl: 0, ultima: 0, porStatus: new Map() };
        mapa.set(id, p);
      }
      if (conclRecente) p.concl++;
      if (!feita) {
        p.abertas++;
        if (t.prazo === "vencida") p.vencidas++;
        if (t.prazo === "hoje") p.hoje++;
        var k = t.status || "sem status";
        if (!p.porStatus.has(k)) p.porStatus.set(k, { nome: k, cor: corHex(t.statusColor), n: 0, rank: rankStatus(t) });
        p.porStatus.get(k).n++;
      }
      if ((t.updated || 0) > p.ultima) p.ultima = t.updated;
    });
  });

  var pessoas = Array.from(mapa.values()).sort(function (a, b) {
    if ((a.id === "sem") !== (b.id === "sem")) return a.id === "sem" ? 1 : -1;
    return b.abertas - a.abertas || b.concl - a.concl || a.nome.localeCompare(b.nome, "pt-BR");
  });
  return { tot: tot, pessoas: pessoas };
}

function iniciais(nome) {
  var p = String(nome).trim().split(/\s+/);
  return ((p[0] || "?")[0] + (p.length > 1 ? p[p.length - 1][0] : "")).toUpperCase();
}
function matiz(txt) {
  var h = 7;
  for (var i = 0; i < txt.length; i++) h = (h * 131 + txt.charCodeAt(i) * 17) % 360;
  return h;
}

function filtrosEquipe() {
  if (S.carregando) return "";
  var a = agregarEquipe().tot;
  var tile = function (n, rotulo, tom, id) {
    var tag = id ? "button" : "div";
    return "<" + tag + ' class="tr-tile ' + tom + (id && S.pessoa === id ? " ativo" : "") + '"' +
      (id ? ' data-pessoa="' + id + '"' : "") + "><b>" + n + "</b><span>" + rotulo + "</span></" + tag + ">";
  };
  return '<div class="tr-tiles">' +
    tile(a.abertas, "Em aberto", "") +
    tile(a.vencidas, "Vencidas", a.vencidas ? "perigo" : "") +
    tile(a.concl, "Concluídas em " + S.diasEquipe + "d", "ok") +
    tile(a.semDono, "Sem responsável", a.semDono ? "alerta" : "", a.semDono ? "sem" : "") +
  "</div>" +
  linha("Andamento dos últimos", [7, 30].map(function (d) {
    return chip(d + " dias", S.diasEquipe === d, "data-dias", String(d), "", null);
  }).join(""));
}

function cartaoPessoa(p) {
  var segmentos = Array.from(p.porStatus.values()).sort(function (a, b) { return a.rank - b.rank; })
    .map(function (s) {
      return '<i style="flex:' + s.n + ";background:" + s.cor + '" title="' + esc(s.nome) + ": " + s.n + '"></i>';
    }).join("");
  var legenda = Array.from(p.porStatus.values()).sort(function (a, b) { return a.rank - b.rank; }).slice(0, 4)
    .map(function (s) { return esc(s.nome) + " " + s.n; }).join(" · ");
  var semDono = p.id === "sem";
  return '<button class="tr-pessoa' + (S.pessoa === p.id ? " ativa" : "") + (semDono ? " sem" : "") + '" data-pessoa="' + esc(p.id) + '">' +
    '<span class="tr-pessoa-topo">' +
      '<span class="tr-avatar" style="background:' + (semDono ? "var(--texto-3)" : "hsl(" + matiz(p.nome + p.id) + " 52% 46%)") + '">' + (semDono ? "?" : esc(iniciais(p.nome))) + "</span>" +
      '<span class="tr-pessoa-id"><strong>' + esc(p.nome) + (p.id === idEu() ? " (você)" : "") + "</strong>" +
        "<small>" + esc(ativoHa(p.ultima)) + "</small></span>" +
      '<span class="tr-pessoa-num"><b>' + p.abertas + "</b><small>em aberto</small></span>" +
    "</span>" +
    '<span class="tr-barra-st">' + (segmentos || '<i style="flex:1;background:var(--separador)"></i>') + "</span>" +
    (legenda ? '<span class="tr-legenda">' + legenda + "</span>" : "") +
    '<span class="tr-pessoa-mini">' +
      '<span class="' + (p.vencidas ? "v" : "") + '">' + p.vencidas + " vencida" + (p.vencidas === 1 ? "" : "s") + "</span>" +
      "<span>" + p.hoje + " hoje</span>" +
      '<span class="c">' + p.concl + " concluída" + (p.concl === 1 ? "" : "s") + " em " + S.diasEquipe + "d</span>" +
    "</span></button>";
}

function htmlEquipe() {
  var ag = agregarEquipe();
  S.visiveis = [];
  if (!ag.pessoas.length) {
    return '<div class="vazio"><span class="emoji">👥</span><h3>Sem movimento</h3><p>Nenhuma tarefa encontrada na equipe.</p></div>';
  }
  var html = (S.truncado
      ? '<p class="tr-recado">Muitas tarefas: mostrei as mais recentes, então os números podem estar abaixo do real.</p>' : "") +
    '<div class="tr-pessoas">' + ag.pessoas.map(cartaoPessoa).join("") + "</div>";

  if (!S.pessoa) {
    return html + '<p class="tr-dica">Toque numa pessoa para ver as tarefas dela.</p>';
  }
  var quem = ag.pessoas.filter(function (p) { return p.id === S.pessoa; })[0];
  var tasks = filtradas();
  S.visiveis = tasks.map(function (t) { return t.id; });
  return html +
    '<div class="tr-pessoa-cab"><h2>Tarefas de ' + esc(quem ? quem.nome : "—") + "</h2>" +
      '<button class="chip" data-pessoa="">Fechar</button></div>' +
    chipsStatus() + blocoCtrl(tasks.length) +
    (tasks.length ? gruposHtml(tasks)
      : '<div class="vazio"><span class="emoji">✅</span><h3>Nada em aberto</h3><p>Nenhuma tarefa com esses filtros.</p></div>');
}

/* ============================================================
   Projetos
   ============================================================ */
function htmlProjetos() {
  if (!S.projeto) {
    S.visiveis = [];
    return '<div class="vazio"><span class="emoji">📁</span><h3>Escolha um projeto</h3>' +
      "<p>Abra a lista de projetos, toque em um e veja todas as tarefas dele. Dá pra filtrar só as suas e as dos últimos 7 dias.</p>" +
      '<button class="btn" data-gaveta="1" style="margin-top:14px">Abrir projetos</button></div>';
  }
  return (S.truncado
    ? '<p class="tr-recado">Projeto muito grande: mostrei as tarefas mais recentes.</p>' : "") + htmlLista();
}

/* ---- gaveta lateral ---- */
function minhasPorProjeto() {
  var mapa = new Map();
  S.minhasTasks.forEach(function (t) {
    if (fechada(t)) return;
    var p = projetoDe(t);
    if (!p.id) return;
    if (!mapa.has(p.id)) mapa.set(p.id, { id: p.id, nome: p.nome, espaco: p.espaco, n: 0 });
    mapa.get(p.id).n++;
  });
  return mapa;
}

function itemProjeto(id, nome, espaco, n, sub) {
  return '<button class="tr-proj-item' + (S.projeto === id ? " ativo" : "") + '" data-projeto-sel="' + esc(id) +
    '" data-nome="' + esc(nome) + '" data-espaco="' + esc(espaco) + '">' +
    SVG_PASTA + '<span class="tr-proj-nome">' + esc(nome) + (sub ? "<small>" + esc(sub) + "</small>" : "") + "</span>" +
    (n ? '<span class="n" title="Suas tarefas em aberto">' + n + "</span>" : "") + "</button>";
}

function renderGaveta() {
  var termo = S.buscaProj.toLowerCase().trim();
  var casa = function () {
    if (!termo) return true;
    return Array.prototype.slice.call(arguments).join(" ").toLowerCase().indexOf(termo) !== -1;
  };
  var meus = minhasPorProjeto();
  var html = "";

  var minhas = Array.from(meus.values()).filter(function (p) { return casa(p.nome, p.espaco); })
    .sort(function (a, b) { return b.n - a.n || a.nome.localeCompare(b.nome, "pt-BR"); });
  if (minhas.length) {
    html += '<p class="tr-gaveta-sec">Onde tenho tarefas</p>' +
      minhas.map(function (p) { return itemProjeto(p.id, p.nome, p.espaco, p.n, p.espaco); }).join("");
  }

  if (S.catalogo) {
    S.catalogo.forEach(function (e) {
      var itens = e.projetos.filter(function (p) { return casa(p.nome, e.space); });
      if (!itens.length) return;
      html += '<p class="tr-gaveta-sec">' + esc(e.space || "Sem espaço") + "</p>" +
        itens.map(function (p) {
          var sub = p.tipo === "pasta" ? (p.listas.length + " lista" + (p.listas.length === 1 ? "" : "s")) : "lista";
          return itemProjeto(p.id, p.nome, e.space, (meus.get(p.id) || {}).n || 0, sub);
        }).join("");
    });
  } else if (S.catalogoErro) {
    html += '<p class="tr-gaveta-aviso">Não consegui listar todos os projetos: ' + esc(S.catalogoErro) + ". Estão aqui só os seus.</p>";
  } else {
    html += '<p class="tr-gaveta-aviso">Carregando todos os projetos…</p>';
  }
  if (!html) html = '<p class="tr-gaveta-aviso">Nenhum projeto com esse nome.</p>';
  $("#gavetaCorpo").innerHTML = html;
}

function carregarCatalogo() {
  if (S.catalogoBuscando) return;
  S.catalogoBuscando = true;
  api("/projetos").then(function (r) { S.catalogo = r.espacos || []; S.catalogoErro = ""; })
    .catch(function (e) { S.catalogoErro = e.message; })
    .then(function () { S.catalogoBuscando = false; renderGaveta(); });
}

function abrirGaveta() {
  S.buscaProj = "";
  $("#buscaProj").value = "";
  renderGaveta();
  $("#gaveta").classList.add("aberta");
  $("#gaveta").setAttribute("aria-hidden", "false");
  $("#cortina").classList.add("aberta");
  if (!S.catalogo) carregarCatalogo();
  setTimeout(function () { $("#buscaProj").focus(); }, 280);
}
function fecharGaveta() {
  $("#gaveta").classList.remove("aberta");
  $("#gaveta").setAttribute("aria-hidden", "true");
  if (!$("#sheet").classList.contains("aberto")) $("#cortina").classList.remove("aberta");
}

function escolherProjeto(id, nome, espaco) {
  S.projeto = id; S.projetoNome = nome; S.projetoEspaco = espaco;
  S.resp = "todos"; S.statusSel.clear(); S.filtroPrazo = ""; S.tasks = [];
  guardarJson(CHAVE_PROJETO, { id: id, nome: nome, espaco: espaco });
  fecharGaveta();
  carregar();
}

/* ============================================================
   Copiar uma filtragem inteira: nome e id de cada tarefa
   ============================================================ */
function rotuloDoFiltro() {
  var partes = [];
  if (S.vista === "projetos") partes.push("Projeto: " + (S.projetoNome || "—"));
  else if (S.vista === "equipe") {
    var p = S.pessoa ? agregarEquipe().pessoas.filter(function (x) { return x.id === S.pessoa; })[0] : null;
    partes.push("Equipe" + (p ? ": " + p.nome : ""));
  } else partes.push("Minhas tarefas");
  if (S.vista === "projetos" && S.resp !== "todos") {
    var nomeResp = S.resp === "eu" ? "eu" : S.resp === "sem" ? "sem responsável" : S.resp;
    S.tasks.forEach(function (t) { (t.assigneesIds || []).forEach(function (id, i) { if (id === S.resp) nomeResp = t.assignees[i]; }); });
    partes.push("Responsável: " + nomeResp);
  }
  if (S.vista !== "equipe" && S.periodo) partes.push("mexidas nos últimos " + S.periodo + " dias");
  if (S.statusSel.size) partes.push("Status: " + Array.from(S.statusSel).join(", "));
  if (S.filtroPrazo) partes.push("Prazo: " + (NOME_PRAZO[S.filtroPrazo] || S.filtroPrazo));
  if (S.busca.trim()) partes.push('Busca: "' + S.busca.trim() + '"');
  return partes.join(" · ");
}

function linhaDaTarefa(t) {
  return "- " + t.name + " (" + t.id + (t.customId ? " · " + t.customId : "") + ")";
}

function listaEmTexto(tasks, cabecalho) {
  return [cabecalho + " — " + tasks.length + " tarefa" + (tasks.length === 1 ? "" : "s"), ""]
    .concat(tasks.map(linhaDaTarefa)).join("\n") + "\n";
}

/* ============================================================
   Render
   ============================================================ */
function renderConteudo() {
  if (S.erro) {
    S.visiveis = [];
    return '<div class="tr-aviso"><strong>' + esc(S.erro.message) + "</strong>" +
      "<p>" + esc(S.erro.dica || "Confira o CLICKUP_API_TOKEN e tente atualizar.") + "</p></div>";
  }
  if (S.vista === "projetos" && !S.projeto) return htmlProjetos();
  if (S.carregando) { S.visiveis = []; return esqueletos(); }
  if (S.vista === "equipe") return htmlEquipe();
  if (S.vista === "projetos") return htmlProjetos();
  return htmlLista();
}

function render() {
  atualizarResumo();
  $("#caixaBusca").hidden = (S.vista === "equipe" && !S.pessoa) || (S.vista === "projetos" && !S.projeto);

  // Re-renderizar o filtro volta a faixa de chips ao inicio; guardo onde estava.
  var rolagens = Array.prototype.map.call(document.querySelectorAll("#filtros .chips, #conteudo .chips"),
    function (el) { return el.scrollLeft; });

  $("#filtros").innerHTML = renderFiltros();
  var alvo = $("#conteudo");
  alvo.innerHTML = renderConteudo();

  Array.prototype.forEach.call(document.querySelectorAll("#filtros .chips, #conteudo .chips"), function (el, i) {
    if (rolagens[i]) el.scrollLeft = rolagens[i];
  });

  // anima so quando a vista muda de verdade, senao filtrar faz tudo re-animar
  var chave = [S.vista, S.agrupar, S.layout, S.projeto, S.pessoa, S.resp, S.busca, S.filtroPrazo, S.periodo,
    S.fechadas, S.subtarefas, Array.from(S.statusSel).sort().join(",")].join("|");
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
  var h = hora(S.carregadoEm) + (S.doCache ? " (cache)" : "");
  if (S.vista === "equipe") {
    var ag = agregarEquipe();
    return (alvo.textContent = ag.pessoas.length + " pessoa(s) · " + ag.tot.abertas + " em aberto, " +
      ag.tot.vencidas + " vencida(s) · " + h);
  }
  if (S.vista === "projetos") {
    return (alvo.textContent = S.projeto ? S.projetoNome + " · " + filtradas().length + " tarefa(s) na vista · " + h
      : "Escolha um projeto para ver as tarefas.");
  }
  var abertas = S.tasks.filter(function (t) { return !fechada(t); });
  var quem = S.usuario && S.usuario.nome ? S.usuario.nome + " · " : "";
  alvo.textContent = quem + abertas.length + " em aberto, " +
    abertas.filter(function (t) { return t.prazo === "vencida"; }).length + " vencida(s), " +
    abertas.filter(function (t) { return t.prazo === "hoje"; }).length + " para hoje · " + h;
}

/* ============================================================
   Selecao
   ============================================================ */
function pintarBarraSel() {
  var n = S.selecionadas.size;
  $("#barraPlano").hidden = n === 0;
  // Trocar o filtro nao desmarca nada. Sem este aviso, "3 selecionadas" com duas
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
  var t = achar(id);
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
  var t = achar(id);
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
      var tt = achar(id); if (tt) tt.status = r.status;
      toast("Status agora é " + r.status);
      return carregar();
    })
    .then(function () {
      // carregar() limpa os detalhes; busca de novo pro selo e os botoes de copiar voltarem
      var t = achar(id);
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
  var fonte = (p.fonte === "groq" || p.fonte === "sensenova")
    ? "Ordem sugerida pela " + (p.fonte === "groq" ? "Groq" : "SenseNova (reserva)") + ", modelo " + p.modelo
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
    (S.temGroq ? "Perguntando para a IA…" : "Montando a ordem…") + "</div></div>");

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
  var fonte = (d.fonte === "groq" || d.fonte === "sensenova")
    ? "Daily escrita pela " + (d.fonte === "groq" ? "Groq" : "SenseNova (reserva)") + ", modelo " + d.modelo
    : "IA indisponivel, daily montada localmente";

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
    (S.temGroq ? " e perguntando para a IA" : "") + "\u2026</div></div>");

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
          "<span>" + (h.groq ? esc(h.groqModelo) + " · " + (h.groqChaves || 1) + " chave(s)" : "sem chave") +
            (h.sensenova ? " · reserva SenseNova, " + (h.sensenovaChaves || 1) + " chave(s)" : "") + "</span></div></div>" +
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
function aplicarMeta(d) {
  if (d.usuario) S.usuario = d.usuario;
  if (d.somenteLeitura != null) S.somenteLeitura = d.somenteLeitura;
  if ("groq" in d) S.temGroq = Boolean(d.groq) || Boolean(d.sensenova);
  S.carregadoEm = d.carregadoEm || Date.now();
  S.doCache = Boolean(d.cache);
  S.truncado = Boolean(d.truncado);
}

function carregar() {
  S.erro = null;
  var vista = S.vista;
  if (vista === "projetos" && !S.projeto) {
    S.tasks = [];
    S.carregando = false;
    return render();
  }
  var meu = ++S.reqId;   // resposta de uma vista que o usuario ja deixou nao pode sobrescrever a atual
  if (!S.tasks.length) S.carregando = true;
  render();

  var rota;
  if (vista === "equipe") rota = "/equipe?dias=" + S.diasEquipe;
  else {
    var qs = new URLSearchParams({ closed: S.fechadas ? "1" : "0", subtasks: "1" });
    if (vista === "projetos") { qs.set("quem", "todos"); qs.set("projeto", S.projeto); }
    rota = "/tasks?" + qs.toString();
  }

  return api(rota).then(function (d) {
    if (meu !== S.reqId) return;
    aplicarMeta(d);
    S.tasks = d.tasks;
    if (vista === "minhas") S.minhasTasks = d.tasks;
    S.detalhes.clear();
    Array.from(S.selecionadas).forEach(function (id) { if (!achar(id)) S.selecionadas.delete(id); });
    S.carregando = false;
    render();
  }).catch(function (e) {
    if (meu !== S.reqId) return;
    S.carregando = false;
    S.erro = e;
    render();
  });
}

function mudarVista(v) {
  if (v === S.vista) return;
  S.vista = v;
  S.statusSel.clear(); S.filtroPrazo = ""; S.pessoa = ""; S.busca = "";
  $("#campoBusca").value = "";
  $("#caixaBusca").classList.remove("tem-texto");
  S.tasks = v === "minhas" ? S.minhasTasks : [];
  S.truncado = false;
  $("#abasVista").querySelectorAll("button").forEach(function (b) {
    b.classList.toggle("ativo", b.dataset.vista === v);
  });
  moverIndicador();
  if (v === "projetos" && !S.projeto) {
    S.carregando = false;
    render();
    return abrirGaveta();
  }
  carregar();
}

/* ============================================================
   Eventos
   ============================================================ */
function alternar(conjunto, valor) {
  if (conjunto.has(valor)) conjunto.delete(valor); else conjunto.add(valor);
}

document.addEventListener("click", function (ev) {
  var alvo;

  if ((alvo = ev.target.closest("[data-vista]"))) return mudarVista(alvo.dataset.vista);

  if ((alvo = ev.target.closest("[data-prazo]"))) {
    S.filtroPrazo = S.filtroPrazo === alvo.dataset.prazo ? "" : alvo.dataset.prazo;
    return render();
  }
  if ((alvo = ev.target.closest("[data-periodo]"))) {
    S.periodo = Number(alvo.dataset.periodo);
    return render();
  }
  if ((alvo = ev.target.closest("[data-dias]"))) {
    S.diasEquipe = Number(alvo.dataset.dias);
    return carregar();
  }
  if ((alvo = ev.target.closest("[data-liga]"))) {
    if (alvo.dataset.liga === "fechadas") {
      S.fechadas = !S.fechadas;
      // Equipe ja traz as concluidas recentes; as outras vistas precisam buscar
      return S.vista === "equipe" ? render() : carregar();
    }
    S.subtarefas = !S.subtarefas;
    return render();
  }
  if ((alvo = ev.target.closest("[data-layout]"))) {
    S.layout = alvo.dataset.layout;
    guardarJson(CHAVE_LAYOUT, S.layout);
    return render();
  }
  if ((alvo = ev.target.closest("[data-status-alvo]"))) {
    alternar(S.statusSel, alvo.dataset.statusAlvo);
    return render();
  }
  if (ev.target.closest("[data-status-todos]")) {
    S.statusSel.clear();
    return render();
  }
  if ((alvo = ev.target.closest("[data-resp]"))) {
    S.resp = alvo.dataset.resp;
    return render();
  }
  if ((alvo = ev.target.closest("[data-pessoa]"))) {
    var quemId = alvo.dataset.pessoa;
    S.pessoa = S.pessoa === quemId ? "" : quemId;
    S.statusSel.clear();
    render();
    if (S.pessoa) requestAnimationFrame(function () {
      var cab = document.querySelector(".tr-pessoa-cab");
      if (cab) cab.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return;
  }
  if (ev.target.closest("[data-gaveta]")) return abrirGaveta();
  if ((alvo = ev.target.closest("[data-projeto-sel]"))) {
    return escolherProjeto(alvo.dataset.projetoSel, alvo.dataset.nome, alvo.dataset.espaco);
  }

  if (ev.target.closest("[data-marcar-visiveis]")) {
    S.visiveis.forEach(function (id) { S.selecionadas.add(id); });
    return render();
  }
  if ((alvo = ev.target.closest("[data-sel]"))) {
    var id = alvo.dataset.sel;
    alternar(S.selecionadas, id);
    var cartaoEl = alvo.closest(".tr-tarefa");
    var marcado = S.selecionadas.has(id);
    alvo.setAttribute("aria-pressed", String(marcado));
    if (cartaoEl) cartaoEl.classList.toggle("marcada", marcado);
    return pintarBarraSel();
  }

  if (ev.target.closest("[data-copiar-lista]")) {
    var visiveis = ordenarPorGrupo(filtradas());
    return copiar(listaEmTexto(visiveis, rotuloDoFiltro()), visiveis.length + " tarefa(s) copiadas com nome e id");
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
    var tc = achar(idc);
    var dc = S.detalhes.get(idc);
    if (!tc || !dc) return toast("Ainda carregando a tarefa");
    if (alvo.dataset.copiarJson) return copiar(tarefaEmJson(tc, dc), "JSON copiado");
    return copiar(tarefaEmTexto(tc, dc), "Tarefa copiada com comentários e ids");
  }
  if ((alvo = ev.target.closest("[data-copiar]"))) {
    copiar("[CU-" + alvo.dataset.copiar + "]", "Copiado");
    return;
  }
});

document.addEventListener("change", function (ev) {
  if (ev.target.id === "selAgrupar") {
    S.agrupar = ev.target.value;
    render();
  }
});

$("#btnPlano").addEventListener("click", gerarPlano);
$("#btnCopiarSel").addEventListener("click", function () {
  var tasks = Array.from(S.selecionadas).map(achar).filter(Boolean);
  if (!tasks.length) return;
  copiar(listaEmTexto(tasks, "Selecionadas"), tasks.length + " tarefa(s) copiadas com nome e id");
});
$("#btnLimparSel").addEventListener("click", function () {
  S.selecionadas.clear();
  render();
});
$("#btnAtualizar").addEventListener("click", function () { carregar(); });
$("#btnOpcoes").addEventListener("click", abrirOpcoes);
$("#btnFechaGaveta").addEventListener("click", fecharGaveta);
$("#buscaProj").addEventListener("input", function (ev) {
  S.buscaProj = ev.target.value;
  renderGaveta();
});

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

/* Segmentado das vistas: mesma mecanica do app principal. */
function moverIndicador() {
  var ativo = $("#abasVista").querySelector("button.ativo");
  var ind = $("#indicadorVista");
  if (!ativo) return;
  ind.style.width = ativo.offsetWidth + "px";
  ind.style.transform = "translateX(" + (ativo.offsetLeft - 2) + "px)";
}
window.addEventListener("resize", moverIndicador);
requestAnimationFrame(moverIndicador);


var _rolou = false;
addEventListener("scroll", function () {
  var agora = scrollY > 28;
  if (agora === _rolou) return;
  _rolou = agora;
  $("#barra").classList.toggle("rolou", agora);
}, { passive: true });



carregar();
