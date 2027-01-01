import { crc32 } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { IdempotencyKey } from '../src/core/idempotency/idempotency.model';
import { Attachment } from '../src/core/files/attachment.model';
import { runAsSystem } from '../src/core/db/tenant-context';
import { cleanupUnownedIntakeUploads } from '../src/core/files/file-cleanup';
import { assignAlwaysOpenShift, checkInWithSelfie } from './helpers';

const app = createApp();
const PASSWORD = 'correct-horse-1';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const TONE_M4A = readFileSync(resolve(__dirname, 'fixtures/tone.m4a'));

function expectStatus(res: { status: number; body: unknown }, status: number): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
}

async function login(identifier: string) {
  const agent = request.agent(app);
  expectStatus(await agent.post('/api/v1/auth/login').send({ email: identifier, password: PASSWORD }), 200);
  return agent;
}

async function ownerOf(slug: string) {
  await createPlatformUser({ name: 'Platform', email: `platform-${slug}@example.com`, password: PASSWORD });
  const platform = await login(`platform-${slug}@example.com`);
  expectStatus(
    await platform.post('/api/v1/platform/companies').send({
      legalName: `${slug} LLC`,
      tradingName: slug,
      slug,
      owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
    }),
    201
  );
  return login(`owner@${slug}.test`);
}

function storedZip(files: { name: string; data: string | Buffer; uncompressedSize?: number }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
    const crc = crc32(data) >>> 0;
    const uncompressed = file.uncompressedSize ?? data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(uncompressed, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const localFull = Buffer.concat([local, name, data]);
    locals.push(localFull);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(uncompressed, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    offset += localFull.length;
  }
  const centralDir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralDir, end]);
}

function minimalDocx(): Buffer {
  return storedZip([
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    },
    { name: '_rels/.rels', data: '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>' },
    { name: 'word/document.xml', data: '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>' }
  ]);
}

async function uploadIntake(agent: Awaited<ReturnType<typeof login>>, opts: { clientUploadId: string; filename: string; buffer: Buffer; kind?: string; contentType?: string; durationMs?: number }) {
  let req = agent.post('/api/v1/files/upload').field('clientUploadId', opts.clientUploadId).field('category', 'service_intake');
  if (opts.kind) req = req.field('kind', opts.kind);
  if (opts.durationMs != null) req = req.field('durationMs', String(opts.durationMs));
  return req.attach('file', opts.buffer, { filename: opts.filename, contentType: opts.contentType ?? 'application/octet-stream' });
}

describe('intake notes and attachments', () => {
  it('stores sanitized HTML, claims intake files, and keeps assignment idempotency separate', async () => {
    const owner = await ownerOf('intake-html');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Hana Driver', email: 'hana@intake-html.test', password: PASSWORD });
    expectStatus(driver, 201);
    await assignAlwaysOpenShift(owner, [driver.body.data.employeeId]);
    expectStatus(await checkInWithSelfie(await login('hana@intake-html.test')), 201);

    const uploaded = await uploadIntake(owner, { clientUploadId: 'img-1', filename: 'photo.png', buffer: PNG, kind: 'image', contentType: 'image/png' });
    expectStatus(uploaded, 201);

    const html = '<p><strong>Winch</strong> needed</p><p><a href="javascript:alert(1)">bad</a> <a href="https://example.com">ok</a></p>';
    const created = await owner
      .post('/api/v1/services/intake')
      .set('Idempotency-Key', 'html-assign')
      .set('Assignment-Idempotency-Key', 'html-assign-offer')
      .send({
        intent: 'assign',
        title: 'HTML job',
        notes: html,
        notesFormat: 'html',
        notesPlain: 'client must not win',
        agreedPriceMinor: 5000,
        location: { lat: 25.08, lng: 55.14 },
        driverId: driver.body.data.id,
        intakeAttachmentIds: [uploaded.body.data.id]
      });
    expectStatus(created, 201);
    expect(created.body.data.assignmentResult).toBe('offer_sent');

    const stored = await IdempotencyKey.findOne({ key: 'html-assign' }).lean();
    expect(stored?.response).toMatchObject({ assignmentResult: 'queued', assignmentId: null, status: 'pending_assignment' });
    expect(JSON.stringify(stored?.response)).not.toContain('offer_sent');
    expect(JSON.stringify(stored?.response)).not.toContain('driver_unavailable');

    const detail = await owner.get(`/api/v1/services/${created.body.data.serviceId}`);
    expectStatus(detail, 200);
    expect(detail.body.data.notesFormat).toBe('html');
    expect(detail.body.data.notes).toContain('<b>Winch</b>');
    expect(detail.body.data.notes).not.toContain('<strong>');
    expect(detail.body.data.notes).not.toContain('javascript:');
    expect(detail.body.data.notes).toContain('https://example.com');
    expect(detail.body.data.notesPlain).toContain('Winch needed');
    expect(detail.body.data.notesPlain).not.toBe('client must not win');
    expect(detail.body.data.intakeAttachmentIds).toEqual([uploaded.body.data.id]);
    expect(detail.body.data.intakeAttachments[0].originalName).toBe('photo.png');

    const replay = await owner
      .post('/api/v1/services/intake')
      .set('Idempotency-Key', 'html-assign')
      .set('Assignment-Idempotency-Key', 'html-assign-offer')
      .send({
        intent: 'assign',
        title: 'HTML job',
        notes: html,
        notesFormat: 'html',
        notesPlain: 'client must not win',
        agreedPriceMinor: 5000,
        location: { lat: 25.08, lng: 55.14 },
        driverId: driver.body.data.id,
        intakeAttachmentIds: [uploaded.body.data.id]
      });
    expectStatus(replay, 201);
    expect(replay.body.data.serviceId).toBe(created.body.data.serviceId);
    expect(replay.body.data.assignmentResult).toBe('offer_sent');
    expect(replay.body.data.assignmentId).toBe(created.body.data.assignmentId);

    const search = await owner.get('/api/v1/services?q=Winch%20needed');
    expectStatus(search, 200);
    expect(search.body.data.some((row: { id: string }) => row.id === created.body.data.serviceId)).toBe(true);
  });

  it('stores an AAC voice note after multipart parsing', async () => {
    const owner = await ownerOf('intake-audio');
    const uploaded = await uploadIntake(owner, {
      clientUploadId: 'voice-1',
      filename: 'voice-note.m4a',
      buffer: TONE_M4A,
      kind: 'audio',
      durationMs: 1000
    });
    expectStatus(uploaded, 201);
    expect(uploaded.body.data.kind).toBe('audio');
    expect(uploaded.body.data.mime).toBe('audio/mp4');
  });

  it('rejects reused clientUploadId with different content and rolls back invalid claims', async () => {
    const owner = await ownerOf('intake-claim');
    const first = await uploadIntake(owner, { clientUploadId: 'same-id', filename: 'a.png', buffer: PNG, kind: 'image' });
    expectStatus(first, 201);
    const again = await uploadIntake(owner, { clientUploadId: 'same-id', filename: 'a.png', buffer: PNG, kind: 'image' });
    expectStatus(again, 201);
    expect(again.body.data.id).toBe(first.body.data.id);

    const [left, right] = await Promise.all([
      uploadIntake(owner, { clientUploadId: 'race-id', filename: 'race.png', buffer: PNG, kind: 'image' }),
      uploadIntake(owner, { clientUploadId: 'race-id', filename: 'race.png', buffer: PNG, kind: 'image' })
    ]);
    const winner = [left, right].find(result => result.status === 201);
    const loser = [left, right].find(result => result !== winner);
    expect(winner).toBeTruthy();
    expect(loser && (loser.status === 201 || loser.status === 429)).toBe(true);
    if (loser?.status === 201) expect(loser.body.data.id).toBe(winner?.body.data.id);
    const retried = loser?.status === 429
      ? await uploadIntake(owner, { clientUploadId: 'race-id', filename: 'race.png', buffer: PNG, kind: 'image' })
      : loser;
    expectStatus(retried!, 201);
    expect(retried!.body.data.id).toBe(winner!.body.data.id);
    const me = await owner.get('/api/v1/auth/me');
    await runAsSystem(me.body.data.company.id, 'test', async () => {
      const raced = await Attachment.find({ clientUploadId: 'race-id' }).lean();
      expect(raced).toHaveLength(1);
    });

    const otherPng = Buffer.concat([PNG, Buffer.from([0])]);
    const mismatch = await uploadIntake(owner, { clientUploadId: 'same-id', filename: 'b.png', buffer: PNG.subarray(0, PNG.length - 1), kind: 'image' });
    expect(mismatch.status).toBeGreaterThanOrEqual(400);

    const photo = await owner.post('/api/v1/files').send({
      mime: 'image/png',
      dataBase64: PNG.toString('base64'),
      category: 'service'
    });
    expectStatus(photo, 201);

    const rejected = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'bad-claim').send({
      intent: 'queue',
      title: 'Bad claim',
      agreedPriceMinor: 1000,
      location: { lat: 25.08, lng: 55.14 },
      intakeAttachmentIds: [photo.body.data.id]
    });
    expect(rejected.status).toBe(400);
    const listed = await owner.get('/api/v1/services?q=Bad%20claim');
    expect(listed.body.data).toHaveLength(0);

    const missing = await owner.post('/api/v1/services/intake').set('Idempotency-Key', 'missing-claim').send({
      intent: 'draft',
      title: 'Missing file',
      intakeAttachmentIds: ['000000000000000000000099']
    });
    expect(missing.status).toBe(400);
  });

  it('allows OOXML, rejects macros and zip bombs, and streams authorized ranges', async () => {
    const owner = await ownerOf('intake-files');
    const other = await ownerOf('intake-files-b');

    const docx = await uploadIntake(owner, { clientUploadId: 'docx-1', filename: 'notes.docx', buffer: minimalDocx(), kind: 'document' });
    expectStatus(docx, 201);
    expect(docx.body.data.mime).toContain('wordprocessingml');

    const macro = await uploadIntake(owner, { clientUploadId: 'macro-1', filename: 'notes.docm', buffer: minimalDocx(), kind: 'document' });
    expect(macro.status).toBe(400);

    const bomb = storedZip([
      {
        name: '[Content_Types].xml',
        data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      },
      { name: '_rels/.rels', data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>' },
      { name: 'word/document.xml', data: 'x', uncompressedSize: 41 * 1024 * 1024 }
    ]);
    const zipped = await uploadIntake(owner, { clientUploadId: 'bomb-1', filename: 'bomb.docx', buffer: bomb, kind: 'document' });
    expect(zipped.status).toBe(400);

    const image = await uploadIntake(owner, { clientUploadId: 'range-1', filename: 'range.png', buffer: PNG, kind: 'image' });
    expectStatus(image, 201);
    const full = await owner.get(`/api/v1/files/${image.body.data.id}`);
    expect(full.status).toBe(200);
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(full.headers['x-content-type-options']).toBe('nosniff');
    expect(full.headers['cache-control']).toBe('private, no-store');

    const ranged = await owner.get(`/api/v1/files/${image.body.data.id}`).set('Range', 'bytes=0-3');
    expect(ranged.status).toBe(206);
    expect(ranged.headers['content-range']).toBe(`bytes 0-3/${PNG.length}`);
    expect(Buffer.from(ranged.body).length).toBe(4);

    const denied = await other.get(`/api/v1/files/${image.body.data.id}`);
    expect(denied.status).toBe(404);

    const discarded = await owner.delete(`/api/v1/files/${image.body.data.id}`);
    expectStatus(discarded, 200);
  });

  it('leaves a queued service when assignment fails and cleanup skips claimed files', async () => {
    const owner = await ownerOf('intake-assign-fail');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Busy Driver', email: 'busy@intake-assign-fail.test', password: PASSWORD });
    expectStatus(driver, 201);
    const uploaded = await uploadIntake(owner, { clientUploadId: 'keep-1', filename: 'keep.png', buffer: PNG, kind: 'image' });
    expectStatus(uploaded, 201);

    const failed = await owner
      .post('/api/v1/services/intake')
      .set('Idempotency-Key', 'assign-fail')
      .set('Assignment-Idempotency-Key', 'assign-fail-offer')
      .send({
        intent: 'assign',
        title: 'Needs driver',
        agreedPriceMinor: 2000,
        location: { lat: 25.08, lng: 55.14 },
        driverId: driver.body.data.id,
        intakeAttachmentIds: [uploaded.body.data.id]
      });
    expectStatus(failed, 201);
    expect(failed.body.data.assignmentResult).toBe('driver_unavailable');
    expect(failed.body.data.status).toBe('pending_assignment');
    expect(failed.body.data.assignmentId).toBeNull();

    const stored = await IdempotencyKey.findOne({ key: 'assign-fail' }).lean();
    expect(stored?.response).toMatchObject({ assignmentResult: 'queued', assignmentId: null });

    const detail = await owner.get(`/api/v1/services/${failed.body.data.serviceId}`);
    expect(detail.body.data.status).toBe('pending_assignment');
    expect(detail.body.data.intakeAttachmentIds).toEqual([uploaded.body.data.id]);

    const retry = await owner.post(`/api/v1/services/${failed.body.data.serviceId}/assign`).set('Idempotency-Key', 'assign-fail-retry').send({
      driverId: driver.body.data.id,
      version: detail.body.data.version
    });
    expect(retry.status).toBeGreaterThanOrEqual(400);

    const me = await owner.get('/api/v1/auth/me');
    const companyId = me.body.data.company.id;
    await runAsSystem(companyId, 'test', async () => {
      await Attachment.updateOne({ _id: uploaded.body.data.id }, { $set: { createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) } });
      const removed = await cleanupUnownedIntakeUploads();
      expect(removed).toBe(0);
      const still = await Attachment.findById(uploaded.body.data.id);
      expect(still?.ownerId).toBe(failed.body.data.serviceId);
    });

    const cancelled = await owner.post(`/api/v1/services/${failed.body.data.serviceId}/cancel`).send({ version: detail.body.data.version, reason: 'No driver' });
    expectStatus(cancelled, 200);
    const readable = await owner.get(`/api/v1/files/${uploaded.body.data.id}`);
    expect(readable.status).toBe(200);
  });

  it('keeps catalogue create and JSON image upload working', async () => {
    const owner = await ownerOf('intake-legacy');
    const seeded = await owner.post('/api/v1/catalogue/seed').send({});
    const tyre = seeded.body.data.types.find((type: { code: string }) => type.code === 'flat-tyre');
    const customer = await owner.post('/api/v1/customers').send({ name: 'Karim', phone: '+971500000021' });
    const vehicle = await owner.post(`/api/v1/customers/${customer.body.data.id}/vehicles`).send({ plate: 'D 51001' });
    const created = await owner.post('/api/v1/services').send({
      serviceTypeId: tyre.id,
      customerId: customer.body.data.id,
      customerVehicleId: vehicle.body.data.id,
      notes: 'plain catalogue',
      location: { address: 'Marina' }
    });
    expectStatus(created, 201);
    const detail = await owner.get(`/api/v1/services/${created.body.data.id}`);
    expect(detail.body.data.notes).toBe('plain catalogue');
    expect(detail.body.data.notesFormat).toBe('plain');

    const uploaded = await owner.post('/api/v1/files').send({ mime: 'image/png', dataBase64: PNG.toString('base64'), category: 'service' });
    expectStatus(uploaded, 201);
    const read = await owner.get(`/api/v1/files/${uploaded.body.data.id}`);
    expect(read.status).toBe(200);
  });
});
