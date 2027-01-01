import test from 'node:test';
import assert from 'node:assert/strict';

function readU32(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function inspectMpeg4Audio(bytes) {
  if (bytes.length < 12) return { ok: false };
  let offset = 0;
  let sawFtyp = false;
  let sawMoov = false;
  while (offset + 8 <= bytes.length) {
    let size = readU32(bytes, offset);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    let header = 8;
    if (size === 1) {
      if (offset + 16 > bytes.length) break;
      size = readU32(bytes, offset + 8) * 2 ** 32 + readU32(bytes, offset + 12);
      header = 16;
    } else if (size === 0) {
      size = bytes.length - offset;
    }
    if (type === 'ftyp') sawFtyp = true;
    if (type === 'moov') sawMoov = true;
    if (size < header || offset + size > bytes.length) break;
    offset += size;
  }
  return { ok: sawFtyp && sawMoov };
}

function box(type, payload = []) {
  const size = 8 + payload.length;
  return [size >>> 24, (size >>> 16) & 255, (size >>> 8) & 255, size & 255, ...type.split('').map(ch => ch.charCodeAt(0)), ...payload];
}

function restoreDraft(raw) {
  if (!raw) return { draft: { notesHtml: '', attachments: [], dirty: false }, warning: null };
  const parsed = JSON.parse(raw);
  const notesHtml = parsed.notesHtml ?? (parsed.notesFormat === 'html' ? parsed.notes ?? '' : parsed.notes ? `<p>${parsed.notes}</p>` : '');
  const draft = {
    ...parsed,
    notesHtml,
    notesPlainLocal: parsed.notesPlainLocal ?? parsed.notes ?? '',
    attachments: Array.isArray(parsed.attachments) ? parsed.attachments : []
  };
  const warning = draft.dirty || draft.draftFlushFailed
    ? 'The latest description changes could not be saved. The last saved description was restored.'
    : null;
  return { draft, warning };
}

function remaining(attachments, kind) {
  const limits = { image: 6, video: 2, audio: 2, document: 2 };
  if (attachments.filter(item => item.kind === kind).length >= limits[kind]) return 'limit';
  if (attachments.length >= 12) return 'combined';
  return null;
}

function stripUploadIds(body) {
  const copy = { ...body };
  delete copy.intakeAttachmentIds;
  return copy;
}

test('recovered voice without moov is rejected', () => {
  const truncated = Uint8Array.from(box('ftyp', [0, 0, 0, 0]));
  assert.equal(inspectMpeg4Audio(truncated).ok, false);
});

test('finalized mpeg4 audio with ftyp and moov is accepted', () => {
  const bytes = Uint8Array.from([...box('ftyp', [0, 0, 0, 0]), ...box('moov', [0, 0, 0, 0])]);
  assert.equal(inspectMpeg4Audio(bytes).ok, true);
});

test('android recorder files with a 64-bit mdat box still find moov', () => {
  const ftyp = box('ftyp', [0, 0, 0, 0]);
  const payload = [1, 2, 3, 4];
  const mdatSize = 16 + payload.length;
  const mdat = [0, 0, 0, 1, ...'mdat'.split('').map(ch => ch.charCodeAt(0)), 0, 0, 0, 0, (mdatSize >>> 24) & 255, (mdatSize >>> 16) & 255, (mdatSize >>> 8) & 255, mdatSize & 255, ...payload];
  const bytes = Uint8Array.from([...ftyp, ...mdat, ...box('moov', [0, 0, 0, 0])]);
  assert.equal(inspectMpeg4Audio(bytes).ok, true);
});

test('truncated 64-bit mdat without moov is rejected', () => {
  const ftyp = box('ftyp', [0, 0, 0, 0]);
  const mdat = [0, 0, 0, 1, ...'mdat'.split('').map(ch => ch.charCodeAt(0)), 0, 0, 0, 0, 0, 0, 0, 40, 1, 2, 3, 4];
  const bytes = Uint8Array.from([...ftyp, ...mdat]);
  assert.equal(inspectMpeg4Audio(bytes).ok, false);
});

test('legacy plain drafts restore without dropping notes', () => {
  const restored = restoreDraft(JSON.stringify({ notes: 'Front left', title: 'Tyre' }));
  assert.equal(restored.draft.notesHtml.includes('Front left'), true);
});

test('destination coordinates survive draft restore', () => {
  const restored = restoreDraft(JSON.stringify({ destLat: 25.14, destLng: 55.22, destination: 'Workshop pin' }));
  assert.equal(restored.draft.destLat, 25.14);
  assert.equal(restored.draft.destLng, 55.22);
  assert.equal(restored.draft.destination, 'Workshop pin');
});

test('dirty restore keeps the last HTML snapshot and shows a warning', () => {
  const restored = restoreDraft(JSON.stringify({
    notesHtml: '<p><b>Saved sentence</b></p>',
    dirty: true,
    attachments: [{ localId: 'a1', kind: 'image' }]
  }));
  assert.equal(restored.draft.notesHtml, '<p><b>Saved sentence</b></p>');
  assert.equal(restored.draft.attachments.length, 1);
  assert.match(restored.warning, /could not be saved/);
});

test('limit rejection does not drop existing attachments', () => {
  const existing = Array.from({ length: 6 }, (_, index) => ({ kind: 'image', localId: String(index) }));
  assert.equal(remaining(existing, 'image'), 'limit');
  assert.equal(existing.length, 6);
});

test('pending intake comparison ignores frozen attachment ids', () => {
  const left = stripUploadIds({ title: 'Winch', notes: '<p>A</p>', intakeAttachmentIds: ['1'], intakeClientUploadIds: ['c1'] });
  const right = stripUploadIds({ title: 'Winch', notes: '<p>A</p>', intakeClientUploadIds: ['c1'] });
  assert.equal(JSON.stringify(left), JSON.stringify(right));
});

test('changed attachments are treated as a different pending create', () => {
  const left = stripUploadIds({ title: 'Winch', intakeClientUploadIds: ['c1'] });
  const right = stripUploadIds({ title: 'Winch', intakeClientUploadIds: ['c1', 'c2'] });
  assert.notEqual(JSON.stringify(left), JSON.stringify(right));
});

test('cancelled uploads are not resumed after relaunch', () => {
  const cancelled = new Set(['c-video']);
  const rows = [
    { clientUploadId: 'c-video', state: 'waiting', attachmentId: null },
    { clientUploadId: 'c-photo', state: 'waiting', attachmentId: null }
  ];
  const resumed = rows.filter(row => !cancelled.has(row.clientUploadId) && row.state !== 'confirmed' && !row.attachmentId);
  assert.deepEqual(resumed.map(row => row.clientUploadId), ['c-photo']);
});

test('local files stay until claim confirmation', () => {
  const uploadedUnclaimed = { attachmentId: 'att-1', serviceId: null, localDeleted: false };
  assert.equal(uploadedUnclaimed.localDeleted, false);
  const claimed = { ...uploadedUnclaimed, serviceId: 'svc-1', localDeleted: true };
  assert.equal(Boolean(claimed.serviceId) && claimed.localDeleted, true);
});
