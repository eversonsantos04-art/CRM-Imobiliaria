"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppHeader } from "@/components/app-header";
import { financeErrorMessage } from "@/lib/finance-errors";
import { createClient } from "@/lib/supabase/client";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages.mjs";
import { escapeCsvField, sumMoneyCents } from "@/lib/finance-calculations.mjs";

type Role = "admin" | "financeiro" | "corretor";
type CommissionSource = {
  id: string;
  sale_id: string | null;
  lease_id: string | null;
  agent_id: string;
  agent_name_snapshot: string;
  basis_entry_id: string;
  base_amount: number | string;
  commission_amount: number | string;
  status: string;
  payable_entry_id: string | null;
  basis_due_date: string;
  payable_due_date: string | null;
  property_title: string | null;
  internal_code: string | null;
  buyer_name: string | null;
  created_at: string;
};
type LeaseInfo = { id: string; property_title: string; internal_code: string; tenant_name: string };
type EntryInfo = { id: string; paid_at: string | null };
type CommissionReportRow = CommissionSource & {
  business_type: "Venda" | "Locação";
  report_date: string;
  payment_date: string | null;
};
type Filters = { from: string; to: string; status: string; agent: string; business: string };

const now = new Date();
const money = (value: number | string) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(value));
const dateText = (value: string | null) => value ? new Date(value.slice(0, 10) + "T12:00:00").toLocaleDateString("pt-BR") : "—";
const statusText = (value: string) => ({ prevista: "Prevista", a_pagar: "A pagar", paga: "Paga", cancelada: "Cancelada" } as Record<string, string>)[value] ?? value;
const field = "mt-1 w-full rounded-xl border border-[var(--line)] bg-[#111315] px-3 py-2.5 text-sm text-[var(--ink)] outline-none focus:border-[var(--green)]";
const label = "block text-sm font-medium text-[var(--ink)]";

export function CommissionReport() {
  const router = useRouter();
  const [role, setRole] = useState<Role | null>(null);
  const [rows, setRows] = useState<CommissionReportRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filters>({ from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-12-31`, status: "todos", agent: "todos", business: "todos" });
  const canManage = role === "admin" || role === "financeiro";

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const supabase = createClient();
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) { router.replace("/login?redirect=%2Ffinanceiro%2Fcomissoes&expired=1"); return; }
      const { data: profile, error: profileError } = await supabase.from("profiles").select("role").eq("id", user.id).single();
      if (profileError) throw profileError;
      if (!["admin", "financeiro", "corretor"].includes(profile.role)) throw new Error("Seu perfil não tem acesso ao relatório de comissões.");
      const sourceRows = await fetchAllPages<CommissionSource>((from, to) => supabase.from("finance_commissions_overview").select("*")
        .order("created_at", { ascending: false }).order("id", { ascending: true }).range(from, to));
      const leaseIds = [...new Set(sourceRows.flatMap((row) => row.lease_id ? [row.lease_id] : []))];
      const entryIds = [...new Set(sourceRows.flatMap((row) => row.payable_entry_id ? [row.payable_entry_id] : []))];
      const [leaseRows, entryRows] = await Promise.all([
        leaseIds.length ? fetchAllPages<LeaseInfo>((from, to) => supabase.from("finance_leases_overview").select("id,property_title,internal_code,tenant_name")
          .in("id", leaseIds).order("id").range(from, to)) : Promise.resolve<LeaseInfo[]>([]),
        entryIds.length ? fetchAllPages<EntryInfo>((from, to) => supabase.from("finance_entries_with_status").select("id,paid_at")
          .in("id", entryIds).order("id").range(from, to)) : Promise.resolve<EntryInfo[]>([]),
      ]);
      const leases = new Map(leaseRows.map((item) => [item.id, item]));
      const entries = new Map(entryRows.map((item) => [item.id, item]));
      const prepared = sourceRows.map((row): CommissionReportRow => {
        const lease = row.lease_id ? leases.get(row.lease_id) : undefined;
        const payableEntry = row.payable_entry_id ? entries.get(row.payable_entry_id) : undefined;
        const paidDate = payableEntry?.paid_at ?? null;
        const referenceDate = row.status === "paga"
          ? paidDate ?? row.payable_due_date ?? row.basis_due_date
          : row.payable_due_date ?? row.basis_due_date;
        return {
          ...row,
          property_title: row.property_title ?? lease?.property_title ?? null,
          internal_code: row.internal_code ?? lease?.internal_code ?? null,
          buyer_name: row.buyer_name ?? lease?.tenant_name ?? null,
          business_type: row.lease_id ? "Locação" : "Venda",
          report_date: referenceDate.slice(0, 10),
          payment_date: paidDate,
        };
      });
      setRole(profile.role as Role);
      setRows(prepared);
    } catch (cause) {
      setError(financeErrorMessage(cause, "Não foi possível carregar o relatório de comissões."));
    } finally { setLoading(false); }
  }, [router]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadData(); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData]);

  const agents = useMemo(() => [...new Map(rows.map((row) => [row.agent_id, row.agent_name_snapshot])).entries()]
    .map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")), [rows]);
  const filtered = useMemo(() => rows.filter((row) =>
    (!filter.from || row.report_date >= filter.from) && (!filter.to || row.report_date <= filter.to)
    && (filter.status === "todos" || row.status === filter.status)
    && (filter.agent === "todos" || row.agent_id === filter.agent)
    && (filter.business === "todos" || row.business_type === filter.business)
  ).sort((a, b) => b.report_date.localeCompare(a.report_date)), [rows, filter]);
  const totalCents = sumMoneyCents(filtered.filter((row) => row.status !== "cancelada").map((row) => row.commission_amount));
  const paidCents = sumMoneyCents(filtered.filter((row) => row.status === "paga").map((row) => row.commission_amount));
  const payableCents = sumMoneyCents(filtered.filter((row) => row.status === "a_pagar").map((row) => row.commission_amount));
  const forecastCents = sumMoneyCents(filtered.filter((row) => row.status === "prevista").map((row) => row.commission_amount));

  function exportCsv() {
    const header = ["Data de referência", "Tipo", "Imóvel", "Código", "Cliente", "Corretor", "Base de cálculo", "Comissão", "Status", "Data do pagamento"];
    const body = filtered.map((row) => [dateText(row.report_date), row.business_type, row.property_title ?? "Negócio", row.internal_code ?? "", row.buyer_name ?? "", row.agent_name_snapshot, money(row.base_amount), money(row.commission_amount), statusText(row.status), dateText(row.payment_date)]);
    const csv = "\uFEFF" + [header, ...body].map((line) => line.map((value) => escapeCsvField(value)).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `relatorio-comissoes-${filter.from}-a-${filter.to}.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const selectedAgentName = agents.find((agent) => agent.id === filter.agent)?.name;
  return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-7xl px-5 py-7 sm:px-7 sm:py-10">
    <header className="flex flex-wrap items-end justify-between gap-4 print:hidden"><div><p className="text-[10px] font-bold uppercase tracking-[.18em] text-[var(--green)]">Financeiro / Relatórios</p><h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Relatório de comissões</h1><p className="mt-2 text-sm text-[var(--muted)]">Confira comissões previstas, a pagar e pagas no período.</p></div><div className="flex flex-wrap gap-2"><Link href="/financeiro" className="crm-secondary-action">Vendas e comissões</Link><button type="button" onClick={exportCsv} className="crm-secondary-action">Exportar CSV</button><button type="button" onClick={() => window.print()} className="crm-primary-action">Salvar em PDF</button></div></header>
    {error && <p role="alert" className="mt-5 rounded-xl border border-rose-300/30 bg-rose-300/10 p-3 text-sm text-rose-100">{error}</p>}
    <section className="crm-dashboard-panel mt-6 p-4 sm:p-5 print:hidden"><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"><label className={label}>De<input className={field} type="date" value={filter.from} onChange={(event) => setFilter((current) => ({ ...current, from: event.target.value }))} /></label><label className={label}>Até<input className={field} type="date" value={filter.to} onChange={(event) => setFilter((current) => ({ ...current, to: event.target.value }))} /></label><label className={label}>Status<select className={field} value={filter.status} onChange={(event) => setFilter((current) => ({ ...current, status: event.target.value }))}><option value="todos">Todos</option><option value="prevista">Prevista</option><option value="a_pagar">A pagar</option><option value="paga">Paga</option><option value="cancelada">Cancelada</option></select></label><label className={label}>Negócio<select className={field} value={filter.business} onChange={(event) => setFilter((current) => ({ ...current, business: event.target.value }))}><option value="todos">Venda e locação</option><option value="Venda">Venda</option><option value="Locação">Locação</option></select></label>{canManage && <label className={label}>Corretor<select className={field} value={filter.agent} onChange={(event) => setFilter((current) => ({ ...current, agent: event.target.value }))}><option value="todos">Todos os corretores</option>{agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label>}</div><p className="crm-dashboard-muted mt-3 text-xs">O período considera a data de pagamento efetiva quando paga; nos demais casos, a data prevista da comissão.</p></section>
    <div className="hidden print:block"><p className="text-[10px] font-bold uppercase tracking-[.18em]">Relatório de comissões</p><h1 className="mt-2 text-2xl font-bold">{dateText(filter.from)} a {dateText(filter.to)}</h1><p className="mt-1 text-sm">{selectedAgentName ? `Corretor: ${selectedAgentName}` : canManage ? "Todos os corretores" : "Minhas comissões"}</p></div>
    <section className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Resumo das comissões"><article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Total no período</p><p className="mt-2 text-2xl font-semibold text-[var(--green)]">{money(totalCents / 100)}</p></article><article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Pagas</p><p className="mt-2 text-2xl font-semibold">{money(paidCents / 100)}</p></article><article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">A pagar</p><p className="mt-2 text-2xl font-semibold">{money(payableCents / 100)}</p></article><article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Previstas</p><p className="mt-2 text-2xl font-semibold">{money(forecastCents / 100)}</p></article></section>
    <section className="crm-dashboard-panel mt-5 overflow-hidden"><div className="flex flex-wrap items-end justify-between gap-2 p-5"><div><h2 className="text-lg font-semibold">Comissões detalhadas</h2><p className="crm-dashboard-muted mt-1 text-sm">{canManage ? selectedAgentName ? `Corretor: ${selectedAgentName}` : "Visão geral de todos os corretores" : "Exibindo somente as suas comissões"}</p></div><span className="crm-dashboard-muted text-sm">{filtered.length} registros</span></div>
      {loading ? <p className="crm-dashboard-muted px-5 pb-5 text-sm">Carregando comissões…</p> : filtered.length === 0 ? <p className="crm-dashboard-muted px-5 pb-5 text-sm">Nenhuma comissão encontrada para os filtros selecionados.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[980px] border-collapse text-left text-sm"><thead><tr className="border-y border-[var(--line)] text-xs uppercase tracking-wide text-[var(--muted)]"><th className="px-5 py-3">Referência</th><th className="px-5 py-3">Negócio / cliente</th><th className="px-5 py-3">Corretor</th><th className="px-5 py-3 text-right">Base</th><th className="px-5 py-3 text-right">Comissão</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Pagamento</th></tr></thead><tbody>{filtered.map((row) => <tr key={row.id} className="border-b border-[var(--line)] align-top"><td className="px-5 py-4">{dateText(row.report_date)}</td><td className="px-5 py-4"><strong className="block">{row.property_title ?? "Negócio"}{row.internal_code ? ` · ${row.internal_code}` : ""}</strong><span className="crm-dashboard-muted">{row.business_type}{row.buyer_name ? ` · ${row.buyer_name}` : ""}</span></td><td className="px-5 py-4">{row.agent_name_snapshot}</td><td className="px-5 py-4 text-right">{money(row.base_amount)}</td><td className="px-5 py-4 text-right font-semibold">{money(row.commission_amount)}</td><td className="px-5 py-4">{statusText(row.status)}</td><td className="px-5 py-4">{dateText(row.payment_date)}</td></tr>)}</tbody><tfoot><tr className="font-semibold"><td className="px-5 py-4" colSpan={4}>Total das comissões não canceladas</td><td className="px-5 py-4 text-right">{money(totalCents / 100)}</td><td colSpan={2} /></tr></tfoot></table></div>}
    </section>
    <div className="mt-4 flex justify-end gap-2 print:hidden"><button type="button" onClick={exportCsv} className="crm-secondary-action">Baixar CSV filtrado</button><button type="button" onClick={() => window.print()} className="crm-primary-action">Salvar relatório em PDF</button></div>
  </div></main>;
}
