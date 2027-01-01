'use client'

import { useEffect, useRef } from 'react'

import Button from '@mui/material/Button'
import Typography from '@mui/material/Typography'

import { ATTACHMENT_LIMITS } from '@vsp/shared'

import { htmlToPlain } from './intakePayload'

const ALLOWED = new Set(['P', 'BR', 'B', 'I', 'H2', 'UL', 'OL', 'LI', 'A', 'STRONG', 'EM', 'DIV'])

function sanitizeEditorHtml(html) {
  if (typeof window === 'undefined') return html || ''

  const template = document.createElement('template')

  template.innerHTML = html || ''

  const walk = node => {
    const children = Array.from(node.childNodes)

    for (const child of children) {
      if (child.nodeType === Node.TEXT_NODE) continue
      if (child.nodeType !== Node.ELEMENT_NODE) {
        child.remove()
        continue
      }

      if (!ALLOWED.has(child.tagName)) {
        while (child.firstChild) node.insertBefore(child.firstChild, child)
        child.remove()
        continue
      }

      if (child.tagName === 'A') {
        const href = child.getAttribute('href') || ''

        if (!/^https?:\/\//i.test(href)) child.removeAttribute('href')
        Array.from(child.attributes).forEach(attr => {
          if (attr.name !== 'href') child.removeAttribute(attr.name)
        })
      } else {
        Array.from(child.attributes).forEach(attr => child.removeAttribute(attr.name))
      }

      if (child.tagName === 'STRONG') {
        const bold = document.createElement('b')

        bold.innerHTML = child.innerHTML
        child.replaceWith(bold)
        walk(bold)
        continue
      }

      if (child.tagName === 'EM') {
        const italic = document.createElement('i')

        italic.innerHTML = child.innerHTML
        child.replaceWith(italic)
        walk(italic)
        continue
      }

      if (child.tagName === 'DIV') {
        const paragraph = document.createElement('p')

        paragraph.innerHTML = child.innerHTML
        child.replaceWith(paragraph)
        walk(paragraph)
        continue
      }

      walk(child)
    }
  }

  walk(template.content)

  return template.innerHTML
}

export default function DescriptionEditor({ html, disabled, error, onChange }) {
  const editor = useRef(null)
  const plain = htmlToPlain(html)

  useEffect(() => {
    if (!editor.current) return
    if (editor.current.innerHTML !== (html || '')) editor.current.innerHTML = html || ''
  }, [html])

  const emit = () => {
    const nextHtml = sanitizeEditorHtml(editor.current?.innerHTML || '')
    const nextPlain = htmlToPlain(nextHtml)

    onChange(nextHtml, nextPlain)
  }

  const command = name => {
    if (disabled) return
    editor.current?.focus()
    document.execCommand(name, false)
    emit()
  }

  const addLink = () => {
    if (disabled) return
    const href = window.prompt('Link URL', 'https://')

    if (!href) return
    editor.current?.focus()
    document.execCommand('createLink', false, href)
    emit()
  }

  return (
    <div>
      <Typography variant='body2' className='mbe-2'>Description</Typography>
      <div className='flex flex-wrap gap-2 mbe-2'>
        <Button size='small' variant='outlined' disabled={disabled} onClick={() => command('bold')} aria-label='Bold'>Bold</Button>
        <Button size='small' variant='outlined' disabled={disabled} onClick={() => command('italic')} aria-label='Italic'>Italic</Button>
        <Button size='small' variant='outlined' disabled={disabled} onClick={() => command('insertUnorderedList')} aria-label='Bulleted list'>List</Button>
        <Button size='small' variant='outlined' disabled={disabled} onClick={() => command('insertOrderedList')} aria-label='Numbered list'>Numbers</Button>
        <Button size='small' variant='outlined' disabled={disabled} onClick={() => { editor.current?.focus(); document.execCommand('formatBlock', false, 'h2'); emit() }} aria-label='Heading'>Heading</Button>
        <Button size='small' variant='outlined' disabled={disabled} onClick={addLink} aria-label='Add link'>Link</Button>
      </div>
      <div
        ref={editor}
        role='textbox'
        aria-multiline='true'
        aria-label='Service description'
        contentEditable={!disabled}
        suppressContentEditableWarning
        onInput={emit}
        onBlur={emit}
        className='border rounded p-3 min-bs-[140px]'
        style={{ outline: 'none', borderColor: error ? 'var(--mui-palette-error-main)' : 'var(--mui-palette-divider)' }}
      />
      <Typography variant='caption' color={plain.length > ATTACHMENT_LIMITS.notesPlainMax ? 'error' : 'text.secondary'}>
        {plain.length} / {ATTACHMENT_LIMITS.notesPlainMax}
      </Typography>
      {error ? <Typography color='error' variant='caption' display='block'>{error}</Typography> : null}
    </div>
  )
}
