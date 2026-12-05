"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AppHeader } from "@/components/app-header";
import { financeErrorMessage } from "@/lib/finance-errors";
import { createClient } from "@/lib/supabase/client";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages.mjs";
import { buildMonthlySchedule, centsToDecimal, parseMoneyToCents, sumMoneyCents, type InstallmentScheduleItem } from "@/lib/finance-calculations.mjs";

type Role = "admin" | "financeiro" | "corretor";
type SaleInstallment = { entry_id: string; installment_type: "sinal" | "parcela"; installment_number: number; amount: number | string; due_date: string; status: "aberta" | "paga" | "cancelada"; display_status: string; paid_at: string | null };
type SaleRow = { id: string; property_id: string; buyer_client_id: string; agent_id: string; agent_name_snapshot: string; total_amount: number | string; contract_date: string; status: string; notes: string | null; internal_code: string; property_title: string; buyer_name: string; installments: SaleInstallment[] };
type CommissionRow = { id: string; lease_id: string | null; agent_id: string; agent_name_snapshot: string; basis_entry_id: string; base_amount: number | string; commission_amount: number | string; status: string; payable_entry_id: string | null; basis_due_date: string; payable_due_date: string | null; property_title: string | null; internal_code: string | null; buyer_name: string | null; created_at: string };
type PropertyOption = { id: string; internal_code: string; title: string; sale_price: number | string | null; status: string };
type ClientOption = { id: string; name: string; assigned_agent: string; roles: string[] };
type AgentOption = { id: string; full_name: string };

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const field = "mt-1 w-full rounded-xl border border-[var(--line)] bg-[#111315] px-3 py-2.5 text-sm text-[var(--ink)] outline-none focus:border-[var(--green)]";
const label = "block text-sm font-medium text-[var(--ink)]";
const dateLabel = (value: string) => new Date(`${value.slice(0, 10)}T00:00:00`).toLocaleDateString("pt-BR");
const currency = (value: number | string | null | undefined) => money.format(Number(value ?? 0));
const localDate = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};
const localDateTimeInput = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}T${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
};

function statusLabel(status: string) {
  return ({ contratada: "Contratada", concluida: "Concluída", cancelada: "Cancelada", aberta: "A vencer", a_vencer: "A vencer", atrasada: "Atrasada", paga: "Paga", prevista: "Prevista", a_pagar: "A pagar" } as Record<string, string>)[status] ?? status;
}

export function FinanceCenter() {
  const router = useRouter();
  const [role, setRole] = useState<Role | null>(null);
  const [sales, setSales] = useState<SaleRow[]>([]);
  const [commissions, setCommissions] = useState<CommissionRow[]>([]);
  const [properties, setProperties] = useState<PropertyOption[]>([]);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showSaleForm, setShowSaleForm] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [salePayment, setSalePayment] = useState<{ entryId: string; description: string } | null>(null);
  const paymentPanelRef = useRef<HTMLElement>(null);
  const [paidAt, setPaidAt] = useState(localDateTimeInput());
  const [paymentMethod, setPaymentMethod] = useState("pix");
  const [saleForm, setSaleForm] = useState({ propertyId: "", clientId: "", agentId: "", total: "", signal: "", contractDate: localDate(), signalDueDate: localDate(), count: "12", firstDueDate: "", notes: "" });

  const canManage = role === "admin" || role === "financeiro";
  const buyers = useMemo(() => clients.filter((client) => client.roles.includes("comprador")), [clients]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const supabase = createClient();
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) { router.replace("/login?redirect=%2Ffinanceiro&expired=1"); return; }
      const { data: profile, error: profileError } = await supabase.from("profiles").select("role").eq("id", user.id).single();
      if (profileError) throw profileError;
      if (!["admin", "financeiro", "corretor"].includes(profile.role)) throw new Error("Seu perfil não tem acesso ao módulo financeiro.");
      const [salesRows, commissionRows] = await Promise.all([
        fetchAllPages((from, to) => supabase.from("finance_sales_overview").select("*")
          .order("contract_date", { ascending: false }).order("id", { ascending: true }).range(from, to)),
        fetchAllPages((from, to) => supabase.from("finance_commissions_overview").select("*")
          .order("created_at", { ascending: false }).order("id", { ascending: true }).range(from, to)),
      ]);
      setRole(profile.role as Role);
      setSales(salesRows as unknown as SaleRow[]);
      setCommissions(commissionRows as unknown as CommissionRow[]);
      if (profile.role === "admin" || profile.role === "financeiro") {
        const [propertyResult, clientResult, agentResult] = await Promise.all([
          fetchAllPages((from, to) => supabase.from("properties").select("id,internal_code,title,sale_price,status").in("status", ["disponivel", "reservado"]).in("purpose", ["venda", "ambos"]).order("internal_code").order("id").range(from, to)),
          fetchAllPages((from, to) => supabase.from("finance_client_options").select("id,name,assigned_agent,roles").order("name").order("id").range(from, to)),
          fetchAllPages((from, to) => supabase.from("finance_agent_options").select("id,full_name").order("full_name").order("id").range(from, to)),
        ]);
        setProperties(propertyResult as PropertyOption[]);
        setClients(clientResult as ClientOption[]);
        setAgents(agentResult as AgentOption[]);
      }
    } catch (cause) {
      setError(financeErrorMessage(cause, "Não foi possível carregar o financeiro."));
    } finally { setLoading(false); }
  }, [router]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadData(); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData]);

  useEffect(() => {
    if (!salePayment) return;
    const frame = window.requestAnimationFrame(() => {
      paymentPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      paymentPanelRef.current?.querySelector<HTMLInputElement>("input[type='datetime-local']")?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [salePayment]);

  function updateSaleForm(key: keyof typeof saleForm, value: string) {
    setSaleForm((current) => ({ ...current, [key]: value }));
  }

  async function createSale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true); setError(""); setNotice("");
    try {
      const totalCents = parseMoneyToCents(saleForm.total);
      const signalCents = saleForm.signal.trim() ? parseMoneyToCents(saleForm.signal) : 0;
      if (totalCents === null || signalCents === null || totalCents <= 0 || signalCents > totalCents) throw new Error("Confira os valores da venda e do sinal. Use o formato 350.000,00.");
      const remainingCents = totalCents - signalCents;
      const count = remainingCents === 0 ? 0 : Number(saleForm.count);
      let schedule: InstallmentScheduleItem[] = [];
      if (remainingCents > 0) {
        if (!Number.isInteger(count) || count < 1 || count > 360 || !saleForm.firstDueDate) throw new Error("Informe a quantidade e a data da primeira parcela.");
        schedule = buildMonthlySchedule(remainingCents, count, saleForm.firstDueDate);
      }
      if (!saleForm.propertyId || !saleForm.clientId || !saleForm.agentId) throw new Error("Selecione o imóvel, o comprador e o corretor responsável.");
      const supabase = createClient();
      const { data: saleId, error: saleError } = await supabase.rpc("create_finance_sale_with_installments", {
        p_property_id: saleForm.propertyId,
        p_buyer_client_id: saleForm.clientId,
        p_agent_id: saleForm.agentId,
        p_total_amount: centsToDecimal(totalCents),
        p_contract_date: saleForm.contractDate,
        p_signal_amount: centsToDecimal(signalCents),
        p_signal_due_date: signalCents > 0 ? saleForm.signalDueDate : null,
        p_installments: schedule.map((item) => ({ amount: centsToDecimal(item.amountCents), due_date: item.dueDate })),
        p_notes: saleForm.notes.trim() || null,
      });
      if (saleError) throw saleError;
      setNotice(`Venda registrada${saleId ? ` (${String(saleId).slice(0, 8)})` : ""}. Parcelas e comissões previstas foram geradas.`);
      setShowSaleForm(false);
      setSaleForm((current) => ({ ...current, propertyId: "", clientId: "", agentId: "", total: "", signal: "", signalDueDate: localDate(), firstDueDate: "", notes: "" }));
      await loadData();
    } catch (cause) {
      setError(financeErrorMessage(cause, "Não foi possível registrar a venda."));
    } finally { setSaving(false); }
  }

  async function cancelSale(saleId: string) {
    if (!window.confirm("Cancelar esta venda e seus lançamentos ainda não pagos?")) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const { error: cancelError } = await createClient().rpc("cancel_finance_sale", { p_sale_id: saleId });
      if (cancelError) throw cancelError;
      setNotice("Venda cancelada e parcelas abertas encerradas.");
      await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível cancelar a venda.")); }
    finally { setSaving(false); }
  }

  async function recordPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!salePayment || !paidAt) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const supabase = createClient();
      const { data: paymentId, error: paymentError } = await supabase.rpc("record_finance_full_payment", {
        p_entry_id: salePayment.entryId,
        p_paid_at: new Date(paidAt).toISOString(),
        p_payment_method: paymentMethod,
      });
      if (paymentError) throw paymentError;
      const { data: payment, error: readError } = await supabase.from("finance_payments").select("late_fee_amount,interest_amount").eq("id", paymentId).single();
      if (readError) throw readError;
      setSalePayment(null);
      setNotice(`Pagamento de ${salePayment.description} registrado. Multa: ${currency(payment.late_fee_amount)} · Juros: ${currency(payment.interest_amount)}.`);
      await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível registrar o pagamento.")); }
    finally { setSaving(false); }
  }

  const totalSalesCents = sumMoneyCents(sales.filter((sale) => sale.status !== "cancelada").map((sale) => sale.total_amount));
  const outstandingCommissionsCents = sumMoneyCents(commissions.filter((item) => item.status === "a_pagar").map((item) => item.commission_amount));
  const formTotalCents = parseMoneyToCents(saleForm.total);
  const formSignalCents = parseMoneyToCents(saleForm.signal) ?? 0;

  return <main className="min-h-screen"><AppHeader />
    <div className="mx-auto max-w-6xl px-5 py-7 sm:px-7 sm:py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div><p className="text-[10px] font-bold uppercase tracking-[.18em] text-[var(--green)]">Financeiro / Fase 2</p><h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Vendas e comissões</h1><p className="mt-2 text-sm text-[var(--muted)]">Registre contratos, acompanhe parcelas e confira comissões vinculadas aos recebimentos.</p></div>
        <div className="flex flex-wrap gap-2"><Link href="/financeiro/comissoes" className="crm-secondary-action">Relatório de comissões</Link>{canManage && <><Link href="/financeiro/fluxo-caixa" className="crm-secondary-action">Fluxo de caixa</Link><Link href="/financeiro/despesas" className="crm-secondary-action">Despesas</Link><Link href="/financeiro/configuracoes" className="crm-secondary-action">Configurações</Link></>}<Link href="/financeiro/alugueis" className="crm-secondary-action">Aluguéis e repasses</Link>{canManage && <button type="button" onClick={() => setShowSaleForm((value) => !value)} className="crm-primary-action">{showSaleForm ? "Fechar cadastro" : "+ Registrar venda"}</button>}</div>
      </div>

      {error && <p role="alert" className="mt-5 rounded-xl border border-rose-300/30 bg-rose-300/10 p-3 text-sm text-rose-100">{error}</p>}
      {notice && <p role="status" className="mt-5 rounded-xl border border-emerald-300/30 bg-emerald-300/10 p-3 text-sm text-emerald-100">{notice}</p>}

      <section className="mt-7 grid gap-3 sm:grid-cols-2" aria-label="Resumo de vendas e comissões">
        <article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">{canManage ? "Vendas registradas" : "Minhas vendas"}</p><p className="mt-2 text-3xl font-semibold text-[var(--green)]">{sales.length}</p><p className="crm-dashboard-muted mt-1 text-sm">Volume não cancelado: {currency(totalSalesCents / 100)}</p></article>
        <article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">{canManage ? "Comissões a pagar" : "Minhas comissões a pagar"}</p><p className="mt-2 text-3xl font-semibold text-[var(--green)]">{currency(outstandingCommissionsCents / 100)}</p><p className="crm-dashboard-muted mt-1 text-sm">O valor fica disponível quando o recebimento correspondente é baixado.</p></article>
      </section>

      {showSaleForm && canManage && <section className="crm-dashboard-panel mt-5 p-5 sm:p-6" aria-labelledby="sale-form-title">
        <div className="mb-5"><h2 id="sale-form-title" className="text-lg font-semibold">Nova venda</h2><p className="crm-dashboard-muted mt-1 text-sm">O sinal e cada parcela viram lançamentos separados. A comissão é distribuída proporcionalmente entre eles.</p></div>
        {agents.length === 0 && <p className="mb-4 rounded-lg border border-amber-300/30 bg-amber-300/10 p-3 text-sm text-amber-100">Cadastre primeiro a regra de comissão do corretor em Configurações.</p>}
        <form onSubmit={createSale} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <label className={label}>Imóvel<select className={field} value={saleForm.propertyId} onChange={(event) => updateSaleForm("propertyId", event.target.value)} required><option value="">Selecione</option>{properties.map((property) => <option key={property.id} value={property.id}>{property.internal_code} · {property.title}{property.sale_price ? ` · ${currency(property.sale_price)}` : ""}</option>)}</select></label>
          <label className={label}>Comprador<select className={field} value={saleForm.clientId} onChange={(event) => updateSaleForm("clientId", event.target.value)} required><option value="">Selecione</option>{buyers.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}</select></label>
          <label className={label}>Corretor responsável<select className={field} value={saleForm.agentId} onChange={(event) => updateSaleForm("agentId", event.target.value)} required><option value="">Selecione</option>{agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.full_name}</option>)}</select></label>
          <label className={label}>Valor total (R$)<input className={field} inputMode="decimal" placeholder="Ex.: 350.000,00" value={saleForm.total} onChange={(event) => updateSaleForm("total", event.target.value)} required /></label>
          <label className={label}>Sinal (R$)<input className={field} inputMode="decimal" placeholder="0,00 se não houver sinal" value={saleForm.signal} onChange={(event) => updateSaleForm("signal", event.target.value)} /></label>
          <label className={label}>Data do contrato<input className={field} type="date" value={saleForm.contractDate} onChange={(event) => updateSaleForm("contractDate", event.target.value)} required /></label>
          {formSignalCents > 0 && <label className={label}>Vencimento do sinal<input className={field} type="date" value={saleForm.signalDueDate} onChange={(event) => updateSaleForm("signalDueDate", event.target.value)} required /></label>}
          {formTotalCents !== null && formTotalCents > formSignalCents && <>
            <label className={label}>Quantidade de parcelas<input className={field} type="number" min="1" max="360" step="1" value={saleForm.count} onChange={(event) => updateSaleForm("count", event.target.value)} required /></label>
            <label className={label}>Vencimento da 1ª parcela<input className={field} type="date" value={saleForm.firstDueDate} onChange={(event) => updateSaleForm("firstDueDate", event.target.value)} required /></label>
          </>}
          <label className={`${label} sm:col-span-2 xl:col-span-3`}>Observações<textarea className={field} rows={2} maxLength={2000} value={saleForm.notes} onChange={(event) => updateSaleForm("notes", event.target.value)} /></label>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2 xl:col-span-3"><button disabled={saving || agents.length === 0} className="crm-primary-action disabled:cursor-not-allowed disabled:opacity-50">{saving ? "Salvando…" : "Registrar venda e gerar parcelas"}</button><span className="crm-dashboard-muted text-xs">Os valores são enviados ao banco em centavos e conferidos novamente antes de salvar.</span></div>
        </form>
      </section>}

      <section className="crm-dashboard-panel mt-5 overflow-hidden" aria-labelledby="sales-title">
        <div className="flex flex-wrap items-end justify-between gap-2 p-5"><div><h2 id="sales-title" className="text-lg font-semibold">Vendas</h2><p className="crm-dashboard-muted mt-1 text-sm">Cada recebimento e parcela aparece separadamente.</p></div><span className="crm-dashboard-muted text-sm">{sales.length} registros</span></div>
        {loading ? <p className="crm-dashboard-muted px-5 pb-5 text-sm">Carregando vendas…</p> : sales.length === 0 ? <p className="crm-dashboard-muted px-5 pb-5 text-sm">Nenhuma venda registrada.</p> : <div className="divide-y divide-[#302f28]">{sales.map((sale) => {
          const installments = Array.isArray(sale.installments) ? sale.installments : [];
          const paidCount = installments.filter((item) => item.status === "paga").length;
          return <article key={sale.id} className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">{sale.property_title} <span className="crm-dashboard-muted font-normal">· {sale.internal_code}</span></h3><p className="crm-dashboard-muted mt-1 text-sm">Comprador: {sale.buyer_name} · Corretor: {sale.agent_name_snapshot} · Contrato: {dateLabel(sale.contract_date)}</p><p className="crm-dashboard-muted mt-1 text-sm">Total: <strong className="text-[var(--ink)]">{currency(sale.total_amount)}</strong> · {paidCount}/{installments.length} parcelas recebidas</p></div><div className="flex items-center gap-3"><span className="rounded-full border border-[#302f28] px-3 py-1 text-xs">{statusLabel(sale.status)}</span>{canManage && sale.status === "contratada" && paidCount === 0 && <button type="button" disabled={saving} className="text-xs text-rose-200 underline" onClick={() => void cancelSale(sale.id)}>Cancelar venda</button>}</div></div>
            <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{installments.map((item) => <div key={item.entry_id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#302f28] bg-[#111315] px-3 py-2.5 text-sm"><div><strong>{item.installment_type === "sinal" ? "Sinal" : `Parcela ${item.installment_number - (installments.some((i) => i.installment_type === "sinal") ? 1 : 0)}`}</strong><p className="crm-dashboard-muted mt-0.5 text-xs">Vencimento {dateLabel(item.due_date)} · {statusLabel(item.display_status)}</p></div><div className="flex items-center gap-3"><strong>{currency(item.amount)}</strong>{canManage && item.status === "aberta" && <button type="button" className="text-xs font-semibold text-[var(--green)] underline" onClick={() => { setSalePayment({ entryId: item.entry_id, description: `${sale.property_title} · ${currency(item.amount)}` }); setPaidAt(localDateTimeInput()); }}>Baixar</button>}</div></div>)}</div>
          </article>;
        })}</div>}
      </section>

      <section className="crm-dashboard-panel mt-5 overflow-hidden" aria-labelledby="commissions-title">
        <div className="flex flex-wrap items-end justify-between gap-2 p-5"><div><h2 id="commissions-title" className="text-lg font-semibold">Comissões</h2><p className="crm-dashboard-muted mt-1 text-sm">A comissão fica prevista no contrato e passa a pagar após cada recebimento.</p></div><span className="crm-dashboard-muted text-sm">{commissions.length} registros</span></div>
        {loading ? <p className="crm-dashboard-muted px-5 pb-5 text-sm">Carregando comissões…</p> : commissions.length === 0 ? <p className="crm-dashboard-muted px-5 pb-5 text-sm">Nenhuma comissão prevista.</p> : <div className="divide-y divide-[#302f28]">{commissions.map((commission) => <article key={commission.id} className="flex flex-wrap items-center justify-between gap-3 p-5"><div><h3 className="font-semibold">{commission.property_title ?? "Negócio"}{commission.internal_code ? ` · ${commission.internal_code}` : ""}</h3><p className="crm-dashboard-muted mt-1 text-sm">{commission.buyer_name ? `${commission.lease_id ? "Locatário" : "Comprador"}: ${commission.buyer_name} · ` : ""}{commission.agent_name_snapshot} · recebimento previsto {dateLabel(commission.basis_due_date)}</p><p className="crm-dashboard-muted mt-1 text-xs">Base {currency(commission.base_amount)}</p></div><div className="flex items-center gap-3"><div className="text-right"><strong className="block text-lg">{currency(commission.commission_amount)}</strong><span className="crm-dashboard-muted text-xs">{statusLabel(commission.status)}</span></div>{canManage && commission.status === "a_pagar" && commission.payable_entry_id && <button type="button" className="crm-primary-action" onClick={() => { setSalePayment({ entryId: commission.payable_entry_id!, description: `Comissão de ${commission.agent_name_snapshot}` }); setPaidAt(localDateTimeInput()); }}>Pagar comissão</button>}</div></article>)}</div>}
      </section>

      {salePayment && canManage && <section ref={paymentPanelRef} className="crm-dashboard-panel mt-5 scroll-mt-24 p-5" aria-labelledby="payment-form-title" tabIndex={-1}>
        <div className="mb-4 flex items-center justify-between gap-3"><div><h2 id="payment-form-title" className="text-lg font-semibold">Baixa integral</h2><p className="crm-dashboard-muted mt-1 text-sm">{salePayment.description}. Multa e juros são calculados pelos percentuais registrados no lançamento.</p></div><button type="button" className="crm-secondary-action" onClick={() => setSalePayment(null)}>Cancelar</button></div>
        <form className="grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={recordPayment}>
          <label className={label}>Data e hora do pagamento<input className={field} type="datetime-local" value={paidAt} onChange={(event) => setPaidAt(event.target.value)} required /></label>
          <label className={label}>Forma de pagamento<select className={field} value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}><option value="pix">Pix</option><option value="transferencia">Transferência</option><option value="dinheiro">Dinheiro</option><option value="outro">Outro</option></select></label>
          <button disabled={saving} className="crm-primary-action disabled:opacity-50">{saving ? "Registrando…" : "Confirmar pagamento integral"}</button>
        </form>
      </section>}

      <p className="crm-dashboard-muted mt-5 text-xs">Vendas registradas: {sales.length}. Encargos são calculados uma única vez para a multa e proporcionalmente aos dias de atraso para os juros simples (base de 30 dias), segundo as configurações vigentes na criação do lançamento.</p>
    </div>
  </main>;
}
