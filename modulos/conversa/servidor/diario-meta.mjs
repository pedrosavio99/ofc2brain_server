/** Meta diaria do DIARIO, lida pelo modulo metas. */
import { buscarDiario, turnosDoDiario } from "./diario-banco.mjs";
import { diaDoDiario, estadoDoDia, metaDoEstado } from "./diario-regras.mjs";

async function verificar() {
  const conversa = await buscarDiario(diaDoDiario());
  return metaDoEstado(conversa ? estadoDoDia(await turnosDoDiario(conversa.id)) : "vazio");
}

export default { id: "diario", rotulo: "Diário", verificar };
