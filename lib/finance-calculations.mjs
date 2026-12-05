/** @typedef {{ amountCents: number, dueDate: string }} InstallmentScheduleItem */

const MAX_NUMERIC_14_2_CENTS = 99_999_999_999_999n;

function toDatabaseMoneyCents(value, description = "Valor financeiro") {
  if (value < 0n || value > MAX_NUMERIC_14_2_CENTS) {
    throw new RangeError(`${description} excede o limite de NUMERIC(14,2).`);
  }
  return Number(value);
}

/** Parses Brazilian or plain decimal input into integer cents. */
export function parseMoneyToCents(value) {
  const input = String(value ?? "").trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  if (!input) return null;
  let normalized;
  if (input.includes(",")) {
    normalized = input.replace(/\./g, "").replace(",", ".");
  } else if (/^\d{1,3}(?:\.\d{3})+$/.test(input)) {
    normalized = input.replace(/\./g, "");
  } else {
    normalized = input;
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (cents > MAX_NUMERIC_14_2_CENTS) return null;
  return Number(cents);
}

/** Converts integer cents into a decimal string safe for a NUMERIC RPC parameter. */
export function centsToDecimal(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0 || BigInt(cents) > MAX_NUMERIC_14_2_CENTS) {
    throw new RangeError("Valor em centavos excede o limite de NUMERIC(14,2).");
  }
  const whole = Math.floor(cents / 100);
  const fraction = String(cents % 100).padStart(2, "0");
  return `${whole}.${fraction}`;
}

/** Parses a database NUMERIC decimal representation without binary float arithmetic. */
export function decimalToCents(value) {
  const normalized = String(value ?? "0").trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) throw new RangeError("Valor monetário do banco inválido.");
  const [whole, fraction = ""] = normalized.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("Valor monetário fora do limite seguro.");
  return Number(cents);
}

/** Adds signed integer cents while rejecting totals outside JavaScript's exact integer range. */
export function addCents(totalCents, amountCents) {
  if (!Number.isSafeInteger(totalCents) || !Number.isSafeInteger(amountCents)) {
    throw new RangeError("Valor financeiro inválido em centavos.");
  }
  const total = totalCents + amountCents;
  if (!Number.isSafeInteger(total)) throw new RangeError("Total financeiro fora do limite seguro.");
  return total;
}

/** Sums database monetary decimals as integer cents. */
export function sumMoneyCents(values) {
  return values.reduce((sum, value) => addCents(sum, decimalToCents(value)), 0);
}

function saoPauloDateKey(value) {
  const text = String(value ?? "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new RangeError("Data de pagamento inválida.");
  const parts = new Intl.DateTimeFormat("en", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${part.year}-${part.month}-${part.day}`;
}

/** Uses the payment date for paid entries and the due date for pending entries. */
export function cashflowDateKey(entry) {
  return entry.status === "paga" && entry.paidAt
    ? saoPauloDateKey(entry.paidAt)
    : String(entry.dueDate ?? "").slice(0, 10);
}

/** Calculates realized and expected cashflow totals as integer cents. */
export function summarizeCashflowCents(entries, fromDate, toDate) {
  const result = { receivedCents: 0, paidCents: 0, receivableCents: 0, payableCents: 0, netCents: 0 };
  for (const entry of entries) {
    if (entry.status === "cancelada") continue;
    const paidDate = entry.paidAt ? saoPauloDateKey(entry.paidAt) : "";
    if (paidDate && paidDate >= fromDate && paidDate <= toDate) {
      const paid = decimalToCents(entry.paidTotal ?? 0);
      if (entry.direction === "entrada") result.receivedCents = addCents(result.receivedCents, paid);
      else result.paidCents = addCents(result.paidCents, paid);
    }
    if (entry.status !== "paga" && entry.dueDate >= fromDate && entry.dueDate <= toDate) {
      const expected = decimalToCents(entry.amount);
      if (entry.direction === "entrada") result.receivableCents = addCents(result.receivableCents, expected);
      else result.payableCents = addCents(result.payableCents, expected);
    }
  }
  result.netCents = addCents(result.receivedCents, -result.paidCents);
  return result;
}

/** Escapes a field for a UTF-8 CSV file. */
export function escapeCsvField(value) {
  const text = String(value ?? "");
  return `"${text.replace(/"/g, '""')}"`;
}

/** Splits a nonnegative amount into equal, cent-accurate installments. */
export function splitAmountIntoCents(totalCents, count) {
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0 || BigInt(totalCents) > MAX_NUMERIC_14_2_CENTS) {
    throw new RangeError("O total deve ser positivo e caber em NUMERIC(14,2).");
  }
  if (!Number.isInteger(count) || count < 1 || count > 360 || count > totalCents) {
    throw new RangeError("A quantidade de parcelas não pode exceder o total em centavos e deve ficar entre 1 e 360.");
  }
  const base = Math.floor(totalCents / count);
  const extra = totalCents % count;
  return Array.from({ length: count }, (_, index) => base + (index < extra ? 1 : 0));
}

/** Creates monthly due dates from a fixed anchor day, clamping to each month's last day. */
export function buildMonthlySchedule(totalCents, count, firstDueDate) {
  const amounts = splitAmountIntoCents(totalCents, count);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(firstDueDate);
  if (!match) throw new RangeError("Informe a data da primeira parcela.");
  const [year, month, day] = match.slice(1).map(Number);
  const anchor = new Date(Date.UTC(year, month - 1, day));
  if (anchor.getUTCFullYear() !== year || anchor.getUTCMonth() !== month - 1 || anchor.getUTCDate() !== day) {
    throw new RangeError("A data da primeira parcela não existe.");
  }
  return amounts.map((amountCents, index) => {
    const monthIndex = month - 1 + index;
    const dueYear = year + Math.floor(monthIndex / 12);
    const dueMonth = monthIndex % 12;
    const lastDay = new Date(Date.UTC(dueYear, dueMonth + 1, 0)).getUTCDate();
    const dueDay = Math.min(day, lastDay);
    const dueDate = `${dueYear}-${String(dueMonth + 1).padStart(2, "0")}-${String(dueDay).padStart(2, "0")}`;
    return { amountCents, dueDate };
  });
}

/** Allocates a fixed total commission proportionally, assigning rounding residue to the last receipt. */
export function allocateCommissionCents(totalCommissionCents, basisAmountsCents) {
  if (!Number.isSafeInteger(totalCommissionCents) || totalCommissionCents < 0
      || BigInt(totalCommissionCents) > MAX_NUMERIC_14_2_CENTS) throw new RangeError("Comissão inválida.");
  if (!basisAmountsCents.length || basisAmountsCents.some((value) => !Number.isSafeInteger(value) || value <= 0)) {
    throw new RangeError("Informe bases positivas em centavos.");
  }
  if (basisAmountsCents.some((value) => BigInt(value) > MAX_NUMERIC_14_2_CENTS)) throw new RangeError("Base da comissão excede o limite de NUMERIC(14,2).");
  const totalBasis = basisAmountsCents.reduce((sum, value) => sum + BigInt(value), 0n);
  const totalCommission = BigInt(totalCommissionCents);
  let allocated = 0n;
  return basisAmountsCents.map((basis, index) => {
    const share = index === basisAmountsCents.length - 1
      ? totalCommission - allocated
      : (totalCommission * BigInt(basis) * 2n + totalBasis) / (2n * totalBasis);
    allocated += share;
    return Number(share);
  });
}

function parsePercentUnits(value) {
  const normalized = String(value).trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,4})?$/.test(normalized)) throw new RangeError("Percentual inválido.");
  const [whole, fraction = ""] = normalized.split(".");
  return BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, "0"));
}

function roundPositiveRatio(numerator, denominator) {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** Calculates percentage or fixed commission in cents using positive half-up rounding. */
export function calculateCommissionCents(baseCents, calculationType, calculationValue) {
  if (!Number.isSafeInteger(baseCents) || baseCents < 0 || BigInt(baseCents) > MAX_NUMERIC_14_2_CENTS) throw new RangeError("Base da comissão inválida.");
  if (calculationType === "fixo") {
    const fixedCents = parseMoneyToCents(calculationValue);
    if (fixedCents === null || fixedCents < 0) throw new RangeError("Comissão fixa inválida.");
    return fixedCents;
  }
  if (calculationType !== "percentual") throw new RangeError("Tipo de comissão inválido.");
  const rate = parsePercentUnits(calculationValue);
  if (rate > 1_000_000n) throw new RangeError("A comissão percentual não pode ultrapassar 100%.");
  return Number(roundPositiveRatio(BigInt(baseCents) * rate, 1_000_000n));
}

/** Calculates a one-time late fee and simple daily interest on integer-cent principal. */
export function calculateLateCharges(principalCents, lateFeePercent, monthlyInterestPercent, daysLate) {
  if (!Number.isSafeInteger(principalCents) || principalCents < 0 || BigInt(principalCents) > MAX_NUMERIC_14_2_CENTS
      || !Number.isInteger(daysLate) || daysLate < 0) {
    throw new RangeError("Principal ou dias de atraso inválidos.");
  }
  const lateRate = parsePercentUnits(lateFeePercent);
  const monthlyRate = parsePercentUnits(monthlyInterestPercent);
  if (lateRate > 1_000_000n || monthlyRate > 1_000_000n) throw new RangeError("Multa e juros não podem ultrapassar 100%.");
  const principal = BigInt(principalCents);
  const lateFee = daysLate > 0 ? roundPositiveRatio(principal * lateRate, 1_000_000n) : 0n;
  const interest = daysLate > 0 ? roundPositiveRatio(principal * monthlyRate * BigInt(daysLate), 30_000_000n) : 0n;
  toDatabaseMoneyCents(principal + lateFee + interest, "Total da baixa");
  const lateFeeCents = toDatabaseMoneyCents(lateFee, "Multa");
  const interestCents = toDatabaseMoneyCents(interest, "Juros");
  return { lateFeeCents, interestCents };
}

/** Calculates net owner remittance after administration fee and deductions. */
export function calculateOwnerRemittanceCents(grossCents, adminPercent, deductionsCents) {
  if (!Number.isSafeInteger(grossCents) || grossCents < 0 || !Number.isSafeInteger(deductionsCents) || deductionsCents < 0) {
    throw new RangeError("Valor bruto ou descontos inválidos.");
  }
  toDatabaseMoneyCents(BigInt(grossCents), "Valor bruto do repasse");
  toDatabaseMoneyCents(BigInt(deductionsCents), "Descontos do repasse");
  const feeRate = parsePercentUnits(adminPercent);
  if (feeRate >= 1_000_000n) throw new RangeError("A taxa de administração deve ser menor que 100%.");
  const administrationFeeCents = Number(roundPositiveRatio(BigInt(grossCents) * feeRate, 1_000_000n));
  const netCents = grossCents - administrationFeeCents - deductionsCents;
  if (netCents < 0) throw new RangeError("Os descontos e a taxa não podem superar o valor recebido.");
  return { administrationFeeCents, netCents };
}

/** Calculates one rent period, prorating partial first/last months and compounding a fixed annual rate. */
export function calculateRentChargeCents(monthlyRentCents, annualPercent, elapsedYears, daysCharged, daysInMonth) {
  if (!Number.isSafeInteger(monthlyRentCents) || monthlyRentCents <= 0
      || BigInt(monthlyRentCents) > MAX_NUMERIC_14_2_CENTS
      || !Number.isInteger(elapsedYears) || elapsedYears < 0 || elapsedYears > 30
      || !Number.isInteger(daysCharged) || !Number.isInteger(daysInMonth)
      || daysCharged < 1 || daysInMonth < daysCharged || daysInMonth > 31) {
    throw new RangeError("Dados do período de aluguel inválidos.");
  }
  const rate = parsePercentUnits(annualPercent);
  if (rate > 1_000_000n) throw new RangeError("O reajuste anual não pode ultrapassar 100%.");
  const rateMultiplier = 1_000_000n + rate;
  const adjustedRent = roundPositiveRatio(
    BigInt(monthlyRentCents) * rateMultiplier ** BigInt(elapsedYears),
    1_000_000n ** BigInt(elapsedYears),
  );
  const amountCents = roundPositiveRatio(adjustedRent * BigInt(daysCharged), BigInt(daysInMonth));
  return { monthlyRentCents: toDatabaseMoneyCents(adjustedRent, "Aluguel reajustado"), amountCents: toDatabaseMoneyCents(amountCents, "Cobrança de aluguel") };
}

/** Calculates rent administration on the principal while passing collected late charges to the owner. */
export function calculateRentRemittanceCents(principalCents, receivedTotalCents, adminPercent, deductionsCents) {
  if (!Number.isSafeInteger(principalCents) || principalCents <= 0
      || !Number.isSafeInteger(receivedTotalCents) || receivedTotalCents < principalCents
      || !Number.isSafeInteger(deductionsCents) || deductionsCents < 0) {
    throw new RangeError("Valores recebidos ou descontos inválidos.");
  }
  const rate = parsePercentUnits(adminPercent);
  if (rate >= 1_000_000n) throw new RangeError("A taxa de administração deve ser menor que 100%.");
  toDatabaseMoneyCents(BigInt(principalCents), "Principal do aluguel");
  toDatabaseMoneyCents(BigInt(receivedTotalCents), "Total recebido");
  toDatabaseMoneyCents(BigInt(deductionsCents), "Descontos");
  const administrationFeeCents = Number(roundPositiveRatio(BigInt(principalCents) * rate, 1_000_000n));
  const netCents = receivedTotalCents - administrationFeeCents - deductionsCents;
  if (netCents <= 0) throw new RangeError("O repasse líquido precisa ser maior que zero.");
  return { administrationFeeCents, netCents };
}
