/* Diario: conversa curta sobre o dia e, no fim, as notas pra voce aprovar.
 * Tudo que vem do servidor entra por textContent (nada vira HTML). */
(function () {
  "use strict";

  var API = "/conversa/api/diario";
  var fluxo = document.getElementById("fluxo");
  var corpo = document.getElementById("corpo");
  var campo = document.getElementById("campo");
  var btnEnviar = document.getElementById("btnEnviar");
  var btnEncerrar = document.getElementById("btnEncerrar");

  var dia = null;
  var contou = false; // ha fala sua ainda sem virar nota
  var ocupado = false;

  function el(tag, classe, texto) {
    var e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto != null) e.textContent = texto;
    return e;
  }
  function paraBaixo() { corpo.scrollTop = corpo.scrollHeight; }
  function por(e) { fluxo.appendChild(e); paraBaixo(); return e; }
  function bolha(texto, quem) { return por(el("div", "cv-bolha " + quem, texto)); }
  function status(texto) { return por(el("div", "cv-status", texto)); }
  function erro(msg) { return por(el("div", "cv-erro", msg)); }
  function br(d) { return d.split("-").reverse().join("/"); }

  async function pedir(caminho, corpoReq) {
    var r = await fetch(API + caminho, corpoReq
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpoReq) }
      : {});
    var dados = null;
    try { dados = await r.json(); } catch (e) {}
    if (!r.ok) throw new Error((dados && dados.erro) || "Falhou (" + r.status + ")");
    return dados;
  }

  function travar(v) {
    ocupado = v;
    btnEnviar.disabled = v; campo.disabled = v; btnEncerrar.disabled = v;
    btnEncerrar.hidden = !contou;
  }

  function cartao(n) {
    var caixa = el("div", "cv-nota");

    function decidida() {
      caixa.className = "cv-nota decidida";
      caixa.textContent = "";
      caixa.appendChild(el("strong", null, (n.status === "guardada" ? "Guardada na base" : "Descartada") + " · " + br(n.data)));
      caixa.appendChild(el("p", null, n.texto));
    }
    if (n.status !== "pendente") { decidida(); return caixa; }

    var texto = el("textarea");
    texto.value = n.texto;
    texto.setAttribute("aria-label", "Texto da nota");
    var data = el("input");
    data.type = "date"; data.value = n.data; data.max = dia;
    var rotulo = el("label", null, "Aconteceu em ");
    rotulo.appendChild(data);

    var fora = el("button", "cv-btn-sec", "Descartar");
    var guardar = el("button", "cv-btn", "Guardar");

    async function decidir(acao) {
      fora.disabled = guardar.disabled = true;
      if (acao === "guardar") guardar.textContent = "Guardando…";
      try {
        var r = await pedir("/nota", { dia: dia, id: n.id, acao: acao, texto: texto.value, data: data.value });
        n = r.nota;
        decidida();
      } catch (e) {
        fora.disabled = guardar.disabled = false;
        guardar.textContent = "Guardar";
        alert(e.message);
      }
    }
    fora.addEventListener("click", function () { decidir("descartar"); });
    guardar.addEventListener("click", function () { decidir("guardar"); });

    var acoes = el("div", "cv-nota-acoes");
    acoes.appendChild(fora); acoes.appendChild(guardar);
    var pe = el("div", "cv-nota-pe");
    pe.appendChild(rotulo); pe.appendChild(acoes);
    caixa.appendChild(texto); caixa.appendChild(pe);
    return caixa;
  }

  function mostrarNotas(notas) {
    fluxo.querySelectorAll(".cv-nota, .cv-nota-titulo").forEach(function (e) { e.remove(); });
    var t = el("div", "cv-status cv-nota-titulo", notas.length
      ? "Escolha o que entra na base. Dá pra editar antes."
      : "Nada hoje que valha uma nota. O que você contou fica salvo na conversa.");
    por(t);
    notas.forEach(function (n) { por(cartao(n)); });
  }

  async function abrir(qual) {
    travar(true);
    fluxo.textContent = "";
    var aviso = status("Abrindo o diário…");
    try {
      var r = await pedir(qual ? "?dia=" + encodeURIComponent(qual) : "");
      aviso.remove();
      dia = r.dia;
      contou = r.estado === "aberto";

      (r.atrasados || []).forEach(function (a) {
        var b = el("button", "cv-btn-sec", "Ficou sem fechar: " + br(a.dia));
        b.addEventListener("click", function () { abrir(a.dia); });
        por(b);
      });
      if (dia !== r.hoje) {
        status("Diário de " + br(dia));
        var volta = el("button", "cv-btn-sec", "Voltar pra hoje");
        volta.addEventListener("click", function () { abrir(); });
        por(volta);
      }

      if (!r.turnos.length) bolha(r.pergunta, "cerebro");
      r.turnos.forEach(function (t) { bolha(t.texto, t.papel === "pessoa" ? "pessoa" : "cerebro"); });
      if (r.notas.length || r.estado === "fechado") mostrarNotas(r.notas);
    } catch (e) {
      aviso.remove();
      erro(e.message);
    }
    travar(false);
  }

  async function enviar() {
    var texto = campo.value.trim();
    if (!texto || ocupado || !dia) return;
    campo.value = ""; campo.style.height = "auto";
    var minha = bolha(texto, "pessoa");
    travar(true);
    var aviso = status("Anotando…");
    try {
      var r = await pedir("/responder", { dia: dia, texto: texto });
      aviso.remove();
      contou = true;
      bolha(r.mensagem, "cerebro");
    } catch (e) {
      aviso.remove(); minha.remove();
      campo.value = texto;
      erro(e.message);
    }
    travar(false);
    campo.focus();
  }

  async function encerrar() {
    if (ocupado) return;
    travar(true);
    var aviso = status("Separando o que vale guardar…");
    try {
      var r = await pedir("/encerrar", { dia: dia });
      aviso.remove();
      contou = false;
      mostrarNotas(r.notas);
    } catch (e) {
      aviso.remove();
      erro(e.message);
    }
    travar(false);
  }

  btnEnviar.addEventListener("click", enviar);
  btnEncerrar.addEventListener("click", encerrar);
  campo.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); enviar(); }
  });
  campo.addEventListener("input", function () {
    campo.style.height = "auto";
    campo.style.height = Math.min(campo.scrollHeight, 140) + "px";
  });

  abrir();
})();
