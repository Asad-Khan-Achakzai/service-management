import sanitizeHtml from 'sanitize-html';
import { ATTACHMENT_LIMITS } from '@vsp/shared';
import { AppError } from '../errors';

const ALLOWED_TAGS = ['p', 'br', 'b', 'i', 'h2', 'ul', 'ol', 'li', 'a'];

export function normalizeHref(raw: string | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value) && /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}([/:?#].*)?$/.test(value)) {
    value = `https://${value}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  parsed.protocol = parsed.protocol.toLowerCase();
  parsed.hostname = parsed.hostname.toLowerCase();
  const href = parsed.toString();
  if (href.length > 2048) return null;
  return href;
}

function unwrapDocument(html: string): string {
  return html.replace(/<\/?(html|head|body)(\s[^>]*)?>/gi, '');
}

function rewriteAliases(html: string): string {
  return html
    .replace(/<\s*strong(\s[^>]*)?>/gi, '<b>')
    .replace(/<\s*\/\s*strong\s*>/gi, '</b>')
    .replace(/<\s*em(\s[^>]*)?>/gi, '<i>')
    .replace(/<\s*\/\s*em\s*>/gi, '</i>');
}

function dropInvalidLinks(html: string): string {
  return html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_match, attrs: string, inner: string) => {
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const href = normalizeHref(hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3]);
    if (!href) return inner;
    return `<a href="${href.replace(/"/g, '&quot;')}">${inner}</a>`;
  });
}

export function htmlToPlain(html: string): string {
  return html
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(p|h2|li|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function sanitizeNotesHtml(input: string): { notes: string; notesPlain: string; notesFormat: 'html' } {
  const rewritten = dropInvalidLinks(rewriteAliases(unwrapDocument(input)));
  const notes = sanitizeHtml(rewritten, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: { a: ['href'] },
    allowedSchemes: ['http', 'https'],
    allowProtocolRelative: false
  }).trim();
  const notesPlain = htmlToPlain(notes);
  if (notesPlain.length > ATTACHMENT_LIMITS.notesPlainMax) {
    throw new AppError('VALIDATION', 'Description cannot exceed 8,000 characters');
  }
  return { notes, notesPlain, notesFormat: 'html' };
}

export function prepareNotes(input: { notes?: string; notesFormat?: 'plain' | 'html' }): {
  notes: string | null;
  notesPlain: string | null;
  notesFormat: 'plain' | 'html';
} {
  const raw = input.notes?.trim() ?? '';
  if (!raw) return { notes: null, notesPlain: null, notesFormat: input.notesFormat === 'html' ? 'html' : 'plain' };
  if (input.notesFormat === 'html') return sanitizeNotesHtml(raw);
  if (raw.length > ATTACHMENT_LIMITS.notesPlainMax) {
    throw new AppError('VALIDATION', 'Description cannot exceed 8,000 characters');
  }
  return { notes: raw, notesPlain: raw, notesFormat: 'plain' };
}
