/** Extracts useful messages from native exceptions and Supabase error objects. */
export function financeErrorMessage(cause: unknown, fallback: string) {
  const message = cause instanceof Error
    ? cause.message
    : typeof cause === "object" && cause !== null && "message" in cause && typeof cause.message === "string"
      ? cause.message
      : typeof cause === "string" ? cause : "";
  if (message.trim()) {
    if (/auth session missing|session missing|session expired/i.test(message)) {
      return "Sua sessão expirou ou não está ativa. Entre novamente no CRM para continuar.";
    }
    return message;
  }
  return fallback;
}
