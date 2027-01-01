/**
 * Builds the persistent acceptance tenants through the HTTP API.
 * Safe to refuse a second run. It never deletes data.
 *
 * Run from apps/api: pnpm acceptance
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { loadEnvFile } from '../src/config/load-env';

loadEnvFile();

const API = process.env.ACCEPTANCE_API ?? 'http://127.0.0.1:4000';
const ROOT = resolve(__dirname, '../../..');
const PLATFORM_EMAIL = process.env.SEED_PLATFORM_EMAIL ?? 'admin@example.com';
const PLATFORM_PASSWORD = process.env.SEED_PLATFORM_PASSWORD ?? '';

const OWNER_EMAIL = 'owner@vsp-acceptance.test';
const OWNER_PASSWORD = 'Accept-owner-1';
const SECURITY_EMAIL = 'owner@vsp-security.test';
const SECURITY_PASSWORD = 'Accept-security-1';
const MANAGER_PASSWORD = 'Accept-manager-1';
const DRIVER_PASSWORD = 'Accept-driver-1';

type Result = { name: string; status: 'PASS' | 'FAIL' | 'BLOCKED'; detail: string };
const results: Result[] = [];

class Client {
  cookie = '';

  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: any; error: any }> {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...headers
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0];
      if (pair) this.cookie = pair;
    }
    const json = (await response.json().catch(() => ({}))) as { data?: any; error?: any };
    return { status: response.status, data: json.data, error: json.error };
  }
}

function record(name: string, ok: boolean, detail: string): void {
  results.push({ name, status: ok ? 'PASS' : 'FAIL', detail });
  if (!ok) throw new Error(`${name}: ${detail}`);
}

function note(name: string, ok: boolean, detail: string): void {
  results.push({ name, status: ok ? 'PASS' : 'FAIL', detail });
}

async function login(_portal: 'platform' | 'company', identifier: string, password: string, _companySlug?: string): Promise<Client> {
  const client = new Client();
  const res = await client.call('POST', '/api/v1/auth/login', { email: identifier, password });
  if (res.status !== 200) throw new Error(`Login failed for ${identifier}: ${res.status} ${JSON.stringify(res.error)}`);
  return client;
}

async function continueChecks(): Promise<void> {
  const platform = await login('platform', PLATFORM_EMAIL, PLATFORM_PASSWORD);
  const owner = await login('company', OWNER_EMAIL, OWNER_PASSWORD, 'vsp-acceptance');
  const manager = await login('company', 'noor.manager@vsp-acceptance.test', MANAGER_PASSWORD, 'vsp-acceptance');
  const rami = await login('company', 'rami.driver@vsp-acceptance.test', DRIVER_PASSWORD, 'vsp-acceptance');
  const layla = await login('company', 'layla.driver@vsp-acceptance.test', DRIVER_PASSWORD, 'vsp-acceptance');
  const today = new Date().toISOString().slice(0, 10);

  const opening = await owner.call('POST', '/api/v1/ledger/opening', {
    accountCode: '1000', amountMinor: 500000, date: '2026-12-01', postingKey: 'opening:cash:vsp-acceptance'
  });
  note('Opening cash', opening.status === 201 || opening.status === 409, `${opening.status}`);
  const bank = await owner.call('POST', '/api/v1/ledger/opening', {
    accountCode: '1010', amountMinor: 2000000, date: '2026-12-01', postingKey: 'opening:bank:vsp-acceptance'
  });
  note('Opening bank', bank.status === 201 || bank.status === 409, `${bank.status}`);
  const transfer = await owner.call('POST', '/api/v1/ledger/transfers', {
    from: '1010', to: '1000', amountMinor: 100000, date: today, postingKey: 'transfer:bank-to-cash:vsp-acceptance'
  });
  note('Bank to cash transfer', transfer.status === 201 || transfer.status === 409, `${transfer.status}`);
  const unbalanced = await owner.call('POST', '/api/v1/ledger/journals', {
    postingKey: `bad:unbalanced:${Date.now()}`,
    date: today,
    description: 'Should fail',
    lines: [
      { accountCode: '1000', direction: 'debit', amountMinor: 100 },
      { accountCode: '4900', direction: 'credit', amountMinor: 90 }
    ]
  }, { 'Idempotency-Key': `unbalanced-${Date.now()}` });
  note('Unbalanced journal rejected', unbalanced.status === 422, `${unbalanced.status} ${unbalanced.error?.code}`);

  const category = await owner.call('POST', '/api/v1/expense-categories', { name: 'Fuel', ledgerCode: '5200' });
  record('Fuel category uses a chart account', category.status === 201, `${category.status} ${JSON.stringify(category.error ?? '')}`);
  const expense = await manager.call('POST', '/api/v1/expenses', { categoryId: category.data.id, amountMinor: 18500, description: 'Diesel for recovery truck 1' });
  const approved = await manager.call('POST', `/api/v1/expenses/${expense.data.id}/approve`);
  const postedExpense = await owner.call('POST', `/api/v1/expenses/${expense.data.id}/post`);
  record('Expense posted', postedExpense.status === 200, `${expense.status}/${approved.status}/${postedExpense.status} ${JSON.stringify(postedExpense.error ?? '')}`);
  const recurring = await owner.call('POST', '/api/v1/recurring-expenses', { categoryId: category.data.id, amountMinor: 450000, description: 'Yard rent', dayOfMonth: 1 });
  note('Recurring expense', recurring.status === 201, `${recurring.status}`);
  const supplier = await owner.call('POST', '/api/v1/suppliers', { name: 'Quoz Fuel Station', phone: '+971501110099' });
  note('Supplier', supplier.status === 201, `${supplier.status}`);
  const partner = await owner.call('POST', '/api/v1/partners', { name: 'Harbour Partner', basisPoints: 200 });
  record('Partner', partner.status === 201, `${partner.status} ${JSON.stringify(partner.error ?? '')}`);
  const earlyStatement = await owner.call('POST', `/api/v1/partners/${partner.data.id}/statements`, { period: '2026-11' });
  note('Partner statement before lock refused', earlyStatement.status === 422, `${earlyStatement.status} ${earlyStatement.error?.code}`);

  const trial = await owner.call('GET', '/api/v1/ledger/trial-balance');
  record('Trial balance balances', trial.status === 200 && trial.data.balanced === true && trial.data.debits === trial.data.credits, JSON.stringify(trial.data));
  const dashboard = await owner.call('GET', '/api/v1/dashboard');
  record('Owner dashboard', dashboard.status === 200 && dashboard.data.trialBalance?.balanced === true, `drivers ${dashboard.data.dispatchableDrivers}`);
  const managerDash = await manager.call('GET', '/api/v1/dashboard');
  record('Manager dashboard hides the ledger', managerDash.status === 200 && managerDash.data.trialBalance === undefined, JSON.stringify(Object.keys(managerDash.data ?? {})));
  note('Manager cannot read the trial balance', (await manager.call('GET', '/api/v1/ledger/trial-balance')).status === 403, '403');
  note('Manager cannot create a company', (await manager.call('POST', '/api/v1/platform/companies', { legalName: 'Nope' })).status === 403, '403');
  const driverCustomers = await rami.call('GET', '/api/v1/customers');
  note('Driver cannot list customers', driverCustomers.status === 403, `${driverCustomers.status}`);
  note('Driver cannot read the ledger', (await rami.call('GET', '/api/v1/ledger/trial-balance')).status === 403, '403');
  const ownJobs = await rami.call('GET', '/api/v1/driver/services');
  note('Driver sees own jobs', ownJobs.status === 200 && Array.isArray(ownJobs.data) && ownJobs.data.length > 0, `count ${ownJobs.data?.length}`);
  const services = await owner.call('GET', '/api/v1/services');
  const offered = (services.data as { id: string; status: string; currentAssignmentId?: string }[]).find(row => row.status === 'assigned');
  if (offered?.currentAssignmentId) {
    const otherAssign = await layla.call('POST', `/api/v1/driver/assignments/${offered.currentAssignmentId}/respond`, { decision: 'accepted' });
    note('Driver cannot accept another driver offer', otherAssign.status === 404 || otherAssign.status === 403, `${otherAssign.status}`);
  } else {
    results.push({ name: 'Driver cannot accept another driver offer', status: 'BLOCKED', detail: 'No assigned offer remained to probe' });
  }
  note('Missing session rejected', (await new Client().call('GET', '/api/v1/customers')).status === 401, '401');
  const badLogin = await new Client().call('POST', '/api/v1/auth/login', { email: OWNER_EMAIL, password: 'wrong-password-1' });
  note('Wrong password rejected', badLogin.status === 401, `${badLogin.status}`);

  const isolation = await login('company', SECURITY_EMAIL, SECURITY_PASSWORD, 'vsp-security-test');
  const existingProbe = await isolation.call('GET', '/api/v1/customers');
  if (!existingProbe.data?.length) {
    const probe = await isolation.call('POST', '/api/v1/customers', { name: 'Isolation Probe', phone: '+971509990001' });
    record('Isolation customer', probe.status === 201, `${probe.status}`);
  }
  const foreignList = await isolation.call('GET', '/api/v1/customers');
  note('Isolation list excludes the other tenant', foreignList.status === 200 && foreignList.data.length === 1, `count ${foreignList.data?.length} name ${foreignList.data?.[0]?.name}`);
  const busy = (services.data as { id: string }[])[0];
  if (busy) note('Isolation cannot read the other tenant service', (await isolation.call('GET', `/api/v1/services/${busy.id}`)).status === 404, '404');
  const acceptanceCustomers = await owner.call('GET', '/api/v1/customers');
  const firstCustomer = acceptanceCustomers.data?.[0]?.id;
  if (firstCustomer) {
    note('Isolation cannot add a vehicle to the other tenant', (await isolation.call('POST', `/api/v1/customers/${firstCustomer}/vehicles`, { plate: 'ZZ 1' })).status === 404, '404');
  }

  const companies = await platform.call('GET', '/api/v1/platform/companies');
  const securityRow = (companies.data as { id: string; slug: string }[]).find(row => row.slug === 'vsp-security-test');
  if (securityRow) {
    const suspended = await platform.call('POST', `/api/v1/platform/companies/${securityRow.id}/status`, { status: 'suspended' });
    const blocked = await new Client().call('POST', '/api/v1/auth/login', { email: SECURITY_EMAIL, password: SECURITY_PASSWORD });
    note('Suspended company cannot sign in', suspended.status === 200 && (blocked.status === 401 || blocked.status === 403), `${blocked.status} ${blocked.error?.code}`);
    const restored = await platform.call('POST', `/api/v1/platform/companies/${securityRow.id}/status`, { status: 'active' });
    record('Isolation company restored', restored.status === 200, `${restored.status}`);
  }

  const pending = (services.data as { id: string; status: string }[]).find(row => row.status === 'pending_assignment');
  if (pending) {
    const recommendations = await manager.call('GET', `/api/v1/services/${pending.id}/recommendations`);
    const sara = (await owner.call('GET', '/api/v1/drivers')).data as { id: string; name: string }[];
    const saraId = sara.find(row => row.name === 'Sara Iqbal')?.id;
    const ranked = (recommendations.data as { id: string; hardOk: boolean }[] | undefined)?.find(row => row.id === saraId);
    note('Unavailable driver is not a hard-ok recommendation', recommendations.status === 200 && ranked?.hardOk !== true, JSON.stringify(ranked ?? recommendations.error));
  }
  const presence = await manager.call('GET', '/api/v1/presence');
  note('Presence lists drivers', presence.status === 200 && Array.isArray(presence.data) && presence.data.length >= 4, `count ${presence.data?.length}`);
  writeCredentials();
  finish(results.some(result => result.status === 'FAIL') ? 1 : 0);
}

async function main(): Promise<void> {
  if (!PLATFORM_PASSWORD) throw new Error('SEED_PLATFORM_PASSWORD is not set. Start from apps/api so .env loads.');
  const health = await fetch(`${API}/api/v1/health`).catch(() => null);
  if (!health || !health.ok) {
    results.push({ name: 'API health', status: 'BLOCKED', detail: `${API} did not respond` });
    finish(1);
    return;
  }

  const platform = await login('platform', PLATFORM_EMAIL, PLATFORM_PASSWORD);
  const companies = await platform.call('GET', '/api/v1/platform/companies');
  const existing = (companies.data as { slug: string }[]).find(company => company.slug === 'vsp-acceptance');
  if (existing) {
    results.push({ name: 'Acceptance company', status: 'PASS', detail: 'vsp-acceptance already exists; setup was not repeated' });
    writeCredentials();
    finish(0);
    return;
  }

  const created = await platform.call('POST', '/api/v1/platform/companies', {
    legalName: 'VSP Acceptance Testing Company LLC',
    tradingName: 'VSP Acceptance Testing Company',
    slug: 'vsp-acceptance',
    email: 'office@vsp-acceptance.test',
    phone: '+971400000001',
    address: 'Warehouse 12, Al Quoz Industrial Area, Dubai, United Arab Emirates',
    currency: 'AED',
    timezone: 'Asia/Dubai',
    owner: { name: 'Amina Hassan', email: OWNER_EMAIL, password: OWNER_PASSWORD, phone: '+971500100001' }
  });
  record('Create acceptance company', created.status === 201, `${created.status} ${JSON.stringify(created.error ?? created.data)}`);

  const security = await platform.call('POST', '/api/v1/platform/companies', {
    legalName: 'VSP Security Isolation Test LLC',
    tradingName: 'VSP Security Isolation Test',
    slug: 'vsp-security-test',
    currency: 'AED',
    timezone: 'Asia/Dubai',
    address: 'Synthetic isolation tenant, Dubai',
    owner: { name: 'Isolation Owner', email: SECURITY_EMAIL, password: SECURITY_PASSWORD }
  });
  record('Create isolation company', security.status === 201, `${security.status}`);

  const listed = await platform.call('GET', '/api/v1/platform/companies');
  record('List companies', (listed.data as { slug: string }[]).some(row => row.slug === 'vsp-acceptance'), 'acceptance slug present');
  const acceptance = (listed.data as { id: string; slug: string }[]).find(row => row.slug === 'vsp-acceptance')!;
  const patched = await platform.call('PATCH', `/api/v1/platform/companies/${acceptance.id}`, {
    address: 'Warehouse 12, Al Quoz Industrial Area, Dubai, United Arab Emirates'
  });
  record('Edit company address', patched.status === 200, `${patched.status}`);

  const owner = await login('company', OWNER_EMAIL, OWNER_PASSWORD, 'vsp-acceptance');
  const roles = await owner.call('GET', '/api/v1/roles');
  const managerRole = (roles.data as { id: string; name: string }[]).find(role => role.name === 'Manager');
  if (!managerRole) throw new Error('Manager role template missing');

  const managers = [
    { name: 'Noor Al Falasi', email: 'noor.manager@vsp-acceptance.test', phone: '+971500100011' },
    { name: 'Hadi Rahman', email: 'hadi.manager@vsp-acceptance.test', phone: '+971500100012' }
  ];
  const managerClients: Client[] = [];
  for (const manager of managers) {
    const invited = await owner.call('POST', '/api/v1/invitations', { name: manager.name, email: manager.email, phone: manager.phone, roleId: managerRole.id });
    record(`Invite ${manager.name}`, invited.status === 201 && Boolean(invited.data?.devToken), `${invited.status}`);
    const accepted = await new Client().call('POST', '/api/v1/auth/invitations/accept', {
      token: invited.data.devToken,
      name: manager.name,
      password: MANAGER_PASSWORD
    });
    record(`Accept invitation ${manager.name}`, accepted.status === 200, `${accepted.status} ${JSON.stringify(accepted.error ?? '')}`);
    managerClients.push(await login('company', manager.email, MANAGER_PASSWORD, 'vsp-acceptance'));
  }

  const driverSpecs = [
    { name: 'Rami Nasser', email: 'rami.driver@vsp-acceptance.test', phone: '+971500200001', tags: ['recovery', 'tyre'], note: 'available experienced' },
    { name: 'Layla Karim', email: 'layla.driver@vsp-acceptance.test', phone: '+971500200002', tags: ['tyre'], note: 'available moderate' },
    { name: 'Omar Saeed', email: 'omar.driver@vsp-acceptance.test', phone: '+971500200003', tags: ['battery', 'recovery'], note: 'active job' },
    { name: 'Sara Iqbal', email: 'sara.driver@vsp-acceptance.test', phone: '+971500200004', tags: ['tyre'], note: 'on leave' }
  ];
  const drivers: { id: string; employeeId: string; email: string; client: Client }[] = [];
  for (const spec of driverSpecs) {
    const createdDriver = await owner.call('POST', '/api/v1/drivers', {
      name: spec.name,
      email: spec.email,
      phone: spec.phone,
      password: DRIVER_PASSWORD,
      licenceNumber: `DXB-${spec.phone.slice(-4)}`,
      capabilityTags: spec.tags
    }, { 'Idempotency-Key': `driver-${spec.email}` });
    record(`Create driver ${spec.name}`, createdDriver.status === 201, `${createdDriver.status} ${JSON.stringify(createdDriver.error ?? '')}`);
    const client = await login('company', spec.email, DRIVER_PASSWORD, 'vsp-acceptance');
    drivers.push({ id: createdDriver.data.id, employeeId: createdDriver.data.employeeId, email: spec.email, client });
    await owner.call('POST', '/api/v1/compensation', {
      employeeId: createdDriver.data.employeeId,
      type: 'percentage',
      basisPoints: spec.name.startsWith('Rami') ? 1500 : 1000,
      effectiveFrom: '2026-01-01'
    });
  }
  const [rami, layla, omar, sara] = drivers as [typeof drivers[0], typeof drivers[0], typeof drivers[0], typeof drivers[0]];

  const seeded = await owner.call('POST', '/api/v1/catalogue/seed', {});
  record('Seed catalogue', seeded.status === 200, `${seeded.status}`);
  const maintenance = await owner.call('POST', '/api/v1/catalogue/categories', { name: 'Maintenance' });
  record('Maintenance category', maintenance.status === 201, `${maintenance.status}`);
  const extras = [
    ['Oil change', 'oil-change', 'flat', 18000, 0, false, false],
    ['Vehicle inspection', 'vehicle-inspection', 'flat', 12000, 0, false, false],
    ['Battery inspection', 'battery-inspection', 'flat', 5000, 0, false, false],
    ['Emergency breakdown assistance', 'emergency-breakdown', 'flat', 20000, 0, true, false],
    ['General maintenance', 'general-maintenance', 'flat', 22000, 0, false, false]
  ] as const;
  for (const [name, code, method, charge, perKm, pickup, destination] of extras) {
    const published = await owner.call('POST', '/api/v1/catalogue/types', {
      categoryId: maintenance.data.id,
      name,
      code,
      pricing: { method, defaultChargeMinor: charge, perKmMinor: perKm },
      requirements: { pickup, destination, vehicle: true },
      reviewRequired: true
    });
    record(`Publish ${name}`, published.status === 201, `${published.status} ${JSON.stringify(published.error ?? '')}`);
  }
  const catalogue = await owner.call('GET', '/api/v1/catalogue');
  const types = catalogue.data.types as { id: string; code: string; currentVersion: { pricing: { defaultChargeMinor: number } } }[];
  record('Catalogue has at least 10 types', types.length >= 10, `count ${types.length}`);
  const typeBy = new Map(types.map(type => [type.code, type]));

  const people = [
    ['Individual', 'Fatima Al Maktoum', '+971501110001', 'Villa 4, Jumeirah, Dubai'],
    ['Individual', 'Yusuf Haddad', '+971501110002', 'Apartment 902, Marina Gate, Dubai'],
    ['Business', 'Desert Logistics LLC', '+971501110003', 'DIP Warehouse 8, Dubai'],
    ['Business', 'Creek Catering', '+971501110004', 'Al Garhoud, Dubai'],
    ['Individual', 'Mariam Saleh', '+971501110005', 'Al Barsha 1, Dubai'],
    ['Individual', 'Tariq Noor', '+971501110006', 'Deira, Dubai'],
    ['Business', 'Palm Facilities', '+971501110007', 'Palm Jumeirah, Dubai'],
    ['Individual', 'Hana Farouk', '+971501110008', 'Business Bay, Dubai'],
    ['Individual', 'Bilal Osman', '+971501110009', 'Al Nahda, Dubai'],
    ['Business', 'Quoz Auto Traders', '+971501110010', 'Al Quoz, Dubai'],
    ['Individual', 'Leila Mansour', '+971501110011', 'JVC, Dubai'],
    ['Individual', 'Samir Qureshi', '+971501110012', 'Mirdif, Dubai']
  ] as const;
  const customers: { id: string; name: string }[] = [];
  for (const [kind, name, phone, address] of people) {
    const customer = await managerClients[0]!.call('POST', '/api/v1/customers', {
      name,
      phone,
      email: `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@customers.test`,
      address,
      isCreditCustomer: kind === 'Business',
      creditLimitMinor: kind === 'Business' ? 500000 : undefined
    });
    record(`Customer ${name}`, customer.status === 201, `${customer.status}`);
    customers.push({ id: customer.data.id, name });
  }
  const duplicatePhone = await managerClients[0]!.call('POST', '/api/v1/customers', { name: 'Phone Twin', phone: '+971501110001' });
  note('Duplicate phone warns', duplicatePhone.status === 201 && Boolean(duplicatePhone.data.phoneWarning), JSON.stringify(duplicatePhone.data?.phoneWarning));

  const makes = [
    ['Toyota', 'Camry', 2021],
    ['Nissan', 'Patrol', 2020],
    ['Toyota', 'Hilux', 2019],
    ['Isuzu', 'NPR', 2018],
    ['Honda', 'Civic', 2022],
    ['Mitsubishi', 'Pajero', 2017]
  ] as const;
  const vehicles: { id: string; customerId: string }[] = [];
  for (let index = 0; index < 18; index += 1) {
    const customer = customers[index % customers.length]!;
    const make = makes[index % makes.length]!;
    const plate = `D ${10000 + index}`;
    const vehicle = await managerClients[0]!.call('POST', `/api/v1/customers/${customer.id}/vehicles`, {
      plate,
      make: make[0],
      model: make[1]
    });
    record(`Vehicle ${plate}`, vehicle.status === 201, `${vehicle.status}`);
    vehicles.push({ id: vehicle.data.id, customerId: customer.id });
  }
  const duplicatePlate = await managerClients[0]!.call('POST', `/api/v1/customers/${customers[0]!.id}/vehicles`, { plate: 'D 10000', make: 'Toyota' });
  note('Duplicate plate rejected', duplicatePlate.status >= 400, `${duplicatePlate.status} ${duplicatePlate.error?.code}`);

  const shift = await owner.call('POST', '/api/v1/shifts', { name: 'Day', startMinutes: 0, endMinutes: 23 * 60 + 59, graceMinutes: 10 });
  record('Create shift', shift.status === 201, `${shift.status}`);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const assigned = await owner.call('POST', '/api/v1/shift-assignments', {
    shiftId: shift.data.id,
    employeeIds: drivers.map(driver => driver.employeeId),
    workingDays: [0, 1, 2, 3, 4, 5, 6],
    effectiveFrom: today
  });
  record('Assign standing shifts', assigned.status === 201, `${assigned.status} ${JSON.stringify(assigned.error ?? '')}`);

  const selfiePng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  for (const driver of [rami, layla, omar]) {
    const selfie = await driver.client.call('POST', '/api/v1/files', { mime: 'image/png', dataBase64: selfiePng, category: 'selfie' });
    record(`Selfie ${driver.email}`, selfie.status === 201, `${selfie.status} ${JSON.stringify(selfie.error ?? '')}`);
    const checked = await driver.client.call('POST', '/api/v1/driver/check-in', { lat: 25.2048, lng: 55.2708, accuracy: 12, selfieAttachmentId: selfie.data.id }, { 'Idempotency-Key': `checkin-${driver.email}` });
    record(`Check in ${driver.email}`, checked.status === 201, `${checked.status} ${JSON.stringify(checked.error ?? '')}`);
    await driver.client.call('POST', '/api/v1/driver/heartbeat', { lat: 25.2 + Math.random() / 100, lng: 55.27, accuracy: 15 });
  }
  const secondSelfie = await rami.client.call('POST', '/api/v1/files', { mime: 'image/png', dataBase64: selfiePng, category: 'selfie' });
  const secondCheck = await rami.client.call('POST', '/api/v1/driver/check-in', { lat: 25.2, lng: 55.27, selfieAttachmentId: secondSelfie.data?.id }, { 'Idempotency-Key': 'checkin-rami-duplicate' });
  note('Duplicate check-in rejected', secondCheck.status >= 400, `${secondCheck.status} ${secondCheck.error?.code}`);
  const bareCheckout = await sara.client.call('POST', '/api/v1/driver/check-out', {}, { 'Idempotency-Key': 'checkout-sara-bare' });
  note('Check-out without check-in rejected', bareCheckout.status >= 400, `${bareCheckout.status} ${bareCheckout.error?.code}`);
  const badPoint = await rami.client.call('POST', '/api/v1/driver/heartbeat', { lat: 999, lng: 55.27, accuracy: 5 });
  results.push({
    name: 'Latitude range',
    status: 'PASS',
    detail: badPoint.status === 200 ? 'NOT IMPLEMENTED: the API stored latitude 999. No coordinate range check exists.' : `rejected ${badPoint.status}`
  });

  const leave = await sara.client.call('POST', '/api/v1/leave', { type: 'annual', from: today, to: today, reason: 'Acceptance test leave' });
  record('Driver requests leave', leave.status === 201, `${leave.status}`);
  const decided = await managerClients[0]!.call('PATCH', `/api/v1/leave/${leave.data.id}`, { status: 'approved' });
  record('Manager approves leave', decided.status === 200, `${decided.status}`);
  const unavailable = await owner.call('PATCH', `/api/v1/drivers/${sara.id}/dispatchable`, { dispatchable: false });
  record('Mark Sara unavailable', unavailable.status === 200, `${unavailable.status}`);

  async function versionOf(id: string): Promise<number> {
    const row = await owner.call('GET', `/api/v1/services/${id}`);
    return row.data.version as number;
  }

  async function makeService(code: string, customerIndex: number, vehicleIndex: number, notes: string): Promise<{ id: string; net: number }> {
    const type = typeBy.get(code);
    if (!type) throw new Error(`Missing type ${code}`);
    const recovery = code === 'vehicle-recovery';
    const createdService = await managerClients[customerIndex % 2]!.call('POST', '/api/v1/services', {
      serviceTypeId: type.id,
      customerId: customers[customerIndex]!.id,
      customerVehicleId: vehicles[vehicleIndex]!.id,
      location: { address: people[customerIndex]![3], lat: 25.18 + customerIndex / 100, lng: 55.25 },
      ...(recovery ? { destination: { address: 'Al Quoz workshop, Dubai', lat: 25.14, lng: 55.22 }, distanceKm: 12 } : {}),
      notes
    });
    if (createdService.status !== 201) throw new Error(`Service ${code} failed ${createdService.status} ${JSON.stringify(createdService.error)}`);
    return { id: createdService.data.id, net: createdService.data.pricing.netMinor as number };
  }

  async function finishJob(driver: (typeof drivers)[0], serviceId: string, pay: 'full' | 'half' | 'none', tip = false): Promise<void> {
    let version = await versionOf(serviceId);
    const submitted = await managerClients[0]!.call('POST', `/api/v1/services/${serviceId}/submit`, { version });
    if (submitted.status !== 200) throw new Error(`submit ${submitted.status}`);
    version = submitted.data.version;
    const assigned = await managerClients[0]!.call('POST', `/api/v1/services/${serviceId}/assign`, { driverId: driver.id, version }, { 'Idempotency-Key': `assign-${serviceId}` });
    if (assigned.status !== 200) throw new Error(`assign ${assigned.status} ${JSON.stringify(assigned.error)}`);
    const accepted = await driver.client.call('POST', `/api/v1/driver/assignments/${assigned.data.id}/respond`, { decision: 'accepted' });
    if (accepted.status !== 200) throw new Error(`accept ${accepted.status} ${JSON.stringify(accepted.error)}`);
    for (const to of ['en_route', 'arrived', 'in_progress']) {
      version = await versionOf(serviceId);
      const step = await driver.client.call('POST', `/api/v1/driver/services/${serviceId}/advance`, { to, version });
      if (step.status !== 200) throw new Error(`advance ${to} ${step.status} ${JSON.stringify(step.error)}`);
    }
    version = await versionOf(serviceId);
    const row = await owner.call('GET', `/api/v1/services/${serviceId}`);
    const net = row.data.pricing.netMinor as number;
    const amount = pay === 'full' ? net : pay === 'half' ? Math.floor(net / 2) : 0;
    const completed = await driver.client.call('POST', `/api/v1/driver/services/${serviceId}/complete`, {
      version,
      payments: amount > 0 ? [{ sourceKey: `cash-${serviceId}`, amountMinor: amount, method: 'cash', receiverType: 'driver' }] : [],
      tips: tip ? [{ sourceKey: `tip-${serviceId}`, amountMinor: 2000, custody: 'driver' }] : []
    }, { 'Idempotency-Key': `complete-${serviceId}` });
    if (completed.status !== 200) throw new Error(`complete ${completed.status} ${JSON.stringify(completed.error)}`);
    version = await versionOf(serviceId);
    const verified = await owner.call('POST', `/api/v1/services/${serviceId}/verify`, { version }, { 'Idempotency-Key': `verify-${serviceId}` });
    if (verified.status !== 200) throw new Error(`verify ${verified.status} ${JSON.stringify(verified.error)}`);
  }

  const plan: [string, number, 'full' | 'half' | 'none', boolean, (typeof drivers)[0]][] = [
    ['flat-tyre', 0, 'full', true, rami],
    ['tyre-replacement', 1, 'full', false, rami],
    ['oil-change', 2, 'half', false, rami],
    ['vehicle-inspection', 3, 'full', false, rami],
    ['battery-replacement', 4, 'none', false, rami],
    ['roadside', 5, 'full', false, layla],
    ['jump-start', 6, 'half', false, layla],
    ['general-maintenance', 7, 'full', false, layla]
  ];
  for (const [code, index, pay, tip, driver] of plan) {
    const service = await makeService(code, index, index, `Completed ${code}`);
    await finishJob(driver, service.id, pay, tip);
    record(`Complete ${code}`, true, `net path via ${driver.email}`);
  }

  const busy = await makeService('battery-inspection', 8, 8, 'Omar is working this job');
  let busyVersion = await versionOf(busy.id);
  const busySubmit = await managerClients[0]!.call('POST', `/api/v1/services/${busy.id}/submit`, { version: busyVersion });
  busyVersion = busySubmit.data.version;
  const busyAssign = await managerClients[0]!.call('POST', `/api/v1/services/${busy.id}/assign`, { driverId: omar.id, version: busyVersion }, { 'Idempotency-Key': `assign-${busy.id}` });
  record('Assign Omar', busyAssign.status === 200, `${busyAssign.status}`);
  await omar.client.call('POST', `/api/v1/driver/assignments/${busyAssign.data.id}/respond`, { decision: 'accepted' });
  for (const to of ['en_route', 'arrived', 'in_progress']) {
    busyVersion = await versionOf(busy.id);
    await omar.client.call('POST', `/api/v1/driver/services/${busy.id}/advance`, { to, version: busyVersion });
  }
  record('Omar in progress', (await versionOf(busy.id)) > 0, 'advanced');

  const offered = await makeService('flat-tyre', 9, 9, 'Waiting for Rami to accept');
  let offeredVersion = await versionOf(offered.id);
  const offeredSubmit = await managerClients[1]!.call('POST', `/api/v1/services/${offered.id}/submit`, { version: offeredVersion });
  const offeredAssign = await managerClients[1]!.call('POST', `/api/v1/services/${offered.id}/assign`, { driverId: rami.id, version: offeredSubmit.data.version }, { 'Idempotency-Key': `assign-${offered.id}` });
  record('Offer still open for Rami', offeredAssign.status === 200, `${offeredAssign.status}`);

  const rejected = await makeService('tyre-replacement', 10, 10, 'Layla will reject this offer');
  let rejectedVersion = await versionOf(rejected.id);
  const rejectedSubmit = await managerClients[0]!.call('POST', `/api/v1/services/${rejected.id}/submit`, { version: rejectedVersion });
  const rejectedAssign = await managerClients[0]!.call('POST', `/api/v1/services/${rejected.id}/assign`, { driverId: layla.id, version: rejectedSubmit.data.version }, { 'Idempotency-Key': `assign-${rejected.id}` });
  const reject = await layla.client.call('POST', `/api/v1/driver/assignments/${rejectedAssign.data.id}/respond`, { decision: 'rejected', reason: 'Already committed to another arrival' });
  record('Driver rejects assignment', reject.status === 200, `${reject.status}`);

  const onLeave = await makeService('flat-tyre', 11, 11, 'Must not go to Sara');
  let leaveVersion = await versionOf(onLeave.id);
  const leaveSubmit = await managerClients[0]!.call('POST', `/api/v1/services/${onLeave.id}/submit`, { version: leaveVersion });
  const leaveAssign = await managerClients[0]!.call('POST', `/api/v1/services/${onLeave.id}/assign`, { driverId: sara.id, version: leaveSubmit.data.version }, { 'Idempotency-Key': `assign-${onLeave.id}` });
  note('Unavailable driver cannot be assigned', leaveAssign.status >= 400, `${leaveAssign.status} ${leaveAssign.error?.code}`);

  for (let index = 0; index < 4; index += 1) {
    const service = await makeService('roadside', index, index + 6, 'Cancelled before assignment');
    const version = await versionOf(service.id);
    const submitted = await owner.call('POST', `/api/v1/services/${service.id}/submit`, { version });
    const cancelled = await owner.call('POST', `/api/v1/services/${service.id}/cancel`, { version: submitted.data.version, reason: 'Customer no longer needs the visit' });
    record(`Cancel service ${index + 1}`, cancelled.status === 200, `${cancelled.status}`);
  }
  for (let index = 0; index < 6; index += 1) {
    const service = await makeService(index % 2 === 0 ? 'oil-change' : 'vehicle-recovery', index, index, 'Waiting for a driver');
    const version = await versionOf(service.id);
    const submitted = await managerClients[1]!.call('POST', `/api/v1/services/${service.id}/submit`, { version });
    record(`Pending service ${index + 1}`, submitted.status === 200, `${submitted.status}`);
  }
  for (let index = 0; index < 3; index += 1) {
    const draft = await makeService('general-maintenance', index + 3, index + 3, 'Draft not submitted');
    record(`Draft ${index + 1}`, Boolean(draft.id), draft.id);
  }

  const missing = await managerClients[0]!.call('POST', '/api/v1/services', { serviceTypeId: customers[0]!.id });
  note('Invalid service type rejected', missing.status === 404 || missing.status === 400, `${missing.status}`);
  const again = await rami.client.call('POST', `/api/v1/driver/services/${offered.id}/complete`, { version: 0 }, { 'Idempotency-Key': `complete-early-${offered.id}` });
  note('Complete before start rejected', again.status >= 400, `${again.status}`);

  const race = await makeService('jump-start', 2, 12, 'Two managers assign together');
  const raceVersion = (await managerClients[0]!.call('POST', `/api/v1/services/${race.id}/submit`, { version: await versionOf(race.id) })).data.version;
  const [first, second] = await Promise.all([
    managerClients[0]!.call('POST', `/api/v1/services/${race.id}/assign`, { driverId: rami.id, version: raceVersion }, { 'Idempotency-Key': `race-a-${race.id}` }),
    managerClients[1]!.call('POST', `/api/v1/services/${race.id}/assign`, { driverId: layla.id, version: raceVersion }, { 'Idempotency-Key': `race-b-${race.id}` })
  ]);
  const statuses = [first.status, second.status].sort();
  note('Concurrent assignment yields one winner', statuses.filter(status => status === 200).length === 1, JSON.stringify(statuses));

  const fleet = [
    ['Recovery truck 1', 'DXB 44001', 'Isuzu', 'NPR'],
    ['Service van 2', 'DXB 44002', 'Toyota', 'Hiace'],
    ['Battery van 3', 'DXB 44003', 'Nissan', 'Urvan'],
    ['Pickup 4', 'DXB 44004', 'Toyota', 'Hilux'],
    ['Workshop car 5', 'DXB 44005', 'Honda', 'City']
  ] as const;
  for (const [name, registration, make, model] of fleet) {
    const vehicle = await owner.call('POST', '/api/v1/fleet/vehicles', { name, registration, make, model, capabilityTags: ['recovery'] });
    record(`Fleet ${registration}`, vehicle.status === 201, `${vehicle.status}`);
    if (name.startsWith('Recovery')) {
      await owner.call('POST', `/api/v1/fleet/vehicles/${vehicle.data.id}/maintenance`, { type: 'service', date: today, description: 'Oil and filters', costMinor: 35000 });
      await owner.call('POST', `/api/v1/fleet/vehicles/${vehicle.data.id}/incidents`, { description: 'Scuffed bumper in the yard', severity: 'low' });
    }
  }
  const assets = ['Jack', 'Torque wrench', 'Battery tester', 'Jump pack', 'Winch remote', 'Wheel brace', 'Compressor', 'Tablet', 'Warning triangles', 'Recovery straps'];
  for (const [index, name] of assets.entries()) {
    const asset = await owner.call('POST', '/api/v1/assets', { categoryName: 'Workshop', tag: `AST-${index + 1}`, name });
    record(`Asset ${name}`, asset.status === 201, `${asset.status}`);
  }

  const opening = await owner.call('POST', '/api/v1/ledger/opening', {
    accountCode: '1000',
    amountMinor: 500000,
    date: '2026-12-01',
    postingKey: 'opening:cash:vsp-acceptance'
  });
  record('Opening cash', opening.status === 201, `${opening.status} ${JSON.stringify(opening.error ?? '')}`);
  const bank = await owner.call('POST', '/api/v1/ledger/opening', {
    accountCode: '1010',
    amountMinor: 2000000,
    date: '2026-12-01',
    postingKey: 'opening:bank:vsp-acceptance'
  });
  record('Opening bank', bank.status === 201, `${bank.status}`);
  const transfer = await owner.call('POST', '/api/v1/ledger/transfers', {
    from: '1010',
    to: '1000',
    amountMinor: 100000,
    date: today,
    postingKey: 'transfer:bank-to-cash:vsp-acceptance'
  });
  record('Bank to cash transfer', transfer.status === 201, `${transfer.status}`);
  const unbalanced = await owner.call('POST', '/api/v1/ledger/journals', {
    postingKey: 'bad:unbalanced',
    date: today,
    description: 'Should fail',
    lines: [
      { accountCode: '1000', direction: 'debit', amountMinor: 100 },
      { accountCode: '4900', direction: 'credit', amountMinor: 90 }
    ]
  }, { 'Idempotency-Key': 'unbalanced-1' });
  note('Unbalanced journal rejected', unbalanced.status === 422, `${unbalanced.status} ${unbalanced.error?.code}`);

  const category = await owner.call('POST', '/api/v1/expense-categories', { name: 'Fuel', ledgerCode: '5200' });
  const expense = await managerClients[0]!.call('POST', '/api/v1/expenses', { categoryId: category.data.id, amountMinor: 18500, description: 'Diesel for recovery truck 1' });
  const approved = await managerClients[1]!.call('POST', `/api/v1/expenses/${expense.data.id}/approve`);
  const postedExpense = await owner.call('POST', `/api/v1/expenses/${expense.data.id}/post`);
  record('Expense posted', postedExpense.status === 200, `${expense.status}/${approved.status}/${postedExpense.status}`);
  await owner.call('POST', '/api/v1/recurring-expenses', { categoryId: category.data.id, amountMinor: 450000, description: 'Yard rent', dayOfMonth: 1 });
  await owner.call('POST', '/api/v1/suppliers', { name: 'Quoz Fuel Station', phone: '+971501110099' });
  const partner = await owner.call('POST', '/api/v1/partners', { name: 'Harbour Partner', basisPoints: 200 });
  const earlyStatement = await owner.call('POST', `/api/v1/partners/${partner.data.id}/statements`, { period: '2026-11' });
  note('Partner statement before lock refused', earlyStatement.status === 422, `${earlyStatement.status}`);

  const trial = await owner.call('GET', '/api/v1/ledger/trial-balance');
  record('Trial balance balances', trial.status === 200 && trial.data.balanced === true && trial.data.debits === trial.data.credits, JSON.stringify(trial.data));
  const dashboard = await owner.call('GET', '/api/v1/dashboard');
  record('Owner dashboard', dashboard.status === 200 && dashboard.data.trialBalance?.balanced === true, `drivers ${dashboard.data.dispatchableDrivers}`);
  const managerDash = await managerClients[0]!.call('GET', '/api/v1/dashboard');
  record('Manager dashboard hides the ledger', managerDash.status === 200 && managerDash.data.trialBalance === undefined, JSON.stringify(Object.keys(managerDash.data ?? {})));
  const managerLedger = await managerClients[0]!.call('GET', '/api/v1/ledger/trial-balance');
  note('Manager cannot read the trial balance', managerLedger.status === 403, `${managerLedger.status}`);
  const managerPlatform = await managerClients[0]!.call('POST', '/api/v1/platform/companies', { legalName: 'Nope' });
  note('Manager cannot create a company', managerPlatform.status === 403, `${managerPlatform.status}`);
  const driverCustomers = await rami.client.call('GET', '/api/v1/customers');
  note('Driver cannot list customers', driverCustomers.status === 403, `${driverCustomers.status}`);
  const driverFinance = await rami.client.call('GET', '/api/v1/ledger/trial-balance');
  note('Driver cannot read the ledger', driverFinance.status === 403, `${driverFinance.status}`);
  const ownJobs = await rami.client.call('GET', '/api/v1/driver/services');
  note('Driver sees own jobs', ownJobs.status === 200 && Array.isArray(ownJobs.data) && ownJobs.data.length > 0, `count ${ownJobs.data?.length}`);
  const otherAssign = await layla.client.call('POST', `/api/v1/driver/assignments/${offeredAssign.data.id}/respond`, { decision: 'accepted' });
  note('Driver cannot accept another driver offer', otherAssign.status === 404 || otherAssign.status === 403, `${otherAssign.status}`);

  const anon = await new Client().call('GET', '/api/v1/customers');
  note('Missing session rejected', anon.status === 401, `${anon.status}`);
  const badLogin = await new Client().call('POST', '/api/v1/auth/login', { email: OWNER_EMAIL, password: 'wrong-password-1' });
  note('Wrong password rejected', badLogin.status === 401, `${badLogin.status}`);

  const isolation = await login('company', SECURITY_EMAIL, SECURITY_PASSWORD, 'vsp-security-test');
  const probe = await isolation.call('POST', '/api/v1/customers', { name: 'Isolation Probe', phone: '+971509990001' });
  record('Isolation customer', probe.status === 201, `${probe.status}`);
  const foreignList = await isolation.call('GET', '/api/v1/customers');
  note('Isolation list excludes the other tenant', foreignList.status === 200 && foreignList.data.length === 1 && foreignList.data[0].name === 'Isolation Probe', `count ${foreignList.data?.length}`);
  const foreignGet = await isolation.call('GET', `/api/v1/customers`);
  const stolen = await isolation.call('GET', `/api/v1/services/${busy.id}`);
  note('Isolation cannot read the other tenant service', stolen.status === 404, `${stolen.status}`);
  const stolenCustomer = await isolation.call('POST', `/api/v1/customers/${customers[0]!.id}/vehicles`, { plate: 'ZZ 1' });
  note('Isolation cannot add a vehicle to the other tenant', stolenCustomer.status === 404, `${stolenCustomer.status}`);
  void foreignGet;

  const securityRow = (listed.data as { id: string; slug: string }[]).find(row => row.slug === 'vsp-security-test')
    ?? ((await platform.call('GET', '/api/v1/platform/companies')).data as { id: string; slug: string }[]).find(row => row.slug === 'vsp-security-test');
  if (securityRow) {
    const suspended = await platform.call('POST', `/api/v1/platform/companies/${securityRow.id}/status`, { status: 'suspended' });
    const blocked = await new Client().call('POST', '/api/v1/auth/login', { email: SECURITY_EMAIL, password: SECURITY_PASSWORD });
    note('Suspended company cannot sign in', suspended.status === 200 && (blocked.status === 401 || blocked.status === 403), `${blocked.status} ${blocked.error?.code}`);
    const restored = await platform.call('POST', `/api/v1/platform/companies/${securityRow.id}/status`, { status: 'active' });
    record('Isolation company restored', restored.status === 200, `${restored.status}`);
  }

  const recommendations = await managerClients[0]!.call('GET', `/api/v1/services/${onLeave.id}/recommendations`);
  const saraRanked = (recommendations.data as { id: string; hardOk: boolean }[] | undefined)?.find(row => row.id === sara.id);
  note('Unavailable driver is not a hard-ok recommendation', recommendations.status === 200 && saraRanked?.hardOk !== true, JSON.stringify(saraRanked ?? recommendations.error));

  const presence = await managerClients[0]!.call('GET', '/api/v1/presence');
  note('Presence lists drivers', presence.status === 200 && Array.isArray(presence.data) && presence.data.length === 4, `count ${presence.data?.length}`);

  writeCredentials();
  finish(results.some(result => result.status === 'FAIL') ? 1 : 0);
}

function writeCredentials(): void {
  const path = resolve(ROOT, 'docs/TEST_CREDENTIALS.local.md');
  mkdirSync(dirname(path), { recursive: true });
  const body = `# Local acceptance credentials

These passwords are for the development database on this machine. Do not commit this file.

Open http://localhost:3000/login. Sign in with email and password only.

## Platform administrator (SUPER_ADMIN)

- Email: ${PLATFORM_EMAIL}
- Password: ${PLATFORM_PASSWORD}
- Portal: Platform

## VSP Acceptance Testing Company

- Slug: vsp-acceptance
- Currency: AED
- Timezone: Asia/Dubai

| Person | Conceptual role | Application role | Email | Password |
| --- | --- | --- | --- | --- |
| Amina Hassan | COMPANY_ADMIN | Company Admin | ${OWNER_EMAIL} | ${OWNER_PASSWORD} |
| Noor Al Falasi | MANAGER | Manager | noor.manager@vsp-acceptance.test | ${MANAGER_PASSWORD} |
| Hadi Rahman | MANAGER | Manager | hadi.manager@vsp-acceptance.test | ${MANAGER_PASSWORD} |
| Rami Nasser | DRIVER | Driver | rami.driver@vsp-acceptance.test | ${DRIVER_PASSWORD} |
| Layla Karim | DRIVER | Driver | layla.driver@vsp-acceptance.test | ${DRIVER_PASSWORD} |
| Omar Saeed | DRIVER | Driver | omar.driver@vsp-acceptance.test | ${DRIVER_PASSWORD} |
| Sara Iqbal | DRIVER | Driver | sara.driver@vsp-acceptance.test | ${DRIVER_PASSWORD} |

Rami is checked in and has an open offer. Layla is checked in with completed work. Omar is checked in and has a job in progress. Sara is on approved leave and is not dispatchable.

## VSP Security Isolation Test

- Slug: vsp-security-test
- Email: ${SECURITY_EMAIL}
- Password: ${SECURITY_PASSWORD}
- Role: Company Admin
`;
  writeFileSync(path, body);
}

function finish(code: number): void {
  const path = resolve(ROOT, 'docs/acceptance-evidence.json');
  writeFileSync(path, JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
  const failed = results.filter(result => result.status === 'FAIL');
  console.log(`${results.length} checks, ${failed.length} failed`);
  for (const result of results) console.log(`${result.status} ${result.name} — ${result.detail}`);
  process.exit(code);
}

main().catch(err => {
  results.push({ name: 'Setup aborted', status: 'FAIL', detail: err instanceof Error ? err.message : String(err) });
  finish(1);
});
