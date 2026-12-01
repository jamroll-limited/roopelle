const BLOCK = '(?:p|ul|ol|li|h[1-6]|table|thead|tbody|tr|td|th|blockquote)';
/**
 * Line breaks typed in a description become visible line breaks, the way WordPress shows them.
 * The text is already sanitised; breaks next to block tags are only formatting and are dropped.
 */
export function autop(html: string): string {
  return html.replace(/\r/g, '').replace(/&nbsp;|\u00a0/g, ' ').replace(/[ \t]*\n[ \t]*/g, '\n').trim()
    .replace(new RegExp(`(</?${BLOCK}\\b[^>]*>)\\s*\\n+\\s*`, 'gi'), '$1').replace(new RegExp(`\\s*\\n+\\s*(</?${BLOCK}\\b[^>]*>)`, 'gi'), '$1')
    .replace(/\n{2,}/g, '<br><br>').replace(/\n/g, '<br>');
}
