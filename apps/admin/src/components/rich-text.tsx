'use client';
import { Bold, Code, Heading3, Italic, Link2, List, ListOrdered, Redo2, RemoveFormatting, Underline, Undo2, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

const TOOLS: [string, LucideIcon, string, string?][] = [['Bold', Bold, 'bold'], ['Italic', Italic, 'italic'], ['Underline', Underline, 'underline'], ['Heading', Heading3, 'formatBlock', 'h3'], ['Bulleted list', List, 'insertUnorderedList'], ['Numbered list', ListOrdered, 'insertOrderedList'], ['Clear formatting', RemoveFormatting, 'removeFormat'], ['Undo', Undo2, 'undo'], ['Redo', Redo2, 'redo']];
/** The server cleans what is saved; this keeps pasted code from running in the editor before that. */
function safe(html: string) {
  const d = new DOMParser().parseFromString(html, 'text/html'); d.querySelectorAll('script,style,iframe,object,embed,form,input,button,img,svg,video,audio,link,meta,base,noscript,template,xmp,noembed,noframes,plaintext,math,textarea,select,title').forEach((e) => e.remove());
  d.querySelectorAll('*').forEach((e) => { for (const a of [...e.attributes]) if (!(a.name === 'href' && /^(https?:\/\/|\/|mailto:|tel:)/i.test(a.value) && !/[<>]/.test(a.value))) e.removeAttribute(a.name); }); return d.body.innerHTML;
}
/** Small formatted-text editor. The saved HTML is cleaned by the server. Untouched text is submitted exactly as it was. */
export function RichText({ name, label, initial, optional, disabled, onChange }: { name: string; label: string; initial: string; optional?: boolean; disabled?: boolean; onChange?: () => void }) {
  const [html, setHtml] = useState(initial); const [source, setSource] = useState(false); const box = useRef<HTMLDivElement>(null); const id = useId();
  useEffect(() => { if (!source && box.current) box.current.innerHTML = safe(html); // set from outside typing only
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);
  const read = () => { const e = box.current; if (!e) return; const t = e.innerHTML.replace(/<div([^>]*)>/g, '<p$1>').replace(/<\/div>/g, '</p>'); setHtml(e.textContent?.trim() ? t : ''); onChange?.(); };
  const run = (cmd: string, arg?: string) => { box.current?.focus(); if (cmd === 'formatBlock' && document.queryCommandValue('formatBlock') === arg) arg = 'p'; // a second press returns to normal text
    document.execCommand('defaultParagraphSeparator', false, 'p'); document.execCommand(cmd, false, arg); read(); };
  const link = () => { const u = prompt('Link address, starting with https:// or /'); if (!u) return; if (/^(https?:\/\/|\/)/.test(u)) run('createLink', u); else alert('A link must start with https:// or /'); };
  const tool = 'grid size-9 place-items-center rounded-lg transition-colors hover:bg-soft hover:text-brand disabled:opacity-40';
  return <div><span id={id} className="label">{label}{optional && <span className="font-normal"> (optional)</span>}</span><input type="hidden" name={name} value={html} /><div className="overflow-hidden rounded-xl border border-[#948a8e] focus-within:border-brand focus-within:shadow-[0_0_0_3px_rgb(191_23_64/.12)]"><div role="toolbar" aria-label={`Formatting of ${label.toLowerCase()}`} className="flex flex-wrap gap-0.5 border-b border-line bg-tint p-1.5">{TOOLS.map(([l, I, c, a]) => <button key={l} type="button" aria-label={l} title={l} disabled={disabled || source} className={tool} onMouseDown={(e) => e.preventDefault()} onClick={() => run(c, a)}><I size={16} aria-hidden /></button>)}<button type="button" aria-label="Link" title="Link" disabled={disabled || source} className={tool} onMouseDown={(e) => e.preventDefault()} onClick={link}><Link2 size={16} aria-hidden /></button><button type="button" aria-label="Edit HTML" title="Edit HTML" aria-pressed={source} disabled={disabled} className={`${tool} ml-auto ${source ? 'bg-soft text-brand' : ''}`} onClick={() => setSource(!source)}><Code size={16} aria-hidden /></button></div>
    {source ? <textarea aria-labelledby={id} rows={9} className="block w-full bg-white p-3.5 font-mono text-sm text-ink outline-none" value={html} onChange={(e) => { setHtml(e.target.value); onChange?.(); }} /> : <div ref={box} role="textbox" aria-multiline aria-labelledby={id} tabIndex={0} contentEditable={!disabled} suppressContentEditableWarning data-placeholder="Write here" className="rich bg-white" onInput={read} onPaste={(e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); }} />}</div></div>;
}
