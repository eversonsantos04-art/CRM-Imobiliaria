import test from "node:test";
import assert from "node:assert/strict";
import {
  addCents,
  allocateCommissionCents,
  buildMonthlySchedule,
  calculateCommissionCents,
  calculateLateCharges,
  calculateOwnerRemittanceCents,
  calculateRentChargeCents,
  calculateRentRemittanceCents,
  cashflowDateKey,
  centsToDecimal,
  decimalToCents,
  escapeCsvField,
  parseMoneyToCents,
  splitAmountIntoCents,
  summarizeCashflowCents,
  sumMoneyCents,
} from "../lib/finance-calculations.mjs";
import { fetchAllPages } from "../lib/supabase/fetch-all-pages.mjs";

test("lê valores brasileiros e preserva centavos", () => {
  assert.equal(parseMoneyToCents("R$ 125.000,55"), 12_500_055);
  assert.equal(parseMoneyToCents("125000.55"), 12_500_055);
  assert.equal(parseMoneyToCents("1.000"), 100_000);
  assert.equal(parseMoneyToCents("10,999"), null);
  assert.equal(centsToDecimal(12_500_055), "125000.55");
  assert.equal(parseMoneyToCents("999999999999,99"), 99_999_999_999_999);
  assert.equal(parseMoneyToCents("1000000000000,00"), null);
  assert.throws(() => centsToDecimal(100_000_000_000_000), /NUMERIC\(14,2\)/);
});

test("soma valores financeiros em centavos inteiros", () => {
  assert.equal(sumMoneyCents(["0.10", "0.20", "1500.05"]), 150_035);
  assert.equal(sumMoneyCents([]), 0);
  assert.throws(() => addCents(Number.MAX_SAFE_INTEGER, 1), /limite seguro/);
});

test("divide parcelas em centavos sem alterar o total", () => {
  const parts = splitAmountIntoCents(10_000, 3);
  assert.deepEqual(parts, [3_334, 3_333, 3_333]);
  assert.equal(parts.reduce((sum, value) => sum + value, 0), 10_000);
});

test("gera vencimentos mensais pelo dia âncora e limita ao último dia do mês", () => {
  const schedule = buildMonthlySchedule(10_000, 3, "2026-01-31");
  assert.deepEqual(schedule.map((item) => item.dueDate), ["2026-01-31", "2026-02-28", "2026-03-31"]);
  assert.equal(schedule.reduce((sum, item) => sum + item.amountCents, 0), 10_000);
});

test("distribui comissão proporcionalmente e absorve diferenças de arredondamento", () => {
  const parts = allocateCommissionCents(1_001, [5_000, 3_000, 2_000]);
  assert.deepEqual(parts, [501, 300, 200]);
  assert.equal(parts.reduce((sum, value) => sum + value, 0), 1_001);
});

test("calcula comissão percentual e fixa sem aritmética fracionária de moeda", () => {
  assert.equal(calculateCommissionCents(10_000_00, "percentual", "5"), 50_000);
  assert.equal(calculateCommissionCents(10_000_00, "fixo", "2.500,00"), 250_000);
});

test("calcula a comissão de locação de 5% sobre um aluguel mensal", () => {
  const monthlyRentCents = 2_500_00;
  assert.equal(calculateCommissionCents(monthlyRentCents, "percentual", "5"), 12_500);
});

test("calcula comissão fixa de locação sem depender do valor do aluguel", () => {
  assert.equal(calculateCommissionCents(0, "fixo", "750,00"), 75_000);
});

test("calcula multa única e juros simples proporcionais aos dias de atraso", () => {
  assert.deepEqual(calculateLateCharges(100_000, "2", "1", 15), { lateFeeCents: 2_000, interestCents: 500 });
  assert.deepEqual(calculateLateCharges(100_000, "2", "1", 0), { lateFeeCents: 0, interestCents: 0 });
  assert.throws(() => calculateLateCharges(99_999_999_999_999, "0", "100", 30), /NUMERIC\(14,2\)/);
});

test("calcula taxa administrativa e repasse líquido", () => {
  assert.deepEqual(calculateOwnerRemittanceCents(300_000, "10", 5_000), { administrationFeeCents: 30_000, netCents: 265_000 });
  assert.throws(() => calculateOwnerRemittanceCents(100, "10", 100), /superar/);
});

test("calcula cobrança mensal proporcional e reajuste anual composto", () => {
  assert.deepEqual(calculateRentChargeCents(300_000, "10", 0, 15, 30), {
    monthlyRentCents: 300_000,
    amountCents: 150_000,
  });
  assert.deepEqual(calculateRentChargeCents(300_000, "10", 2, 31, 31), {
    monthlyRentCents: 363_000,
    amountCents: 363_000,
  });
  assert.throws(() => calculateRentChargeCents(99_999_999_999_999, "100", 1, 31, 31), /NUMERIC\(14,2\)/);
  assert.deepEqual(calculateRentChargeCents(1, "50", 2, 30, 30), {
    monthlyRentCents: 2,
    amountCents: 2,
  });
});

test("calcula taxa sobre principal e repassa encargos recebidos ao proprietário", () => {
  assert.deepEqual(calculateRentRemittanceCents(300_000, 306_000, "10", 5_000), {
    administrationFeeCents: 30_000,
    netCents: 271_000,
  });
  assert.throws(() => calculateRentRemittanceCents(300_000, 306_000, "100", 0), /menor que 100/);
});

test("resume realizado e previsto sem perder centavos", () => {
  const summary = summarizeCashflowCents([
    { direction: "entrada", status: "paga", amount: "100.00", paidTotal: "105.35", dueDate: "2026-11-01", paidAt: "2026-11-02" },
    { direction: "saida", status: "paga", amount: "20.10", paidTotal: "20.10", dueDate: "2026-11-02", paidAt: "2026-11-03" },
    { direction: "entrada", status: "aberta", amount: "50.25", dueDate: "2026-11-10", paidAt: null },
    { direction: "saida", status: "cancelada", amount: "30.00", dueDate: "2026-11-10", paidAt: null },
  ], "2026-11-01", "2026-11-30");
  assert.deepEqual(summary, { receivedCents: 10535, paidCents: 2010, receivableCents: 5025, payableCents: 0, netCents: 8525 });
  assert.equal(decimalToCents("1,09"), 109);
});

test("recusa total agregado acima do limite inteiro seguro", () => {
  const largePayment = { direction: "entrada", status: "paga", amount: "90071992547409.91", paidTotal: "90071992547409.91", dueDate: "2026-11-01", paidAt: "2026-11-01" };
  assert.throws(() => summarizeCashflowCents([largePayment, largePayment], "2026-11-01", "2026-11-30"), /limite seguro/);
});

test("agrupa pagamento no dia local de São Paulo", () => {
  const summary = summarizeCashflowCents([
    { direction: "entrada", status: "paga", amount: "1.00", paidTotal: "1.00", dueDate: "2026-11-01", paidAt: "2026-11-01T02:30:00.000Z" },
  ], "2026-10-31", "2026-10-31");
  assert.equal(summary.receivedCents, 100);
});

test("usa a data efetiva para pagamentos e o vencimento para lançamentos em aberto", () => {
  assert.equal(cashflowDateKey({ status: "paga", dueDate: "2026-11-10", paidAt: "2026-11-01T02:30:00.000Z" }), "2026-10-31");
  assert.equal(cashflowDateKey({ status: "aberta", dueDate: "2026-11-10", paidAt: null }), "2026-11-10");
});

test("escapa campos CSV com aspas e separadores", () => {
  assert.equal(escapeCsvField('Casa, "Centro"'), '"Casa, ""Centro"""');
});

test("carrega todos os registros em páginas, preservando a ordem recebida", async () => {
  const source = Array.from({ length: 7 }, (_, id) => ({ id }));
  const requestedRanges = [];
  const result = await fetchAllPages(async (from, to) => {
    requestedRanges.push([from, to]);
    return { data: source.slice(from, to + 1), error: null };
  }, 3);

  assert.deepEqual(result, source);
  assert.deepEqual(requestedRanges, [[0, 2], [3, 5], [6, 8]]);
});

test("interrompe o carregamento paginado ao receber erro do banco", async () => {
  const databaseError = { message: "Falha de leitura" };
  await assert.rejects(
    fetchAllPages(async () => ({ data: null, error: databaseError }), 2),
    (error) => error === databaseError,
  );
});
