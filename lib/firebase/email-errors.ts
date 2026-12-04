/** GB-54: Swedish messages for Firebase e-post/lösenord. Pure, so it can be unit tested. */

export type EmailAction = "signup" | "login" | "reset" | "verify";

function codeOf(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && typeof (error as { code: unknown }).code === "string") {
    return (error as { code: string }).code;
  }
  return "";
}

export function emailErrorField(error: unknown): "email" | "password" | "form" {
  const code = codeOf(error);
  if (code === "auth/invalid-email" || code === "auth/email-already-in-use" || code === "auth/user-not-found" || code === "auth/missing-email") return "email";
  if (code === "auth/weak-password" || code === "auth/wrong-password" || code === "auth/missing-password" || code === "auth/password-does-not-meet-requirements") return "password";
  return "form";
}

export function emailErrorMessage(error: unknown, action: EmailAction): string {
  const code = codeOf(error);
  switch (code) {
    case "auth/email-already-in-use":
      return "Det finns redan ett konto med den e-posten. Logga in i stället, eller tryck Glömt lösenord. Har du använt Google eller Apple med samma adress, logga in med det.";
    case "auth/invalid-email":
    case "auth/missing-email":
      return "Skriv en giltig e-postadress.";
    case "auth/weak-password":
    case "auth/password-does-not-meet-requirements":
      return "Lösenordet är för svagt. Använd minst 8 tecken, gärna med siffror och tecken.";
    case "auth/missing-password":
      return "Skriv ditt lösenord.";
    case "auth/wrong-password":
    case "auth/invalid-credential":
    case "auth/invalid-login-credentials":
    case "auth/user-not-found":
      return "Fel e-post eller lösenord. Kontrollera stavningen eller tryck Glömt lösenord. Skapade du kontot med Google eller Apple, logga in med det.";
    case "auth/too-many-requests":
      return action === "verify"
        ? "Vi har nyss skickat en länk. Vänta en stund innan du ber om en ny."
        : "För många försök. Vänta några minuter och försök igen, eller återställ lösenordet.";
    case "auth/user-disabled":
      return "Kontot är avstängt. Kontakta support@blixtbo.se.";
    case "auth/operation-not-allowed":
      return "Inloggning med e-post är inte påslagen just nu. Använd Apple eller Google.";
    case "auth/network-request-failed":
      return "Ingen kontakt med servern. Kontrollera uppkopplingen och försök igen.";
    case "auth/requires-recent-login":
      return "Logga in igen och försök sedan en gång till.";
    default:
      if (action === "signup") return "Kontot kunde inte skapas. Försök igen om en stund.";
      if (action === "reset") return "Vi kunde inte skicka länken. Försök igen om en stund.";
      if (action === "verify") return "Vi kunde inte skicka bekräftelsen. Försök igen om en stund.";
      return "Det gick inte att logga in. Försök igen om en stund.";
  }
}
