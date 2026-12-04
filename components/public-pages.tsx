import Link from "next/link";
import { LegalPage, LegalSection } from "@/components/legal-page";
import { DEFAULT_FREE_AUTO_APPLIES, premiumPriceKr } from "@/lib/billing";
import { SUPPORT_EMAIL } from "@/lib/company";

const linkClass = "font-medium text-ink underline decoration-pine/30 underline-offset-4";

function Mail() {
  return (
    <a className={linkClass} href={`mailto:${SUPPORT_EMAIL}`}>
      {SUPPORT_EMAIL}
    </a>
  );
}

function freeLimit() {
  const raw = Number(process.env.NEXT_PUBLIC_FREE_AUTO_APPLY_LIMIT ?? DEFAULT_FREE_AUTO_APPLIES);
  return Number.isInteger(raw) && raw >= 0 ? raw : DEFAULT_FREE_AUTO_APPLIES;
}

export function Pricing() {
  const price = premiumPriceKr();
  const limit = freeLimit();
  const plans = [
    {
      name: "Utan Premium",
      price: "0 kr",
      points: [
        "Lediga hyreslägenheter i ett flöde, med filter för hela Sverige",
        "Filter, sortering och avstånd till centrum",
        "Koll på ansökningar och köer",
        `${limit} ansökningar som Blixtbo skickar från ditt kopplade konto när du sveper ja`,
      ],
    },
    {
      name: "Premium",
      price: `${price} kr/mån`,
      points: [
        "Obegränsat antal ansökningar som Blixtbo skickar från ditt kopplade konto när du sveper ja",
        "Håller dina köplatser aktiva och påminner när en kö ska förnyas",
        "Bevakar hyresvärdarnas annonser och köer",
        "Pausa när du har hittat bostad",
      ],
    },
  ];
  return (
    <LegalPage kicker="Priser" title="Vad Blixtbo kostar" intro="Ett pris, ingen bindningstid. Du ser exakt vad du betalar innan du betalar.">
      <div className="mt-8 grid gap-4">
        {plans.map((plan) => (
          <section key={plan.name} className="rounded-3xl border border-line bg-card px-5 py-5">
            <h2 className="font-serif text-2xl tracking-[-0.03em]">{plan.name}</h2>
            <p className="mt-1 text-lg font-semibold">{plan.price}</p>
            <ul className="mt-4 space-y-2">
              {plan.points.map((point) => (
                <li key={point} className="flex gap-2.5 text-sm leading-5">
                  <span aria-hidden className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-pine" />
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <LegalSection title="Så funkar betalningen">
        <p>Premium kostar {price} kr per månad och dras med kort via Stripe. Första dragningen sker när du startar, sedan samma dag varje månad.</p>
        <p>Ingen bindningstid. Du säger upp under Inställningar och sedan Prenumeration, och behåller Premium till periodens slut. Du kan också pausa när du har hittat bostad.</p>
        <p>
          Du har 14 dagars ångerrätt. Läs mer under{" "}
          <Link href="/angerratt" className={linkClass}>
            Ångerrätt
          </Link>{" "}
          och i{" "}
          <Link href="/villkor" className={linkClass}>
            villkoren
          </Link>
          .
        </p>
        <p>Blixtbo är inte en hyresvärd och äger, hyr ut eller säljer inga bostäder. Vi kan inte lova att du får en lägenhet. Hyresvärden väljer vem som får kontraktet.</p>
      </LegalSection>
    </LegalPage>
  );
}

export function Contact() {
  return (
    <LegalPage kicker="Kontakt" title="Kontakta Blixtbo" intro="Frågor om kontot, betalningar, ansökningar eller dina uppgifter.">
      <LegalSection title="Support">
        <p>
          E-post: <Mail />
        </p>
        <p>Vi svarar så snart vi kan, oftast inom en arbetsdag. Skriv vilken e-postadress kontot har, så hittar vi det snabbare.</p>
        <p>När du är inloggad kan du också skriva till oss i appen under Hjälp. Då får vi med vilken sida och version det gäller.</p>
      </LegalSection>
      <LegalSection title="Vanliga ärenden">
        <p>
          <span className="font-medium text-ink">Säga upp eller ångra köpet.</span> Inställningar, sedan Prenumeration. Där finns också kvitton och kortbyte.
        </p>
        <p>
          <span className="font-medium text-ink">Radera kontot.</span> Inställningar, sedan Radera konto. Läs mer i{" "}
          <Link href="/integritet" className={linkClass}>
            integritetspolicyn
          </Link>
          .
        </p>
        <p>
          <span className="font-medium text-ink">Frågor om en lägenhet.</span> Blixtbo hyr inte ut bostäder. Frågor om en viss lägenhet, visning eller kontrakt ställer du till hyresvärden.
        </p>
      </LegalSection>
      <LegalSection title="Klagomål">
        <p>
          Är du inte nöjd, skriv till <Mail />. Löser vi det inte tillsammans kan du vända dig till Allmänna reklamationsnämnden, arn.se.
        </p>
      </LegalSection>
    </LegalPage>
  );
}

export function Withdrawal() {
  const price = premiumPriceKr();
  return (
    <LegalPage kicker="Ångerrätt" title="Ångerrätt för Premium" intro="Du har 14 dagars ångerrätt när du köper Blixtbo Premium.">
      <LegalSection title="Så ångrar du köpet">
        <p>
          Gå till Inställningar, sedan Prenumeration, och tryck på <span className="font-medium text-ink">Ångra köpet här</span>. Premium avslutas direkt och det du har betalat ({price} kr för första månaden) betalas tillbaka till samma kort. Återbetalningen syns oftast på kontot inom 5–10 bankdagar.
        </p>
        <p>
          Du kan också skriva till <Mail /> eller använda formuläret nedan. Det räcker att du tydligt säger att du vill ångra köpet.
        </p>
      </LegalSection>
      <LegalSection title="Ångerfristen">
        <p>Fristen är 14 dagar och räknas från dagen du startade Premium, enligt lagen (2005:59) om distansavtal och avtal utanför affärslokaler.</p>
        <p>När du startar Premium ber du att tjänsten börjar direkt. Efter ångerfristen kan du fortfarande säga upp när som helst, och då gäller uppsägningen till periodens slut.</p>
      </LegalSection>
      <LegalSection title="Standardformulär för att ångra köpet">
        <div className="rounded-2xl bg-paper-deep px-4 py-4">
          <p>
            Till: Blixtbo, <Mail />
          </p>
          <p className="mt-3">Jag meddelar härmed att jag frånträder mitt avtal om köp av följande tjänst: Blixtbo Premium.</p>
          <p className="mt-3">Avtalet ingicks den: ______</p>
          <p>Namn: ______</p>
          <p>Kontots e-postadress: ______</p>
          <p>Datum: ______</p>
        </div>
      </LegalSection>
    </LegalPage>
  );
}

export function Cookies() {
  return (
    <LegalPage kicker="Cookies" title="Cookies och lagring" intro="Blixtbo använder bara det som behövs för att tjänsten ska fungera. Ingen reklam och ingen spårning.">
      <LegalSection title="Det vi sparar i din webbläsare">
        <p>
          <span className="font-medium text-ink">Inloggning.</span> Firebase Authentication sparar att du är inloggad i webbläsarens lagring, så att du slipper logga in varje gång.
        </p>
        <p>
          <span className="font-medium text-ink">Inställningar.</span> Filter, sortering och vilka bostäder du har svept sparas lokalt, så att flödet ser ut som du lämnade det.
        </p>
        <p>
          <span className="font-medium text-ink">Säkerhet.</span> En sessionscookie (<code>blixtbo</code>) när du loggar in mot vår server.
        </p>
        <p>
          <span className="font-medium text-ink">Betalning.</span> När du betalar laddas Stripe, som sätter egna cookies för att förhindra bedrägerier.
        </p>
      </LegalSection>
      <LegalSection title="Det vi inte gör">
        <p>Vi använder inga cookies för reklam, och inga analysverktyg från tredje part. Därför frågar vi inte om samtycke: allt ovan behövs för att tjänsten ska fungera.</p>
        <p>
          Du kan rensa lagringen i webbläsarens inställningar. Då loggas du ut. Mer om hur vi hanterar uppgifter finns i{" "}
          <Link href="/integritet" className={linkClass}>
            integritetspolicyn
          </Link>
          .
        </p>
      </LegalSection>
    </LegalPage>
  );
}
