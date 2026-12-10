"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AppHeader } from "@/components/app-header";
import { financeErrorMessage } from "@/lib/finance-errors";
import { createClient } from "@/lib/supabase/client";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages.mjs";
import { calculateCommissionCents, centsToDecimal, parseMoneyToCents, sumMoneyCents } from "@/lib/finance-calculations.mjs";

type Role = "admin" | "financeiro" | "corretor";
type PropertyOption = { id: string; internal_code: string; title: string; rent_price: number | string | null; owner_client_id: string | null };
type ClientOption = { id: string; name: string; roles: string[] };
type AgentOption = { id: string; full_name: string };
type RentalCommissionRule = { agent_id: string; calculation_type: "percentual" | "fixo"; calculation_value: number | string; percentage_base: "aluguel_mensal" | "aluguel_anual" | null };
type AgentRentalSettings = { agent_id: string; first_rent_admin_percent: number | string | null; rent_admin_percent: number | string | null };
type Lease = { id: string; internal_code: string; property_title: string; tenant_name: string; owner_name: string; agent_id: string; agent_name_snapshot: string; start_date: string; end_date: string | null; monthly_rent: number | string; due_day: number; rent_admin_percent: number | string; first_rent_admin_percent: number | string; annual_adjustment: boolean; adjustment_index: string | null; annual_adjustment_percent: number | string; status: string; generated_through: string; charge_count: number };
type Charge = { id: string; lease_id: string; entry_id: string; period_start: string; amount: number | string; paid_total?: number | string; due_date: string; status: string; display_status: string; remittance_id: string | null; remittance_status: string | null; remittance_net: number | string | null; paid_at?: string | null; payment_method?: string | null; payment_proof_path?: string | null };
type Deduction = { id: string; description: string; amount: number | string };
type Remittance = { id: string; lease_id: string; entry_id: string; period_start: string; gross_amount: number | string; administration_fee: number | string; deductions_amount: number | string; net_amount: number | string; status: string; proof_path: string | null; transferred_at: string | null; due_date: string; entry_status: string; internal_code: string; property_title: string; owner_name: string; tenant_name: string; deductions: Deduction[] };
type Commission = { id: string; lease_id: string | null; agent_id: string; agent_name_snapshot: string; commission_amount: number | string; status: string; property_title: string | null };

const money = (value: number | string | null | undefined) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(value ?? 0));
const localDate = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const localDateTimeNow = () => { const now = new Date(); return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const dateLabel = (value: string | null) => value ? new Date(value.slice(0, 10) + "T12:00:00").toLocaleDateString("pt-BR") : "Sem data final";
const monthLabel = (value: string) => new Date(value.slice(0, 10) + "T12:00:00").toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
function installmentLabel(lease: Lease, leaseCharges: Charge[], periodStart: string) {
  const ordered = [...leaseCharges].sort((a, b) => a.period_start.localeCompare(b.period_start));
  const number = ordered.findIndex((charge) => charge.period_start === periodStart) + 1;
  if (number < 1) return "";
  const startYear = Number(lease.start_date.slice(0, 4));
  const startMonth = Number(lease.start_date.slice(5, 7));
  const endYear = lease.end_date ? Number(lease.end_date.slice(0, 4)) : startYear;
  const endMonth = lease.end_date ? Number(lease.end_date.slice(5, 7)) : startMonth;
  const contractMonths = lease.end_date ? Math.max(1, (endYear - startYear) * 12 + endMonth - startMonth + 1) : 0;
  const total = contractMonths || Math.max(12, lease.charge_count, ordered.length);
  return `${String(number).padStart(2, "0")}/${String(Math.max(number, total)).padStart(2, "0")}`;
}
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);
const label = "block text-sm font-medium text-[var(--ink)]";
const field = "mt-1 w-full rounded-xl border border-[var(--line)] bg-[#111315] px-3 py-2.5 text-sm text-[var(--ink)] outline-none focus:border-[var(--green)]";
const statusLabel = (status: string) => ({ ativo: "Ativo", encerrado: "Encerrado", cancelado: "Cancelado", aberta: "A vencer", a_vencer: "A vencer", atrasada: "Atrasada", paga: "Paga", pendente: "Pendente", agendado: "Agendado", repassado: "Repassado", prevista: "Prevista", a_pagar: "A pagar", cancelada: "Cancelada" } as Record<string, string>)[status] ?? status;

function printRemittanceReceipt(remittance: Remittance) {
  const receiptWindow = window.open("", "_blank");
  if (!receiptWindow) return false;

  const receiptNumber = "REP-" + remittance.id.slice(0, 8).toUpperCase();
  const transferDate = dateLabel(remittance.transferred_at);
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Recibo ${receiptNumber}</title><style>
    *{box-sizing:border-box}body{margin:0;background:#f3f3f3;color:#1c2420;font:16px/1.55 Arial,sans-serif}.receipt{max-width:800px;margin:36px auto;padding:52px 58px;background:#fff;border:1px solid #ddd}.top{display:flex;justify-content:space-between;gap:24px;align-items:flex-start;border-bottom:3px solid #bd8d32;padding-bottom:22px}.eyebrow{margin:0;color:#946815;font-size:12px;font-weight:700;letter-spacing:.16em;text-transform:uppercase}h1{margin:8px 0 0;font-size:28px}.number{color:#59645e;font-size:13px}.intro{margin:28px 0}.details{display:grid;grid-template-columns:1fr 1fr;gap:16px 30px;margin:26px 0}.detail span{display:block;color:#66716b;font-size:12px;text-transform:uppercase;letter-spacing:.06em}.detail strong{display:block;margin-top:4px;font-size:16px}.items{width:100%;border-collapse:collapse;margin:30px 0}.items td{padding:13px 0;border-bottom:1px solid #e1e4df}.items td:last-child{text-align:right;font-weight:600}.items tr.total td{border-top:2px solid #bd8d32;border-bottom:0;padding-top:18px;font-size:20px;font-weight:700}.declaration{margin:26px 0 44px}.signature{width:65%;margin:74px auto 0;border-top:1px solid #526059;padding-top:9px;text-align:center;color:#526059;font-size:13px}.footer{margin-top:42px;color:#707a74;text-align:center;font-size:11px}@media print{body{background:#fff}.receipt{max-width:none;margin:0;padding:20mm;border:0} @page{size:A4;margin:0}}
    @media(max-width:600px){.receipt{margin:0;padding:28px 22px}.details{grid-template-columns:1fr}.top{display:block}.number{display:block;margin-top:12px}}
  </style></head><body><main class="receipt"><header class="top"><div><p class="eyebrow">Recibo de repasse</p><h1>Pagamento ao proprietário</h1></div><span class="number">Nº ${receiptNumber}</span></header><p class="intro">Declaramos que foi realizado o repasse dos valores da locação abaixo ao proprietário identificado neste recibo.</p><section class="details"><div class="detail"><span>Proprietário</span><strong>${escapeHtml(remittance.owner_name)}</strong></div><div class="detail"><span>Imóvel</span><strong>${escapeHtml(remittance.property_title)} · ${escapeHtml(remittance.internal_code)}</strong></div><div class="detail"><span>Locatário</span><strong>${escapeHtml(remittance.tenant_name)}</strong></div><div class="detail"><span>Período de referência</span><strong>${escapeHtml(monthLabel(remittance.period_start))}</strong></div><div class="detail"><span>Data do repasse</span><strong>${escapeHtml(transferDate)}</strong></div></section><table class="items"><tbody><tr><td>Aluguel recebido</td><td>${escapeHtml(money(remittance.gross_amount))}</td></tr><tr><td>Taxa de administração</td><td>− ${escapeHtml(money(remittance.administration_fee))}</td></tr><tr><td>Descontos e despesas</td><td>− ${escapeHtml(money(remittance.deductions_amount))}</td></tr><tr class="total"><td>Valor líquido repassado</td><td>${escapeHtml(money(remittance.net_amount))}</td></tr></tbody></table><p class="declaration">Este recibo registra o repasse líquido referente ao período indicado, conforme os valores lançados no sistema.</p><div class="signature">Assinatura do proprietário</div><p class="footer">Documento gerado pelo sistema de gestão imobiliária · ${escapeHtml(receiptNumber)}</p></main><script>window.addEventListener('load',()=>{window.focus();window.print()})</script></body></html>`;
  receiptWindow.document.open();
  receiptWindow.document.write(html);
  receiptWindow.document.close();
  return true;
}

function printRentPaymentReceipt(lease: Lease, charge: Charge, installment: string) {
  const receiptWindow = window.open("", "_blank");
  if (!receiptWindow) return false;

  const receiptNumber = "ALU-" + charge.entry_id.slice(0, 8).toUpperCase();
  const paidDate = charge.paid_at ? new Date(charge.paid_at).toLocaleString("pt-BR") : "—";
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Recibo ${receiptNumber}</title><style>
    *{box-sizing:border-box}body{margin:0;background:#f3f3f3;color:#1c2420;font:16px/1.55 Arial,sans-serif}.receipt{max-width:800px;margin:36px auto;padding:52px 58px;background:#fff;border:1px solid #ddd}.top{display:flex;justify-content:space-between;gap:24px;align-items:flex-start;border-bottom:3px solid #bd8d32;padding-bottom:22px}.eyebrow{margin:0;color:#946815;font-size:12px;font-weight:700;letter-spacing:.16em;text-transform:uppercase}h1{margin:8px 0 0;font-size:28px}.number{color:#59645e;font-size:13px}.intro{margin:28px 0}.details{display:grid;grid-template-columns:1fr 1fr;gap:16px 30px;margin:26px 0}.detail span{display:block;color:#66716b;font-size:12px;text-transform:uppercase;letter-spacing:.06em}.detail strong{display:block;margin-top:4px;font-size:16px}.items{width:100%;border-collapse:collapse;margin:30px 0}.items td{padding:13px 0;border-bottom:1px solid #e1e4df}.items td:last-child{text-align:right;font-weight:600}.items tr.total td{border-top:2px solid #bd8d32;border-bottom:0;padding-top:18px;font-size:20px;font-weight:700}.declaration{margin:26px 0 44px}.signature{width:65%;margin:74px auto 0;border-top:1px solid #526059;padding-top:9px;text-align:center;color:#526059;font-size:13px}.footer{margin-top:42px;color:#707a74;text-align:center;font-size:11px}@media print{body{background:#fff}.receipt{max-width:none;margin:0;padding:20mm;border:0}@page{size:A4;margin:0}}@media(max-width:600px){.receipt{margin:0;padding:28px 22px}.details{grid-template-columns:1fr}.top{display:block}.number{display:block;margin-top:12px}}
  </style></head><body><main class="receipt"><header class="top"><div><p class="eyebrow">Recibo de pagamento de aluguel</p><h1>Aluguel recebido</h1></div><span class="number">Nº ${receiptNumber}</span></header><p class="intro">Declaramos que recebemos do(a) locatário(a) identificado(a) abaixo o pagamento da parcela de aluguel referente ao imóvel descrito neste recibo.</p><section class="details"><div class="detail"><span>Locatário(a)</span><strong>${escapeHtml(lease.tenant_name)}</strong></div><div class="detail"><span>Imóvel</span><strong>${escapeHtml(lease.property_title)} · ${escapeHtml(lease.internal_code)}</strong></div><div class="detail"><span>Proprietário(a)</span><strong>${escapeHtml(lease.owner_name)}</strong></div><div class="detail"><span>Parcela</span><strong>${escapeHtml(installment)}</strong></div><div class="detail"><span>Período de referência</span><strong>${escapeHtml(monthLabel(charge.period_start))}</strong></div><div class="detail"><span>Data do pagamento</span><strong>${escapeHtml(paidDate)}</strong></div><div class="detail"><span>Forma de pagamento</span><strong>${escapeHtml(charge.payment_method || "Não informada")}</strong></div></section><table class="items"><tbody><tr class="total"><td>Valor recebido</td><td>${escapeHtml(money(charge.paid_total ?? charge.amount))}</td></tr></tbody></table><p class="declaration">Este recibo comprova o recebimento do aluguel da parcela e período acima identificados.</p><div class="signature">Assinatura do responsável pelo recebimento</div><p class="footer">Recibo gerado pelo sistema de gestão imobiliária · ${escapeHtml(receiptNumber)}</p></main><script>window.addEventListener('load',()=>{window.focus();window.print()})</script></body></html>`;
  receiptWindow.document.open();
  receiptWindow.document.write(html);
  receiptWindow.document.close();
  return true;
}

export function LeaseCenter() {
  const router = useRouter();
  const [role, setRole] = useState<Role | null>(null);
  const [leases, setLeases] = useState<Lease[]>([]);
  const [charges, setCharges] = useState<Charge[]>([]);
  const [remittances, setRemittances] = useState<Remittance[]>([]);
  const [commissions, setCommissions] = useState<Commission[]>([]);
  const [properties, setProperties] = useState<PropertyOption[]>([]);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [rentalCommissionRules, setRentalCommissionRules] = useState<RentalCommissionRule[]>([]);
  const [agentRentalSettings, setAgentRentalSettings] = useState<AgentRentalSettings[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [expandedLeaseIds, setExpandedLeaseIds] = useState<Set<string>>(() => new Set());
  const [expandedChargeIds, setExpandedChargeIds] = useState<Set<string>>(() => new Set());
  const [expandedRemittanceIds, setExpandedRemittanceIds] = useState<Set<string>>(() => new Set());
  const [leaseStatusTab, setLeaseStatusTab] = useState<"ativo" | "encerrado" | "cancelado">("ativo");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [payment, setPayment] = useState<{ entryId: string; text: string; installmentLabel?: string } | null>(null);
  const paymentPanelRef = useRef<HTMLElement>(null);
  const [paidAt, setPaidAt] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("pix");
  const [scheduleDates, setScheduleDates] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, { description: string; amount: string }>>({});
  const [form, setForm] = useState({ property: "", tenant: "", owner: "", agent: "", start: localDate(), end: "", rent: "", due: "10", annual: true, index: "IPCA", rate: "0" });
  const [defaultFirstRentAdminPercent, setDefaultFirstRentAdminPercent] = useState("100");
  const [defaultRentAdminPercent, setDefaultRentAdminPercent] = useState("10");
  const manager = role === "admin" || role === "financeiro";
  const tenants = useMemo(() => clients.filter((client) => client.roles.includes("locatario")), [clients]);
  const owners = useMemo(() => clients.filter((client) => client.roles.includes("proprietario")), [clients]);
  const selectedRentalRule = rentalCommissionRules.find((rule) => rule.agent_id === form.agent);
  const selectedRentalSettings = agentRentalSettings.find((settings) => settings.agent_id === form.agent);
  const monthlyRentCents = parseMoneyToCents(form.rent);
  const commissionBaseCents = monthlyRentCents === null ? null
    : selectedRentalRule?.percentage_base === "aluguel_anual" ? monthlyRentCents * 12 : monthlyRentCents;
  const estimatedCommissionCents = selectedRentalRule
    && (selectedRentalRule.calculation_type === "fixo" || commissionBaseCents !== null)
    ? calculateCommissionCents(commissionBaseCents ?? 0, selectedRentalRule.calculation_type, selectedRentalRule.calculation_value)
    : null;

  const loadData = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const supabase = createClient();
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) { router.replace("/login?redirect=%2Ffinanceiro%2Falugueis&expired=1"); return; }
      const { data: profile, error: profileError } = await supabase.from("profiles").select("role").eq("id", user.id).single();
      if (profileError) throw profileError;
      if (!["admin", "financeiro", "corretor"].includes(profile.role)) throw new Error("Seu perfil não tem acesso ao módulo financeiro.");
      const [leaseRows, chargeRows, commissionRows] = await Promise.all([
        fetchAllPages((from, to) => supabase.from("finance_leases_overview").select("*")
          .order("start_date", { ascending: false }).order("id", { ascending: true }).range(from, to)),
        fetchAllPages((from, to) => supabase.from("finance_rent_charges_overview").select("*")
          .order("due_date", { ascending: true }).order("id", { ascending: true }).range(from, to)),
        fetchAllPages((from, to) => supabase.from("finance_commissions_overview").select("*")
          .not("lease_id", "is", null).order("created_at", { ascending: false }).order("id", { ascending: true }).range(from, to)),
      ]);
      setRole(profile.role as Role);
      setLeases(leaseRows as Lease[]);
      setCharges(chargeRows as Charge[]);
      setCommissions(commissionRows as Commission[]);
      if (profile.role === "admin" || profile.role === "financeiro") {
        const [propertyRows, clientRows, agentRows, settingsResult, remittanceRows, rentalRules, agentRentalSettingsRows] = await Promise.all([
          fetchAllPages((from, to) => supabase.from("properties").select("id,internal_code,title,rent_price,owner_client_id").in("status", ["disponivel", "reservado"]).in("purpose", ["aluguel", "ambos"]).order("internal_code").order("id").range(from, to)),
          fetchAllPages((from, to) => supabase.from("finance_client_options").select("id,name,roles").order("name").order("id").range(from, to)),
          fetchAllPages((from, to) => supabase.from("finance_agent_options").select("id,full_name").order("full_name").order("id").range(from, to)),
          supabase.from("finance_settings").select("default_rent_admin_percent,default_first_rent_admin_percent").eq("id", 1).single(),
          fetchAllPages((from, to) => supabase.from("finance_remittances_overview").select("*")
            .order("due_date", { ascending: true }).order("id", { ascending: true }).range(from, to)),
          fetchAllPages((from, to) => supabase.from("finance_commission_rules").select("agent_id,calculation_type,calculation_value,percentage_base")
            .eq("business_type", "aluguel").eq("active", true).order("agent_id").range(from, to)),
          fetchAllPages((from, to) => supabase.from("finance_agent_rental_settings").select("agent_id,first_rent_admin_percent,rent_admin_percent").order("agent_id").range(from, to)),
        ]);
        if (settingsResult.error) throw settingsResult.error;
        setProperties(propertyRows as PropertyOption[]);
        setClients(clientRows as ClientOption[]);
        setAgents(agentRows as AgentOption[]);
        setRentalCommissionRules(rentalRules as RentalCommissionRule[]);
        setAgentRentalSettings(agentRentalSettingsRows as AgentRentalSettings[]);
        setDefaultRentAdminPercent(String(settingsResult.data.default_rent_admin_percent));
        setDefaultFirstRentAdminPercent(String(settingsResult.data.default_first_rent_admin_percent));
        setRemittances(remittanceRows as Remittance[]);
      } else setRemittances([]);
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível carregar os aluguéis.")); }
    finally { setLoading(false); }
  }, [router]);

  useEffect(() => { const timer = window.setTimeout(() => { void loadData(); }, 0); return () => window.clearTimeout(timer); }, [loadData]);

  useEffect(() => {
    if (payment) paymentPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [payment]);

  async function createLease(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      if (!form.property || !form.tenant || !form.owner || !form.agent) {
        throw new Error("Selecione o imóvel, o locatário, o proprietário e o corretor responsável.");
      }
      if (form.tenant === form.owner) {
        throw new Error("O locatário e o proprietário precisam ser clientes diferentes.");
      }
      if (!form.start || (form.end && form.end < form.start)) {
        throw new Error("Confira as datas: o fim do contrato não pode ser anterior ao início.");
      }
      const dueDay = Number(form.due);
      if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) {
        throw new Error("Informe um dia de vencimento entre 1 e 31.");
      }
      const rent = parseMoneyToCents(form.rent);
      const rate = parseMoneyToCents(form.rate);
      if (rent === null || rent <= 0) throw new Error("Informe um valor de aluguel válido e maior que zero.");
      if (rate === null || rate > 10_000) throw new Error("O reajuste anual deve ser um percentual entre 0% e 100%.");
      if (form.annual && !form.index.trim()) throw new Error("Informe o índice de referência do reajuste anual.");
      const { data: id, error: rpcError } = await createClient().rpc("create_finance_lease", {
        p_property_id: form.property, p_tenant_client_id: form.tenant, p_owner_client_id: form.owner,
        p_agent_id: form.agent, p_start_date: form.start, p_end_date: form.end || null,
        p_monthly_rent: centsToDecimal(rent), p_due_day: dueDay, p_rent_admin_percent: null,
        p_annual_adjustment: form.annual, p_adjustment_index: form.annual ? form.index.trim() : null,
        p_annual_adjustment_percent: form.annual ? String(rate / 100) : "0",
      });
      if (rpcError) throw rpcError;
      if (typeof id !== "string" || !id) throw new Error("O banco não confirmou a criação do contrato. Atualize a página e tente novamente.");
      setNotice("Contrato criado (" + String(id).slice(0, 8) + "). As cobranças foram geradas" + (selectedRentalRule ? " e a comissão do corretor foi prevista." : "; sem comissão de corretor cadastrada."));
      setShowForm(false);
      setForm((current) => ({ ...current, property: "", tenant: "", owner: "", agent: "", rent: "", start: localDate(), end: "" }));
      await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível criar o contrato.")); }
    finally { setSaving(false); }
  }

  async function generateCharges(lease: Lease) {
    setSaving(true); setError(""); setNotice("");
    try {
      const { data, error: rpcError } = await createClient().rpc("generate_finance_rent_charges", { p_lease_id: lease.id, p_horizon_months: 12 });
      if (rpcError) throw rpcError;
      setNotice(String(data ?? 0) + " cobranças novas geradas para " + lease.internal_code + "."); await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível gerar as cobranças.")); }
    finally { setSaving(false); }
  }

  async function closeLease(lease: Lease) {
    if (!window.confirm("Encerrar o contrato de " + lease.internal_code + "? As cobranças futuras em aberto serão canceladas.")) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const { error: rpcError } = await createClient().rpc("close_finance_lease", { p_lease_id: lease.id, p_cancel: false });
      if (rpcError) throw rpcError;
      setNotice("Contrato " + lease.internal_code + " encerrado; histórico preservado."); await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível encerrar o contrato.")); }
    finally { setSaving(false); }
  }

  async function schedule(remittance: Remittance) {
    setSaving(true); setError(""); setNotice("");
    try {
      const { error: rpcError } = await createClient().rpc("schedule_finance_remittance", { p_remittance_id: remittance.id, p_due_date: scheduleDates[remittance.id] || remittance.due_date });
      if (rpcError) throw rpcError;
      setNotice("Repasse agendado para " + (scheduleDates[remittance.id] || remittance.due_date) + "."); await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível agendar o repasse.")); }
    finally { setSaving(false); }
  }

  async function addDeduction(event: FormEvent<HTMLFormElement>, remittance: Remittance) {
    event.preventDefault();
    const draft = drafts[remittance.id] ?? { description: "", amount: "" };
    const amount = parseMoneyToCents(draft.amount);
    if (amount === null || amount <= 0) { setError("Informe um desconto positivo e válido."); return; }
    setSaving(true); setError(""); setNotice("");
    try {
      const { error: rpcError } = await createClient().rpc("add_finance_remittance_deduction", { p_remittance_id: remittance.id, p_description: draft.description.trim(), p_amount: centsToDecimal(amount), p_proof_path: null });
      if (rpcError) throw rpcError;
      setDrafts((current) => ({ ...current, [remittance.id]: { description: "", amount: "" } }));
      setNotice("Desconto incluído; o valor líquido foi recalculado."); await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível adicionar o desconto.")); }
    finally { setSaving(false); }
  }

  async function recordPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!payment || !paidAt) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const paidAtDate = new Date(paidAt);
      if (Number.isNaN(paidAtDate.getTime())) throw new Error("Informe uma data e hora válidas para o pagamento.");
      if (paidAtDate.getTime() > Date.now() + 5 * 60_000) throw new Error("A data do pagamento não pode estar no futuro.");
      const { error: rpcError } = await createClient().rpc("record_finance_full_payment", { p_entry_id: payment.entryId, p_paid_at: new Date(paidAt).toISOString(), p_payment_method: paymentMethod });
      if (rpcError) throw rpcError;
      const paymentLabel = payment.text.startsWith("Repasse ") ? "Repasse" : "Recebimento do aluguel";
      const installmentText = payment.installmentLabel ? " · parcela " + payment.installmentLabel : "";
      setPayment(null); setNotice(paymentLabel + installmentText + " registrado com sucesso."); await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível registrar a baixa.")); }
    finally { setSaving(false); }
  }

  async function uploadProof(remittance: Remittance, file?: File) {
    if (!file) return;
    if (!["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 50 * 1024 * 1024) { setError("Envie um PDF ou imagem de até 50 MB."); return; }
    setSaving(true); setError(""); setNotice("");
    try {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Sua sessão expirou. Entre novamente.");
      const name = file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-100) || "comprovante";
      const path = user.id + "/repasses/" + remittance.id + "/" + Date.now() + "-" + name;
      const { error: uploadError } = await supabase.storage.from("finance-files").upload(path, file, { contentType: file.type, upsert: false });
      if (uploadError) throw uploadError;
      const { error: updateError } = await supabase.from("finance_remittances").update({ proof_path: path }).eq("id", remittance.id);
      if (updateError) { await supabase.storage.from("finance-files").remove([path]); throw updateError; }
      setNotice("Comprovante anexado ao repasse."); await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível anexar o comprovante.")); }
    finally { setSaving(false); }
  }

  async function uploadRentProof(lease: Lease, charge: Charge, file?: File) {
    if (!file) return;
    if (!["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 50 * 1024 * 1024) { setError("Envie um PDF ou imagem de até 50 MB."); return; }
    setSaving(true); setError(""); setNotice("");
    try {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Sua sessão expirou. Entre novamente.");
      const name = file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-100) || "comprovante";
      const path = user.id + "/alugueis/" + charge.entry_id + "/" + Date.now() + "-" + name;
      const { error: uploadError } = await supabase.storage.from("finance-files").upload(path, file, { contentType: file.type, upsert: false });
      if (uploadError) throw uploadError;
      const { error: updateError } = await supabase.from("finance_payments").update({ proof_path: path }).eq("entry_id", charge.entry_id).is("reversed_at", null);
      if (updateError) { await supabase.storage.from("finance-files").remove([path]); throw updateError; }
      setNotice("Comprovante do pagamento do aluguel anexado para " + lease.internal_code + "."); await loadData();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível anexar o comprovante do aluguel.")); }
    finally { setSaving(false); }
  }

  async function openProof(path: string) {
    const { data, error: signedError } = await createClient().storage.from("finance-files").createSignedUrl(path, 300);
    if (signedError) { setError(signedError.message); return; }
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  const openCharges = charges.filter((item) => item.status === "aberta");
  const totalOpenCents = sumMoneyCents(openCharges.map((item) => item.amount));
  const totalReceivedCents = sumMoneyCents(charges.filter((item) => item.status === "paga").map((item) => item.paid_total ?? item.amount));
  const totalPayableCents = sumMoneyCents(remittances.filter((item) => ["pendente", "agendado"].includes(item.status)).map((item) => item.net_amount));
  const totalCommissionsCents = sumMoneyCents(commissions.filter((item) => item.status === "a_pagar").map((item) => item.commission_amount));
  const filteredLeases = leases.filter((lease) => lease.status === leaseStatusTab);
  if (loading && !role) return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-6xl px-5 py-10 text-sm text-[var(--muted)]">Carregando aluguéis…</div></main>;

  return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-6xl px-5 py-7 sm:px-7 sm:py-10">
    <div className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-[10px] font-bold uppercase tracking-[.18em] text-[var(--green)]">Financeiro / Fase 3</p><h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Aluguéis e repasses</h1><p className="mt-2 text-sm text-[var(--muted)]">Contratos, cobranças mensais, inadimplência e valores dos proprietários.</p></div><div className="flex flex-wrap gap-2">{manager && <><Link href="/financeiro/fluxo-caixa" className="crm-secondary-action">Fluxo de caixa</Link><Link href="/financeiro/despesas" className="crm-secondary-action">Despesas</Link></>}<Link href="/financeiro" className="crm-secondary-action">Vendas e comissões</Link>{manager && <button type="button" onClick={() => setShowForm((value) => !value)} className="crm-primary-action">{showForm ? "Fechar cadastro" : "+ Novo contrato"}</button>}</div></div>
    {error && <p role="alert" className="mt-5 rounded-xl border border-rose-300/30 bg-rose-300/10 p-3 text-sm text-rose-100">{error}</p>}
    {notice && <p role="status" className="mt-5 rounded-xl border border-emerald-300/30 bg-emerald-300/10 p-3 text-sm text-emerald-100">{notice}</p>}
    <section className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Resumo de aluguéis e repasses">
      <article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Contratos ativos</p><p className="mt-2 text-3xl font-semibold text-[var(--green)]">{leases.filter((item) => item.status === "ativo").length}</p></article>
      <article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Cobranças em aberto</p><p className="mt-2 text-2xl font-semibold text-[var(--green)]">{money(totalOpenCents / 100)}</p></article>
      <article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Aluguéis recebidos</p><p className="mt-2 text-2xl font-semibold text-[var(--green)]">{money(totalReceivedCents / 100)}</p></article>
      <article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Repasses pendentes</p><p className="mt-2 text-2xl font-semibold text-[var(--green)]">{money(totalPayableCents / 100)}</p><p className="crm-dashboard-muted mt-1 text-xs">Comissões a pagar: {money(totalCommissionsCents / 100)}</p></article>
    </section>

    {showForm && manager && <section className="crm-dashboard-panel mt-5 p-5 sm:p-6"><div className="mb-5"><h2 className="text-lg font-semibold">Novo contrato de aluguel</h2><p className="crm-dashboard-muted mt-1 text-sm">O primeiro aluguel fica integralmente com a imobiliária; nos meses seguintes, a taxa administrativa é descontada do repasse ao proprietário.</p></div>
      {properties.length === 0 && <p role="alert" className="mb-4 rounded-lg border border-amber-300/30 bg-amber-300/10 p-3 text-sm text-amber-100">Não há imóveis disponíveis para um novo contrato. Cadastre um imóvel com finalidade Aluguel ou Venda e aluguel e status Disponível ou Reservado.</p>}
      {agents.length === 0 && <p className="mb-4 rounded-lg border border-amber-300/30 bg-amber-300/10 p-3 text-sm text-amber-100">Nenhum corretor ativo foi encontrado para vincular a este contrato.</p>}
      <form onSubmit={createLease} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <label className={label}>Imóvel<select className={field} value={form.property} onChange={(event) => { const item = properties.find((property) => property.id === event.target.value); const linkedOwner = item?.owner_client_id && owners.some((owner) => owner.id === item.owner_client_id) ? item.owner_client_id : ""; setForm((current) => ({ ...current, property: event.target.value, owner: linkedOwner, rent: item?.rent_price ? String(item.rent_price).replace(".", ",") : current.rent })); }} required><option value="">Selecione</option>{properties.map((item) => <option key={item.id} value={item.id}>{item.internal_code} · {item.title}{item.rent_price ? " · " + money(item.rent_price) : ""}</option>)}</select></label>
        <label className={label}>Locatário<select className={field} value={form.tenant} onChange={(event) => setForm((current) => ({ ...current, tenant: event.target.value }))} required><option value="">Selecione</option>{tenants.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className={label}>Proprietário<select className={field} value={form.owner} onChange={(event) => setForm((current) => ({ ...current, owner: event.target.value }))} required><option value="">Selecione</option>{owners.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className={label}>Corretor responsável<select className={field} value={form.agent} onChange={(event) => setForm((current) => ({ ...current, agent: event.target.value }))} required><option value="">Selecione</option>{agents.map((item) => <option key={item.id} value={item.id}>{item.full_name}</option>)}</select></label>
        <label className={label}>Aluguel mensal (R$)<input className={field} inputMode="decimal" placeholder="Ex.: 2.500,00" value={form.rent} onChange={(event) => setForm((current) => ({ ...current, rent: event.target.value }))} required /></label>
        <label className={label}>Dia de vencimento<input className={field} type="number" min="1" max="31" value={form.due} onChange={(event) => setForm((current) => ({ ...current, due: event.target.value }))} required /></label>
        <label className={label}>Início do contrato<input className={field} type="date" value={form.start} onChange={(event) => setForm((current) => ({ ...current, start: event.target.value }))} required /></label>
        <label className={label}>Fim do contrato (opcional)<input className={field} type="date" value={form.end} onChange={(event) => setForm((current) => ({ ...current, end: event.target.value }))} /></label>
        <div className="rounded-xl border border-[var(--line)] p-3 text-sm"><strong>Retenção da imobiliária</strong><p className="crm-dashboard-muted mt-1">Primeiro aluguel: {selectedRentalSettings?.first_rent_admin_percent ?? defaultFirstRentAdminPercent}%. Meses seguintes: {selectedRentalSettings?.rent_admin_percent ?? defaultRentAdminPercent}%.</p><p className="crm-dashboard-muted mt-1 text-xs">A comissão do corretor é separada e só é criada quando houver uma regra individual cadastrada.</p></div>
        <div className="rounded-xl border border-[var(--line)] p-3 sm:col-span-2 xl:col-span-3"><label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={form.annual} onChange={(event) => setForm((current) => ({ ...current, annual: event.target.checked }))} />Aplicar reajuste anual</label>{form.annual && <div className="mt-3 grid gap-4 sm:grid-cols-2"><label className={label}>Índice de referência<input className={field} value={form.index} onChange={(event) => setForm((current) => ({ ...current, index: event.target.value }))} required /></label><label className={label}>Percentual anual acordado (%)<input className={field} inputMode="decimal" value={form.rate} onChange={(event) => setForm((current) => ({ ...current, rate: event.target.value }))} required /><span className="crm-dashboard-muted mt-1 block text-xs">Percentual fixo aplicado a cada aniversário; o CRM não consulta índices externos.</span></label></div>}</div>
        {selectedRentalRule ? <p className="rounded-xl border border-[var(--line)] bg-[#111315] p-3 text-sm sm:col-span-2 xl:col-span-3">Comissão do corretor: <strong>{estimatedCommissionCents === null ? "informe o aluguel mensal" : money(estimatedCommissionCents / 100)}</strong>{selectedRentalRule.calculation_type === "percentual" ? ` (${selectedRentalRule.calculation_value}% sobre ${selectedRentalRule.percentage_base === "aluguel_anual" ? "o aluguel anual" : "o aluguel mensal"})` : " (valor fixo)"}. Será liberada após o primeiro recebimento integral do aluguel.</p> : form.agent && <p className="crm-dashboard-muted text-sm sm:col-span-2 xl:col-span-3">Sem comissão individual cadastrada para este corretor; o contrato pode ser criado normalmente.</p>}
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2 xl:col-span-3"><button disabled={saving || agents.length === 0 || properties.length === 0} className="crm-primary-action disabled:opacity-50">{saving ? "Salvando…" : "Criar contrato e gerar cobranças"}</button><span className="crm-dashboard-muted text-xs">Períodos iniciais e finais parciais são cobrados proporcionalmente aos dias.</span></div>
      </form>
    </section>}

    <section className="crm-dashboard-panel mt-5 overflow-hidden"><div className="flex flex-wrap items-end justify-between gap-2 p-5"><div><h2 className="text-lg font-semibold">Contratos</h2><p className="crm-dashboard-muted mt-1 text-sm">Cobranças, vencimentos e comissões de cada locação.</p></div><span className="crm-dashboard-muted text-sm">{filteredLeases.length} {filteredLeases.length === 1 ? "registro" : "registros"}</span></div>
      <div className="flex flex-wrap gap-2 px-5 pb-4" role="group" aria-label="Filtrar contratos por status">{([{ id: "ativo", label: "Ativos" }, { id: "encerrado", label: "Encerrados" }, { id: "cancelado", label: "Cancelados" }] as const).map((tab) => {
        const count = leases.filter((lease) => lease.status === tab.id).length;
        const selected = leaseStatusTab === tab.id;
        return <button key={tab.id} type="button" aria-pressed={selected} onClick={() => setLeaseStatusTab(tab.id)} className={selected ? "crm-primary-action" : "crm-secondary-action"}>{tab.label} <span className="ml-1 opacity-75">{count}</span></button>;
      })}</div>
      {filteredLeases.length === 0 ? <p className="crm-dashboard-muted px-5 pb-5 text-sm">{loading ? "Carregando contratos…" : `Nenhum contrato ${leaseStatusTab === "ativo" ? "ativo" : leaseStatusTab === "encerrado" ? "encerrado" : "cancelado"}.`}</p> : <div className="divide-y divide-[#302f28]">{filteredLeases.map((lease) => {
        const leaseCharges = charges.filter((item) => item.lease_id === lease.id);
        const leaseRemittances = remittances.filter((item) => item.lease_id === lease.id);
        const firstCharge = [...leaseCharges].sort((a, b) => a.period_start.localeCompare(b.period_start))[0];
        const firstChargeId = firstCharge?.entry_id;
        const leaseCommission = commissions.find((item) => item.lease_id === lease.id);
        const expanded = expandedLeaseIds.has(lease.id);
        return <article key={lease.id} className="p-4 sm:p-5"><div className="flex flex-wrap items-center justify-between gap-3"><button type="button" aria-expanded={expanded} onClick={() => setExpandedLeaseIds((current) => { const next = new Set(current); if (next.has(lease.id)) next.delete(lease.id); else next.add(lease.id); return next; })} className="min-w-0 flex-1 text-left"><h3 className="font-semibold">{lease.property_title} · {lease.internal_code}</h3><p className="crm-dashboard-muted mt-1 text-sm">{lease.tenant_name} · {lease.owner_name} · {money(lease.monthly_rent)}/mês</p></button><div className="flex items-center gap-2"><span className="rounded-full border border-[#302f28] px-3 py-1 text-xs">{statusLabel(lease.status)}</span><button type="button" aria-expanded={expanded} onClick={() => setExpandedLeaseIds((current) => { const next = new Set(current); if (next.has(lease.id)) next.delete(lease.id); else next.add(lease.id); return next; })} className="crm-secondary-action">{expanded ? "Recolher" : "Ver contrato"}</button></div></div>
          {expanded && <div id={`lease-details-${lease.id}`} className="mt-4 border-t border-[#302f28] pt-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="crm-dashboard-muted text-sm">Vence dia {lease.due_day} · retenção inicial {lease.first_rent_admin_percent}% · taxa dos meses seguintes {lease.rent_admin_percent}% · {dateLabel(lease.start_date)} a {dateLabel(lease.end_date)}</p><p className="crm-dashboard-muted mt-1 text-xs">Corretor: {lease.agent_name_snapshot} · Cobranças até {dateLabel(lease.generated_through)} · {leaseCharges.length} cobranças</p></div><div className="flex flex-wrap items-center gap-2">{manager && lease.status === "ativo" && <><button type="button" disabled={saving} onClick={() => void generateCharges(lease)} className="crm-secondary-action">Gerar 12 meses</button><button type="button" disabled={saving} onClick={() => void closeLease(lease)} className="crm-secondary-action">Encerrar</button></>}</div></div>
        <div className="mt-4 grid gap-2">
          {leaseCharges.map((charge) => {
            const number = installmentLabel(lease, leaseCharges, charge.period_start);
            const chargeExpanded = expandedChargeIds.has(charge.entry_id);
            const paidChargeStyle = charge.status === "paga"
              ? { borderColor: "var(--green)", backgroundColor: "color-mix(in srgb, var(--green) 10%, #111315)" }
              : undefined;
            return <article key={charge.entry_id} className="rounded-lg border border-[#302f28] bg-[#111315] px-3 py-3 text-sm" style={paidChargeStyle}>
              <button type="button" aria-expanded={chargeExpanded} aria-controls={`rent-charge-${charge.entry_id}`} onClick={() => setExpandedChargeIds((current) => { const next = new Set(current); if (next.has(charge.entry_id)) next.delete(charge.entry_id); else next.add(charge.entry_id); return next; })} className="w-full text-left">
                <span className="flex items-center justify-between gap-2"><strong className="capitalize" style={charge.status === "paga" ? { color: "var(--green)" } : undefined}>Parcela {number} · {monthLabel(charge.period_start)}</strong><span className="flex shrink-0 items-center gap-3"><strong style={charge.status === "paga" ? { color: "var(--green)" } : undefined}>{money(charge.amount)}</strong><svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className={`h-4 w-4 text-[var(--muted)] transition-transform ${chargeExpanded ? "rotate-180" : ""}`}><path d="m5 7.5 5 5 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></span></span>
              </button>
              {chargeExpanded && <div id={`rent-charge-${charge.entry_id}`} className="mt-3 border-t border-[#302f28] pt-3">
                <p className="crm-dashboard-muted text-xs">Vence {dateLabel(charge.due_date)} · {statusLabel(charge.display_status)}</p>
                {manager && charge.status === "aberta" && <button type="button" className="crm-secondary-action mt-3 h-9 px-3 text-xs" onClick={() => { setPayment({ entryId: charge.entry_id, text: "Aluguel · parcela " + number + " · " + lease.internal_code + " · " + monthLabel(charge.period_start), installmentLabel: number }); setPaidAt(localDateTimeNow()); }}>Registrar Pagamento Aluguel</button>}
                {manager && charge.status === "paga" && <div className="mt-3 flex flex-wrap gap-2"><button type="button" className="crm-secondary-action h-9 px-3 text-xs" onClick={() => { if (!printRentPaymentReceipt(lease, charge, number)) setError("Permita a abertura de janelas para gerar o recibo do aluguel."); }}>Gerar recibo do aluguel</button><label className="crm-secondary-action h-9 cursor-pointer px-3 text-xs">Anexar comprovante<input className="sr-only" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" disabled={saving} onChange={(event) => void uploadRentProof(lease, charge, event.currentTarget.files?.[0])} /></label>{charge.payment_proof_path && <button type="button" onClick={() => void openProof(charge.payment_proof_path!)} className="crm-secondary-action h-9 px-3 text-xs">Abrir comprovante</button>}</div>}
                {charge.entry_id === firstChargeId && charge.status === "paga" && !charge.remittance_id && <p className="crm-dashboard-muted mt-3 text-xs">Primeiro aluguel retido integralmente pela imobiliária; sem repasse ao proprietário.</p>}
                {charge.remittance_id && <p className="crm-dashboard-muted mt-3 text-xs">Repasse: {statusLabel(charge.remittance_status || "pendente")} · líquido {money(charge.remittance_net)}</p>}
              </div>}
            </article>;
          })}
        </div>
          {leaseCommission && <p className="crm-dashboard-muted mt-3 text-xs">Comissão de locação: {money(leaseCommission.commission_amount)} · {statusLabel(leaseCommission.status)} · vinculada ao primeiro recebimento.</p>}
          {manager && <section className="mt-5 rounded-xl border border-[#302f28] p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><h4 className="font-semibold text-[var(--green)]">Repasses deste contrato</h4><p className="crm-dashboard-muted mt-1 text-xs">Repasses gerados após o recebimento dos aluguéis.</p></div><span className="crm-dashboard-muted text-xs">{leaseRemittances.length} registros</span></div>{leaseRemittances.length === 0 ? firstCharge?.status === "paga" && !firstCharge.remittance_id ? <div className="mt-3 rounded-lg border border-emerald-300/20 bg-emerald-300/5 p-4"><h5 className="font-medium text-[var(--ink)]">Parcela {installmentLabel(lease, leaseCharges, firstCharge.period_start)} · primeiro aluguel retido pela imobiliária</h5><p className="crm-dashboard-muted mt-1 text-sm">Conforme combinado, o primeiro aluguel ficou integralmente com a imobiliária.</p><p className="mt-2 text-sm">Repasse ao proprietário: <strong className="text-[var(--green)]">{money(0)}</strong></p></div> : <p className="crm-dashboard-muted mt-3 text-sm">Nenhum repasse gerado para este contrato.</p> : <div className="mt-3 space-y-3">{leaseRemittances.map((item) => {
              const draft = drafts[item.id] || { description: "", amount: "" };
              const number = installmentLabel(lease, leaseCharges, item.period_start);
              const remittanceExpanded = expandedRemittanceIds.has(item.id);
              return <article key={item.id} className="rounded-lg border border-[#302f28] bg-[#111315] p-4">
                <button type="button" aria-expanded={remittanceExpanded} aria-controls={`remittance-${item.id}`} onClick={() => setExpandedRemittanceIds((current) => { const next = new Set(current); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); return next; })} className="w-full text-left"><span className="flex items-center justify-between gap-3"><strong className="font-medium">Parcela {number} · {monthLabel(item.period_start)} · {item.internal_code}</strong><svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className={`h-4 w-4 shrink-0 text-[var(--muted)] transition-transform ${remittanceExpanded ? "rotate-180" : ""}`}><path d="m5 7.5 5 5 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></span></button>
                {remittanceExpanded && <div id={`remittance-${item.id}`} className="mt-4">
                  <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="crm-dashboard-muted text-xs">Proprietário: {item.owner_name} · Locatário: {item.tenant_name}</p><p className="crm-dashboard-muted mt-1 text-xs">Recebido {money(item.gross_amount)} − administração {money(item.administration_fee)} − descontos {money(item.deductions_amount)} = <strong className="text-[var(--ink)]">{money(item.net_amount)}</strong></p></div><div className="flex flex-wrap items-center gap-2"><span className="inline-flex h-12 items-center rounded-full border border-[#302f28] px-4 text-xs">{statusLabel(item.status)}</span>{item.status !== "repassado" && <button type="button" disabled={saving || item.entry_status !== "aberta"} className="crm-primary-action h-12 whitespace-nowrap px-5 disabled:opacity-50" onClick={() => { setPayment({ entryId: item.entry_id, text: "Repasse · parcela " + number + " · " + item.internal_code + " · " + money(item.net_amount), installmentLabel: number }); setPaidAt(localDateTimeNow()); }}>Baixar repasse</button>}</div></div>
                  {Array.isArray(item.deductions) && item.deductions.length > 0 && <ul className="crm-dashboard-muted mt-3 space-y-1 text-xs">{item.deductions.map((deduction) => <li key={deduction.id}>{deduction.description}: {money(deduction.amount)}</li>)}</ul>}
                  {item.status !== "repassado" && <div className="mt-4 grid gap-4 lg:grid-cols-2"><form onSubmit={(event) => void addDeduction(event, item)} className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(130px,170px)] lg:grid-cols-[minmax(0,1fr)_minmax(130px,170px)_max-content]"><label className="sr-only" htmlFor={"desc-" + item.id}>Descrição do desconto</label><input id={"desc-" + item.id} className={field + " min-w-0"} placeholder="Descrição do desconto" value={draft.description} onChange={(event) => setDrafts((current) => ({ ...current, [item.id]: { ...draft, description: event.target.value } }))} required /><label className="sr-only" htmlFor={"amount-" + item.id}>Valor do desconto</label><input id={"amount-" + item.id} className={field + " min-w-0"} inputMode="decimal" placeholder="Valor (R$)" value={draft.amount} onChange={(event) => setDrafts((current) => ({ ...current, [item.id]: { ...draft, amount: event.target.value } }))} required /><button disabled={saving} className="crm-secondary-action h-12 whitespace-nowrap px-4 sm:col-span-2 lg:col-span-1 disabled:opacity-50">Adicionar desconto</button></form>{item.status === "pendente" && <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_max-content] items-end gap-2"><label className={label + " min-w-0 text-xs"}>Data do repasse<input className={field + " min-w-0"} type="date" min={localDate()} value={scheduleDates[item.id] ?? item.due_date} onChange={(event) => setScheduleDates((current) => ({ ...current, [item.id]: event.target.value }))} /></label><button type="button" disabled={saving} onClick={() => void schedule(item)} className="crm-secondary-action h-12 whitespace-nowrap px-4">Agendar</button></div>}</div>}
                  <div className="mt-3 flex flex-wrap items-center gap-3">{item.status === "repassado" && <><button type="button" onClick={() => { if (!printRemittanceReceipt(item)) setError("Permita a abertura de janelas para gerar o recibo."); }} className="crm-secondary-action">Gerar recibo do repasse</button><label className="crm-secondary-action cursor-pointer">Anexar comprovante do repasse<input className="sr-only" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" disabled={saving} onChange={(event) => void uploadProof(item, event.currentTarget.files?.[0])} /></label></>}{item.proof_path && <button type="button" onClick={() => void openProof(item.proof_path!)} className="text-xs font-semibold text-[var(--green)] underline">Abrir comprovante do repasse</button>}{item.transferred_at && <span className="crm-dashboard-muted text-xs">Repassado em {dateLabel(item.transferred_at)}</span>}</div>
                </div>}
              </article>;
            })}</div>}
          </section>}</div>}
        </article>;
      })}</div>}
    </section>

    {payment && manager && <section ref={paymentPanelRef} className="crm-dashboard-panel mt-5 p-5"><div className="mb-4 flex items-center justify-between gap-3"><div><h2 className="text-lg font-semibold">Efetuar Baixa do Pagamento Aluguel</h2><p className="crm-dashboard-muted mt-1 text-sm">{payment.text}</p></div><button type="button" className="crm-secondary-action" onClick={() => setPayment(null)}>Fechar</button></div><form onSubmit={recordPayment} className="grid gap-4 sm:grid-cols-3 sm:items-end"><label className={label}>Data e hora<input className={field} type="datetime-local" value={paidAt} onChange={(event) => setPaidAt(event.target.value)} required /></label><label className={label}>Forma de pagamento<select className={field} value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}><option value="pix">Pix</option><option value="transferencia">Transferência</option><option value="dinheiro">Dinheiro</option><option value="outro">Outro</option></select></label><button disabled={saving} className="crm-primary-action disabled:opacity-50">{saving ? "Registrando…" : "Confirmar pagamento integral"}</button></form></section>}
  </div></main>;
}
