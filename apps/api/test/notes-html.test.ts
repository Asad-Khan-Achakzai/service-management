import { describe, expect, it } from 'vitest';
import { htmlToPlain, normalizeHref, prepareNotes, sanitizeNotesHtml } from '../src/core/files/notes-html';

describe('notes HTML sanitizer', () => {
  it('rewrites strong/em, keeps canonical marks, and derives notesPlain', () => {
    const result = sanitizeNotesHtml('<html><body><p><strong>Bold</strong> and <em>italic</em></p><h2>Head</h2><ul><li>One</li></ul><p><a href="example.com">site</a></p></body></html>');
    expect(result.notes).toContain('<b>Bold</b>');
    expect(result.notes).toContain('<i>italic</i>');
    expect(result.notes).toContain('<h2>Head</h2>');
    expect(result.notes).toContain('<ul><li>One</li></ul>');
    expect(result.notes).toContain('href="https://example.com/"');
    expect(result.notes).not.toContain('<strong>');
    expect(result.notes).not.toContain('<em>');
    expect(result.notesPlain).toContain('Bold and italic');
    expect(result.notesFormat).toBe('html');
  });

  it('drops javascript links and keeps the text', () => {
    const result = sanitizeNotesHtml('<p><a href="javascript:alert(1)">click</a></p>');
    expect(result.notes).toContain('click');
    expect(result.notes).not.toContain('<a ');
    expect(normalizeHref('javascript:alert(1)')).toBeNull();
    expect(normalizeHref('https://VSP.Example/path')).toBe('https://vsp.example/path');
  });

  it('treats missing notesFormat as plain and ignores client notesPlain', () => {
    const prepared = prepareNotes({ notes: 'Front left' });
    expect(prepared).toEqual({ notes: 'Front left', notesPlain: 'Front left', notesFormat: 'plain' });
    expect(htmlToPlain('<p>Hello<br>world</p>')).toBe('Hello\nworld');
  });
});
