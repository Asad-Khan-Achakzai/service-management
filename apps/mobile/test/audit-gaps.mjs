import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import http from 'node:http';

const API = 'http://localhost:4000/api/v1';
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
}

function hashSecret(secret) {
  return createHash('sha256').update(secret).digest('hex');
}

function mongo(evalJs) {
  const run = spawnSync('mongosh', ['--quiet', 'service_management', '--eval', evalJs], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(run.stderr || run.stdout || 'mongosh failed');
  return run.stdout.trim();
}

async function call(path, { method = 'GET', token, body, key } = {}) {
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
  return { status: res.status, data: json.data, meta: json.meta, error: json.error };
}

async function login(identifier, password, deviceId) {
  const res = await call('/auth/token', {
    method: 'POST',
    body: { identifier, password, deviceId }
  });
  if (res.status !== 200) throw new Error(`login ${identifier}: ${res.status} ${JSON.stringify(res.error)}`);
  return res.data;
}

function expireAccess(accessToken) {
  const hash = hashSecret(accessToken);
  mongo(`db.sessions.updateOne({ tokenHash: ${JSON.stringify(hash)} }, { $set: { expiresAt: new Date(Date.now() - 60000) } })`);
}

async function withRefreshLock(state) {
  if (!state.lock) {
    state.lock = (async () => {
      const refreshed = await call('/auth/token/refresh', {
        method: 'POST',
        body: { refreshToken: state.refreshToken, deviceId: state.deviceId }
      });
      if (refreshed.status !== 200) throw new Error(`refresh ${refreshed.status}`);
      state.accessToken = refreshed.data.accessToken;
      state.refreshToken = refreshed.data.refreshToken;
      state.refreshCount += 1;
      return state.accessToken;
    })().finally(() => {
      state.lock = null;
    });
  }
  return state.lock;
}

async function authedGet(state, path) {
  let res = await call(path, { token: state.accessToken });
  if (res.status === 401) {
    await withRefreshLock(state);
    res = await call(path, { token: state.accessToken });
  }
  return res;
}

async function prepareInProgressJob(managerToken, driverToken, driverName) {
  const catalogue = await call('/catalogue', { token: managerToken });
  const customers = await call('/customers?limit=50', { token: managerToken });
  const type = (catalogue.data?.types || []).find(row => row.name === 'Flat tyre repair') || catalogue.data?.types?.[0];
  let customer = null;
  let vehicle = null;
  for (const row of customers.data || []) {
    const detail = await call(`/customers/${row.id}`, { token: managerToken });
    if (detail.data?.vehicles?.[0]) {
      customer = row;
      vehicle = detail.data.vehicles[0];
      break;
    }
  }
  const created = await call('/services/intake', {
    method: 'POST',
    token: managerToken,
    key: `audit-intake-${Date.now()}`,
    body: {
      intent: 'queue',
      serviceTypeId: type.id,
      customerId: customer.id,
      customerVehicleId: vehicle.id,
      location: { address: 'Audit pickup street', coordinates: [55.27, 25.2] },
      notes: 'Audit completion job'
    }
  });
  const serviceId = created.data?.serviceId;
  const recs = await call(`/services/${serviceId}/recommendations`, { token: managerToken });
  const candidates = Array.isArray(recs.data) ? recs.data : [];
  const eligible = candidates.find(row => row.eligible && (!driverName || row.name?.includes(driverName))) || candidates.find(row => row.eligible);
  const detail = await call(`/services/${serviceId}`, { token: managerToken });
  const assigned = await call(`/services/${serviceId}/assign`, {
    method: 'POST',
    token: managerToken,
    key: `audit-assign-${Date.now()}`,
    body: { driverId: eligible.id, version: detail.data.version }
  });
  const driverJob = await call(`/driver/services/${serviceId}`, { token: driverToken });
  const assignmentId = driverJob.data?.currentAssignmentId;
  await call(`/driver/assignments/${assignmentId}/respond`, {
    method: 'POST',
    token: driverToken,
    body: { decision: 'accepted' }
  });
  let current = (await call(`/driver/services/${serviceId}`, { token: driverToken })).data;
  for (const to of ['en_route', 'arrived', 'in_progress']) {
    if (current.status === to) continue;
    const advanced = await call(`/driver/services/${serviceId}/advance`, {
      method: 'POST',
      token: driverToken,
      body: { to, version: current.version }
    });
    if (advanced.status !== 200) throw new Error(`advance ${to}: ${advanced.status} ${advanced.error?.message}`);
    current = (await call(`/driver/services/${serviceId}`, { token: driverToken })).data;
  }
  return { serviceId, reference: current.reference, version: current.version, status: current.status, assigned: assigned.status, eligible: eligible?.name };
}

async function startDropProxy() {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const headers = { ...req.headers, host: 'localhost:4000' };
    delete headers['content-length'];
    const upstream = await fetch(`http://localhost:4000${req.url}`, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : body
    });
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (req.method === 'POST' && req.url?.includes('/complete')) {
      req.socket.destroy();
      return;
    }
    res.writeHead(upstream.status, Object.fromEntries(upstream.headers.entries()));
    res.end(buf);
  });
  await new Promise(resolve => server.listen(4010, '127.0.0.1', resolve));
  return server;
}

async function main() {
  const stamp = Date.now();
  const managerDevice = `audit-manager-${stamp}`;
  const driverDevice = `audit-driver-${stamp}`;

  const manager = await login('noor.manager@vsp-acceptance.test', 'Accept-manager-1', managerDevice);
  const workspace = await call('/auth/workspace', { token: manager.accessToken });
  record('Workspace currency and policies', workspace.status === 200 && workspace.data?.currency && workspace.data?.policies, `currency=${workspace.data?.currency} locale=${workspace.data?.company?.settings?.locale ?? 'n/a'} offer=${workspace.data?.policies?.offerTimeoutMinutes} tip=${workspace.data?.policies?.defaultTipCustody}`);

  const driverWs = await login('rami.driver@vsp-acceptance.test', 'Accept-driver-1', driverDevice);
  record('Driver cannot manage customers', (await call('/customers?limit=1', { token: driverWs.accessToken })).status === 403, 'GET /customers as driver');
  record('Manager customer picker permission', workspace.data?.capabilities?.createService === true, `createService=${workspace.data?.capabilities?.createService}`);

  const unlocked = await login('hadi.manager@vsp-acceptance.test', 'Accept-manager-1', `audit-unlock-${stamp}`);
  expireAccess(unlocked.accessToken);
  const expiredProbe = await call('/auth/workspace', { token: unlocked.accessToken });
  record('Expired access token is rejected', expiredProbe.status === 401, `status=${expiredProbe.status}`);
  const [r1, r2] = await Promise.all([
    call('/auth/token/refresh', { method: 'POST', body: { refreshToken: unlocked.refreshToken, deviceId: `audit-unlock-${stamp}` } }),
    call('/auth/token/refresh', { method: 'POST', body: { refreshToken: unlocked.refreshToken, deviceId: `audit-unlock-${stamp}` } })
  ]);
  const unlockedStatuses = [r1.status, r2.status].sort().join(',');
  const survivingRefresh = r1.status === 200 ? r1.data.refreshToken : r2.data?.refreshToken;
  const afterReuse = survivingRefresh
    ? await call('/auth/token/refresh', { method: 'POST', body: { refreshToken: survivingRefresh, deviceId: `audit-unlock-${stamp}` } })
    : { status: 0 };
  record('Unlocked concurrent refresh revokes family', unlockedStatuses.includes('401') && afterReuse.status === 401, `pair=${unlockedStatuses} later=${afterReuse.status}`);

  const lockedLogin = await login('hadi.manager@vsp-acceptance.test', 'Accept-manager-1', `audit-lock-${stamp}`);
  const state = {
    accessToken: lockedLogin.accessToken,
    refreshToken: lockedLogin.refreshToken,
    deviceId: `audit-lock-${stamp}`,
    refreshCount: 0,
    lock: null
  };
  expireAccess(state.accessToken);
  const concurrent = await Promise.all([
    authedGet(state, '/auth/workspace'),
    authedGet(state, '/notifications?limit=1'),
    authedGet(state, '/auth/devices')
  ]);
  record('Locked concurrent 401s refresh once', state.refreshCount === 1 && concurrent.every(row => row.status === 200), `refreshCount=${state.refreshCount} statuses=${concurrent.map(row => row.status).join(',')}`);

  let transientKept = false;
  try {
    await fetch('http://127.0.0.1:9/api/v1/auth/token/refresh', { method: 'POST', body: '{}' });
  } catch {
    transientKept = true;
  }
  const stillValid = await call('/auth/workspace', { token: state.accessToken });
  record('Transient network error does not revoke refresh credentials', transientKept && stillValid.status === 200, `workspace=${stillValid.status}`);

  const revokeLogin = await login('omar.driver@vsp-acceptance.test', 'Accept-driver-1', `audit-revoke-${stamp}`);
  const devices = await call('/auth/devices', { token: revokeLogin.accessToken });
  const revoked = await call(`/auth/devices/${encodeURIComponent(`audit-revoke-${stamp}`)}/revoke`, { method: 'POST', token: revokeLogin.accessToken });
  const afterRevokeAccess = await call('/auth/workspace', { token: revokeLogin.accessToken });
  const afterRevokeRefresh = await call('/auth/token/refresh', { method: 'POST', body: { refreshToken: revokeLogin.refreshToken, deviceId: `audit-revoke-${stamp}` } });
  record('Revoked device cannot keep accessing', revoked.status === 200 && afterRevokeAccess.status === 401 && afterRevokeRefresh.status === 401, `revoke=${revoked.status} access=${afterRevokeAccess.status} refresh=${afterRevokeRefresh.status} devices=${devices.data?.length}`);

  const family = await login('layla.driver@vsp-acceptance.test', 'Accept-driver-1', `audit-family-${stamp}`);
  const rotated = await call('/auth/token/refresh', { method: 'POST', body: { refreshToken: family.refreshToken, deviceId: `audit-family-${stamp}` } });
  const reused = await call('/auth/token/refresh', { method: 'POST', body: { refreshToken: family.refreshToken, deviceId: `audit-family-${stamp}` } });
  const newAccessAfterReuse = await call('/auth/workspace', { token: rotated.data?.accessToken });
  record('Reused refresh token clears the family', rotated.status === 200 && reused.status === 401 && newAccessAfterReuse.status === 401, `reuse=${reused.status} newAccess=${newAccessAfterReuse.status}`);

  const rami = await login('rami.driver@vsp-acceptance.test', 'Accept-driver-1', `audit-rami-hist-${stamp}`);
  const hist1 = await call('/driver/services?limit=2', { token: rami.accessToken });
  const hist2 = hist1.meta?.nextCursor ? await call(`/driver/services?limit=2&cursor=${encodeURIComponent(hist1.meta.nextCursor)}`, { token: rami.accessToken }) : { status: 0, data: [] };
  record('Driver history pagination', hist1.status === 200 && Array.isArray(hist1.data) && (!hist1.meta?.hasMore || (hist2.status === 200 && hist2.data?.[0]?.id !== hist1.data?.[0]?.id)), `page1=${hist1.data?.length} hasMore=${hist1.meta?.hasMore} page2=${hist2.data?.length}`);
  const completed = (hist1.data || []).concat(hist2.data || []).find(row => row.status === 'completed' || row.status === 'pending_review');
  if (completed) {
    const own = await call(`/driver/services/${completed.id}`, { token: rami.accessToken });
    record('Completed job remains readable to assigned driver', own.status === 200, `status=${own.data?.status} phone=${own.data?.customer?.phones?.[0]?.raw ?? 'none'} coords=${JSON.stringify(own.data?.location?.coordinates ?? null)} address=${own.data?.location?.address ?? 'none'}`);
    const layla = await login('layla.driver@vsp-acceptance.test', 'Accept-driver-1', `audit-layla-${stamp}`);
    const stolen = await call(`/driver/services/${completed.id}`, { token: layla.accessToken });
    record('Driver cannot open another driver completed job', stolen.status === 404, `status=${stolen.status}`);
  } else {
    record('Completed job remains readable to assigned driver', false, 'No completed job on first pages');
  }

  const other = await login('owner@vsp-security.test', 'Accept-security-1', `audit-other-${stamp}`);
  if (completed) {
    const leak = await call(`/services/${completed.id}`, { token: other.accessToken });
    record('Tenant isolation hides foreign service', leak.status === 404 || leak.status === 403, `status=${leak.status}`);
  }

  const catalogue = await call('/catalogue', { token: manager.accessToken });
  const photoTypes = (catalogue.data?.types || []).filter(row => row.currentVersion?.requirements?.photos);
  record('Photo-required catalogue type exists', photoTypes.length > 0, photoTypes.length ? photoTypes.map(row => row.name).join(',') : 'all inspected types have photos=false');

  const customers = await call('/customers?limit=50', { token: manager.accessToken });
  let customer = null;
  let vehicle = null;
  for (const row of customers.data || []) {
    const detail = await call(`/customers/${row.id}`, { token: manager.accessToken });
    if (detail.data?.vehicles?.[0]) {
      customer = row;
      vehicle = detail.data.vehicles[0];
      break;
    }
  }
  const type = (catalogue.data?.types || []).find(row => row.name === 'Flat tyre repair');
  const draft = await call('/services/intake', {
    method: 'POST',
    token: manager.accessToken,
    key: `audit-draft-${stamp}`,
    body: { intent: 'draft', serviceTypeId: type.id, customerId: customer.id, customerVehicleId: vehicle.id, notes: 'Audit draft' }
  });
  record('Manager draft intake', draft.status === 201 && draft.data?.assignmentResult === 'draft', `status=${draft.status} result=${draft.data?.assignmentResult}`);

  const driverCreate = await call('/services/intake', {
    method: 'POST',
    token: driverWs.accessToken,
    key: `audit-driver-intake-${stamp}`,
    body: { intent: 'queue', serviceTypeId: type.id }
  });
  record('Driver cannot create services', driverCreate.status === 403, `status=${driverCreate.status}`);

  const managerFresh = await login('noor.manager@vsp-acceptance.test', 'Accept-manager-1', `audit-mgr-pay-${stamp}`);
  const ramiFresh = await login('rami.driver@vsp-acceptance.test', 'Accept-driver-1', `audit-rami-pay-${stamp}`);
  const checkin = await call('/driver/check-in', { method: 'POST', token: ramiFresh.accessToken, body: { lat: 25.2, lng: 55.27, accuracy: 12 } });
  record('Driver check-in for completion job', checkin.status === 201 || checkin.status === 200 || checkin.error?.code === 'BUSINESS_RULE', `status=${checkin.status} ${checkin.error?.message ?? ''}`);

  let job;
  try {
    job = await prepareInProgressJob(managerFresh.accessToken, ramiFresh.accessToken, 'Rami');
    record('Prepared in-progress completion job', job.status === 'in_progress', `${job.reference} driver=${job.eligible} status=${job.status}`);
  } catch (error) {
    record('Prepared in-progress completion job', false, error instanceof Error ? error.message : String(error));
  }

  if (job?.status === 'in_progress') {
    const before = await call(`/driver/services/${job.serviceId}`, { token: ramiFresh.accessToken });
    const paymentsBefore = before.data?.payments?.length ?? 0;
    const key = `audit-complete-${stamp}`;
    const body = {
      version: before.data.version,
      payments: [{ sourceKey: `pay-${stamp}`, amountMinor: 1000, method: 'cash', receiverType: 'driver' }],
      tips: []
    };
    const proxy = await startDropProxy();
    let dropped = false;
    try {
      await fetch('http://127.0.0.1:4010/api/v1/driver/services/' + job.serviceId + '/complete', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${ramiFresh.accessToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': key
        },
        body: JSON.stringify(body)
      });
    } catch {
      dropped = true;
    }
    proxy.close();
    const afterDrop = await call(`/driver/services/${job.serviceId}`, { token: ramiFresh.accessToken });
    const paymentsAfter = afterDrop.data?.payments?.length ?? 0;
    record('Dropped complete response still committed on server', dropped && (afterDrop.data?.status === 'pending_review' || afterDrop.data?.status === 'completed'), `dropped=${dropped} status=${afterDrop.data?.status} payments ${paymentsBefore}->${paymentsAfter}`);
    const replay = await call(`/driver/services/${job.serviceId}/complete`, {
      method: 'POST',
      token: ramiFresh.accessToken,
      key,
      body
    });
    const afterReplay = await call(`/driver/services/${job.serviceId}`, { token: ramiFresh.accessToken });
    record('Replay of original complete key does not create a second payment', replay.status === 200 && (afterReplay.data?.payments?.length ?? 0) === paymentsAfter, `replay=${replay.status} payments=${afterReplay.data?.payments?.length}`);
    const newKeyRetry = await call(`/driver/services/${job.serviceId}/complete`, {
      method: 'POST',
      token: ramiFresh.accessToken,
      key: `audit-complete-new-${stamp}`,
      body
    });
    record('New key after commit is rejected by transition rules', newKeyRetry.status >= 400, `status=${newKeyRetry.status} code=${newKeyRetry.error?.code}`);

    const verifyDetail = await call(`/services/${job.serviceId}`, { token: managerFresh.accessToken });
    if (verifyDetail.data?.status === 'pending_review') {
      const verified = await call(`/services/${job.serviceId}/verify`, {
        method: 'POST',
        token: managerFresh.accessToken,
        key: `audit-verify-${stamp}`,
        body: { version: verifyDetail.data.version }
      });
      record('Manager verify after recovered completion', verified.status === 200, `status=${verified.status}`);
    }

    try {
      const second = await prepareInProgressJob(managerFresh.accessToken, ramiFresh.accessToken, 'Rami');
      const complete2 = await call(`/driver/services/${second.serviceId}/complete`, {
        method: 'POST',
        token: ramiFresh.accessToken,
        key: `audit-complete-return-${stamp}`,
        body: { version: second.version, payments: [], tips: [] }
      });
      const review = await call(`/services/${second.serviceId}`, { token: managerFresh.accessToken });
      const returned = await call(`/services/${second.serviceId}/return`, {
        method: 'POST',
        token: managerFresh.accessToken,
        body: { version: review.data.version, reason: 'Audit return' }
      });
      record('Manager return for correction', complete2.status === 200 && returned.status === 200, `complete=${complete2.status} return=${returned.status} to=${returned.data?.status ?? returned.data?.service?.status}`);
    } catch (error) {
      record('Manager return for correction', false, error instanceof Error ? error.message : String(error));
    }
  }

  const notes = await call('/notifications?limit=5', { token: rami.accessToken });
  record('Offer notification link contract', notes.status === 200, `link=${notes.data?.find(row => row.link)?.link ?? notes.data?.[0]?.link ?? 'none'}`);

  const failed = results.filter(row => !row.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
