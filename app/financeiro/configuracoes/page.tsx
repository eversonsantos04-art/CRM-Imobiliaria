"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AppHeader } from "@/components/app-header";
import { financeErrorMessage } from "@/lib/finance-errors";
import { createClient } from "@/lib/supabase/client";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages.mjs";
import { centsToDecimal, parseMoneyToCents } from "@/lib/finance-calculations.mjs";

type Agent = { id: string; full_name: string };
type CommissionRule = { id: string; agent_id: string; business_type: "venda" | "aluguel"; calculation_type: "percentual" | "fixo"; calculation_value: number | string; percentage_base: string | null; active: boolean };
type AgentRentalSettings = { agent_id: string; first_rent_admin_percent: number | string | null; rent_admin_percent: number | string | null };
const field = "mt-1 w-full rounded-xl border border-[var(--line)] bg-[#111315] px-3 py-2.5 text-sm text-[var(--ink)] outline-none focus:border-[var(--green)]";
const label = "block text-sm font-medium text-[var(--ink)]";

function parsePercent(value: string, max: number) {
  const normalized = value.trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,4})?$/.test(normalized)) return null;
  const number = Number(normalized);
  return Number.isFinite(number) && number >= 0 && number <= max ? normalized : null;
}

export default function FinanceSettingsPage() {
  const router = useRouter();
  const [isManager, setIsManager] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [agents, setAgents] = useState<Agent[]>([]);
  const [rules, setRules] = useState<CommissionRule[]>([]);
  const [agentRentalSettings, setAgentRentalSettings] = useState<AgentRentalSettings[]>([]);
  const [lateFee, setLateFee] = useState("0");
  const [monthlyInterest, setMonthlyInterest] = useState("0");
  const [rentFee, setRentFee] = useState("10");
  const [firstRentFee, setFirstRentFee] = useState("100");
  const [editingRule, setEditingRule] = useState<string | null>(null);
  const [agentId, setAgentId] = useState("");
  const [businessType, setBusinessType] = useState<"venda" | "aluguel">("venda");
  const [calculationType, setCalculationType] = useState<"percentual" | "fixo">("percentual");
  const [calculationValue, setCalculationValue] = useState("");
  const [percentageBase, setPercentageBase] = useState("valor_venda");
  const [rentalSettingsAgentId, setRentalSettingsAgentId] = useState("");
  const [firstRentFeeOverride, setFirstRentFeeOverride] = useState("");
  const [rentFeeOverride, setRentFeeOverride] = useState("");

  const loadData = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const supabase = createClient();
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) { router.replace("/login?redirect=%2Ffinanceiro%2Fconfiguracoes&expired=1"); return; }
      const { data: profile, error: profileError } = await supabase.from("profiles").select("role").eq("id", user.id).single();
      if (profileError) throw profileError;
      const manager = profile.role === "admin" || profile.role === "financeiro";
      setIsManager(manager);
      if (!manager) return;
      const [settingsResult, agents, rules, rentalSettings] = await Promise.all([
        supabase.from("finance_settings").select("default_late_fee_percent,default_monthly_interest_percent,default_rent_admin_percent,default_first_rent_admin_percent").eq("id", 1).single(),
        fetchAllPages((from, to) => supabase.from("finance_agent_options").select("id,full_name")
          .order("full_name").order("id").range(from, to)),
        fetchAllPages((from, to) => supabase.from("finance_commission_rules").select("id,agent_id,business_type,calculation_type,calculation_value,percentage_base,active")
          .order("business_type").order("agent_id").order("id").range(from, to)),
        fetchAllPages((from, to) => supabase.from("finance_agent_rental_settings").select("agent_id,first_rent_admin_percent,rent_admin_percent")
          .order("agent_id").range(from, to)),
      ]);
      if (settingsResult.error) throw settingsResult.error;
      setLateFee(String(settingsResult.data.default_late_fee_percent));
      setMonthlyInterest(String(settingsResult.data.default_monthly_interest_percent));
      setRentFee(String(settingsResult.data.default_rent_admin_percent));
      setFirstRentFee(String(settingsResult.data.default_first_rent_admin_percent));
      setAgents(agents as Agent[]);
      setRules(rules as CommissionRule[]);
      setAgentRentalSettings(rentalSettings as AgentRentalSettings[]);
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível carregar as configurações financeiras.")); }
    finally { setLoading(false); }
  }, [router]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadData(); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData]);

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    const lateFeeValue = parsePercent(lateFee, 100);
    const interestValue = parsePercent(monthlyInterest, 100);
    const rentValue = parsePercent(rentFee, 100);
    const firstRentValue = parsePercent(firstRentFee, 100);
    if (lateFeeValue === null || interestValue === null || rentValue === null || firstRentValue === null) {
      setError("Informe percentuais entre 0 e 100, com até quatro casas decimais."); setSaving(false); return;
    }
    try {
      const { error: updateError } = await createClient().from("finance_settings").update({
        default_late_fee_percent: lateFeeValue,
        default_monthly_interest_percent: interestValue,
        default_rent_admin_percent: rentValue,
        default_first_rent_admin_percent: firstRentValue,
      }).eq("id", 1);
      if (updateError) throw updateError;
      setNotice("Configurações gerais salvas. As mudanças valem para novos lançamentos.");
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível salvar as configurações.")); }
    finally { setSaving(false); }
  }

  function startEdit(rule: CommissionRule) {
    setEditingRule(rule.id); setAgentId(rule.agent_id); setBusinessType(rule.business_type);
    setCalculationType(rule.calculation_type); setCalculationValue(String(rule.calculation_value));
    setPercentageBase(rule.percentage_base ?? (rule.business_type === "venda" ? "valor_venda" : "aluguel_mensal"));
  }

  function resetRuleForm() {
    setEditingRule(null); setAgentId(""); setBusinessType("venda"); setCalculationType("percentual"); setCalculationValue(""); setPercentageBase("valor_venda");
  }

  async function saveRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    if (!agentId) { setError("Selecione o corretor para esta regra."); setSaving(false); return; }
    const value = calculationType === "fixo"
      ? (() => { const cents = parseMoneyToCents(calculationValue); return cents !== null && cents > 0 ? centsToDecimal(cents) : null; })()
      : parsePercent(calculationValue, 100);
    if (value === null || value === "0" || value === "0.00") { setError(calculationType === "fixo" ? "Informe uma comissão fixa válida em centavos." : "Informe um percentual maior que zero e até 100%."); setSaving(false); return; }
    const effectiveBase = calculationType === "fixo" ? null : businessType === "venda" ? "valor_venda" : percentageBase;
    const payload = { agent_id: agentId, business_type: businessType, calculation_type: calculationType, calculation_value: value, percentage_base: effectiveBase, active: true };
    try {
      const supabase = createClient();
      const { data: existingRule, error: lookupError } = await supabase.from("finance_commission_rules")
        .select("id").eq("agent_id", agentId).eq("business_type", businessType).eq("active", true)
        .order("id").limit(1).maybeSingle();
      if (lookupError) throw lookupError;
      if (existingRule && existingRule.id !== editingRule) {
        setError("Este corretor já tem uma regra ativa para esse tipo de negócio. Use Editar na regra existente.");
        setSaving(false);
        return;
      }
      const { error: saveError } = editingRule
        ? await supabase.from("finance_commission_rules").update(payload).eq("id", editingRule)
        : await supabase.from("finance_commission_rules").insert({ ...payload, created_by: (await supabase.auth.getUser()).data.user?.id });
      if (saveError) throw saveError;
      setNotice(businessType === "aluguel"
        ? "Regra de comissão de aluguel salva. Novos contratos de locação usarão esta configuração."
        : "Regra de comissão de venda salva. Novas vendas usarão esta configuração.");
      resetRuleForm(); await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível salvar a regra de comissão.")); }
    finally { setSaving(false); }
  }

  async function saveAgentRentalSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    if (!rentalSettingsAgentId) { setError("Selecione o corretor para configurar as taxas de locação."); setSaving(false); return; }
    const firstValue = firstRentFeeOverride.trim() ? parsePercent(firstRentFeeOverride, 100) : null;
    const recurringValue = rentFeeOverride.trim() ? parsePercent(rentFeeOverride, 100) : null;
    if ((firstRentFeeOverride.trim() && firstValue === null) || (rentFeeOverride.trim() && recurringValue === null)) {
      setError("Informe taxas entre 0 e 100%, com até quatro casas decimais."); setSaving(false); return;
    }
    try {
      const supabase = createClient();
      const actor = (await supabase.auth.getUser()).data.user?.id;
      const { error: saveError } = await supabase.from("finance_agent_rental_settings").upsert({
        agent_id: rentalSettingsAgentId,
        first_rent_admin_percent: firstValue,
        rent_admin_percent: recurringValue,
        updated_by: actor ?? null,
      }, { onConflict: "agent_id" });
      if (saveError) throw saveError;
      setNotice("Taxas de locação do corretor salvas. Os próximos contratos usarão esses valores; campos vazios seguem o padrão geral.");
      await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível salvar as taxas de locação do corretor.")); }
    finally { setSaving(false); }
  }

  function selectRentalSettingsAgent(id: string) {
    const configured = agentRentalSettings.find((item) => item.agent_id === id);
    setRentalSettingsAgentId(id);
    setFirstRentFeeOverride(configured?.first_rent_admin_percent == null ? "" : String(configured.first_rent_admin_percent));
    setRentFeeOverride(configured?.rent_admin_percent == null ? "" : String(configured.rent_admin_percent));
  }

  async function toggleRule(rule: CommissionRule) {
    setSaving(true); setError(""); setNotice("");
    try {
      const { error: updateError } = await createClient().from("finance_commission_rules").update({ active: !rule.active }).eq("id", rule.id);
      if (updateError) throw updateError;
      setNotice(rule.active
        ? "Regra desativada. Negócios já registrados preservam o cálculo original."
        : rule.business_type === "aluguel" ? "Regra ativada para novos contratos de locação." : "Regra ativada para novas vendas.");
      await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível atualizar a regra.")); }
    finally { setSaving(false); }
  }

  if (loading) return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-6xl px-5 py-10 text-sm text-[var(--muted)]">Carregando configurações…</div></main>;
  if (isManager !== true) return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-6xl px-5 py-10"><p role="alert" className="rounded-xl border border-rose-300/30 bg-rose-300/10 p-4 text-sm text-rose-100">{error || "Somente admin e financeiro podem acessar as configurações."}</p><Link href="/financeiro" className="mt-4 inline-flex text-sm font-semibold text-[var(--green)] underline">Voltar ao financeiro</Link></div></main>;

  return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-6xl px-5 py-7 sm:px-7 sm:py-10">
    <div className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-[10px] font-bold uppercase tracking-[.18em] text-[var(--green)]">Financeiro / Configurações</p><h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Regras e encargos</h1><p className="mt-2 text-sm text-[var(--muted)]">Configure multas, juros, administração de aluguel e comissão por corretor.</p></div><Link href="/financeiro" className="crm-secondary-action">Voltar ao financeiro</Link></div>
    {error && <p role="alert" className="mt-5 rounded-xl border border-rose-300/30 bg-rose-300/10 p-3 text-sm text-rose-100">{error}</p>}{notice && <p role="status" className="mt-5 rounded-xl border border-emerald-300/30 bg-emerald-300/10 p-3 text-sm text-emerald-100">{notice}</p>}

    <section className="crm-dashboard-panel mt-6 p-5 sm:p-6"><h2 className="text-lg font-semibold">Percentuais gerais</h2><p className="crm-dashboard-muted mt-1 text-sm">Os percentuais ficam gravados no lançamento quando a venda ou cobrança é criada; alterações não mudam o histórico.</p>
      <form onSubmit={saveSettings} className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><label className={label}>Multa por atraso (%)<input className={field} inputMode="decimal" value={lateFee} onChange={(event) => setLateFee(event.target.value)} required /></label><label className={label}>Juros simples ao mês (%)<input className={field} inputMode="decimal" value={monthlyInterest} onChange={(event) => setMonthlyInterest(event.target.value)} required /></label><label className={label}>Retenção do primeiro aluguel (%)<input className={field} inputMode="decimal" value={firstRentFee} onChange={(event) => setFirstRentFee(event.target.value)} required /></label><label className={label}>Taxa de administração dos meses seguintes (%)<input className={field} inputMode="decimal" value={rentFee} onChange={(event) => setRentFee(event.target.value)} required /></label><div className="sm:col-span-2 xl:col-span-4"><button disabled={saving} className="crm-primary-action disabled:opacity-50">{saving ? "Salvando…" : "Salvar percentuais"}</button></div></form>
      <p className="crm-dashboard-muted mt-4 text-xs">Padrão: 100% do primeiro aluguel para a imobiliária e taxa de 10% nos meses seguintes. O proprietário recebe o restante, descontadas as despesas registradas. As alterações gerais valem para novos contratos; regras individuais do corretor prevalecem quando preenchidas.</p>
    </section>

    <section className="crm-dashboard-panel mt-5 p-5 sm:p-6"><h2 className="text-lg font-semibold">Exceções de retenção por corretor</h2><p className="crm-dashboard-muted mt-1 text-sm">Opcional. Preencha apenas quando um corretor tiver um acordo diferente do padrão geral. Campos vazios mantêm 100% no primeiro aluguel e 10% nos seguintes. Isso não configura comissão do corretor.</p>
      <form onSubmit={saveAgentRentalSettings} className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><label className={label}>Corretor<select className={field} value={rentalSettingsAgentId} onChange={(event) => selectRentalSettingsAgent(event.target.value)} required><option value="">Selecione</option>{agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.full_name}</option>)}</select></label><label className={label}>Retenção do primeiro aluguel (%)<input className={field} inputMode="decimal" placeholder="Padrão: 100%" value={firstRentFeeOverride} onChange={(event) => setFirstRentFeeOverride(event.target.value)} /></label><label className={label}>Taxa nos meses seguintes (%)<input className={field} inputMode="decimal" placeholder="Padrão: 10%" value={rentFeeOverride} onChange={(event) => setRentFeeOverride(event.target.value)} /></label><div className="flex items-end"><button disabled={saving || agents.length === 0} className="crm-primary-action disabled:opacity-50">{saving ? "Salvando…" : "Salvar exceção"}</button></div></form>
      <div className="mt-4 divide-y divide-[#302f28]">{agentRentalSettings.filter((item) => item.first_rent_admin_percent != null || item.rent_admin_percent != null).map((item) => <p key={item.agent_id} className="crm-dashboard-muted py-3 text-sm"><strong className="text-[var(--ink)]">{agents.find((agent) => agent.id === item.agent_id)?.full_name ?? "Corretor"}</strong> · primeiro aluguel {item.first_rent_admin_percent ?? `${firstRentFee}%`} · meses seguintes {item.rent_admin_percent ?? `${rentFee}%`}</p>)}</div>
    </section>

    <section className="crm-dashboard-panel mt-5 p-5 sm:p-6"><h2 className="text-lg font-semibold">Comissões por corretor</h2><p className="crm-dashboard-muted mt-1 text-sm">Comissão de locação é opcional e cadastrada manualmente para corretores afiliados; sem regra ativa, o contrato não gera comissão. A comissão da venda é distribuída proporcionalmente entre o sinal e as parcelas e só fica a pagar depois que cada recebimento é compensado.</p>
      {agents.length === 0 && <p className="mt-4 rounded-lg border border-amber-300/30 bg-amber-300/10 p-3 text-sm text-amber-100">Nenhum corretor ativo foi encontrado para configurar.</p>}
      <form onSubmit={saveRule} className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><label className={label}>Corretor<select className={field} value={agentId} onChange={(event) => setAgentId(event.target.value)} required><option value="">Selecione</option>{agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.full_name}</option>)}</select></label><label className={label}>Negócio<select className={field} value={businessType} onChange={(event) => { const next = event.target.value as "venda" | "aluguel"; setBusinessType(next); setPercentageBase(next === "venda" ? "valor_venda" : "aluguel_mensal"); if (next === "aluguel" && calculationType === "percentual" && !editingRule && !calculationValue) setCalculationValue(""); }}><option value="venda">Venda</option><option value="aluguel">Aluguel</option></select></label><label className={label}>Cálculo<select className={field} value={calculationType} onChange={(event) => { const next = event.target.value as "percentual" | "fixo"; setCalculationType(next); }}><option value="percentual">Percentual</option><option value="fixo">Valor fixo</option></select></label><label className={label}>{calculationType === "percentual" ? "Percentual (%)" : "Comissão fixa (R$)"}<input className={field} inputMode="decimal" placeholder={calculationType === "percentual" ? "Ex.: 5" : "Ex.: 2.500,00"} value={calculationValue} onChange={(event) => setCalculationValue(event.target.value)} required />{businessType === "aluguel" && calculationType === "percentual" && <span className="crm-dashboard-muted mt-1 block text-xs">Comissão manual do corretor afiliado; informe o percentual combinado para este corretor.</span>}</label>
        {calculationType === "percentual" && businessType === "aluguel" && <label className={label}>Base do percentual<select className={field} value={percentageBase} onChange={(event) => setPercentageBase(event.target.value)}><option value="aluguel_mensal">Aluguel mensal</option><option value="aluguel_anual">Aluguel anual</option></select></label>}
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2 xl:col-span-4"><button disabled={saving || agents.length === 0} className="crm-primary-action disabled:opacity-50">{saving ? "Salvando…" : editingRule ? "Salvar alteração" : "Adicionar regra"}</button>{editingRule && <button type="button" onClick={resetRuleForm} className="crm-secondary-action">Cancelar edição</button>}</div>
      </form>
      <div className="mt-6 divide-y divide-[#302f28]">{rules.length === 0 ? <p className="crm-dashboard-muted py-4 text-sm">Nenhuma comissão cadastrada. A locação pode ser criada sem comissão de corretor.</p> : rules.map((rule) => <article key={rule.id} className="flex flex-wrap items-center justify-between gap-3 py-4"><div><h3 className="font-semibold">{agents.find((agent) => agent.id === rule.agent_id)?.full_name ?? "Corretor"} · {rule.business_type === "venda" ? "Venda" : "Aluguel"}</h3><p className="crm-dashboard-muted mt-1 text-sm">{rule.calculation_type === "percentual" ? `${rule.calculation_value}% sobre ${rule.percentage_base === "valor_venda" ? "o valor da venda" : rule.percentage_base === "aluguel_anual" ? "o aluguel anual" : "o aluguel mensal"}` : `${currencyRule(rule.calculation_value)} fixos`} · {rule.active ? "Ativa" : "Inativa"}</p></div><div className="flex gap-2"><button type="button" onClick={() => startEdit(rule)} className="crm-secondary-action">Editar</button><button type="button" disabled={saving} onClick={() => void toggleRule(rule)} className="crm-secondary-action">{rule.active ? "Desativar" : "Ativar"}</button></div></article>)}</div>
    </section>
  </div></main>;
}

function currencyRule(value: number | string) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(value));
}
