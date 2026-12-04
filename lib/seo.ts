import { premiumPriceKr } from "@/lib/billing";

import type { Metadata } from "next";

export const SITE_URL = "https://blixtbo.se";

/** The shared preview image (app/opengraph-image.tsx). Pages that set their own openGraph must repeat it. */
export const OG_IMAGES = [{ url: "/opengraph-image", width: 1200, height: 630, alt: "Blixtbo" }];

/** Metadata for a public page: title, description, canonical, Open Graph and Twitter with the shared image. */
export function publicPageMetadata(path: string, title: string, description: string): Metadata {
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: { type: "website", locale: "sv_SE", siteName: "Blixtbo", url: path, title: `${title} | Blixtbo`, description, images: OG_IMAGES },
    twitter: { card: "summary_large_image", title: `${title} | Blixtbo`, description, images: OG_IMAGES.map((image) => image.url) },
  };
}

export const HOME_TITLE = "Blixtbo: Lediga hyreslägenheter – bli först till kvarn";

export const HOME_DESCRIPTION =
  "Se lediga hyresrätter och förstahandskontrakt på ett ställe. Blixtbo bevakar hyresvärdarnas annonser och köer, så att du kan bli först till kvarn.";

export const HOME_H1 = "Se alla lediga lägenheter på ett ställe – och bli först till kvarn";

export const HOME_SUBLINE =
  "Blixtbo samlar lediga hyresrätter från Bostadsförmedlingen, HomeQ och SSSB. Svep ja, så skickar Blixtbo ansökan från ditt eget konto hos hyresvärden – och du ser om den är köad, skickad eller väntar på dig.";

export const HOME_SECTIONS = [
  {
    title: "Ha koll på alla bostäder och köer",
    body: "Nya hyresrätter och förstahandskontrakt hamnar överst, med de områden, den hyra och den storlek du valt. Under Koll ser du dina ansökningar, ködagar och när en kö behöver förnyas, så att du inte förlorar kötid.",
  },
  {
    title: "Ansök direkt – utan att fylla i allt om och om igen",
    body: "Du kopplar ditt konto hos hyresvärden en gång. När du sveper ja köar Blixtbo ansökan och skickar den från ditt konto, och du får en notis när hyresvärden har tagit emot den. Kräver hyresvärden BankID loggar du in hos dem själv, på din egen telefon – då står ansökan som ”Väntar på dig” tills du gjort det. Hyresvärden bestämmer vem som får lägenheten och skriver kontraktet med dig.",
  },
  {
    title: "Hyresrätter där du vill bo",
    body: "Välj län, kommuner och områden i hela Sverige, hyra, storlek och våning. Sortera på nyast, pris, storlek eller avstånd till centrum, så får du bara lägenheter som passar.",
  },
] as const;

export const HOME_STEPS = [
  "Välj område, hyra och storlek.",
  "Fyll i din profil en gång.",
  "Koppla ditt konto hos hyresvärden, till exempel HomeQ eller Bostadsförmedlingen.",
  "Svep ja – Blixtbo skickar ansökan från ditt konto.",
  "Följ ansökningar och köer under Koll.",
] as const;

export function includedCopy() {
  const price = premiumPriceKr();
  return `Premium håller köplatser aktiva, hjälper dig bli först till kvarn och bevakar hyresvärdarna. ${price} kr/månad. Avsluta när du vill under Inställningar.`;
}

export type FaqItem = { question: string; answer: string };

export function homeFaqs(): FaqItem[] {
  const price = premiumPriceKr();
  return [
    {
      question: "Var hittar jag lediga hyreslägenheter?",
      answer:
        "Hyresvärdarna annonserar på sina egna sidor, hos Bostadsförmedlingen och på andra portaler. Blixtbo visar lediga lägenheter från Bostadsförmedlingen, HomeQ och SSSB på ett ställe, med de val du gjort, så du slipper kolla flera ställen själv.",
    },
    {
      question: "Hur får jag ett förstahandskontrakt?",
      answer:
        "De flesta förstahandskontrakt går via bostadskö, lottning eller först till kvarn. Ställ dig i köerna, bevaka nya annonser och ansök snabbt. Blixtbo hjälper dig bevaka köer och skickar ansökan från ditt kopplade konto när du sveper ja. Hyresvärden väljer själv vem som får kontraktet.",
    },
    {
      question: "Kan jag hyra en lägenhet utan kö?",
      answer:
        "Ja, en del hyresvärdar delar ut lägenheter genom först till kvarn eller lottning, då spelar kötiden ingen roll. Blixtbo tar inte bort köer, men hjälper dig att hinna med de lägenheter som går utan kö.",
    },
    {
      question: "Hur fungerar bostadsköer?",
      answer:
        "Du samlar kötid, oftast en dag per dag, hos kommunala bostadsförmedlingar, till exempel Bostadsförmedlingen i Stockholm, och hos andra hyresvärdar. Kötiden räknas först när du står i kön, och den kan försvinna om du inte förnyar medlemskapet. Blixtbo visar när en kö behöver förnyas.",
    },
    {
      question: "Hur lång tid tar det att få en hyreslägenhet?",
      answer:
        "Det varierar mycket. Förstahandskontrakt via kö kan ta flera år, men ansökningar utan kö går på dagar. Många annonser är borta efter några dagar, så snabb ansökan ökar chansen.",
    },
    {
      question: "Är Blixtbo en hyresvärd eller en bostadsförmedling?",
      answer:
        "Nej. Blixtbo äger inga lägenheter och förmedlar inte kontrakt. Vi visar hyresvärdarnas annonser och skickar din ansökan från ditt eget konto hos hyresvärden när du sveper ja. Du skriver kontrakt direkt med hyresvärden.",
    },
    {
      question: "Kan jag hyra lägenhet utan inkomst?",
      answer:
        "Det är svårt. De flesta hyresvärdar kräver inkomst eller borgensman. Några har andra villkor, så läs kraven i annonsen innan du ansöker. Blixtbo lovar inte att du blir godkänd.",
    },
    {
      question: "Vad kostar Blixtbo?",
      answer: `Premium kostar ${price} kr/månad. Det håller köplatser aktiva, hjälper dig bli först till kvarn och bevakar hyresvärdarna. Du avslutar under Inställningar, Prenumeration.`,
    },
    {
      question: "Vilka områden kan jag söka i?",
      answer: "Du kan välja län, kommuner och områden i hela Sverige. Annonserna kommer från Bostadsförmedlingen i Stockholm, SSSB (studentbostäder i Stockholm) och HomeQ (hela Sverige). Fler källor läggs till när deras villkor tillåter det. Filtret visar hur många bostäder som finns i varje län.",
    },
    {
      question: "Vad är skillnaden mellan första och andra hand?",
      answer:
        "Förstahandskontrakt är ditt eget kontrakt med hyresvärden. Andrahand är när någon som själv hyr lånar ut sin lägenhet, oftast tidsbegränsat. Blixtbo fokuserar på förstahandskontrakt.",
    },
  ];
}

export const PUBLIC_PATHS = ["/", "/priser", "/hjalp", "/kontakt", "/villkor", "/angerratt", "/integritet", "/cookies"] as const;

export const PRIVATE_PATHS = [
  "/api",
  "/admin",
  "/hem",
  "/koll",
  "/profil",
  "/installningar",
  "/konto",
  "/bankid",
  "/guide",
  "/bostad",
  "/erbjudande",
  "/filter",
  "/kopplingar",
  "/notiser",
  "/bot",
  "/bostadsratter",
] as const;

export function organizationJsonLd() {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${SITE_URL}/#organization`,
        name: "Blixtbo",
        url: SITE_URL,
        logo: {
          "@type": "ImageObject",
          url: `${SITE_URL}/logo.png`,
          width: 512,
          height: 512,
          name: "Blixtbo",
        },
      },
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        name: "Blixtbo",
        url: SITE_URL,
        inLanguage: "sv",
        publisher: { "@id": `${SITE_URL}/#organization` },
      },
    ],
  };
}

export function webApplicationJsonLd() {
  const price = premiumPriceKr();
  return {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: "Blixtbo",
    url: SITE_URL,
    applicationCategory: "LifestyleApplication",
    operatingSystem: "Web",
    inLanguage: "sv",
    description: HOME_DESCRIPTION,
    offers: [
      {
        "@type": "Offer",
        name: "Gratis",
        price: "0",
        priceCurrency: "SEK",
        description: "Bevakning av hyresvärdarnas annonser.",
        url: SITE_URL,
      },
      {
        "@type": "Offer",
        name: "Premium",
        price: String(price),
        priceCurrency: "SEK",
        description: `${price} kr per månad.`,
        url: SITE_URL,
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          price: String(price),
          priceCurrency: "SEK",
          unitText: "månad",
          referenceQuantity: {
            "@type": "QuantitativeValue",
            value: "1",
            unitCode: "MON",
          },
        },
      },
    ],
  };
}

export function faqJsonLd(faqs: FaqItem[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.answer,
      },
    })),
  };
}
