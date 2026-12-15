'use client';
import { Plus, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';

interface Props {
  name: string; label: string; initial: string[]; hint?: string;
  maxLength: number; limit?: number; required?: boolean;
}

/** Like the record pickers, submit only committed choices, one per line. */
export function ChoiceChips({ name, label, initial, hint, maxLength, limit, required }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState(initial);
  const [draft, setDraft] = useState('');
  const text = draft.trim();
  const full = limit !== undefined && items.length >= limit;
  const duplicate = items.some((item) => item.trim().toLowerCase() === text.toLowerCase());
  const problem = full ? `Limit: ${limit}. Remove a choice to add another.` : duplicate ? 'Already added.' : '';
  function change(next: string[]) {
    setItems(next);
    input.current?.dispatchEvent(new Event('input', { bubbles: true })); // Mark the enclosing dialog dirty, including on removal.
    input.current?.focus();
  }
  function create() {
    if (!text || problem) return;
    change([...items, text]);
    setDraft('');
  }
  return <div className="min-w-0">
    <label className="label" htmlFor={id}>{label}</label>
    <input type="hidden" name={name} value={items.join('\n')} />
    <div className="field flex flex-wrap items-center gap-1.5 p-2 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/15">
      {items.map((item, i) => <span key={`${item}-${i}`} className="inline-flex max-w-full items-center rounded-2xl bg-soft pl-3 text-sm font-medium text-brand-dark">
        <span className="min-w-0 py-1 [overflow-wrap:anywhere]">{item}</span>
        <button type="button" className="grid size-8 shrink-0 place-items-center rounded-full hover:bg-brand hover:text-white pointer-coarse:size-11" aria-label={`Remove ${item}`} onClick={() => change(items.filter((_, index) => index !== i))}><X size={15} aria-hidden /></button>
      </span>)}
      <input id={id} ref={(el) => {
        input.current = el;
        el?.setCustomValidity(text ? 'Create this choice or clear the text before saving.' : required && !items.length ? 'Add at least one choice.' : '');
      }} className="min-h-9 min-w-0 flex-[1_1_9rem] scroll-mt-28 px-1 placeholder:text-body focus:outline-none" autoComplete="off" maxLength={maxLength}
        placeholder={full ? 'Limit reached' : 'Type to add…'} readOnly={full} aria-describedby={`${id}-status ${id}-hint`} value={draft} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') { e.preventDefault(); create(); }
          if (e.key === 'Escape' && draft) { e.preventDefault(); e.stopPropagation(); setDraft(''); }
        }} />
    </div>
    <div id={`${id}-status`} role="status">
      {problem ? <p className="mt-1 text-sm text-brand-dark">{problem}</p> : text && <button type="button" className="mt-2 inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-2xl border border-brand px-3 py-1 text-left text-sm font-semibold text-brand-dark hover:bg-soft" onClick={create}>
        <Plus size={16} className="shrink-0" aria-hidden /><span className="[overflow-wrap:anywhere]">Create “{text}”</span>
      </button>}
    </div>
    <p id={`${id}-hint`} className="mt-1 text-sm">{hint}<span className="sr-only"> Press Enter to create a choice or Escape to clear the input. {items.length} choices.</span></p>
  </div>;
}
