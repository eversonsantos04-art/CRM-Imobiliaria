"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AppHeader } from "@/components/app-header";
import { financeErrorMessage } from "@/lib/finance-errors";
import { createClient } from "@/lib/supabase/client";
import { centsToDecimal, parseMoneyToCents, sumMoneyCents } from "@/lib/finance-calculations.mjs";

type Category = { id: string; name: string };
type CostCenter = { id: string; name: string };
type Expense = { id: string; entry_id: string; description: string; amount: number | string; due_date: string; status: string; display_status: string; category_id: string; category_name: string; cost_center_id: string | null; cost_center_name: string; recurrence_rule_id: string | null; recurrence: string | null; recurrence_interval: number | null; recurrence_active: boolean | null; attachment_path: string | null; paid_at: string | null };

const money = (value: number | string) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(value));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const label = "block text-sm font-medium text-[var(--ink)]";
const field = "mt-1 w-full rounded-xl border border-[var(--line)] bg-[#111315] px-3 py-2.5 text-sm text-[var(--ink)] outline-none focus:border-[var(--green)]";
const status = (value: string) => ({ aberta: "A vencer", a_vencer: "A vencer", atrasada: "Atrasada", paga: "Paga", cancelada: "Cancelada" } as Record<string, string>)[value] ?? value;
const EXPENSE_PAGE_SIZE = 1000;

export function ExpenseCenter() {
  const router = useRouter();
  const [rows, setRows] = useState<Expense[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenter[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<Expense | null>(null);
  const [form, setForm] = useState({ description: "", amount: "", category: "", costCenter: "", dueDate: today(), recurrence: "", interval: "1", endsOn: "" });

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const db = createClient();
      const { data: { user }, error: authError } = await db.auth.getUser();
      if (authError || !user) { router.replace("/login?redirect=%2Ffinanceiro%2Fdespesas&expired=1"); return; }
      const { data: profile, error: profileError } = await db.from("profiles").select("role").eq("id", user.id).single();
      if (profileError) throw profileError;
      if (!(["admin", "financeiro"].includes(profile.role))) throw new Error("Somente admin ou financeiro pode acessar as despesas.");
      const [categoryResult, centerResult] = await Promise.all([
        db.from("finance_categories").select("id,name").eq("active", true).eq("direction", "saida").order("name"),
        db.from("finance_cost_centers").select("id,name").eq("active", true).order("name"),
      ]);
      if (categoryResult.error) throw categoryResult.error;
      if (centerResult.error) throw centerResult.error;
      const allExpenses: Expense[] = [];
      for (let offset = 0; ; offset += EXPENSE_PAGE_SIZE) {
        const { data, error: expenseError } = await db.from("finance_expenses_overview").select("*")
          .order("due_date", { ascending: false }).order("id", { ascending: true })
          .range(offset, offset + EXPENSE_PAGE_SIZE - 1);
        if (expenseError) throw expenseError;
        const page = (data ?? []) as Expense[];
        allExpenses.push(...page);
        if (page.length < EXPENSE_PAGE_SIZE) break;
      }
      setCanManage(true); setRows(allExpenses); setCategories(categoryResult.data ?? []); setCostCenters(centerResult.data ?? []);
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível carregar as despesas.")); }
    finally { setLoading(false); }
  }, [router]);
  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [load]);

  function startEdit(row: Expense) {
    setEditing(row);
    setForm({ description: row.description, amount: String(row.amount).replace(".", ","), category: row.category_id, costCenter: row.cost_center_id ?? "", dueDate: row.due_date, recurrence: "", interval: "1", endsOn: "" });
  }
  function resetForm() {
    setEditing(null); setForm({ description: "", amount: "", category: categories[0]?.id ?? "", costCenter: "", dueDate: today(), recurrence: "", interval: "1", endsOn: "" });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      const amount = parseMoneyToCents(form.amount);
      if (!form.description.trim() || amount === null || amount < 1 || !form.category) throw new Error("Preencha descrição, valor e categoria.");
      const db = createClient();
      if (editing) {
        const { error: rpcError } = await db.rpc("update_finance_expense", { p_expense_id: editing.id, p_description: form.description.trim(), p_amount: centsToDecimal(amount), p_category_id: form.category, p_cost_center_id: form.costCenter || null, p_due_date: form.dueDate });
        if (rpcError) throw rpcError;
        setNotice("Despesa atualizada.");
      } else {
        const { data, error: rpcError } = await db.rpc("create_finance_expense", { p_description: form.description.trim(), p_amount: centsToDecimal(amount), p_category_id: form.category, p_cost_center_id: form.costCenter || null, p_due_date: form.dueDate, p_recurrence: form.recurrence || null, p_recurrence_interval: Number(form.interval), p_ends_on: form.endsOn || null });
        if (rpcError) throw rpcError;
        setNotice(form.recurrence ? `Recorrência criada (${String(data).slice(0, 8)}); despesas futuras geradas.` : "Despesa cadastrada.");
      }
      resetForm(); await load();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível salvar a despesa.")); }
    finally { setSaving(false); }
  }

  async function pay(row: Expense) {
    setSaving(true); setError(""); setNotice("");
    try {
      const { error: rpcError } = await createClient().rpc("record_finance_full_payment", { p_entry_id: row.entry_id, p_paid_at: new Date().toISOString(), p_payment_method: "pix" });
      if (rpcError) throw rpcError;
      setNotice("Despesa paga."); await load();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível registrar o pagamento.")); }
    finally { setSaving(false); }
  }

  async function cancel(row: Expense) {
    if (!window.confirm(`Cancelar a despesa “${row.description}” com vencimento em ${row.due_date}?`)) return;
    setSaving(true); setError("");
    try {
      const { error: updateError } = await createClient().from("finance_entries").update({ status: "cancelada" }).eq("id", row.entry_id).eq("status", "aberta");
      if (updateError) throw updateError;
      setNotice("Despesa cancelada; o histórico foi preservado."); await load();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível cancelar a despesa.")); }
    finally { setSaving(false); }
  }

  async function pauseRule(row: Expense) {
    if (!row.recurrence_rule_id || !window.confirm("Pausar esta recorrência? As cobranças já geradas serão preservadas.")) return;
    setSaving(true); setError("");
    try {
      const { error: updateError } = await createClient().from("finance_expense_rules").update({ active: false }).eq("id", row.recurrence_rule_id);
      if (updateError) throw updateError;
      setNotice("Recorrência pausada; cobranças existentes permanecem no fluxo."); await load();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível pausar a recorrência.")); }
    finally { setSaving(false); }
  }

  async function generateMore(row: Expense) {
    if (!row.recurrence_rule_id) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const { data, error: rpcError } = await createClient().rpc("generate_finance_expense_occurrences", { p_rule_id: row.recurrence_rule_id });
      if (rpcError) throw rpcError;
      setNotice(`${String(data ?? 0)} novas cobranças recorrentes geradas.`); await load();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível gerar as próximas ocorrências.")); }
    finally { setSaving(false); }
  }

  async function attach(row: Expense, file?: File) {
    if (!file) return;
    if (!["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 50 * 1024 * 1024) { setError("Anexe um PDF ou imagem de até 50 MB."); return; }
    setSaving(true); setError("");
    try {
      const db = createClient(); const { data: { user } } = await db.auth.getUser();
      if (!user) throw new Error("Sua sessão expirou.");
      const safeName = file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-100) || "comprovante";
      const path = `${user.id}/despesas/${row.id}/${Date.now()}-${safeName}`;
      const { error: uploadError } = await db.storage.from("finance-files").upload(path, file, { contentType: file.type, upsert: false });
      if (uploadError) throw uploadError;
      const { error: updateError } = await db.from("finance_expenses").update({ attachment_path: path }).eq("id", row.id);
      if (updateError) { await db.storage.from("finance-files").remove([path]); throw updateError; }
      setNotice("Comprovante anexado."); await load();
    } catch (cause) { setError(financeErrorMessage(cause, "Não foi possível anexar o comprovante.")); }
    finally { setSaving(false); }
  }

  async function openAttachment(path: string) {
    const { data, error: signedError } = await createClient().storage.from("finance-files").createSignedUrl(path, 300);
    if (signedError) setError(signedError.message); else window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  const unpaidTotalCents = sumMoneyCents(rows.filter((row) => row.status === "aberta").map((row) => row.amount));
  const lateCount = rows.filter((row) => row.display_status === "atrasada").length;
  if (loading && !canManage) return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-6xl px-5 py-10 text-sm text-[var(--muted)]">Carregando despesas…</div></main>;
  if (!canManage) return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-3xl px-5 py-10"><section className="crm-dashboard-panel p-6"><h1 className="text-xl font-semibold">Acesso restrito</h1><p className="crm-dashboard-muted mt-2 text-sm">O módulo de despesas está disponível apenas para admin e financeiro.</p><Link href="/financeiro" className="crm-primary-action mt-4 inline-flex">Voltar ao financeiro</Link></section></div></main>;

  return <main className="min-h-screen"><AppHeader /><div className="mx-auto max-w-6xl px-5 py-7 sm:px-7 sm:py-10">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-[10px] font-bold uppercase tracking-[.18em] text-[var(--green)]">Financeiro / Fase 4</p><h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Despesas operacionais</h1><p className="mt-2 text-sm text-[var(--muted)]">Lançamentos, recorrências, categorias e comprovantes.</p></div><div className="flex gap-2"><Link href="/financeiro/fluxo-caixa" className="crm-secondary-action">Fluxo de caixa</Link><Link href="/financeiro" className="crm-secondary-action">Vendas</Link></div></header>
    {error && <p role="alert" className="mt-5 rounded-xl border border-rose-300/30 bg-rose-300/10 p-3 text-sm text-rose-100">{error}</p>}{notice && <p role="status" className="mt-5 rounded-xl border border-emerald-300/30 bg-emerald-300/10 p-3 text-sm text-emerald-100">{notice}</p>}
    <section className="mt-6 grid gap-3 sm:grid-cols-3"><article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Despesas registradas</p><p className="mt-2 text-3xl font-semibold text-[var(--green)]">{rows.length}</p></article><article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Em aberto</p><p className="mt-2 text-2xl font-semibold">{money(unpaidTotalCents / 100)}</p></article><article className="crm-dashboard-panel p-5"><p className="crm-dashboard-muted text-xs uppercase tracking-wider">Vencidas</p><p className="mt-2 text-3xl font-semibold text-rose-200">{lateCount}</p></article></section>
    <section className="crm-dashboard-panel mt-5 p-5 sm:p-6"><h2 className="text-lg font-semibold">{editing ? "Editar despesa avulsa" : "Nova despesa"}</h2><p className="crm-dashboard-muted mt-1 text-sm">Recorrências geram despesas previstas; nenhuma parcela é paga automaticamente.</p>
      <form onSubmit={save} className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <label className={label + " sm:col-span-2"}>Descrição<input className={field} value={form.description} maxLength={240} onChange={(e) => setForm((x) => ({ ...x, description: e.target.value }))} required /></label>
        <label className={label}>Valor<input className={field} inputMode="decimal" placeholder="R$ 0,00" value={form.amount} onChange={(e) => setForm((x) => ({ ...x, amount: e.target.value }))} required /></label>
        <label className={label}>Vencimento inicial<input className={field} type="date" value={form.dueDate} onChange={(e) => setForm((x) => ({ ...x, dueDate: e.target.value }))} required /></label>
        <label className={label}>Categoria<select className={field} value={form.category} onChange={(e) => setForm((x) => ({ ...x, category: e.target.value }))} required><option value="">Selecione</option>{categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className={label}>Centro de custo<select className={field} value={form.costCenter} onChange={(e) => setForm((x) => ({ ...x, costCenter: e.target.value }))}><option value="">Geral / sem centro</option>{costCenters.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        {!editing && <><label className={label}>Recorrência<select className={field} value={form.recurrence} onChange={(e) => setForm((x) => ({ ...x, recurrence: e.target.value }))}><option value="">Avulsa</option><option value="semanal">Semanal</option><option value="mensal">Mensal</option><option value="anual">Anual</option></select></label>{form.recurrence && <><label className={label}>Repetir a cada<input className={field} type="number" min="1" max="24" value={form.interval} onChange={(e) => setForm((x) => ({ ...x, interval: e.target.value }))} /><span className="crm-dashboard-muted text-xs">{form.recurrence === "semanal" ? "semana(s)" : form.recurrence === "mensal" ? "mês(es)" : "ano(s)"}</span></label><label className={label}>Último vencimento (opcional)<input className={field} type="date" min={form.dueDate} value={form.endsOn} onChange={(e) => setForm((x) => ({ ...x, endsOn: e.target.value }))} /></label></>}</>}
        <div className="flex items-end gap-2"><button disabled={saving} className="crm-primary-action disabled:opacity-50">{saving ? "Salvando…" : editing ? "Salvar alterações" : "Cadastrar despesa"}</button>{editing && <button type="button" className="crm-secondary-action" onClick={resetForm}>Cancelar edição</button>}</div>
      </form>
    </section>
    <section className="crm-dashboard-panel mt-5 overflow-hidden"><div className="flex flex-wrap items-end justify-between gap-3 p-5"><div><h2 className="text-lg font-semibold">Lançamentos de despesas</h2><p className="crm-dashboard-muted mt-1 text-sm">Despesas pagas e previstas, incluindo ocorrências recorrentes geradas para os próximos 12 meses.</p></div><span className="crm-dashboard-muted text-sm">{rows.length} registros</span></div>
      {rows.length === 0 ? <p className="crm-dashboard-muted px-5 pb-5 text-sm">{loading ? "Carregando…" : "Nenhuma despesa cadastrada."}</p> : <div className="divide-y divide-[#302f28]">{rows.map((row) => <article key={row.id} className="flex flex-wrap items-center justify-between gap-4 p-5"><div><div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold">{row.description}</h3><span className="rounded-full border border-[#302f28] px-2 py-1 text-xs">{status(row.display_status)}</span>{row.recurrence && <span className="crm-dashboard-muted text-xs">{row.recurrence} · {row.recurrence_active ? "ativa" : "pausada"}</span>}</div><p className="crm-dashboard-muted mt-1 text-sm">{row.category_name} · {row.cost_center_name || "Geral"} · vence {new Date(row.due_date + "T12:00:00").toLocaleDateString("pt-BR")}</p><strong className="mt-1 inline-block">{money(row.amount)}</strong></div><div className="flex flex-wrap items-center gap-2">{row.status === "aberta" && <><button type="button" disabled={saving} className="crm-primary-action" onClick={() => void pay(row)}>Registrar pagamento</button>{!row.recurrence_rule_id && <button type="button" disabled={saving} className="crm-secondary-action" onClick={() => startEdit(row)}>Editar</button>}<button type="button" disabled={saving} className="crm-secondary-action" onClick={() => void cancel(row)}>Cancelar</button></>}{row.recurrence_rule_id && row.recurrence_active && row.due_date === rows.filter((candidate) => candidate.recurrence_rule_id === row.recurrence_rule_id).map((candidate) => candidate.due_date).sort()[0] && <><button type="button" disabled={saving} className="crm-secondary-action" onClick={() => void generateMore(row)}>Gerar próximas</button><button type="button" disabled={saving} className="crm-secondary-action" onClick={() => void pauseRule(row)}>Pausar recorrência</button></>}<label className="crm-secondary-action cursor-pointer">Anexar comprovante<input className="sr-only" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" disabled={saving} onChange={(e) => void attach(row, e.currentTarget.files?.[0])} /></label>{row.attachment_path && <button type="button" className="text-xs font-semibold text-[var(--green)] underline" onClick={() => void openAttachment(row.attachment_path!)}>Abrir comprovante</button>}</div></article>)}</div>}
    </section>
  </div></main>;
}
