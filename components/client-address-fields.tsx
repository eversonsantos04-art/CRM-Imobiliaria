"use client";

import { useEffect, useRef, useState } from "react";
import { FieldError } from "@/components/form-inputs";
import { digitsOnly, formatBrazilianPostalCode, validateBrazilianPostalCode } from "@/lib/form-validation";

type ViaCepResult = { erro?: unknown; logradouro?: unknown; bairro?: unknown; localidade?: unknown; uf?: unknown };
type Props = { initialPostalCode?: string | null; initialAddress?: string | null; postalCodeError?: string };

const field = "mt-1 w-full rounded-xl border border-[var(--line)] bg-white px-3 py-2.5 text-sm outline-none focus:border-[var(--green)]";
const label = "block text-sm font-medium text-[var(--ink)]";

export function ClientAddressFields({ initialPostalCode = "", initialAddress = "", postalCodeError }: Props) {
  const [postalCode, setPostalCode] = useState(formatBrazilianPostalCode(initialPostalCode ?? ""));
  const [address, setAddress] = useState(initialAddress ?? "");
  const [lookupStatus, setLookupStatus] = useState("");
  const [lookupKind, setLookupKind] = useState<"idle" | "loading" | "success" | "preserved" | "error">("idle");
  const [lookupAddress, setLookupAddress] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const lastAutofilledAddress = useRef("");
  const currentAddress = useRef(initialAddress ?? "");
  const lastRequest = useRef("");

  useEffect(() => {
    const cep = digitsOnly(postalCode);
    if (cep.length !== 8 || validateBrazilianPostalCode(postalCode)) {
      lastRequest.current = "";
      return;
    }
    const requestKey = `${cep}:${retryCount}`;
    if (lastRequest.current === requestKey) return;
    lastRequest.current = requestKey;
    const controller = new AbortController();
    let active = true;
    const timer = window.setTimeout(async () => {
      setLookupKind("loading");
      setLookupStatus("Consultando o CEP…");
      try {
        const response = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: controller.signal });
        if (!response.ok) throw new Error("Serviço de CEP indisponível.");
        const result: unknown = await response.json();
        if (!result || typeof result !== "object") throw new Error("Resposta inválida do serviço de CEP.");
        const data = result as ViaCepResult;
        if (data.erro === true) {
          if (active) { setLookupKind("error"); setLookupStatus("CEP não encontrado. Você ainda pode preencher o endereço manualmente."); }
          return;
        }
        const asText = (value: unknown) => typeof value === "string" ? value.trim() : "";
        const cityState = [asText(data.localidade), asText(data.uf)].filter(Boolean).join(" - ");
        const resultAddress = [asText(data.logradouro), asText(data.bairro), cityState].filter(Boolean).join(", ");
        if (!resultAddress) throw new Error("O serviço não retornou um endereço válido.");
        if (!active) return;
        setLookupAddress(resultAddress);
        const existingAddress = currentAddress.current.trim();
        if (!existingAddress || existingAddress === lastAutofilledAddress.current) {
          currentAddress.current = resultAddress;
          lastAutofilledAddress.current = resultAddress;
          setAddress(resultAddress);
          setLookupKind("success");
          setLookupStatus("Endereço preenchido. Confira e acrescente número ou complemento, se necessário.");
        } else {
          setLookupKind("preserved");
          setLookupStatus("O endereço já preenchido foi preservado. Você pode manter ou substituir pelo endereço do CEP.");
        }
      } catch {
        if (active && !controller.signal.aborted) {
          setLookupKind("error");
          setLookupStatus("Não foi possível consultar o CEP. Preencha ou confira o endereço manualmente.");
        }
      }
    }, 300);
    return () => { active = false; window.clearTimeout(timer); controller.abort(); };
  }, [postalCode, retryCount]);

  function useLookupAddress() {
    currentAddress.current = lookupAddress;
    lastAutofilledAddress.current = lookupAddress;
    setAddress(lookupAddress);
    setLookupKind("success");
    setLookupStatus("Endereço preenchido. Confira e acrescente número ou complemento, se necessário.");
  }

  return <>
    <div><label className={label}>CEP<input name="postal_code" type="text" inputMode="numeric" autoComplete="postal-code" maxLength={9} value={postalCode} onChange={(event) => { const nextValue = formatBrazilianPostalCode(event.target.value); lastRequest.current = ""; setPostalCode(nextValue); setLookupStatus(""); setLookupKind("idle"); }} className={field} placeholder="00000-000" aria-invalid={Boolean(postalCodeError)} aria-describedby={postalCodeError ? "postal_code-error" : "postal_code-status"} /></label><FieldError id="postal_code-error" message={postalCodeError} /></div>
    <div className={label + " sm:col-span-2"}><label htmlFor="client-address">Endereço</label><input id="client-address" name="address" value={address} onChange={(event) => { currentAddress.current = event.target.value; setAddress(event.target.value); }} className={field} autoComplete="street-address" placeholder="Rua, número, bairro, cidade" /></div>
    <div className="sm:col-span-2 flex flex-wrap items-center gap-3"><p id="postal_code-status" role="status" aria-live="polite" className={`text-xs ${lookupKind === "error" ? "text-rose-700" : lookupKind === "success" ? "text-emerald-700" : "text-[var(--muted)]"}`}>{lookupStatus || "A consulta começa quando o CEP tiver 8 números. O número e o complemento podem ser informados no endereço."}</p>{lookupKind === "preserved" && <button type="button" onClick={useLookupAddress} className="text-xs font-semibold text-[var(--green)] underline">Usar endereço retornado</button>}{lookupKind === "error" && digitsOnly(postalCode).length === 8 && <button type="button" onClick={() => setRetryCount((value) => value + 1)} className="text-xs font-semibold text-[var(--green)] underline">Tentar novamente</button>}</div>
  </>;
}
