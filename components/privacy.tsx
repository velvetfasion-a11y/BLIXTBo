import { LegalPage, LegalSection } from "@/components/legal-page";
import { COMPANY_NAME, ORG_NR, SUPPORT_EMAIL } from "@/lib/company";

export function Privacy() {
  return (
    <LegalPage
      kicker="Integritet"
      title="Integritetspolicy"
      intro="Så behandlar Blixtbo personuppgifter enligt dataskyddsförordningen (GDPR)."
    >
      <LegalSection title="Personuppgiftsansvarig">
        <p>{COMPANY_NAME} är personuppgiftsansvarig för behandlingen i Blixtbo.</p>
        {ORG_NR ? <p>Org.nr {ORG_NR}</p> : null}
        <p>
          E-post:{" "}
          <a className="font-medium text-ink" href={`mailto:${SUPPORT_EMAIL}`}>
            {SUPPORT_EMAIL}
          </a>
        </p>
      </LegalSection>

      <LegalSection title="Vilka uppgifter">
        <p>
          <span className="font-medium text-ink">E-post och lösenord.</span> Skapar du konto med e-post tar vi emot e-postadressen och ett lösenord. Lösenordet hanteras av Google Firebase och sparas inte i klartext. Vi skickar ett mejl för att bekräfta adressen och, om du ber om det, ett mejl för att byta lösenord.
        </p>
        <p>
          <span className="font-medium text-ink">Google-konto.</span> När du loggar in med Google tar vi emot namn, e-postadress och kontots identifierare, så att vi kan skapa kontot och känna igen dig. Väljer du Apple i stället gäller samma sak för det Apple-konto du använder för inloggningen. Vi får inte tillgång till övriga delar av Google- eller Apple-kontot.
        </p>
        <p>
          <span className="font-medium text-ink">Hyresvärdarnas inloggningar.</span> När du kopplar en hyresvärd loggar du in på hyresvärdens egen sida i ett fönster i Blixtbo. Fönstret är en webbläsare som körs på Blixtbos server, och det du skriver går direkt till hyresvärden. Blixtbo läser inte och sparar inte det du skriver, och sparar inga bilder av fönstret. När du är inloggad sparas bara inloggningen hos hyresvärden (en session eller ett token), krypterad, så att Blixtbo kan bevaka kön och skicka ansökan. Lösenordet du skriver i fönstret sparas inte. Om du i stället skriver in användarnamn och lösenord i Blixtbo, eller låter Blixtbo skapa ett konto åt dig hos HomeQ, sparas de krypterat och används bara för att logga in hos den hyresvärden. Fönstret och dess tillfälliga webbläsarprofil raderas när du är inloggad, efter 10 minuter utan aktivitet och efter högst 30 minuter. BankID startas eller sparas aldrig av Blixtbo. Hyresvärdar som kräver BankID loggar du in hos på din egen enhet.
        </p>
        <p>
          <span className="font-medium text-ink">Ansökningar.</span> Profilen du fyller i, till exempel yrke, inkomst, hushåll, brev och dokument, samt sparade sökningar, filter, ansökningar, meddelanden och notiser.
        </p>
        <p>
          <span className="font-medium text-ink">Betalningar via Stripe.</span> Kortuppgifter hanteras av Stripe. Blixtbo lagrar inte hela kortnumret. Vi sparar kund- och prenumerationsidentitet hos Stripe, status, period och om en uppsägning är planerad, så att vi vet om Premium är igång.
        </p>
        <p>
          <span className="font-medium text-ink">Supportärenden och chatt.</span> När du rapporterar en bugg, kontaktar support eller chattar i appen sparar vi typ, status, e-post, ämne, meddelande och en teknisk bilaga: appversion, sida, webbläsare och ditt användar-id. En skärmbild sparas bara om du bifogar den. En chatt som lämnas till en människa sparas med hela konversationen, även svar från support. Om e-post är inställt meddelas {SUPPORT_EMAIL}. Vi svarar så snart vi kan, oftast inom en arbetsdag.
        </p>
      </LegalSection>

      <LegalSection title="Varför">
        <p>Uppgifterna används för att tillhandahålla bevakning, notiser och ansökningar, för att ta betalt för Premium, och för att hålla kontot säkert. Det görs för att fullgöra avtalet med dig.</p>
        <p>Fakturor och andra betalunderlag sparas för att uppfylla bokföringslagen. Det är en rättslig förpliktelse. De används inte till marknadsföring.</p>
      </LegalSection>

      <LegalSection title="Lagring och mottagare">
        <p>
          Kontouppgifter sparas så länge kontot finns. Krypterade inloggningar hos hyresvärdar tas bort när du kopplar bort dem eller ber oss radera uppgifterna. Betalunderlag behålls den tid bokföringslagen kräver, normalt sju år, men kopplas inte längre till ditt namn eller din e-post när Stripe-kunden anonymiseras.
        </p>
        <p>
          Betalningar hanteras av Stripe. Inloggning och kontots uppgifter hanteras med Google Firebase. De behandlar uppgifterna för Blixtbos räkning för de delarna. En del av behandlingen kan ske utanför EU, med de skyddsåtgärder leverantörerna tillhandahåller för sådan överföring.
        </p>
      </LegalSection>

      <LegalSection title="Cookies">
        <p>
          Blixtbo använder bara cookies och lagring som behövs för inloggning, inställningar och betalning. Ingen reklam och ingen spårning. Läs mer under{" "}
          <a className="font-medium text-ink" href="/cookies">
            Cookies
          </a>
          .
        </p>
      </LegalSection>

      <LegalSection title="Dina rättigheter">
        <p>
          Du kan begära tillgång, rättelse, radering, begränsning och dataportabilitet, och invända mot behandling som stödjer sig på berättigat intresse. Du kan också klaga hos Integritetsskyddsmyndigheten, imy.se.
        </p>
        <p>
          Radering gör du själv under Inställningar när du är inloggad. Du skriver RADERA innan något händer. Radera bara Blixtbo-kontot stänger inloggningen och tar bort supportärenden och chattar. Radera alla uppgifter om mig tar bort profil, ansökningar, meddelanden, supportärenden och chattar, hyresvärdarnas inloggningar och loggar som pekar på dig, avslutar prenumerationen och anonymiserar Stripe-kunden. Kopplar du bara bort länkade konton ligger supportärendena kvar. Hur de tre valen skiljer sig beskrivs under Hjälp.
        </p>
      </LegalSection>

      <LegalSection title="Recensioner">
        <p>
          När du har fått en lägenhet kan du lämna ett betyg från 1 till 5 och en valfri text, högst ungefär 1 000 tecken. Vi sparar ditt användar-id, betyget, texten, hyresvärden om den hör till ansökan, tidpunkten och om du samtyckt till att recensionen visas.
        </p>
        <p>
          Samtycket är frivilligt. Kryssar du i att vi får visa recensionen används bara förnamn. Utan den rutan visas recensionen inte för andra. Du kan ändra recensionen efteråt. Det finns en recension per lägenhet du har fått.
        </p>
        <p>
          Recensioner raderas när Blixtbo-kontot raderas, och när du ber om att alla uppgifter om dig raderas. Att bara koppla bort Google, Apple eller en hyresvärd lämnar recensionen kvar, eftersom kontot finns kvar.
        </p>
      </LegalSection>

      <LegalSection title="Kontakt">
        <p>
          Frågor om personuppgifter skickar du till{" "}
          <a className="font-medium text-ink" href={`mailto:${SUPPORT_EMAIL}`}>
            {SUPPORT_EMAIL}
          </a>
          .
        </p>
      </LegalSection>
    </LegalPage>
  );
}
