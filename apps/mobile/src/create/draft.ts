import AsyncStorage from '@react-native-async-storage/async-storage';

export const CREATE_DRAFT_KEY = 'draft:create';

export type DraftAttachment = {
  localId: string;
  kind: 'image' | 'video' | 'audio' | 'document';
  localUri: string;
  originalName: string;
  mime: string;
  byteSize: number;
  durationMs?: number | null;
  recordingState?: 'recording' | 'paused' | 'finalized' | 'invalid';
  clientUploadId: string;
  attachmentId?: string | null;
  thumbnailUri?: string | null;
  error?: string | null;
};

export type CreateDraftSnapshot = {
  title: string;
  notes: string;
  notesHtml: string;
  notesPlainLocal: string;
  notesFormat: 'plain' | 'html';
  serviceTypeId: string;
  customerId: string;
  customerVehicleId: string;
  customerName: string;
  contactPhone: string;
  address: string;
  lat: number | null;
  lng: number | null;
  destination: string;
  destLat: number | null;
  destLng: number | null;
  price: string;
  driverId: string;
  attachments: DraftAttachment[];
  draftRevision: number;
  dirty: boolean;
  persistedAt: string;
  draftFlushFailed?: boolean;
  notesPlainLocalFallback?: string;
};

export const emptyDraft = (): CreateDraftSnapshot => ({
  title: '',
  notes: '',
  notesHtml: '',
  notesPlainLocal: '',
  notesFormat: 'html',
  serviceTypeId: '',
  customerId: '',
  customerVehicleId: '',
  customerName: '',
  contactPhone: '',
  address: '',
  lat: null,
  lng: null,
  destination: '',
  destLat: null,
  destLng: null,
  price: '',
  driverId: '',
  attachments: [],
  draftRevision: 0,
  dirty: false,
  persistedAt: new Date().toISOString()
});

export function restoreDraft(raw: string | null): { draft: CreateDraftSnapshot; warning: string | null } {
  if (!raw) return { draft: emptyDraft(), warning: null };
  const parsed = JSON.parse(raw) as Partial<CreateDraftSnapshot> & { notes?: string };
  const draft: CreateDraftSnapshot = {
    ...emptyDraft(),
    ...parsed,
    notesHtml: parsed.notesHtml ?? (parsed.notesFormat === 'html' ? parsed.notes ?? '' : parsed.notes ? `<p>${escapeHtml(parsed.notes)}</p>` : ''),
    notesPlainLocal: parsed.notesPlainLocal ?? parsed.notes ?? '',
    notes: parsed.notes ?? parsed.notesPlainLocal ?? '',
    notesFormat: parsed.notesFormat === 'plain' && !parsed.notesHtml ? 'plain' : 'html',
    customerName: typeof parsed.customerName === 'string' ? parsed.customerName : '',
    attachments: Array.isArray(parsed.attachments) ? parsed.attachments : []
  };
  const warning = draft.dirty || draft.draftFlushFailed
    ? 'The latest description changes could not be saved. The last saved description was restored.'
    : null;
  return { draft, warning };
}

export async function readCreateDraft(): Promise<{ draft: CreateDraftSnapshot; warning: string | null }> {
  const raw = await AsyncStorage.getItem(CREATE_DRAFT_KEY);
  return restoreDraft(raw);
}

export async function writeCreateDraft(snapshot: CreateDraftSnapshot): Promise<void> {
  await AsyncStorage.setItem(CREATE_DRAFT_KEY, JSON.stringify({ ...snapshot, persistedAt: new Date().toISOString() }));
}

export async function clearCreateDraft(): Promise<void> {
  await AsyncStorage.removeItem(CREATE_DRAFT_KEY);
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function htmlToPlainLocal(html: string): string {
  return html
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(p|h2|li|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .trim();
}

export function normalizeLinkHref(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value) && /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}([/:?#].*)?$/.test(value)) {
    value = `https://${value}`;
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();
    const href = parsed.toString();
    return href.length > 2048 ? null : href;
  } catch {
    return null;
  }
}
