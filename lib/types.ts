export type DocKey = "contract" | "payslips" | "personbevis";

export type Requirement = DocKey | "letter";

export type EmploymentType =
  | ""
  | "tillsvidare"
  | "visstid"
  | "provanstallning"
  | "foretag"
  | "student"
  | "pension";

export type HousingType =
  | ""
  | "forstahand"
  | "andrahand"
  | "inneboende"
  | "foraldrar"
  | "annat";

export type DocumentFile = {
  name: string;
  addedAt: string;
};

export type Profile = {
  occupation: string;
  employer: string;
  employmentType: EmploymentType;
  monthlyIncome: number | null;
  adults: number;
  children: number;
  housingType: HousingType;
  currentCity: string;
  letter: string;
  phone: string;
  documents: Record<DocKey, DocumentFile | null>;
};

export type User = {
  name: string;
  email: string;
  method: "google" | "apple" | "email";
  demo: boolean;
  createdAt: string;
  profile: Profile;
};

export type Filters = {
  areas: string[];
  maxRent: number;
  rooms: "any" | "1" | "2" | "3" | "4" | "5+";
  minSqm: number;
  minFloor: number;
  moveIn: string;
  /** Landlords (source ids) the person chose to hide with "Hoppa över alla från …". Shown again under Filter. */
  hiddenSources?: string[];
  /** GB-56. All optional so filters saved before this still load. */
  /** Län codes (SCB, "01" = Stockholms län). */
  lan?: string[];
  /** Kommun codes (SCB, "0180" = Stockholm). */
  kommun?: string[];
  /** Free text: address, area, kommun. */
  text?: string;
  roomsMin?: number;
  roomsMax?: number;
  sqmMax?: number;
  /** Hide ground-floor homes (våning 1 or higher). */
  excludeGround?: boolean;
  /** When a floor limit is on, still show homes whose floor the source does not state. */
  floorUnknown?: boolean;
  contract?: ContractType[];
  queue?: QueueType[];
  /** Per kind of special housing: hide it, or show only it. Missing = no opinion. */
  special?: Partial<Record<SpecialKind, "hide" | "only">>;
  /** Every selected amenity must be there. */
  amenities?: Amenity[];
  /** Furthest from the kommun centre, in km. 0/undefined = no limit. */
  maxDistanceKm?: number;
  sort?: SortId;
};

export type SortId = "relevans" | "nyast" | "hyra_asc" | "hyra_desc" | "hyra_kvm" | "yta_desc" | "centrum" | "narmast_mig" | "deadline" | "inflyttning";
export type ContractType = "tillsvidare" | "korttid";
export type QueueType = "kopoang" | "kotid" | "forst_till_kvarn" | "lotteri" | "snabben";
export type SpecialKind = "student" | "youth" | "senior" | "short";
export type Amenity = "balcony" | "elevator" | "newbuild" | "accessible" | "dishwasher" | "washer" | "pets" | "furnished" | "parking";

export type Listing = {
  id: string;
  address: string;
  area: string;
  city: string;
  rent: number;
  sqm: number;
  rooms: number;
  floor: number;
  floors: number;
  floorKnown?: boolean;
  moveIn: string;
  ageMinutes: number;
  deadlineHours: number | null;
  publishedAt: string;
  deadlineAt: string | null;
  queueName?: string;
  firstCome?: boolean;
  sourceId: string;
  photos: string[];
  title: string;
  description: string;
  near: string;
  features: string[];
  requires: Requirement[];
  incomeMultiple: number;
  active: boolean;
  sourceName?: string;
  externalId?: string;
  listingUrl?: string;
  bindingApply?: boolean;
  messageApply?: boolean;
  objectAdId?: string;
  lagenhetId?: string;
  annonsId?: string;
  refid?: string;
  qasaId?: string;
  manualApply?: boolean;
  applyUrl?: string;
  /** GB-62: a new-build ad with several flats. rent/sqm are the lowest, these the highest. 0 = one value. */
  rentMax?: number;
  sqmMax?: number;
  /** GB-62: publishedAt is the day Blixtbo first saw the ad, not the landlord's own date. */
  publishedEstimated?: boolean;
  rankScore?: number;
  /** GB-56. Location is known only when the source or the geocoder gave coordinates. */
  lat?: number | null;
  lon?: number | null;
  /** Kilometres from the listing to the centre of its own kommun. Absent = unknown, never a guess. */
  distanceKm?: number | null;
  centreName?: string;
  /** Kilometres from the person, only when "Närmast mig" is on. */
  distanceMeKm?: number | null;
  kommun?: string;
  kommunCode?: string;
  lan?: string;
  lanCode?: string;
  special?: SpecialKind[];
  amenities?: Amenity[];
  contract?: ContractType | "";
  queueType?: QueueType | "";
  queueLabel?: string;
  /** Same flat listed by another source too (GB-64 dedupe): one card, a pointer to the other. */
  alsoAt?: { sourceId: string; sourceName: string; url: string }[];
};

export type CustomLandlordKind = "hyresvard" | "byggbolag" | "annat";

export type CustomLandlord = {
  id: string;
  name: string;
  websiteUrl: string;
  country: string;
  city: string;
  kind: CustomLandlordKind;
  confirmed: boolean;
  applyMode: "adapter" | "manual";
  createdAt: string;
};

export type SourceHealth = "ok" | "delayed";

export type Source = {
  id: string;
  name: string;
  kind: string;
  blurb: string;
  syncMin: number;
  health: SourceHealth;
  enabled: boolean;
  requiresBankId: boolean;
  automated?: boolean;
  passwordLogin?: boolean;
  canCreate?: boolean;
  acceptsCookie?: boolean;
  bindingApply?: boolean;
  messageApply?: boolean;
  loginUrl?: string;
  /** GB-53b: the landlord's own registration page (Blixtbo cannot create the account there). */
  signupUrl?: string;
  /** Landlord site for sources Blixtbo cannot connect. */
  siteUrl?: string;
  usernameLabel?: string;
  applicationLimit?: number | null;
  plusLimit?: number | null;
  plusPriceKr?: number | null;
  plusUrl?: string;
};

/** The server's one answer to "what is my account state at this landlord, and what do I do now?" (GB-52). */
export type AccountStep = {
  state: "none" | "working" | "connected" | "needs_step" | "failed";
  action: "none" | "wait" | "create" | "code" | "password" | "open" | "open_then_password" | "bankid" | "retry";
  status?: string;
  code?: string;
  title: string;
  body: string;
  url?: string;
  label?: string;
  job_id?: string;
};

export type Connection = {
  sourceId: string;
  status: "connected" | "none" | "pending" | "needs_user" | "needs_bankid";
  email?: string;
  detail?: string;
  connectedAt?: string;
  bankIdSession?: boolean;
  lastKeptAliveAt?: string | null;
  nextKeepaliveAt?: string | null;
  keepaliveState?: string | null;
  keepaliveCode?: string | null;
  keepaliveStrategy?: string | null;
  keepaliveNotice?: string | null;
  feeDueAt?: string | null;
  step?: AccountStep | null;
};

export type AppStatus = "skickad" | "visning" | "erbjuden" | "accepterad" | "avbojd" | "kontrakt" | "nekad" | "aterkallad";

export type WaitingSpot = {
  listingId: string;
  sourceId: string;
  savedAt: string;
};

export type Application = {
  id: string;
  listingId: string;
  status: AppStatus;
  appliedAt: string;
  eventAt: string;
  position: number;
  minutesAfterPublish: number;
  note: string;
  viewingAt?: string;
  viewingBooked?: boolean;
  respondBy?: string;
  contractStart?: string;
  depositKr?: number;
  nextSteps?: string[];
  affectsQueue?: boolean;
  /** GB-62: what really happened at the landlord. Absent = example account (or before GB-62). */
  delivery?: "queued" | "sent" | "waiting" | "not_sent" | "cancelled";
  deliveryNote?: string;
};

export type Queue = {
  id: string;
  sourceId: string;
  name: string;
  city: string;
  days: number | null;
  points: number | null;
  since: string;
  feeKr: number | null;
  feeDue: string | null;
  renewDue: string | null;
  lastRenewed?: string;
  nextRenewal?: string;
  block?: "fee" | "bankid" | null;
};

export type NoticeKind = "listing" | "status" | "fee" | "queue" | "system";

export type Notice = {
  id: string;
  kind: NoticeKind;
  title: string;
  body: string;
  at: string;
  read: boolean;
  href: string;
  deadlineAt?: string;
  actionLabel?: string;
  actionHref?: string;
  secondaryLabel?: string;
  secondaryHref?: string;
};

export type Billing = {
  plan: "free" | "premium";
  status: "free" | "active" | "paused" | "canceled";
  usedAutoApplies: number;
};

export type Prefs = {
  newListings: boolean;
  fees: boolean;
  status: boolean;
  keepQueues: boolean;
};

export type DirectoryUser = {
  id: string;
  name: string;
  email: string;
  city: string;
  completeness: number;
  applications: number;
  queues: number;
  queueWarning: boolean;
  joined: string;
  missing: string;
};

export type Push = {
  id: string;
  title: string;
  body: string;
  segment: string;
  sentAt: string;
  recipients: number;
};

export type QasaNote = {
  message: string;
  sent: boolean;
};

export type SavedFilter = { id: string; name: string; filters: Filters; savedAt: string };

export type Persisted = {
  version: 1;
  /** GB-56: named filter sets (sort included). Synced with the profile when signed in. */
  savedFilters?: SavedFilter[];
  user: User | null;
  qasaNotes: Record<string, QasaNote>;
  filters: Filters;
  connections: Record<string, Connection>;
  applications: Application[];
  waiting: WaitingSpot[];
  queues: Queue[];
  notifications: Notice[];
  dismissed: string[];
  listings: Listing[];
  sources: Source[];
  customLandlords: CustomLandlord[];
  pushes: Push[];
  directory: DirectoryUser[];
  prefs: Prefs;
  billing: Billing;
};
