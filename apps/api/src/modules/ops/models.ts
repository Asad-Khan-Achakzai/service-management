import { Schema, type Types } from 'mongoose';
import { tenantModel } from '../../core/db/tenant-plugin';

export interface EmployeeDoc {
  companyId: Types.ObjectId;
  code: string;
  name: string;
  phone?: string | null;
  phoneNormalized?: string | null;
  email?: string | null;
  designation?: string | null;
  department?: string | null;
  joiningDate?: Date | null;
  leavingDate?: Date | null;
  employmentStatus: string;
  userId?: Types.ObjectId | null;
  emergencyContact?: string | null;
  shiftAssignmentVersion: number;
  photoAttachmentId?: Types.ObjectId | null;
}
const employeeSchema = new Schema<EmployeeDoc>(
  {
    code: { type: String, required: true },
    name: { type: String, required: true },
    phone: { type: String, default: null },
    phoneNormalized: { type: String, default: null },
    email: { type: String, default: null },
    designation: { type: String, default: null },
    department: { type: String, default: null },
    joiningDate: { type: Date, default: null },
    leavingDate: { type: Date, default: null },
    employmentStatus: { type: String, required: true, default: 'active' },
    userId: { type: Schema.Types.ObjectId, default: null },
    emergencyContact: { type: String, default: null },
    shiftAssignmentVersion: { type: Number, required: true, default: 0 },
    photoAttachmentId: { type: Schema.Types.ObjectId, default: null }
  },
  { timestamps: true, collection: 'employees' }
);
employeeSchema.index({ companyId: 1, code: 1 }, { unique: true });
export const Employee = tenantModel<EmployeeDoc>('Employee', employeeSchema);

export interface DriverProfileDoc {
  companyId: Types.ObjectId;
  employeeId: Types.ObjectId;
  licenceNumber?: string | null;
  licenceClass?: string | null;
  licenceExpiry?: Date | null;
  assignedVehicleId?: Types.ObjectId | null;
  capabilityTags: string[];
  areaLabel?: string | null;
  dispatchable: boolean;
  maxLiveServices: number;
  liveServiceCount: number;
  lastAssignedAt?: Date | null;
  lastCompletedAt?: Date | null;
}
const driverSchema = new Schema<DriverProfileDoc>(
  {
    employeeId: { type: Schema.Types.ObjectId, required: true },
    licenceNumber: { type: String, default: null },
    licenceClass: { type: String, default: null },
    licenceExpiry: { type: Date, default: null },
    assignedVehicleId: { type: Schema.Types.ObjectId, default: null },
    capabilityTags: { type: [String], default: [] },
    areaLabel: { type: String, default: null },
    dispatchable: { type: Boolean, required: true, default: true },
    maxLiveServices: { type: Number, required: true, default: 1 },
    liveServiceCount: { type: Number, required: true, default: 0 },
    lastAssignedAt: { type: Date, default: null },
    lastCompletedAt: { type: Date, default: null }
  },
  { timestamps: true, collection: 'driver_profiles' }
);
driverSchema.index({ companyId: 1, employeeId: 1 }, { unique: true });
export const DriverProfile = tenantModel<DriverProfileDoc>('DriverProfile', driverSchema);

export interface CompensationDoc {
  companyId: Types.ObjectId;
  employeeId: Types.ObjectId;
  type: string;
  basisPoints: number;
  fixedMinor: number;
  salaryMinor: number;
  effectiveFrom: Date;
  effectiveTo?: Date | null;
}
const compensationSchema = new Schema<CompensationDoc>(
  {
    employeeId: { type: Schema.Types.ObjectId, required: true },
    type: { type: String, required: true },
    basisPoints: { type: Number, required: true, default: 0 },
    fixedMinor: { type: Number, required: true, default: 0 },
    salaryMinor: { type: Number, required: true, default: 0 },
    effectiveFrom: { type: Date, required: true },
    effectiveTo: { type: Date, default: null }
  },
  { timestamps: true, collection: 'compensation_agreements' }
);
compensationSchema.index({ companyId: 1, employeeId: 1, effectiveFrom: 1 });
export const CompensationAgreement = tenantModel<CompensationDoc>('CompensationAgreement', compensationSchema);

export interface RecordedDocumentDoc {
  companyId: Types.ObjectId;
  ownerType: string;
  ownerId: Types.ObjectId;
  documentType: string;
  number?: string | null;
  issuedOn?: Date | null;
  expiryDate?: Date | null;
  attachmentId?: Types.ObjectId | null;
}
const documentSchema = new Schema<RecordedDocumentDoc>(
  {
    ownerType: { type: String, required: true },
    ownerId: { type: Schema.Types.ObjectId, required: true },
    documentType: { type: String, required: true },
    number: { type: String, default: null },
    issuedOn: { type: Date, default: null },
    expiryDate: { type: Date, default: null },
    attachmentId: { type: Schema.Types.ObjectId, default: null }
  },
  { timestamps: true, collection: 'documents' }
);
documentSchema.index({ companyId: 1, expiryDate: 1 });
export const RecordedDocument = tenantModel<RecordedDocumentDoc>('RecordedDocument', documentSchema);

export interface CustomerDoc {
  companyId: Types.ObjectId;
  name: string;
  phones: { raw: string; normalized: string }[];
  email?: string | null;
  address?: string | null;
  isCreditCustomer: boolean;
  creditLimitMinor?: number | null;
  notes?: string | null;
}
const customerSchema = new Schema<CustomerDoc>(
  {
    name: { type: String, required: true },
    phones: { type: [{ raw: String, normalized: String }], default: [] },
    email: { type: String, default: null },
    address: { type: String, default: null },
    isCreditCustomer: { type: Boolean, required: true, default: false },
    creditLimitMinor: { type: Number, default: null },
    notes: { type: String, default: null }
  },
  { timestamps: true, collection: 'customers' }
);
customerSchema.index({ companyId: 1, 'phones.normalized': 1 });
export const Customer = tenantModel<CustomerDoc>('Customer', customerSchema);

export interface CustomerVehicleDoc {
  companyId: Types.ObjectId;
  customerId: Types.ObjectId;
  plate: string;
  make?: string | null;
  model?: string | null;
  year?: number | null;
  colour?: string | null;
  vin?: string | null;
  tyreSize?: string | null;
  notes?: string | null;
}
const customerVehicleSchema = new Schema<CustomerVehicleDoc>(
  {
    customerId: { type: Schema.Types.ObjectId, required: true },
    plate: { type: String, required: true },
    make: { type: String, default: null },
    model: { type: String, default: null },
    year: { type: Number, default: null },
    colour: { type: String, default: null },
    vin: { type: String, default: null },
    tyreSize: { type: String, default: null },
    notes: { type: String, default: null }
  },
  { timestamps: true, collection: 'customer_vehicles' }
);
customerVehicleSchema.index({ companyId: 1, plate: 1 }, { unique: true, name: 'company_plate_unique' });
export const CustomerVehicle = tenantModel<CustomerVehicleDoc>('CustomerVehicle', customerVehicleSchema);

export interface CategoryDoc {
  companyId: Types.ObjectId;
  name: string;
  sort: number;
  active: boolean;
}
const categorySchema = new Schema<CategoryDoc>(
  { name: { type: String, required: true }, sort: { type: Number, default: 0 }, active: { type: Boolean, default: true } },
  { timestamps: true, collection: 'service_categories' }
);
categorySchema.index({ companyId: 1, name: 1 }, { unique: true });
export const ServiceCategory = tenantModel<CategoryDoc>('ServiceCategory', categorySchema);

export interface ServiceTypeDoc {
  companyId: Types.ObjectId;
  categoryId: Types.ObjectId;
  name: string;
  code: string;
  active: boolean;
  currentVersionId?: Types.ObjectId | null;
}
const serviceTypeSchema = new Schema<ServiceTypeDoc>(
  {
    categoryId: { type: Schema.Types.ObjectId, required: true },
    name: { type: String, required: true },
    code: { type: String, required: true },
    active: { type: Boolean, default: true },
    currentVersionId: { type: Schema.Types.ObjectId, default: null }
  },
  { timestamps: true, collection: 'service_types' }
);
serviceTypeSchema.index({ companyId: 1, code: 1 }, { unique: true });
export const ServiceType = tenantModel<ServiceTypeDoc>('ServiceType', serviceTypeSchema);

export interface TypeVersionDoc {
  companyId: Types.ObjectId;
  serviceTypeId: Types.ObjectId;
  version: number;
  description?: string | null;
  pricing: { method: string; defaultChargeMinor: number; perKmMinor: number };
  expectedDurationMinutes: number;
  fields: { key: string; label: string; type: string; required: boolean; options: string[] }[];
  requirements: {
    pickup: boolean;
    destination: boolean;
    vehicle: boolean;
    photos: boolean;
    equipmentTags: string[];
  };
  reviewRequired: boolean;
  publishedAt: Date;
}
const versionSchema = new Schema<TypeVersionDoc>(
  {
    serviceTypeId: { type: Schema.Types.ObjectId, required: true },
    version: { type: Number, required: true },
    description: { type: String, default: null },
    pricing: {
      method: { type: String, required: true },
      defaultChargeMinor: { type: Number, required: true },
      perKmMinor: { type: Number, required: true, default: 0 }
    },
    expectedDurationMinutes: { type: Number, default: 60 },
    fields: { type: Schema.Types.Mixed, default: [] },
    requirements: { type: Schema.Types.Mixed, required: true },
    reviewRequired: { type: Boolean, required: true, default: true },
    publishedAt: { type: Date, required: true }
  },
  { timestamps: true, collection: 'service_type_versions' }
);
versionSchema.index({ companyId: 1, serviceTypeId: 1, version: 1 }, { unique: true });
export const ServiceTypeVersion = tenantModel<TypeVersionDoc>('ServiceTypeVersion', versionSchema);

export interface FleetVehicleDoc {
  companyId: Types.ObjectId;
  name: string;
  registration: string;
  make?: string | null;
  model?: string | null;
  year?: number | null;
  status: string;
  assignedDriverId?: Types.ObjectId | null;
  odometer?: number | null;
  capabilityTags: string[];
  version: number;
  photoAttachmentId?: Types.ObjectId | null;
}
const fleetSchema = new Schema<FleetVehicleDoc>(
  {
    name: { type: String, required: true },
    registration: { type: String, required: true },
    make: { type: String, default: null },
    model: { type: String, default: null },
    year: { type: Number, default: null },
    status: { type: String, required: true, default: 'operational' },
    assignedDriverId: { type: Schema.Types.ObjectId, default: null },
    odometer: { type: Number, default: null },
    capabilityTags: { type: [String], default: [] },
    version: { type: Number, required: true, default: 0 },
    photoAttachmentId: { type: Schema.Types.ObjectId, default: null }
  },
  { timestamps: true, collection: 'vehicles' }
);
fleetSchema.index({ companyId: 1, registration: 1 }, { unique: true });
export const FleetVehicle = tenantModel<FleetVehicleDoc>('FleetVehicle', fleetSchema);

export interface MaintenanceDoc {
  companyId: Types.ObjectId;
  vehicleId: Types.ObjectId;
  type: string;
  date: Date;
  odometer?: number | null;
  description: string;
  vendor?: string | null;
  costMinor: number;
  expenseId?: Types.ObjectId | null;
  nextDue?: Date | null;
}
const maintenanceSchema = new Schema<MaintenanceDoc>(
  {
    vehicleId: { type: Schema.Types.ObjectId, required: true },
    type: { type: String, required: true },
    date: { type: Date, required: true },
    odometer: { type: Number, default: null },
    description: { type: String, required: true },
    vendor: { type: String, default: null },
    costMinor: { type: Number, required: true, default: 0 },
    expenseId: { type: Schema.Types.ObjectId, default: null },
    nextDue: { type: Date, default: null }
  },
  { timestamps: true, collection: 'vehicle_maintenance' }
);
export const VehicleMaintenance = tenantModel<MaintenanceDoc>('VehicleMaintenance', maintenanceSchema);

export interface ShiftDoc {
  companyId: Types.ObjectId;
  name: string;
  startMinutes: number;
  endMinutes: number;
  graceMinutes: number;
  active: boolean;
  deactivatedEffectiveDate?: string | null;
}
const shiftSchema = new Schema<ShiftDoc>(
  {
    name: { type: String, required: true },
    startMinutes: { type: Number, required: true },
    endMinutes: { type: Number, required: true },
    graceMinutes: { type: Number, required: true, default: 10 },
    active: { type: Boolean, default: true },
    deactivatedEffectiveDate: { type: String, default: null }
  },
  { timestamps: true, collection: 'shifts' }
);
shiftSchema.index({ companyId: 1, name: 1 }, { unique: true });
export const Shift = tenantModel<ShiftDoc>('Shift', shiftSchema);

export interface ShiftRevisionDoc {
  companyId: Types.ObjectId;
  shiftId: Types.ObjectId;
  effectiveFrom: string;
  previous: { name: string; startMinutes: number; endMinutes: number; graceMinutes: number };
  next: { name: string; startMinutes: number; endMinutes: number; graceMinutes: number };
  changedBy: string;
  changedAt: Date;
}
const shiftRevisionSchema = new Schema<ShiftRevisionDoc>(
  {
    shiftId: { type: Schema.Types.ObjectId, required: true },
    effectiveFrom: { type: String, required: true },
    previous: { type: Schema.Types.Mixed, required: true },
    next: { type: Schema.Types.Mixed, required: true },
    changedBy: { type: String, required: true },
    changedAt: { type: Date, required: true }
  },
  { timestamps: true, collection: 'shift_revisions' }
);
shiftRevisionSchema.index({ companyId: 1, shiftId: 1, effectiveFrom: 1 });
export const ShiftRevision = tenantModel<ShiftRevisionDoc>('ShiftRevision', shiftRevisionSchema);

export interface EmployeeShiftAssignmentDoc {
  companyId: Types.ObjectId;
  employeeId: Types.ObjectId;
  shiftId: Types.ObjectId;
  workingDays: number[];
  effectiveFrom: string;
  effectiveTo?: string | null;
  assignedBy: string;
  endedBy?: string | null;
  endReason?: string | null;
  cancelled: boolean;
}
const employeeShiftAssignmentSchema = new Schema<EmployeeShiftAssignmentDoc>(
  {
    employeeId: { type: Schema.Types.ObjectId, required: true },
    shiftId: { type: Schema.Types.ObjectId, required: true },
    workingDays: { type: [Number], required: true },
    effectiveFrom: { type: String, required: true },
    effectiveTo: { type: String, default: null },
    assignedBy: { type: String, required: true },
    endedBy: { type: String, default: null },
    endReason: { type: String, default: null },
    cancelled: { type: Boolean, required: true, default: false }
  },
  { timestamps: true, collection: 'employee_shift_assignments' }
);
employeeShiftAssignmentSchema.index({ companyId: 1, employeeId: 1, effectiveFrom: 1 });
employeeShiftAssignmentSchema.index({ companyId: 1, shiftId: 1, effectiveFrom: 1 });
export const EmployeeShiftAssignment = tenantModel<EmployeeShiftAssignmentDoc>('EmployeeShiftAssignment', employeeShiftAssignmentSchema);

export interface ScheduleDoc {
  companyId: Types.ObjectId;
  employeeId: Types.ObjectId;
  date: string;
  shiftId: Types.ObjectId;
  shiftSnapshot: { name: string; startMinutes: number; endMinutes: number; graceMinutes: number };
}
const scheduleSchema = new Schema<ScheduleDoc>(
  {
    employeeId: { type: Schema.Types.ObjectId, required: true },
    date: { type: String, required: true },
    shiftId: { type: Schema.Types.ObjectId, required: true },
    shiftSnapshot: { type: Schema.Types.Mixed, required: true }
  },
  { timestamps: true, collection: 'schedule_entries' }
);
scheduleSchema.index({ companyId: 1, employeeId: 1, date: 1, shiftId: 1 }, { unique: true });
export const ScheduleEntry = tenantModel<ScheduleDoc>('ScheduleEntry', scheduleSchema);

export interface AttendanceDoc {
  companyId: Types.ObjectId;
  employeeId: Types.ObjectId;
  date: string;
  open: boolean;
  checkInAt: Date;
  checkInLocation?: { type: string; coordinates: number[] } | null;
  checkInAccuracy?: number | null;
  selfieAttachmentId?: Types.ObjectId | null;
  checkOutAt?: Date | null;
  lateMinutes: number;
  result: string;
  shiftId?: Types.ObjectId | null;
  shiftSnapshot?: { name: string; startMinutes: number; endMinutes: number; graceMinutes: number; scheduledStartAt?: Date; scheduledEndAt?: Date } | null;
  lifecycle: string;
  punctuality: string;
  departure: string;
  hoursStatus: string;
  earlyMinutes: number;
  earlyLeaveMinutes: number;
  extraMinutes: number;
  workedMinutes?: number | null;
  scheduledEndAt?: Date | null;
  autoClosedAt?: Date | null;
  closeReason?: string | null;
  missingCheckoutNotifiedAt?: Date | null;
}
const attendanceSchema = new Schema<AttendanceDoc>(
  {
    employeeId: { type: Schema.Types.ObjectId, required: true },
    date: { type: String, required: true },
    open: { type: Boolean, required: true, default: true },
    checkInAt: { type: Date, required: true },
    checkInLocation: { type: Schema.Types.Mixed, default: null },
    checkInAccuracy: { type: Number, default: null },
    selfieAttachmentId: { type: Schema.Types.ObjectId, default: null },
    checkOutAt: { type: Date, default: null },
    lateMinutes: { type: Number, required: true, default: 0 },
    result: { type: String, required: true, default: 'open' },
    shiftId: { type: Schema.Types.ObjectId, default: null },
    shiftSnapshot: { type: Schema.Types.Mixed, default: null },
    lifecycle: { type: String, required: true, default: 'open' },
    punctuality: { type: String, required: true, default: 'on_time' },
    departure: { type: String, required: true, default: 'none' },
    hoursStatus: { type: String, required: true, default: 'unconfirmed' },
    earlyMinutes: { type: Number, required: true, default: 0 },
    earlyLeaveMinutes: { type: Number, required: true, default: 0 },
    extraMinutes: { type: Number, required: true, default: 0 },
    workedMinutes: { type: Number, default: null },
    scheduledEndAt: { type: Date, default: null },
    autoClosedAt: { type: Date, default: null },
    closeReason: { type: String, default: null },
    missingCheckoutNotifiedAt: { type: Date, default: null }
  },
  { timestamps: true, collection: 'attendance_sessions' }
);
attendanceSchema.index({ companyId: 1, employeeId: 1 }, { unique: true, partialFilterExpression: { open: true } });
export const AttendanceSession = tenantModel<AttendanceDoc>('AttendanceSession', attendanceSchema);

export interface AttendanceEventDoc {
  companyId: Types.ObjectId;
  sessionId?: Types.ObjectId | null;
  employeeId: Types.ObjectId;
  type: string;
  at: Date;
  actor: string;
  payload: Record<string, unknown>;
}
const attendanceEventSchema = new Schema<AttendanceEventDoc>(
  {
    sessionId: { type: Schema.Types.ObjectId, default: null },
    employeeId: { type: Schema.Types.ObjectId, required: true },
    type: { type: String, required: true },
    at: { type: Date, required: true },
    actor: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, default: {} }
  },
  { timestamps: true, collection: 'attendance_events' }
);
attendanceEventSchema.index({ companyId: 1, sessionId: 1, type: 1 });
export const AttendanceEvent = tenantModel<AttendanceEventDoc>('AttendanceEvent', attendanceEventSchema);

export interface AttendanceCorrectionDoc {
  companyId: Types.ObjectId;
  sessionId: Types.ObjectId;
  employeeId: Types.ObjectId;
  requestedCheckOutAt: Date;
  reason: string;
  status: string;
  requestedBy: string;
  decidedBy?: string | null;
  decidedAt?: Date | null;
  previous: Record<string, unknown>;
  attachmentIds?: Types.ObjectId[];
  createdAt?: Date;
}
const correctionSchema = new Schema<AttendanceCorrectionDoc>(
  {
    sessionId: { type: Schema.Types.ObjectId, required: true },
    employeeId: { type: Schema.Types.ObjectId, required: true },
    requestedCheckOutAt: { type: Date, required: true },
    reason: { type: String, required: true },
    status: { type: String, required: true, default: 'pending' },
    requestedBy: { type: String, required: true },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    previous: { type: Schema.Types.Mixed, default: {} },
    attachmentIds: { type: [Schema.Types.ObjectId], default: [] }
  },
  { timestamps: true, collection: 'attendance_corrections' }
);
correctionSchema.index({ companyId: 1, sessionId: 1, status: 1 });
export const AttendanceCorrection = tenantModel<AttendanceCorrectionDoc>('AttendanceCorrection', correctionSchema);

export interface ExceptionalCheckInDoc {
  companyId: Types.ObjectId;
  employeeId: Types.ObjectId;
  reason: string;
  selfieAttachmentId: Types.ObjectId;
  lat?: number | null;
  lng?: number | null;
  accuracy?: number | null;
  status: string;
  requestedBy: string;
  decidedBy?: string | null;
  decidedAt?: Date | null;
  sessionId?: Types.ObjectId | null;
  createdAt?: Date;
}
const exceptionalSchema = new Schema<ExceptionalCheckInDoc>(
  {
    employeeId: { type: Schema.Types.ObjectId, required: true },
    reason: { type: String, required: true },
    selfieAttachmentId: { type: Schema.Types.ObjectId, required: true },
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
    accuracy: { type: Number, default: null },
    status: { type: String, required: true, default: 'pending' },
    requestedBy: { type: String, required: true },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    sessionId: { type: Schema.Types.ObjectId, default: null }
  },
  { timestamps: true, collection: 'exceptional_checkins' }
);
export const ExceptionalCheckIn = tenantModel<ExceptionalCheckInDoc>('ExceptionalCheckIn', exceptionalSchema);

export interface OperationalAuthorizationDoc {
  companyId: Types.ObjectId;
  employeeId: Types.ObjectId;
  reason: string;
  startsAt: Date;
  expiresAt: Date;
  createdBy: string;
  revokedAt?: Date | null;
  revokedBy?: string | null;
  createdAt?: Date;
}
const operationalSchema = new Schema<OperationalAuthorizationDoc>(
  {
    employeeId: { type: Schema.Types.ObjectId, required: true },
    reason: { type: String, required: true },
    startsAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    createdBy: { type: String, required: true },
    revokedAt: { type: Date, default: null },
    revokedBy: { type: String, default: null }
  },
  { timestamps: true, collection: 'operational_authorizations' }
);
operationalSchema.index({ companyId: 1, employeeId: 1, expiresAt: 1 });
export const OperationalAuthorization = tenantModel<OperationalAuthorizationDoc>('OperationalAuthorization', operationalSchema);

export interface LeaveDoc {
  companyId: Types.ObjectId;
  employeeId: Types.ObjectId;
  type: string;
  from: string;
  to: string;
  reason?: string | null;
  status: string;
  decidedBy?: string | null;
  decidedAt?: Date | null;
  attachmentIds?: Types.ObjectId[];
  createdAt?: Date;
}
const leaveSchema = new Schema<LeaveDoc>(
  {
    employeeId: { type: Schema.Types.ObjectId, required: true },
    type: { type: String, required: true },
    from: { type: String, required: true },
    to: { type: String, required: true },
    reason: { type: String, default: null },
    status: { type: String, required: true, default: 'pending' },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    attachmentIds: { type: [Schema.Types.ObjectId], default: [] }
  },
  { timestamps: true, collection: 'leave_requests' }
);
export const LeaveRequest = tenantModel<LeaveDoc>('LeaveRequest', leaveSchema);

export interface LiveStateDoc {
  companyId: Types.ObjectId;
  driverId: Types.ObjectId;
  lastHeartbeatAt?: Date | null;
  attendanceSessionId?: Types.ObjectId | null;
  trackingSessionId?: Types.ObjectId | null;
  trackingMode: string;
  activeServiceIds: Types.ObjectId[];
  onBreak: boolean;
  workState: string;
  currentServiceId?: Types.ObjectId | null;
  location?: {
    type: string;
    coordinates: number[];
    accuracy?: number | null;
    recordedAt?: Date;
    receivedAt?: Date;
    heading?: number | null;
    speed?: number | null;
  } | null;
  deviceId?: string | null;
  deviceHealth?: string | null;
  serverHealth?: string | null;
}
const liveSchema = new Schema<LiveStateDoc>(
  {
    driverId: { type: Schema.Types.ObjectId, required: true },
    lastHeartbeatAt: { type: Date, default: null },
    attendanceSessionId: { type: Schema.Types.ObjectId, default: null },
    trackingSessionId: { type: Schema.Types.ObjectId, default: null },
    trackingMode: { type: String, required: true, default: 'off' },
    activeServiceIds: { type: [Schema.Types.ObjectId], default: [] },
    onBreak: { type: Boolean, default: false },
    workState: { type: String, required: true, default: 'none' },
    currentServiceId: { type: Schema.Types.ObjectId, default: null },
    location: { type: Schema.Types.Mixed, default: null },
    deviceId: { type: String, default: null },
    deviceHealth: { type: String, default: null },
    serverHealth: { type: String, default: null }
  },
  { timestamps: true, collection: 'driver_live_state' }
);
liveSchema.index({ companyId: 1, driverId: 1 }, { unique: true });
liveSchema.index({ companyId: 1, trackingMode: 1, lastHeartbeatAt: -1 });
export const DriverLiveState = tenantModel<LiveStateDoc>('DriverLiveState', liveSchema);

export interface TrackingMembershipInterval {
  serviceId: Types.ObjectId;
  startedAt: Date;
  endedAt?: Date | null;
}

export interface TrackingInterruption {
  reason: string;
  startedAt: Date;
  endedAt?: Date | null;
}

export interface DriverTrackingSessionDoc {
  companyId: Types.ObjectId;
  driverId: Types.ObjectId;
  startedAt: Date;
  endedAt?: Date | null;
  open: boolean;
  activeServiceIds: Types.ObjectId[];
  membershipIntervals: TrackingMembershipInterval[];
  interruptions: TrackingInterruption[];
  deviceId?: string | null;
}
const trackingSessionSchema = new Schema<DriverTrackingSessionDoc>(
  {
    driverId: { type: Schema.Types.ObjectId, required: true },
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    open: { type: Boolean, required: true, default: true },
    activeServiceIds: { type: [Schema.Types.ObjectId], default: [] },
    membershipIntervals: { type: Schema.Types.Mixed, default: [] },
    interruptions: { type: Schema.Types.Mixed, default: [] },
    deviceId: { type: String, default: null }
  },
  { timestamps: true, collection: 'driver_tracking_sessions' }
);
trackingSessionSchema.index({ companyId: 1, driverId: 1 }, { unique: true, partialFilterExpression: { open: true } });
trackingSessionSchema.index({ companyId: 1, driverId: 1, startedAt: -1 });
export const DriverTrackingSession = tenantModel<DriverTrackingSessionDoc>('DriverTrackingSession', trackingSessionSchema);

export interface LocationHistoryDoc {
  companyId: Types.ObjectId;
  driverId: Types.ObjectId;
  trackingSessionId?: Types.ObjectId | null;
  serviceIds: Types.ObjectId[];
  coordinates: number[];
  accuracy?: number | null;
  heading?: number | null;
  speed?: number | null;
  recordedAt: Date;
  receivedAt?: Date | null;
  sequence?: number | null;
  clientPointId?: string | null;
  source?: string | null;
  usableForLive: boolean;
  qualityFlag: string;
}
const historySchema = new Schema<LocationHistoryDoc>(
  {
    driverId: { type: Schema.Types.ObjectId, required: true },
    trackingSessionId: { type: Schema.Types.ObjectId, default: null },
    serviceIds: { type: [Schema.Types.ObjectId], default: [] },
    coordinates: { type: [Number], required: true },
    accuracy: { type: Number, default: null },
    heading: { type: Number, default: null },
    speed: { type: Number, default: null },
    recordedAt: { type: Date, required: true },
    receivedAt: { type: Date, default: null },
    sequence: { type: Number, default: null },
    clientPointId: { type: String, default: null },
    source: { type: String, default: null },
    usableForLive: { type: Boolean, required: true, default: false },
    qualityFlag: { type: String, required: true, default: 'ok' }
  },
  { timestamps: true, collection: 'driver_location_history' }
);
historySchema.index({ companyId: 1, driverId: 1, recordedAt: -1 });
historySchema.index({ companyId: 1, serviceIds: 1, recordedAt: 1 });
historySchema.index({ companyId: 1, trackingSessionId: 1, sequence: 1 });
historySchema.index(
  { companyId: 1, driverId: 1, clientPointId: 1 },
  { unique: true, partialFilterExpression: { clientPointId: { $type: 'string' } } }
);
export const LocationHistory = tenantModel<LocationHistoryDoc>('LocationHistory', historySchema);

export interface ServiceDoc {
  companyId: Types.ObjectId;
  reference: string;
  status: string;
  version: number;
  title?: string | null;
  serviceTypeId?: Types.ObjectId | null;
  typeVersionId?: Types.ObjectId | null;
  typeSnapshot?: Record<string, unknown> | null;
  customerId?: Types.ObjectId | null;
  customerVehicleId?: Types.ObjectId | null;
  customerSnapshot?: Record<string, unknown> | null;
  contactPhone?: { raw?: string | null; normalized?: string | null } | null;
  location?: { address?: string; type?: string; coordinates?: number[] } | null;
  destination?: { address?: string; type?: string; coordinates?: number[] } | null;
  distanceKm?: number | null;
  attributes: Record<string, unknown>;
  pricingSnapshot: { lines: unknown[]; grossMinor: number; discountMinor: number; taxMinor: number; netMinor: number; source?: string; priceEntered?: boolean };
  notes?: string | null;
  notesFormat?: 'plain' | 'html' | null;
  notesPlain?: string | null;
  intakeAttachmentIds: Types.ObjectId[];
  intakeIdempotencyKey?: string | null;
  paymentStatus: string;
  recognisedMinor: number;
  appliedMinor: number;
  depositMinor: number;
  refundedMinor: number;
  operationalCompletedAt?: Date | null;
  verifiedAt?: Date | null;
  revenueRecognisedAt?: Date | null;
  recognitionSeq: number;
  currentAssignmentId?: Types.ObjectId | null;
  currentDriverId?: Types.ObjectId | null;
  cancelReason?: string | null;
  photoAttachmentIds: Types.ObjectId[];
  civilDate: string;
}
const serviceSchema = new Schema<ServiceDoc>(
  {
    reference: { type: String, required: true },
    status: { type: String, required: true },
    version: { type: Number, required: true, default: 0 },
    title: { type: String, default: null },
    serviceTypeId: { type: Schema.Types.ObjectId, default: null },
    typeVersionId: { type: Schema.Types.ObjectId, default: null },
    typeSnapshot: { type: Schema.Types.Mixed, default: null },
    customerId: { type: Schema.Types.ObjectId, default: null },
    customerVehicleId: { type: Schema.Types.ObjectId, default: null },
    customerSnapshot: { type: Schema.Types.Mixed, default: null },
    contactPhone: { type: Schema.Types.Mixed, default: null },
    location: { type: Schema.Types.Mixed, default: null },
    destination: { type: Schema.Types.Mixed, default: null },
    distanceKm: { type: Number, default: null },
    attributes: { type: Schema.Types.Mixed, default: {} },
    pricingSnapshot: { type: Schema.Types.Mixed, required: true },
    notes: { type: String, default: null },
    notesFormat: { type: String, default: null },
    notesPlain: { type: String, default: null },
    intakeAttachmentIds: { type: [Schema.Types.ObjectId], default: [] },
    intakeIdempotencyKey: { type: String, default: null },
    paymentStatus: { type: String, required: true, default: 'unpaid' },
    recognisedMinor: { type: Number, required: true, default: 0 },
    appliedMinor: { type: Number, required: true, default: 0 },
    depositMinor: { type: Number, required: true, default: 0 },
    refundedMinor: { type: Number, required: true, default: 0 },
    operationalCompletedAt: { type: Date, default: null },
    verifiedAt: { type: Date, default: null },
    revenueRecognisedAt: { type: Date, default: null },
    recognitionSeq: { type: Number, required: true, default: 1 },
    currentAssignmentId: { type: Schema.Types.ObjectId, default: null },
    currentDriverId: { type: Schema.Types.ObjectId, default: null },
    cancelReason: { type: String, default: null },
    photoAttachmentIds: { type: [Schema.Types.ObjectId], default: [] },
    civilDate: { type: String, required: true }
  },
  { timestamps: true, collection: 'services' }
);
serviceSchema.index({ companyId: 1, reference: 1 }, { unique: true });
serviceSchema.index({ companyId: 1, status: 1, createdAt: -1 });
serviceSchema.index(
  { companyId: 1, intakeIdempotencyKey: 1 },
  { unique: true, partialFilterExpression: { intakeIdempotencyKey: { $type: 'string' } } }
);
export const ServiceJob = tenantModel<ServiceDoc>('ServiceJob', serviceSchema);

export interface AssignmentDoc {
  companyId: Types.ObjectId;
  serviceId: Types.ObjectId;
  driverId: Types.ObjectId;
  role: string;
  state: string;
  offeredAt: Date;
  expiresAt: Date;
  respondedAt?: Date | null;
  rejectReason?: string | null;
  recommendation?: Record<string, unknown> | null;
  overrideReason?: string | null;
  /** Why an offer or job ended without a driver answer: expired, cancelled, reassigned, driver_unavailable. */
  closeReason?: string | null;
  assignedBy: string;
}
const assignmentSchema = new Schema<AssignmentDoc>(
  {
    serviceId: { type: Schema.Types.ObjectId, required: true },
    driverId: { type: Schema.Types.ObjectId, required: true },
    role: { type: String, required: true, default: 'primary' },
    state: { type: String, required: true },
    offeredAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    respondedAt: { type: Date, default: null },
    rejectReason: { type: String, default: null },
    recommendation: { type: Schema.Types.Mixed, default: null },
    overrideReason: { type: String, default: null },
    closeReason: { type: String, default: null },
    assignedBy: { type: String, required: true }
  },
  { timestamps: true, collection: 'service_assignments' }
);
assignmentSchema.index(
  { companyId: 1, serviceId: 1 },
  { unique: true, partialFilterExpression: { role: 'primary', state: { $in: ['offered', 'accepted'] } } }
);
export const ServiceAssignment = tenantModel<AssignmentDoc>('ServiceAssignment', assignmentSchema);

export interface ServiceEventDoc {
  companyId: Types.ObjectId;
  serviceId: Types.ObjectId;
  type: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  actorId: string;
  at: Date;
  payload?: Record<string, unknown> | null;
  links?: string[];
  clientEventId?: string | null;
}
const eventSchema = new Schema<ServiceEventDoc>(
  {
    serviceId: { type: Schema.Types.ObjectId, required: true },
    type: { type: String, required: true },
    fromStatus: { type: String, default: null },
    toStatus: { type: String, default: null },
    actorId: { type: String, required: true },
    at: { type: Date, required: true },
    payload: { type: Schema.Types.Mixed, default: null },
    links: { type: [String], default: [] },
    clientEventId: { type: String, default: null }
  },
  { timestamps: false, collection: 'service_events' }
);
eventSchema.index({ companyId: 1, serviceId: 1, at: 1 });
export const ServiceEvent = tenantModel<ServiceEventDoc>('ServiceEvent', eventSchema);

export interface LedgerAccountDoc {
  companyId: Types.ObjectId;
  code: string;
  name: string;
  type: string;
  isSystem: boolean;
  isMoneyAccount: boolean;
  active: boolean;
}
const accountSchema = new Schema<LedgerAccountDoc>(
  {
    code: { type: String, required: true },
    name: { type: String, required: true },
    type: { type: String, required: true },
    isSystem: { type: Boolean, required: true, default: false },
    isMoneyAccount: { type: Boolean, required: true, default: false },
    active: { type: Boolean, required: true, default: true }
  },
  { timestamps: true, collection: 'ledger_accounts' }
);
accountSchema.index({ companyId: 1, code: 1 }, { unique: true });
export const LedgerAccount = tenantModel<LedgerAccountDoc>('LedgerAccount', accountSchema);

export interface JournalDoc {
  companyId: Types.ObjectId;
  number: string;
  date: string;
  period: string;
  module: string;
  sourceType: string;
  sourceId: string;
  postingKey: string;
  reversalOf?: Types.ObjectId | null;
  description: string;
  totalMinor: number;
  postedBy: string;
}
const journalSchema = new Schema<JournalDoc>(
  {
    number: { type: String, required: true },
    date: { type: String, required: true },
    period: { type: String, required: true },
    module: { type: String, required: true },
    sourceType: { type: String, required: true },
    sourceId: { type: String, required: true },
    postingKey: { type: String, required: true },
    reversalOf: { type: Schema.Types.ObjectId, default: null },
    description: { type: String, required: true },
    totalMinor: { type: Number, required: true },
    postedBy: { type: String, required: true }
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'journal_entries' }
);
journalSchema.index({ companyId: 1, postingKey: 1 }, { unique: true });
journalSchema.index({ companyId: 1, number: 1 }, { unique: true });
export const JournalEntry = tenantModel<JournalDoc>('JournalEntry', journalSchema);

export interface JournalLineDoc {
  companyId: Types.ObjectId;
  journalId: Types.ObjectId;
  accountId: Types.ObjectId;
  accountCode: string;
  direction: 'debit' | 'credit';
  amountMinor: number;
  date: string;
  partyType?: string | null;
  partyId?: string | null;
  serviceId?: string | null;
  memo?: string | null;
}
const lineSchema = new Schema<JournalLineDoc>(
  {
    journalId: { type: Schema.Types.ObjectId, required: true },
    accountId: { type: Schema.Types.ObjectId, required: true },
    accountCode: { type: String, required: true },
    direction: { type: String, required: true },
    amountMinor: { type: Number, required: true },
    date: { type: String, required: true },
    partyType: { type: String, default: null },
    partyId: { type: String, default: null },
    serviceId: { type: String, default: null },
    memo: { type: String, default: null }
  },
  { timestamps: false, collection: 'journal_lines' }
);
lineSchema.index({ companyId: 1, accountId: 1, date: 1 });
lineSchema.index({ companyId: 1, journalId: 1 });
export const JournalLine = tenantModel<JournalLineDoc>('JournalLine', lineSchema);

export interface FiscalPeriodDoc {
  companyId: Types.ObjectId;
  period: string;
  status: string;
  postingCount: number;
  lockedAt?: Date | null;
}
const periodSchema = new Schema<FiscalPeriodDoc>(
  {
    period: { type: String, required: true },
    status: { type: String, required: true, default: 'open' },
    postingCount: { type: Number, required: true, default: 0 },
    lockedAt: { type: Date, default: null }
  },
  { timestamps: true, collection: 'fiscal_periods' }
);
periodSchema.index({ companyId: 1, period: 1 }, { unique: true });
export const FiscalPeriod = tenantModel<FiscalPeriodDoc>('FiscalPeriod', periodSchema);

export interface PaymentDoc {
  companyId: Types.ObjectId;
  number: string;
  serviceId?: Types.ObjectId | null;
  customerId?: Types.ObjectId | null;
  kind: string;
  amountMinor: number;
  method: string;
  receiverType: string;
  receiverId: string;
  stage: string;
  journalId?: Types.ObjectId | null;
  sourceKey?: string | null;
  status: string;
  occurredAt: Date;
}
const paymentSchema = new Schema<PaymentDoc>(
  {
    number: { type: String, required: true },
    serviceId: { type: Schema.Types.ObjectId, default: null },
    customerId: { type: Schema.Types.ObjectId, default: null },
    kind: { type: String, required: true },
    amountMinor: { type: Number, required: true },
    method: { type: String, required: true },
    receiverType: { type: String, required: true },
    receiverId: { type: String, required: true },
    stage: { type: String, required: true },
    journalId: { type: Schema.Types.ObjectId, default: null },
    sourceKey: { type: String, default: null },
    status: { type: String, required: true, default: 'posted' },
    occurredAt: { type: Date, required: true }
  },
  { timestamps: true, collection: 'payments' }
);
paymentSchema.index({ companyId: 1, sourceKey: 1 }, { unique: true, partialFilterExpression: { sourceKey: { $type: 'string' } } });
export const Payment = tenantModel<PaymentDoc>('Payment', paymentSchema);

export interface TipDoc {
  companyId: Types.ObjectId;
  serviceId: Types.ObjectId;
  driverId: Types.ObjectId;
  amountMinor: number;
  custody: string;
  status: string;
  sourceKey?: string | null;
  journalId?: Types.ObjectId | null;
}
const tipSchema = new Schema<TipDoc>(
  {
    serviceId: { type: Schema.Types.ObjectId, required: true },
    driverId: { type: Schema.Types.ObjectId, required: true },
    amountMinor: { type: Number, required: true },
    custody: { type: String, required: true },
    status: { type: String, required: true },
    sourceKey: { type: String, default: null },
    journalId: { type: Schema.Types.ObjectId, default: null }
  },
  { timestamps: true, collection: 'tips' }
);
tipSchema.index({ companyId: 1, sourceKey: 1 }, { unique: true, partialFilterExpression: { sourceKey: { $type: 'string' } } });
export const Tip = tenantModel<TipDoc>('Tip', tipSchema);

export interface CommissionDoc {
  companyId: Types.ObjectId;
  serviceId: Types.ObjectId;
  driverId: Types.ObjectId;
  agreementId?: Types.ObjectId | null;
  termsSnapshot: Record<string, unknown>;
  baseMinor: number;
  amountMinor: number;
  recognitionSeq: number;
  status: string;
  journalId?: Types.ObjectId | null;
}
const commissionSchema = new Schema<CommissionDoc>(
  {
    serviceId: { type: Schema.Types.ObjectId, required: true },
    driverId: { type: Schema.Types.ObjectId, required: true },
    agreementId: { type: Schema.Types.ObjectId, default: null },
    termsSnapshot: { type: Schema.Types.Mixed, required: true },
    baseMinor: { type: Number, required: true },
    amountMinor: { type: Number, required: true },
    recognitionSeq: { type: Number, required: true },
    status: { type: String, required: true, default: 'accrued' },
    journalId: { type: Schema.Types.ObjectId, default: null }
  },
  { timestamps: true, collection: 'commission_entries' }
);
commissionSchema.index({ companyId: 1, serviceId: 1, driverId: 1, recognitionSeq: 1 }, { unique: true });
export const CommissionEntry = tenantModel<CommissionDoc>('CommissionEntry', commissionSchema);

export interface OpenItemDoc {
  companyId: Types.ObjectId;
  driverId: Types.ObjectId;
  kind: string;
  direction: string;
  sourceType: string;
  sourceId: string;
  serviceId?: Types.ObjectId | null;
  amountMinor: number;
  settledMinor: number;
  reservedMinor: number;
  status: string;
  date: string;
}
const openItemSchema = new Schema<OpenItemDoc>(
  {
    driverId: { type: Schema.Types.ObjectId, required: true },
    kind: { type: String, required: true },
    direction: { type: String, required: true },
    sourceType: { type: String, required: true },
    sourceId: { type: String, required: true },
    serviceId: { type: Schema.Types.ObjectId, default: null },
    amountMinor: { type: Number, required: true },
    settledMinor: { type: Number, required: true, default: 0 },
    reservedMinor: { type: Number, required: true, default: 0 },
    status: { type: String, required: true, default: 'open' },
    date: { type: String, required: true }
  },
  { timestamps: true, collection: 'driver_open_items' }
);
openItemSchema.index({ companyId: 1, kind: 1, sourceType: 1, sourceId: 1 }, { unique: true });
export const DriverOpenItem = tenantModel<OpenItemDoc>('DriverOpenItem', openItemSchema);

export interface ExpenseCategoryDoc {
  companyId: Types.ObjectId;
  name: string;
  ledgerCode: string;
  active: boolean;
}
const expenseCategorySchema = new Schema<ExpenseCategoryDoc>(
  {
    name: { type: String, required: true },
    ledgerCode: { type: String, required: true },
    active: { type: Boolean, default: true }
  },
  { timestamps: true, collection: 'expense_categories' }
);
export const ExpenseCategory = tenantModel<ExpenseCategoryDoc>('ExpenseCategory', expenseCategorySchema);

export interface ExpenseDoc {
  companyId: Types.ObjectId;
  number: string;
  categoryId: Types.ObjectId;
  amountMinor: number;
  date: string;
  paidBy: string;
  description: string;
  serviceId?: Types.ObjectId | null;
  driverId?: Types.ObjectId | null;
  status: string;
  sourceKey?: string | null;
  journalId?: Types.ObjectId | null;
  submittedBy?: string | null;
  receiptAttachmentIds?: Types.ObjectId[];
}
const expenseSchema = new Schema<ExpenseDoc>(
  {
    number: { type: String, required: true },
    categoryId: { type: Schema.Types.ObjectId, required: true },
    amountMinor: { type: Number, required: true },
    date: { type: String, required: true },
    paidBy: { type: String, required: true },
    description: { type: String, required: true },
    serviceId: { type: Schema.Types.ObjectId, default: null },
    driverId: { type: Schema.Types.ObjectId, default: null },
    status: { type: String, required: true },
    sourceKey: { type: String, default: null },
    journalId: { type: Schema.Types.ObjectId, default: null },
    submittedBy: { type: String, default: null },
    receiptAttachmentIds: { type: [Schema.Types.ObjectId], default: [] }
  },
  { timestamps: true, collection: 'expenses' }
);
expenseSchema.index({ companyId: 1, sourceKey: 1 }, { unique: true, partialFilterExpression: { sourceKey: { $type: 'string' } } });
export const Expense = tenantModel<ExpenseDoc>('Expense', expenseSchema);

export interface SupplierDoc {
  companyId: Types.ObjectId;
  name: string;
  phone?: string | null;
  notes?: string | null;
  active: boolean;
}
const supplierSchema = new Schema<SupplierDoc>(
  {
    name: { type: String, required: true },
    phone: { type: String, default: null },
    notes: { type: String, default: null },
    active: { type: Boolean, default: true }
  },
  { timestamps: true, collection: 'suppliers' }
);
export const Supplier = tenantModel<SupplierDoc>('Supplier', supplierSchema);

export interface SettlementDoc {
  companyId: Types.ObjectId;
  number: string;
  type: string;
  driverId: Types.ObjectId;
  lines: { openItemId: string; appliedMinor: number }[];
  netMinor: number;
  direction: string;
  status: string;
  journalId?: Types.ObjectId | null;
  version: number;
  submittedBy?: string | null;
}
const settlementSchema = new Schema<SettlementDoc>(
  {
    number: { type: String, required: true },
    type: { type: String, required: true },
    driverId: { type: Schema.Types.ObjectId, required: true },
    lines: { type: Schema.Types.Mixed, default: [] },
    netMinor: { type: Number, required: true },
    direction: { type: String, required: true },
    status: { type: String, required: true },
    journalId: { type: Schema.Types.ObjectId, default: null },
    version: { type: Number, required: true, default: 0 },
    submittedBy: { type: String, default: null }
  },
  { timestamps: true, collection: 'driver_settlements' }
);
export const DriverSettlement = tenantModel<SettlementDoc>('DriverSettlement', settlementSchema);

export interface PartnerDoc {
  companyId: Types.ObjectId;
  name: string;
  basisPoints: number;
  carriedLossMinor: number;
  active: boolean;
}
const partnerSchema = new Schema<PartnerDoc>(
  {
    name: { type: String, required: true },
    basisPoints: { type: Number, required: true, default: 200 },
    carriedLossMinor: { type: Number, required: true, default: 0 },
    active: { type: Boolean, default: true }
  },
  { timestamps: true, collection: 'partners' }
);
export const Partner = tenantModel<PartnerDoc>('Partner', partnerSchema);

export interface ProfitShareDoc {
  companyId: Types.ObjectId;
  partnerId: Types.ObjectId;
  period: string;
  inputs: Record<string, unknown>;
  baseMinor: number;
  amountMinor: number;
  status: string;
  journalId?: Types.ObjectId | null;
}
const shareSchema = new Schema<ProfitShareDoc>(
  {
    partnerId: { type: Schema.Types.ObjectId, required: true },
    period: { type: String, required: true },
    inputs: { type: Schema.Types.Mixed, required: true },
    baseMinor: { type: Number, required: true },
    amountMinor: { type: Number, required: true },
    status: { type: String, required: true },
    journalId: { type: Schema.Types.ObjectId, default: null }
  },
  { timestamps: true, collection: 'profit_share_statements' }
);
shareSchema.index({ companyId: 1, partnerId: 1, period: 1 }, { unique: true });
export const ProfitShareStatement = tenantModel<ProfitShareDoc>('ProfitShareStatement', shareSchema);

export interface AssetCategoryDoc {
  companyId: Types.ObjectId;
  name: string;
  trackingMode: string;
}
const assetCategorySchema = new Schema<AssetCategoryDoc>(
  { name: { type: String, required: true }, trackingMode: { type: String, required: true, default: 'serialised' } },
  { timestamps: true, collection: 'asset_categories' }
);
export const AssetCategory = tenantModel<AssetCategoryDoc>('AssetCategory', assetCategorySchema);

export interface AssetDoc {
  companyId: Types.ObjectId;
  categoryId: Types.ObjectId;
  tag: string;
  name: string;
  status: string;
  holderType?: string | null;
  holderId?: string | null;
  quantity: number;
  version: number;
  photoAttachmentId?: Types.ObjectId | null;
}
const assetSchema = new Schema<AssetDoc>(
  {
    categoryId: { type: Schema.Types.ObjectId, required: true },
    tag: { type: String, required: true },
    name: { type: String, required: true },
    status: { type: String, required: true, default: 'in_store' },
    holderType: { type: String, default: null },
    holderId: { type: String, default: null },
    quantity: { type: Number, required: true, default: 1 },
    version: { type: Number, required: true, default: 0 },
    photoAttachmentId: { type: Schema.Types.ObjectId, default: null }
  },
  { timestamps: true, collection: 'assets' }
);
assetSchema.index({ companyId: 1, tag: 1 }, { unique: true });
export const Asset = tenantModel<AssetDoc>('Asset', assetSchema);

export interface AssetMovementDoc {
  companyId: Types.ObjectId;
  assetId: Types.ObjectId;
  type: string;
  fromHolder?: string | null;
  toHolder?: string | null;
  quantity: number;
  reason?: string | null;
  actorId: string;
  at: Date;
}
const movementSchema = new Schema<AssetMovementDoc>(
  {
    assetId: { type: Schema.Types.ObjectId, required: true },
    type: { type: String, required: true },
    fromHolder: { type: String, default: null },
    toHolder: { type: String, default: null },
    quantity: { type: Number, required: true, default: 1 },
    reason: { type: String, default: null },
    actorId: { type: String, required: true },
    at: { type: Date, required: true }
  },
  { timestamps: false, collection: 'asset_movements' }
);
export const AssetMovement = tenantModel<AssetMovementDoc>('AssetMovement', movementSchema);

export interface DailySummaryDoc {
  companyId: Types.ObjectId;
  date: string;
  servicesCompleted: number;
  revenueMinor: number;
  receiptsMinor: number;
  expensesMinor: number;
}
const summarySchema = new Schema<DailySummaryDoc>(
  {
    date: { type: String, required: true },
    servicesCompleted: { type: Number, required: true, default: 0 },
    revenueMinor: { type: Number, required: true, default: 0 },
    receiptsMinor: { type: Number, required: true, default: 0 },
    expensesMinor: { type: Number, required: true, default: 0 }
  },
  { timestamps: true, collection: 'daily_summaries' }
);
summarySchema.index({ companyId: 1, date: 1 }, { unique: true });
export const DailySummary = tenantModel<DailySummaryDoc>('DailySummary', summarySchema);

export interface VehicleIncidentDoc {
  companyId: Types.ObjectId;
  vehicleId: Types.ObjectId;
  occurredAt: Date;
  description: string;
  severity: string;
}
const incidentSchema = new Schema<VehicleIncidentDoc>(
  {
    vehicleId: { type: Schema.Types.ObjectId, required: true },
    occurredAt: { type: Date, required: true },
    description: { type: String, required: true },
    severity: { type: String, required: true, default: 'low' }
  },
  { timestamps: true, collection: 'vehicle_incidents' }
);
incidentSchema.index({ companyId: 1, vehicleId: 1, occurredAt: -1 });
export const VehicleIncident = tenantModel<VehicleIncidentDoc>('VehicleIncident', incidentSchema);

export interface RecurringExpenseDoc {
  companyId: Types.ObjectId;
  categoryId: Types.ObjectId;
  amountMinor: number;
  description: string;
  dayOfMonth: number;
  active: boolean;
}
const recurringSchema = new Schema<RecurringExpenseDoc>(
  {
    categoryId: { type: Schema.Types.ObjectId, required: true },
    amountMinor: { type: Number, required: true },
    description: { type: String, required: true },
    dayOfMonth: { type: Number, required: true },
    active: { type: Boolean, required: true, default: true }
  },
  { timestamps: true, collection: 'recurring_expenses' }
);
export const RecurringExpense = tenantModel<RecurringExpenseDoc>('RecurringExpense', recurringSchema);
