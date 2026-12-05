"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppHeader } from "@/components/app-header";
import { financeErrorMessage } from "@/lib/finance-errors";
import { createClient } from "@/lib/supabase/client";
import { addCents, cashflowDateKey, decimalToCents, escapeCsvField, summarizeCashflowCents } from "@/lib/finance-calculations.mjs";

type CashRow = { id: string; direction: "entrada" | "saida"; entry_type: string; description: string; amount: string | number; due_date: string; status: string; display_status: string; agent_id: string | null; property_id: string | null; client_id: string | null; category_id: string | null; cost_center_id: string | null; paid_at: string | null; category_name: string; cost_center_name: string; property_label: string; client_name: string; agent_name: string; paid_total: string | number };
type Filter = { from: string; to: string; direction: string; status: string; property: string; agent: string; client: string; category: string };
type Bucket = { key: string; label: string; entries: number; exits: number; expectedEntries: number; expectedExits: number };

const isoDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const monthStart = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-01`;
const today = () => isoDate(new Date());
const moneyCents = (cents: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
const dateText = (value: string | null) => value ? new Date(value.slice(0, 10) + "T12:00:00").toLocaleDateString("pt-BR") : "—";
const prettyStatus = (value: string) => ({ aberta: "A vencer", a_vencer: "A vencer", atrasada: "Atrasada", paga: "Paga", cancelada: "Cancelada" } as Record<string, string>)[value] ?? value;
const typeText = (value: string) => ({ sinal_venda: "Sinal de venda", parcela_venda: "Parcela de venda", cobranca_aluguel: "Aluguel", comissao: "Comissão", repasse_proprietario: "Repasse", despesa_operacional: "Despesa" } as Record<string, string>)[value] ?? value;
const CASHFLOW_PAGE_SIZE = 1000;
const matchesDimensions = (row: CashRow, filter: Filter) =>
  (filter.direction === "todos" || row.direction === filter.direction)
  && (filter.status === "todos" || row.display_status === filter.status)
  && (filter.property === "todos" || row.property_id === filter.property)
  && (filter.agent === "todos" || row.agent_id === filter.agent)
  && (filter.client === "todos" || row.client_id === filter.client)
  && (filter.category === "todos" || row.category_id === filter.category);

function beginningOfMonth(source: Date, offset: number) { return new Date(source.getFullYear(), source.getMonth() + offset, 1); }
export function CashflowCenter() {
  const router = useRouter();
  const [rows, setRows] = useState<CashRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [manager, setManager] = useState(false);
  const [dimension, setDimension] = useState<"dia" | "mes" | "ano">("mes");
  const [filter, setFilter] = useState<Filter>(() => ({ from: monthStart(new Date()), to: today(), direction: "todos", status: "todos", property: "todos", agent: "todos", client: "todos", category: "todos" }));

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const db = createClient();
      const { data: { user }, error: authError } = await db.auth.getUser();
      if (authError || !user) { router.replace("/login?redirect=%2Ffinanceiro%2Ffluxo-caixa&expired=1"); return; }
      const { data: profile, error: profileError } = await db.from("profiles").select("role").eq("id", user.id).single();
      if (profileError) throw profileError;
      if (!(["admin", "financeiro"].includes(profile.role))) throw new Error("O fluxo consolidado é restrito aos perfis admin e financeiro.");
      const allRows: CashRow[] = [];
      for (let from = 0; ; from += CASHFLOW_PAGE_SIZE) {
        const { data, error: queryError } = await db.from("finance_cashflow_entries").select("*")
          .order("due_date", { ascending: false }).order("id", { ascending: true })
          .range(from, from + CASHFLOW_PAGE_SIZE - 1);
        if (queryError) throw queryError;
        const page = (data ?? []) as CashRow[];
        allRows.push(...page);
        if (page.length < CASHFLOW_PAGE_SIZE) break;
      }
      setRows(allRows); setManager(true);
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível carregar o fluxo de caixa.")); }
    finally { setLoading(false); }
  }, [router]);
  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [load]);

  const filtered = useMemo(() => rows.filter((row) => {
    const flowDate = cashflowDateKey({ status: row.status, dueDate: row.due_date, paidAt: row.paid_at });
    return flowDate >= filter.from && flowDate <= filter.to && matchesDimensions(row, filter);
  }), [rows, filter]);
  const groupedRows = useMemo(() => {
    const groups = new Map<string, CashRow[]>();
    for (const row of filtered) {
      const date = cashflowDateKey({ status: row.status, dueDate: row.due_date, paidAt: row.paid_at });
      const key = dimension === "dia" ? date : dimension === "mes" ? date.slice(0, 7) : date.slice(0, 4);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    return [...groups.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [filtered, dimension]);
  const summary = useMemo(() => summarizeCashflowCents(filtered.map((row) => ({ direction: row.direction, status: row.status, amount: row.amount, paidTotal: row.paid_total, dueDate: row.due_date, paidAt: row.paid_at })), filter.from, filter.to), [filtered, filter.from, filter.to]);
  const overdueReceivable = filtered.filter((row) => row.direction === "entrada" && row.display_status === "atrasada").reduce((sum, row) => addCents(sum, decimalToCents(row.amount)), 0);
  const overduePayable = filtered.filter((row) => row.direction === "saida" && row.display_status === "atrasada").reduce((sum, row) => addCents(sum, decimalToCents(row.amount)), 0);
  const cumulative = useMemo(() => summarizeCashflowCents(rows.filter((row) => {
    const flowDate = cashflowDateKey({ status: row.status, dueDate: row.due_date, paidAt: row.paid_at });
    return flowDate <= filter.to && matchesDimensions(row, filter);
  }).map((row) => ({ direction: row.direction, status: row.status, amount: row.amount, paidTotal: row.paid_total, dueDate: row.due_date, paidAt: row.paid_at })), "0001-01-01", filter.to).netCents, [rows, filter]);

  const buckets = useMemo<Bucket[]>(() => {
    const start = beginningOfMonth(new Date(), -5);
    const months = Array.from({ length: 12 }, (_, i) => beginningOfMonth(start, i));
    return months.map((month) => {
      const key = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}`;
      let entries = 0; let exits = 0; let expectedEntries = 0; let expectedExits = 0;
      for (const row of rows) {
        if (!matchesDimensions(row, filter)) continue;
        if (row.display_status === "cancelada") continue;
        const paidMonth = row.paid_at && row.status === "paga"
          ? cashflowDateKey({ status: row.status, dueDate: row.due_date, paidAt: row.paid_at }).slice(0, 7)
          : "";
        const dueMonth = row.due_date.slice(0, 7);
        if (paidMonth === key) { if (row.direction === "entrada") entries = addCents(entries, decimalToCents(row.paid_total)); else exits = addCents(exits, decimalToCents(row.paid_total)); }
        if (row.status !== "paga" && dueMonth === key) { if (row.direction === "entrada") expectedEntries = addCents(expectedEntries, decimalToCents(row.amount)); else expectedExits = addCents(expectedExits, decimalToCents(row.amount)); }
      }
      return { key, label: month.toLocaleDateString("pt-BR", { month: "short" }).replace(".", ""), entries, exits, expectedEntries, expectedExits };
    });
  }, [rows, filter]);
  const barMax = Math.max(1, ...buckets.flatMap((bucket) => [bucket.entries, bucket.exits, bucket.expectedEntries, bucket.expectedExits]));

  const options = useMemo(() => {
    const distinct = (key: "property_id" | "agent_id" | "client_id" | "category_id", labelKey: "property_label" | "agent_name" | "client_name" | "category_name") => {
      const map = new Map<string, string>();
      rows.forEach((row) => { if (row[key] && row[labelKey]) map.set(row[key]!, row[labelKey]); });
      return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], "pt-BR"));
    };
    return { properties: distinct("property_id", "property_label"), agents: distinct("agent_id", "agent_name"), clients: distinct("client_id", "client_name"), categories: distinct("category_id", "category_name") };
  }, [rows]);

  function exportCsv() {
    const header = ["Descrição", "Tipo", "Fluxo", "Status", "Vencimento", "Pagamento", "Previsto", "Realizado", "Categoria", "Centro de custo", "Imóvel", "Cliente", "Corretor"];
    const body = filtered.map((row) => [row.description, typeText(row.entry_type), row.direction, prettyStatus(row.display_status), row.due_date, row.paid_at ?? "", row.amount, row.paid_total, row.category_name, row.cost_center_name, row.property_label, row.client_name, row.agent_name]);
    const csv = "\uFEFF" + [header, ...body].map((line) => line.map(escapeCsvField).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = `fluxo-caixa-${filter.from}-${filter.to}.csv`; link.click(); URL.revokeObjectURL(url);
  }

  const field = "mt-1 w-full rounded-xl border border-[var(--line)] bg-[#111315] px-3 py-2 text-sm text-[var(--ink)] outline-none focus:border-[var(--green)]";
  const labelClass = "block text-xs font-medium text-[var(--muted)]";
  if (loading && !manager) return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-7xl px-5 py-10 text-sm text-[var(--muted)]">Carregando fluxo de caixa…</div></main>;
  if (!manager) return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-3xl px-5 py-10"><section className="crm-dashboard-panel p-6"><h1 className="text-xl font-semibold">Acesso restrito</h1><p className="crm-dashboard-muted mt-2 text-sm">O fluxo consolidado está disponível apenas para admin e financeiro.</p><Link href="/financeiro" className="crm-primary-action mt-4 inline-flex">Voltar ao financeiro</Link></section></div></main>;

  return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-7xl px-5 py-7 sm:px-7 sm:py-10 print:max-w-none print:px-0 print:py-0">
    <header className="flex flex-wrap items-end justify-between gap-4 print:hidden"><div><p className="text-[10px] font-bold uppercase tracking-[.18em] text-[var(--green)]">Financeiro / Fase 4</p><h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Fluxo de caixa</h1><p className="mt-2 text-sm text-[var(--muted)]">Realizado, previsto e saldo acumulado em um só lugar.</p></div><div className="flex flex-wrap gap-2"><Link href="/financeiro/despesas" className="crm-secondary-action">Despesas</Link><Link href="/financeiro/alugueis" className="crm-secondary-action">Aluguéis</Link><Link href="/financeiro" className="crm-secondary-action">Vendas</Link><button type="button" onClick={exportCsv} className="crm-secondary-action">Exportar CSV</button><button type="button" onClick={() => window.print()} className="crm-primary-action">Exportar PDF</button></div></header>
    {error && <p role="alert" className="mt-5 rounded-xl border border-rose-300/30 bg-rose-300/10 p-3 text-sm text-rose-100">{error}</p>}
    <section className="crm-dashboard-panel mt-6 p-4 sm:p-5 print:hidden"><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-8">
      <label className={labelClass}>De<input className={field} type="date" value={filter.from} onChange={(e) => setFilter((x) => ({ ...x, from: e.target.value }))} /></label><label className={labelClass}>Até<input className={field} type="date" value={filter.to} onChange={(e) => setFilter((x) => ({ ...x, to: e.target.value }))} /></label>
      <label className={labelClass}>Movimento<select className={field} value={filter.direction} onChange={(e) => setFilter((x) => ({ ...x, direction: e.target.value }))}><option value="todos">Entradas e saídas</option><option value="entrada">Entradas</option><option value="saida">Saídas</option></select></label><label className={labelClass}>Status<select className={field} value={filter.status} onChange={(e) => setFilter((x) => ({ ...x, status: e.target.value }))}><option value="todos">Todos</option><option value="a_vencer">A vencer</option><option value="atrasada">Atrasadas</option><option value="paga">Pagas</option><option value="cancelada">Canceladas</option></select></label>
      <label className={labelClass}>Imóvel<select className={field} value={filter.property} onChange={(e) => setFilter((x) => ({ ...x, property: e.target.value }))}><option value="todos">Todos</option>{options.properties.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label><label className={labelClass}>Corretor<select className={field} value={filter.agent} onChange={(e) => setFilter((x) => ({ ...x, agent: e.target.value }))}><option value="todos">Todos</option>{options.agents.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label className={labelClass}>Cliente<select className={field} value={filter.client} onChange={(e) => setFilter((x) => ({ ...x, client: e.target.value }))}><option value="todos">Todos</option>{options.clients.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label><label className={labelClass}>Categoria<select className={field} value={filter.category} onChange={(e) => setFilter((x) => ({ ...x, category: e.target.value }))}><option value="todos">Todas</option>{options.categories.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
    </div></section>
    <section className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-5" aria-label="Resumo financeiro">
      <article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Saldo realizado no período</p><p className="mt-2 text-2xl font-semibold text-[var(--green)]">{moneyCents(summary.netCents)}</p><p className="crm-dashboard-muted mt-1 text-xs">Entradas {moneyCents(summary.receivedCents)} − saídas {moneyCents(summary.paidCents)}</p></article>
      <article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">A receber no período</p><p className="mt-2 text-2xl font-semibold">{moneyCents(summary.receivableCents)}</p></article>
      <article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">A pagar no período</p><p className="mt-2 text-2xl font-semibold">{moneyCents(summary.payableCents)}</p></article>
      <article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Inadimplência</p><p className="mt-2 text-xl font-semibold text-rose-200">{moneyCents(overdueReceivable)}</p><p className="crm-dashboard-muted mt-1 text-xs">Contas atrasadas a pagar: {moneyCents(overduePayable)}</p></article>
      <article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Saldo acumulado</p><p className="mt-2 text-2xl font-semibold">{moneyCents(cumulative)}</p><p className="crm-dashboard-muted mt-1 text-xs">Até {dateText(filter.to)}</p></article>
    </section>
    <section className="crm-dashboard-panel mt-5 p-5 sm:p-6"><div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-lg font-semibold">Fluxo mensal</h2><p className="crm-dashboard-muted mt-1 text-sm">Seis meses realizados e projeção dos próximos seis.</p></div><div className="crm-dashboard-muted flex gap-4 text-xs"><span>● Entrada</span><span className="text-[var(--green)]">● Saída</span></div></div>
      <div className="mt-6 grid grid-cols-6 gap-2 sm:grid-cols-12">{buckets.map((bucket, index) => { const projected = index >= 6; const entries = projected ? bucket.expectedEntries : bucket.entries; const exits = projected ? bucket.expectedExits : bucket.exits; const entryHeight = Math.max(entries ? 4 : 0, Math.round(entries / barMax * 120)); const exitHeight = Math.max(exits ? 4 : 0, Math.round(exits / barMax * 120)); return <div key={bucket.key} className="flex min-w-0 flex-col items-center"><div className="flex h-32 w-full items-end justify-center gap-1 border-b border-[var(--line)] px-1">{entries > 0 && <div title={`${projected ? "Previsto" : "Realizado"} entrada ${moneyCents(entries)}`} className={`w-3 rounded-t sm:w-5 ${projected ? "bg-[#d2aa4e]/45" : "bg-[#d2aa4e]"}`} style={{ height: `${entryHeight}px` }} />}{exits > 0 && <div title={`${projected ? "Previsto" : "Realizado"} saída ${moneyCents(exits)}`} className={`w-3 rounded-t sm:w-5 ${projected ? "bg-[#1e8a70]/45" : "bg-[#1e8a70]"}`} style={{ height: `${exitHeight}px` }} />}{entries === 0 && exits === 0 && <div className="h-1 w-2 rounded bg-[var(--line)]" />}</div><span className={`mt-2 text-[10px] capitalize ${projected ? "text-[var(--muted)]" : "text-[var(--ink)]"}`}>{bucket.label}</span><span className="crm-dashboard-muted text-[9px]">{projected ? "previsto" : "realizado"}</span></div>; })}</div>
    </section>
    <section className="crm-dashboard-panel mt-5 overflow-hidden"><div className="flex flex-wrap items-end justify-between gap-3 p-5"><div><h2 className="text-lg font-semibold">Lançamentos no período</h2><p className="crm-dashboard-muted mt-1 text-sm">A busca considera vencimentos previstos e baixas realizadas.</p></div><div className="print:hidden"><label className="crm-dashboard-muted mr-2 text-xs">Agrupar</label><select className={field + " mt-0 w-auto"} value={dimension} onChange={(e) => setDimension(e.target.value as typeof dimension)}><option value="dia">Dia</option><option value="mes">Mês</option><option value="ano">Ano</option></select></div><span className="crm-dashboard-muted text-sm">{filtered.length} lançamentos</span></div>
      {filtered.length === 0 ? <p className="crm-dashboard-muted px-5 pb-5 text-sm">{loading ? "Carregando…" : "Nenhum lançamento corresponde aos filtros."}</p> : <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left text-sm"><thead className="crm-dashboard-muted border-y border-[var(--line)] text-xs uppercase"><tr><th className="px-4 py-3">Descrição</th><th className="px-4 py-3">Categoria / vínculo</th><th className="px-4 py-3">Vencimento</th><th className="px-4 py-3">Pagamento</th><th className="px-4 py-3">Status</th><th className="px-4 py-3 text-right">Previsto</th><th className="px-4 py-3 text-right">Realizado</th></tr></thead><tbody className="divide-y divide-[var(--line)]">{groupedRows.map(([key, group]) => <Fragment key={key}><tr className="bg-[#171914]"><td colSpan={7} className="crm-dashboard-muted px-4 py-2 text-xs font-semibold uppercase tracking-wide">{dimension === "dia" ? dateText(key) : dimension === "mes" ? new Date(key + "-01T12:00:00").toLocaleDateString("pt-BR", { month: "long", year: "numeric" }) : key} · {group.length} lançamentos</td></tr>{group.map((row) => <tr key={row.id}><td className="px-4 py-3"><strong>{row.description}</strong><span className="crm-dashboard-muted mt-1 block text-xs">{typeText(row.entry_type)} · {row.direction === "entrada" ? "Entrada" : "Saída"}</span></td><td className="crm-dashboard-muted px-4 py-3">{row.category_name || row.property_label || "—"}<span className="mt-1 block text-xs">{[row.property_label, row.client_name, row.agent_name].filter(Boolean).join(" · ")}</span></td><td className="px-4 py-3">{dateText(row.due_date)}</td><td className="px-4 py-3">{dateText(row.paid_at)}</td><td className="px-4 py-3"><span className="rounded-full border border-[var(--line)] px-2 py-1 text-xs">{prettyStatus(row.display_status)}</span></td><td className="px-4 py-3 text-right">{row.status === "cancelada" ? "—" : moneyCents(decimalToCents(row.amount))}</td><td className="px-4 py-3 text-right">{row.paid_at ? moneyCents(decimalToCents(row.paid_total)) : "—"}</td></tr>)}</Fragment>)}</tbody></table></div>}
      <div className="hidden print:block px-5 pb-4 text-xs">Resumo de caixa de {dateText(filter.from)} a {dateText(filter.to)} · Entradas {moneyCents(summary.receivedCents)} · Saídas {moneyCents(summary.paidCents)} · Saldo {moneyCents(summary.netCents)}</div>
    </section>
    {dimension !== "mes" && <p className="crm-dashboard-muted mt-3 text-xs print:hidden">O agrupamento {dimension === "dia" ? "diário" : "anual"} é aplicado na visualização de lançamentos por data; o gráfico permanece mensal.</p>}
    <div className="mt-4 flex justify-end gap-2 print:hidden"><button type="button" onClick={exportCsv} className="crm-secondary-action">Baixar CSV filtrado</button><button type="button" onClick={() => window.print()} className="crm-primary-action">Salvar relatório em PDF</button></div>
  </div></main>;
}
