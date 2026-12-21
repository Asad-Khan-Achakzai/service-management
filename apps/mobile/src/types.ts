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
  type?: ServiceTypeSnapshot;
  pricing?: Pricing;
  customer?: CustomerSnapshot;
  location?: Place;
  destination?: Place;
  paymentStatus?: string;
  appliedMinor?: number;
  depositMinor?: number;
  currentDriverId?: string | null;
  currentAssignmentId?: string | null;
  notes?: string | null;
  vehicle?: Vehicle;
  driver?: { id: string; name?: string | null } | null;
  assignments?: Assignment[];
  events?: { type: string; fromStatus?: string | null; toStatus?: string | null; at?: string }[];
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
  user: { id?: string; name: string; email: string | null };
  company?: {
    currency?: string | null;
    timezone?: string | null;
    settings?: { locale?: string | null } | null;
    tradingName?: string | null;
  } | null;
  permissions: string[];
  surfaces: string[];
  landing: string;
  hasDriverProfile: boolean;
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
  title: string;
  body: string;
  link?: string | null;
  readAt?: string | null;
  createdAt?: string;
};

export type Candidate = {
  id: string;
  name?: string;
  eligible?: boolean;
  excludedReason?: string;
  explanation?: string;
  liveServiceCount?: number;
  checkedIn?: boolean;
};
