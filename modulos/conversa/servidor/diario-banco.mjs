/**
 * Banco do Diario. Nao tem tabela nova: cada dia e uma conversa ARQUIVADA
 * (fora da lista de conversas) com o titulo "Diário AAAA-MM-DD". Os turnos
 * continuam achaveis pela busca de conversas; as notas aprovadas vao pra
 * `ideias` pelo core.
 */
import { createClient } from "@supabase/supabase-js";
import { tituloDoDia } from "./diario-regras.mjs";

if (typeof globalThis.WebSocket === "undefined") {
  const { default: WS } = await import("ws");
  globalThis.WebSocket = WS;
}

const sb = createClient(
  process.env.SUPABASE_URL || "http://invalido",
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || "invalido",
  { auth: { persistSession: false, autoRefreshToken: false } },
);

export async function buscarDiario(dia) {
  const { data, error } = await sb.from("conversas").select("id")
    .eq("titulo", tituloDoDia(dia)).eq("arquivada", true)
    .order("criado_em", { ascending: true }).limit(1);
  if (error) throw new Error(`buscarDiario: ${error.message}`);
  return (data && data[0]) || null;
}

export async function criarDiario(dia) {
  const { data, error } = await sb.from("conversas")
    .insert({ titulo: tituloDoDia(dia), arquivada: true }).select("id").single();
  if (error) throw new Error(`criarDiario: ${error.message}`);
  return data;
}

export async function turnosDoDiario(conversaId) {
  const { data, error } = await sb.from("conversa_turnos")
    .select("ordem, papel, texto, meta").eq("conversa_id", conversaId)
    .order("ordem", { ascending: true }).limit(200);
  if (error) throw new Error(`turnosDoDiario: ${error.message}`);
  return data || [];
}
