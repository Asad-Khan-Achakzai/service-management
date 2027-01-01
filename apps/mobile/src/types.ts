export type Phone = { raw?: string | null; normalized?: string | null };

export type Place = {
  address?: string | null;
  coordinates?: number[] | null;
} | null;

export type CustomerSnapshot = {
  name?: string | null;
  phones?: Phone[] | null;
  isCreditCustomer?: boolean;
} | null;

export type Vehicle = {
  id: string;
  plate?: string | null;
  make?: string | null;
  model?: string | null;
} | null;

export type Pricing = {
  lines?: { label: string; amountMinor: number }[];
  grossMinor?: number;
  discountMinor?: number;
  taxMinor?: number;
  netMinor?: number;
};

export type Assignment = {
  id: string;
  driverId: string;
  state: string;
  offeredAt?: string;
  expiresAt?: string;
  respondedAt?: string | null;
  rejectReason?: string | null;
};

export type PaymentRow = {
  id: string;
  amountMinor: number;
  method: string;
  stage?: string;
  status?: string;
};

export type ServiceTypeSnapshot = {
  name?: string;
  code?: string;
  requirements?: {
    pickup?: boolean;
    destination?: boolean;
    vehicle?: boolean;
    photos?: boolean;
    equipmentTags?: string[];
  };
  reviewRequired?: boolean;
};

export type ServiceJob = {
  id: string;
  reference: string;
  status: string;
  version: number;
  title?: string | null;
  type?: ServiceTypeSnapshot | null;
  pricing?: Pricing;
  customer?: CustomerSnapshot;
  contactPhone?: Phone | null;
  location?: Place;
  destination?: Place;
  paymentStatus?: string;
  appliedMinor?: number;
  depositMinor?: number;
  currentDriverId?: string | null;
  currentAssignmentId?: string | null;
  notes?: string | null;
  notesFormat?: 'plain' | 'html' | null;
  notesPlain?: string | null;
  intakeAttachmentIds?: string[];
  intakeAttachments?: { id: string; mime?: string; size?: number; kind?: string | null; originalName?: string | null }[];
  completionAttachments?: { id: string; mime?: string; size?: number; kind?: string | null; originalName?: string | null }[];
  vehicle?: Vehicle;
  driver?: { id: string; name?: string | null } | null;
  assignments?: Assignment[];
  events?: { type: string; fromStatus?: string | null; toStatus?: string | null; at?: string; actorId?: string | null; clientEventId?: string | null; links?: string[] | null }[];
  payments?: PaymentRow[];
  photoAttachmentIds?: string[];
};

export type Policies = {
  requireAttendance?: boolean;
  requireSelfie?: boolean;
  requireGps?: boolean;
  offerTimeoutMinutes?: number;
  defaultTipCustody?: 'driver_retained' | 'company_held' | string;
  defaultMaxLiveServices?: number;
  duplicatePaymentWindowMinutes?: number;
  recogniseOn?: string;
  maxGpsAccuracyMeters?: number;
};

export type Workspace = {
  user: { id?: string; name: string; email: string | null; companyId?: string | null };
  company?: {
    id?: string | null;
    currency?: string | null;
    timezone?: string | null;
    settings?: { locale?: string | null } | null;
    tradingName?: string | null;
  } | null;
  permissions: string[];
  surfaces: string[];
  landing: string;
  roleName?: string | null;
  isOwnerRole?: boolean;
  hasDriverProfile: boolean;
  driverProfileId?: string | null;
  employeeId?: string | null;
  photoAttachmentId?: string | null;
  checkedIn: boolean;
  capabilities: {
    createService?: boolean;
    assign?: boolean;
    review?: boolean;
    discount?: boolean;
    recordPayment?: boolean;
    manageSettings?: boolean;
    team?: boolean;
    driverActions?: boolean;
  };
  policies?: Policies | null;
  timezone?: string | null;
  currency?: string | null;
};

export type ListMeta = { nextCursor?: string | null; hasMore?: boolean; limit?: number };

export type NotificationRow = {
  id: string;
  type: string;
  category?: string;
  priority?: string;
  title: string;
  body: string;
  link?: string | null;
  destination?: { kind: string; id?: string | null } | null;
  readAt?: string | null;
  createdAt?: string;
};

export type Candidate = {
  id: string;
  name?: string;
  photoAttachmentId?: string | null;
  eligible?: boolean;
  excludedReason?: string;
  explanation?: string;
  liveServiceCount?: number;
  checkedIn?: boolean;
  distanceKm?: number | null;
  distanceUnknown?: boolean;
  assignedToday?: number;
  assignmentsInWindow?: number;
  locationFresh?: boolean;
};
