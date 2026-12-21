const API = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
}

async function call(path, { method = 'GET', token, body, key, deviceId } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotency-Key'] = key;
  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, data: json.data, meta: json.meta, error: json.error, deviceId };
}

async function login(identifier, password, deviceId) {
  const res = await call('/auth/token', {
    method: 'POST',
    body: { identifier, password, deviceId }
  });
  if (res.status !== 200) throw new Error(`login ${identifier}: ${res.status} ${JSON.stringify(res.error)}`);
  return res.data;
}

async function main() {
  const managerDevice = `accept-manager-${Date.now()}`;
  const driverDevice = `accept-driver-${Date.now()}`;
  const otherDevice = `accept-other-${Date.now()}`;

  const manager = await login('noor.manager@vsp-acceptance.test', 'Accept-manager-1', managerDevice);
  record('Manager token login', Boolean(manager.accessToken && manager.refreshToken), 'tokens issued');

  const workspace = await call('/auth/workspace', { token: manager.accessToken });
  record('Manager workspace', workspace.status === 200 && workspace.data?.currency, `currency=${workspace.data?.currency} landing=${workspace.data?.landing}`);
  record('Manager cannot record finance payments', workspace.data?.capabilities?.recordPayment === false, `recordPayment=${workspace.data?.capabilities?.recordPayment}`);
  record('Policies come from workspace', workspace.data?.policies?.offerTimeoutMinutes != null, `offerTimeout=${workspace.data?.policies?.offerTimeoutMinutes} attendance=${workspace.data?.policies?.requireAttendance} tip=${workspace.data?.policies?.defaultTipCustody}`);

  const refreshed = await call('/auth/token/refresh', {
    method: 'POST',
    body: { refreshToken: manager.refreshToken, deviceId: managerDevice }
  });
  record('Refresh rotates tokens', refreshed.status === 200 && refreshed.data?.refreshToken !== manager.refreshToken, `status=${refreshed.status}`);
  const reused = await call('/auth/token/refresh', {
    method: 'POST',
    body: { refreshToken: manager.refreshToken, deviceId: managerDevice }
  });
  record('Reused refresh token is rejected', reused.status === 401, `status=${reused.status}`);

  const manager2 = await login('noor.manager@vsp-acceptance.test', 'Accept-manager-1', managerDevice);
  const page1 = await call('/services?limit=2', { token: manager2.accessToken });
  record('Services pagination first page', page1.status === 200 && Array.isArray(page1.data) && page1.meta?.nextCursor, `count=${page1.data?.length} hasMore=${page1.meta?.hasMore}`);
  const page2 = await call(`/services?limit=2&cursor=${encodeURIComponent(page1.meta.nextCursor)}`, { token: manager2.accessToken });
  record('Services pagination cursor', page2.status === 200 && page2.data?.[0]?.id !== page1.data?.[0]?.id, `second=${page2.data?.[0]?.reference}`);

  const dashboard = await call('/dashboard', { token: manager2.accessToken });
  record('Dashboard omits finance without permission', dashboard.status === 200 && dashboard.data?.driverBalances == null, `keys=${Object.keys(dashboard.data || {}).join(',')}`);

  const rami = await login('rami.driver@vsp-acceptance.test', 'Accept-driver-1', driverDevice);
  const ramiWs = await call('/auth/workspace', { token: rami.accessToken });
  record('Driver workspace', ramiWs.status === 200 && ramiWs.data?.hasDriverProfile === true, `landing=${ramiWs.data?.landing} checkedIn=${ramiWs.data?.checkedIn}`);

  const history = await call('/driver/services?limit=20', { token: rami.accessToken });
  const completed = (history.data || []).filter(row => row.status === 'completed');
  record('Driver history list', history.status === 200 && completed.length > 0, `completed=${completed.length} total=${history.data?.length}`);
  if (completed[0]) {
    const detail = await call(`/driver/services/${completed[0].id}`, { token: rami.accessToken });
    record('Driver completed detail', detail.status === 200 && detail.data?.status === 'completed', `status=${detail.data?.status} plate=${detail.data?.vehicle?.plate ?? 'none'}`);
  }

  const layla = await login('layla.driver@vsp-acceptance.test', 'Accept-driver-1', `accept-layla-${Date.now()}`);
  const laylaActive = await call('/driver/services?active=1&limit=20', { token: layla.accessToken });
  const foreign = laylaActive.data?.[0];
  if (foreign) {
    const stolen = await call(`/driver/services/${foreign.id}`, { token: rami.accessToken });
    record('Driver cannot open another driver job', stolen.status === 404, `status=${stolen.status}`);
  } else {
    record('Driver cannot open another driver job', false, 'Layla has no active job to probe');
  }

  const managerJob = page1.data?.[0];
  if (managerJob) {
    const driverOnManagerRoute = await call(`/services/${managerJob.id}`, { token: rami.accessToken });
    record('Driver cannot use manager service route', driverOnManagerRoute.status === 403, `status=${driverOnManagerRoute.status}`);
  }

  let otherCompany = null;
  try {
    otherCompany = await login('owner@vsp-security.test', 'Accept-security-1', otherDevice);
  } catch (error) {
    record('Other company login', false, error instanceof Error ? error.message : String(error));
  }
  if (otherCompany && managerJob) {
    const leak = await call(`/services/${managerJob.id}`, { token: otherCompany.accessToken });
    record('Tenant isolation hides foreign service', leak.status === 404 || leak.status === 403, `status=${leak.status}`);
  }

  const catalogue = await call('/catalogue', { token: manager2.accessToken });
  const customers = await call('/customers?limit=50', { token: manager2.accessToken });
  const type = (catalogue.data?.types || []).find(row => row.name === 'Flat tyre repair') || catalogue.data?.types?.[0];
  let customer = null;
  let vehicle = null;
  for (const row of customers.data || []) {
    const detail = await call(`/customers/${row.id}`, { token: manager2.accessToken });
    if (detail.data?.vehicles?.[0]) {
      customer = row;
      vehicle = detail.data.vehicles[0];
      break;
    }
  }
  record('Catalogue and customers available to manager', Boolean(type && customer && vehicle), `type=${type?.name} customer=${customer?.name} vehicle=${vehicle?.plate}`);

  let createdId = null;
  if (type && customer && vehicle) {
    const customerDetail = { data: { vehicles: [vehicle] } };
    const intakeKey = `accept-intake-${Date.now()}`;
    const intakeBody = {
      intent: 'queue',
      serviceTypeId: type.id,
      customerId: customer.id,
      customerVehicleId: vehicle?.id,
      location: { address: 'Acceptance pickup street' },
      destination: { address: 'Acceptance destination street' },
      notes: 'Mobile acceptance job'
    };
    const created = await call('/services/intake', { method: 'POST', token: manager2.accessToken, key: intakeKey, body: intakeBody });
    const replay = await call('/services/intake', { method: 'POST', token: manager2.accessToken, key: intakeKey, body: intakeBody });
    createdId = created.data?.serviceId;
    record('Intake queue creates service', created.status === 201 && created.data?.assignmentResult === 'queued', `status=${created.status} result=${created.data?.assignmentResult} ref=${created.data?.reference}`);
    record('Intake idempotent replay', replay.status === 201 && replay.data?.serviceId === createdId, `replay=${replay.data?.serviceId}`);
  }

  const omar = await login('omar.driver@vsp-acceptance.test', 'Accept-driver-1', `accept-omar-${Date.now()}`);
  const omarActive = await call('/driver/services?active=1&limit=5', { token: omar.accessToken });
  record('Omar active jobs readable', omarActive.status === 200, `count=${omarActive.data?.length} first=${omarActive.data?.[0]?.reference} status=${omarActive.data?.[0]?.status}`);

  const notes = await call('/notifications?limit=5', { token: rami.accessToken });
  record('Notifications list', notes.status === 200 && Array.isArray(notes.data), `count=${notes.data?.length} link=${notes.data?.[0]?.link ?? 'none'}`);
  if (notes.data?.[0]) {
    const read = await call(`/notifications/${notes.data[0].id}/read`, { method: 'POST', token: rami.accessToken });
    record('Notification mark read', read.status === 200 && Boolean(read.data?.readAt), `readAt=${read.data?.readAt}`);
  }

  const devices = await call('/auth/devices', { token: rami.accessToken });
  record('Device list', devices.status === 200 && Array.isArray(devices.data), `count=${devices.data?.length}`);

  const account = await call('/driver/account', { token: rami.accessToken });
  record('Driver account', account.status === 200 && account.data?.netMinor != null, `net=${account.data?.netMinor}`);

  if (createdId) {
    const recs = await call(`/services/${createdId}/recommendations`, { token: manager2.accessToken });
    const candidates = Array.isArray(recs.data) ? recs.data : recs.data?.candidates || [];
    const eligible = candidates.find(row => row.eligible);
    record('Dispatch recommendations', recs.status === 200 && candidates.length > 0, `eligible=${eligible?.name ?? 'none'} count=${candidates.length}`);
    if (eligible) {
      const detail = await call(`/services/${createdId}`, { token: manager2.accessToken });
      const assignKey = `accept-assign-${Date.now()}`;
      const assigned = await call(`/services/${createdId}/assign`, {
        method: 'POST',
        token: manager2.accessToken,
        key: assignKey,
        body: { driverId: eligible.id, version: detail.data.version }
      });
      record('Assign eligible driver', assigned.status === 200, `status=${assigned.status} error=${assigned.error?.message ?? ''}`);
    }
  }

  const failed = results.filter(row => !row.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
