const API = 'http://127.0.0.1:4000/api/v1';

async function call(path, { method = 'GET', token, body, key } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotency-Key'] = key;
  const res = await fetch(`${API}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, data: json.data, error: json.error };
}

function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  if (!ok) process.exitCode = 1;
}

const login = await call('/auth/token', {
  method: 'POST',
  body: { identifier: 'noor.manager@vsp-acceptance.test', password: 'Accept-manager-1', deviceId: `create-qa-${Date.now()}` }
});
check('manager login', login.status === 200 && login.data?.accessToken, `status=${login.status}`);
const token = login.data.accessToken;

const missing = await call('/services/intake', {
  method: 'POST',
  token,
  key: `qa-missing-${Date.now()}`,
  body: { intent: 'queue', title: 'Tyre change', agreedPriceMinor: 12500, location: { address: 'Marina' } }
});
check('queue without coordinates is rejected', missing.status === 400, `status=${missing.status} ${missing.error?.message ?? ''}`);

const stamp = Date.now();
const created = await call('/services/intake', {
  method: 'POST',
  token,
  key: `qa-queue-${stamp}`,
  body: {
    intent: 'queue',
    title: 'Tyre change',
    notes: 'QA unassigned create',
    agreedPriceMinor: 12500,
    contactPhone: '+971500000777',
    location: { address: 'Dubai Marina', lat: 25.0805, lng: 55.1403 }
  }
});
check('unassigned create succeeds', created.status === 201 && created.data?.status === 'pending_assignment', JSON.stringify(created.data ?? created.error));

const replay = await call('/services/intake', {
  method: 'POST',
  token,
  key: `qa-queue-${stamp}`,
  body: {
    intent: 'queue',
    title: 'Tyre change',
    notes: 'QA unassigned create',
    agreedPriceMinor: 12500,
    contactPhone: '+971500000777',
    location: { address: 'Dubai Marina', lat: 25.0805, lng: 55.1403 }
  }
});
check('duplicate submit reuses the same service', replay.data?.serviceId === created.data?.serviceId, `${replay.data?.serviceId} vs ${created.data?.serviceId}`);

const detail = await call(`/services/${created.data.serviceId}`, { token });
check('stored price equals entered amount', detail.data?.pricing?.netMinor === 12500 && detail.data?.pricing?.taxMinor === 0, JSON.stringify(detail.data?.pricing));
check('title and phone are stored', detail.data?.title === 'Tyre change' && detail.data?.contactPhone?.raw === '+971500000777', `${detail.data?.title} ${detail.data?.contactPhone?.raw}`);

const preview = await call('/dispatch/recommendations/preview', {
  method: 'POST',
  token,
  body: { location: { lat: 25.0805, lng: 55.1403 } }
});
check('preview works without a catalogue type', preview.status === 200 && Array.isArray(preview.data?.candidates), `status=${preview.status} count=${preview.data?.candidates?.length ?? 0}`);

const catalogue = await call('/catalogue', { token });
const tyre = (catalogue.data?.types ?? []).find(type => type.code === 'flat-tyre') ?? catalogue.data?.types?.[0];
const customers = await call('/customers?limit=1', { token });
const customer = customers.data?.[0] ?? customers.data?.items?.[0];
let vehicleId;
if (customer?.id) {
  const vehicles = await call(`/customers/${customer.id}`, { token });
  vehicleId = vehicles.data?.vehicles?.[0]?.id;
  if (!vehicleId) {
    const createdVehicle = await call(`/customers/${customer.id}/vehicles`, { method: 'POST', token, body: { plate: `QA ${stamp}` } });
    vehicleId = createdVehicle.data?.id;
  }
}
const legacy = await call('/services', {
  method: 'POST',
  token,
  body: {
    serviceTypeId: tyre?.id,
    customerId: customer?.id,
    customerVehicleId: vehicleId,
    location: { address: 'Marina' }
  }
});
check('legacy web create still works', legacy.status === 201 && legacy.data?.pricing?.netMinor > 0, `status=${legacy.status} net=${legacy.data?.pricing?.netMinor} err=${legacy.error?.message ?? ''} type=${tyre?.id ?? 'none'} customer=${customer?.id ?? 'none'} vehicle=${vehicleId ?? 'none'}`);

const draft = await call('/services/intake', {
  method: 'POST',
  token,
  key: `qa-draft-${stamp}`,
  body: { intent: 'draft', title: 'Incomplete draft' }
});
check('draft can save without location or price', draft.status === 201 && draft.data?.status === 'draft', JSON.stringify(draft.data ?? draft.error));
