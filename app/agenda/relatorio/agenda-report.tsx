"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppHeader } from "@/components/app-header";
import { financeErrorMessage } from "@/lib/finance-errors";
import { createClient } from "@/lib/supabase/client";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages.mjs";
import { escapeCsvField } from "@/lib/finance-calculations.mjs";

type Role = "admin" | "corretor";
type Agent = { id: string; full_name: string | null };
type FollowUpSource = {
  id: string;
  client_id: string;
  due_at: string;
  note: string | null;
  completed_at: string | null;
  assigned_agent: string;
  clients: { name: string } | { name: string }[] | null;
};
type FollowUp = FollowUpSource & { client_name: string; agent_name: string };
type Filters = { from: string; to: string; status: string; agent: string; search: string };

const pad = (value: number) => String(value).padStart(2, "0");
const dateKey = (value: Date) => `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
const dateTimeLabel = (value: string) => new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
const dateLabel = (value: string) => new Date(value + "T12:00:00").toLocaleDateString("pt-BR");
const inputClass = "mt-1 w-full rounded-xl border border-[var(--line)] bg-[#111315] px-3 py-2.5 text-sm text-[var(--ink)] outline-none focus:border-[var(--green)]";
const labelClass = "block text-sm font-medium text-[var(--ink)]";
const clientName = (item: FollowUpSource) => Array.isArray(item.clients) ? item.clients[0]?.name ?? "Cliente" : item.clients?.name ?? "Cliente";
const localDateOf = (value: string) => dateKey(new Date(value));
const isOverdue = (item: FollowUp, today: string) => !item.completed_at && localDateOf(item.due_at) < today;

function initialRange() {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
  return { from: dateKey(start), to: dateKey(end) };
}

export function AgendaReport() {
  const router = useRouter();
  const [role, setRole] = useState<Role | null>(null);
  const [rows, setRows] = useState<FollowUp[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filters>({ ...initialRange(), status: "todos", agent: "todos", search: "" });
  const today = dateKey(new Date());
  const isAdmin = role === "admin";

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const supabase = createClient();
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) { router.replace("/login?redirect=%2Fagenda%2Frelatorio&expired=1"); return; }
      const { data: profile, error: profileError } = await supabase.from("profiles").select("role,full_name").eq("id", user.id).single();
      if (profileError) throw profileError;
      if (profile.role !== "admin" && profile.role !== "corretor") throw new Error("Este relatório está disponível para administradores e corretores.");
      let followUpsQuery = supabase.from("follow_ups").select("id,client_id,due_at,note,completed_at,assigned_agent,clients!inner(name)")
        .order("due_at", { ascending: true });
      if (profile.role === "corretor") followUpsQuery = followUpsQuery.eq("assigned_agent", user.id);
      const followUps = await fetchAllPages<FollowUpSource>((from, to) => followUpsQuery.range(from, to));
      const agentRows = profile.role === "admin"
        ? await fetchAllPages<Agent>((from, to) => supabase.from("profiles").select("id,full_name").eq("role", "corretor").order("full_name").range(from, to))
        : [{ id: user.id, full_name: profile.full_name }];
      const agentNames = new Map(agentRows.map((agent) => [agent.id, agent.full_name || "Corretor"]));
      setRole(profile.role as Role);
      setAgents(agentRows);
      setRows(followUps.map((row) => ({ ...row, client_name: clientName(row), agent_name: agentNames.get(row.assigned_agent) ?? "Corretor" })));
    } catch (cause) {
      setError(financeErrorMessage(cause, "Não foi possível carregar o relatório da agenda."));
    } finally { setLoading(false); }
  }, [router]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadReport(); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadReport]);

  const filtered = useMemo(() => {
    const term = filter.search.trim().toLocaleLowerCase("pt-BR");
    return rows.filter((item) => {
      const dueDate = localDateOf(item.due_at);
      if (filter.from && dueDate < filter.from || filter.to && dueDate > filter.to) return false;
      if (filter.agent !== "todos" && item.assigned_agent !== filter.agent) return false;
      if (filter.status === "pendentes" && item.completed_at) return false;
      if (filter.status === "concluidos" && !item.completed_at) return false;
      if (filter.status === "atrasados" && !isOverdue(item, today)) return false;
      return !term || `${item.client_name} ${item.note ?? ""} ${item.agent_name}`.toLocaleLowerCase("pt-BR").includes(term);
    }).sort((a, b) => a.due_at.localeCompare(b.due_at));
  }, [rows, filter, today]);

  const pendingCount = filtered.filter((item) => !item.completed_at).length;
  const completedCount = filtered.filter((item) => Boolean(item.completed_at)).length;
  const overdueCount = filtered.filter((item) => isOverdue(item, today)).length;

  function exportCsv() {
    const header = ["Data e horário", "Cliente", "Anotação", "Corretor", "Status"];
    const body = filtered.map((item) => [dateTimeLabel(item.due_at), item.client_name, item.note ?? "", item.agent_name, item.completed_at ? "Concluído" : isOverdue(item, today) ? "Atrasado" : "Agendado"]);
    const csv = "\uFEFF" + [header, ...body].map((line) => line.map((value) => escapeCsvField(value)).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `relatorio-agenda-${filter.from}-a-${filter.to}.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const selectedAgent = agents.find((agent) => agent.id === filter.agent)?.full_name;
  return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-7xl px-5 py-7 sm:px-7 sm:py-10">
    <header className="flex flex-wrap items-end justify-between gap-4 print:hidden"><div><p className="text-[10px] font-bold uppercase tracking-[.18em] text-[var(--green)]">CRM / Agenda</p><h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Relatório de agendamentos</h1><p className="mt-2 text-sm text-[var(--muted)]">Acompanhe os retornos, clientes e tarefas por corretor e período.</p></div><div className="flex flex-wrap gap-2"><Link href="/agenda" className="crm-secondary-action">Voltar à agenda</Link><button type="button" onClick={exportCsv} className="crm-secondary-action">Exportar CSV</button><button type="button" onClick={() => window.print()} className="crm-primary-action">Salvar em PDF</button></div></header>
    {error && <p role="alert" className="mt-5 rounded-xl border border-rose-300/30 bg-rose-300/10 p-3 text-sm text-rose-100">{error}</p>}
    <section className="crm-dashboard-panel mt-6 p-4 sm:p-5 print:hidden"><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"><label className={labelClass}>De<input type="date" className={inputClass} value={filter.from} onChange={(event) => setFilter((current) => ({ ...current, from: event.target.value }))} /></label><label className={labelClass}>Até<input type="date" className={inputClass} value={filter.to} onChange={(event) => setFilter((current) => ({ ...current, to: event.target.value }))} /></label><label className={labelClass}>Situação<select className={inputClass} value={filter.status} onChange={(event) => setFilter((current) => ({ ...current, status: event.target.value }))}><option value="todos">Todas</option><option value="pendentes">Pendentes</option><option value="atrasados">Atrasados</option><option value="concluidos">Concluídos</option></select></label>{isAdmin && <label className={labelClass}>Corretor<select className={inputClass} value={filter.agent} onChange={(event) => setFilter((current) => ({ ...current, agent: event.target.value }))}><option value="todos">Todos os corretores</option>{agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.full_name || "Corretor"}</option>)}</select></label>}<label className={labelClass}>Buscar cliente ou anotação<input type="search" className={inputClass} value={filter.search} onChange={(event) => setFilter((current) => ({ ...current, search: event.target.value }))} placeholder="Digite para buscar" /></label></div></section>
    <div className="hidden print:block"><p className="text-[10px] font-bold uppercase tracking-[.18em]">Relatório de agendamentos</p><h2 className="mt-2 text-xl font-bold">{dateLabel(filter.from)} a {dateLabel(filter.to)}</h2><p className="mt-1 text-sm">{isAdmin ? selectedAgent ?? "Todos os corretores" : "Minha agenda"}</p></div>
    <section className="mt-5 grid gap-3 sm:grid-cols-3" aria-label="Resumo de agendamentos"><article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Agendamentos no período</p><p className="mt-2 text-2xl font-semibold text-[var(--green)]">{filtered.length}</p></article><article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Pendentes</p><p className="mt-2 text-2xl font-semibold">{pendingCount}</p></article><article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Concluídos · atrasados</p><p className="mt-2 text-2xl font-semibold">{completedCount} · {overdueCount}</p></article></section>
    <section className="crm-dashboard-panel mt-5 overflow-hidden"><div className="flex flex-wrap items-end justify-between gap-2 p-5"><div><h2 className="text-lg font-semibold">Agendamentos detalhados</h2><p className="crm-dashboard-muted mt-1 text-sm">{isAdmin ? selectedAgent ? `Corretor: ${selectedAgent}` : "Visão de todos os corretores" : "Exibindo somente os seus agendamentos"}</p></div><span className="crm-dashboard-muted text-sm">{filtered.length} registros</span></div>
      {loading ? <p className="crm-dashboard-muted px-5 pb-5 text-sm">Carregando agenda…</p> : filtered.length === 0 ? <p className="crm-dashboard-muted px-5 pb-5 text-sm">Nenhum agendamento encontrado para os filtros selecionados.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[760px] border-collapse text-left text-sm"><thead><tr className="border-y border-[var(--line)] text-xs uppercase tracking-wide text-[var(--muted)]"><th className="px-5 py-3">Data e horário</th><th className="px-5 py-3">Cliente</th><th className="px-5 py-3">Anotação</th><th className="px-5 py-3">Corretor</th><th className="px-5 py-3">Situação</th></tr></thead><tbody>{filtered.map((item) => <tr key={item.id} className="border-b border-[var(--line)] align-top"><td className="whitespace-nowrap px-5 py-4">{dateTimeLabel(item.due_at)}</td><td className="px-5 py-4"><Link href={`/clientes/${item.client_id}`} className="font-semibold text-[var(--green)] hover:underline print:text-inherit print:no-underline">{item.client_name}</Link></td><td className="max-w-sm whitespace-pre-wrap px-5 py-4">{item.note || "—"}</td><td className="px-5 py-4">{item.agent_name}</td><td className="px-5 py-4">{item.completed_at ? "Concluído" : isOverdue(item, today) ? "Atrasado" : "Agendado"}</td></tr>)}</tbody></table></div>}
    </section>
    <div className="mt-4 flex justify-end gap-2 print:hidden"><button type="button" onClick={exportCsv} className="crm-secondary-action">Baixar CSV filtrado</button><button type="button" onClick={() => window.print()} className="crm-primary-action">Salvar relatório em PDF</button></div>
  </div></main>;
}
