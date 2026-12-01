/** Eyebrow chip, large heading, optional control on the right, and the rule below. */
export function SectionHead({ eyebrow, title, children }: { eyebrow?: string | null; title?: string | null; children?: React.ReactNode }) {
  return <div className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 border-b border-line pb-5 lg:mb-12 lg:pb-7"><div>{eyebrow && <p className="chip mb-1">{eyebrow}</p>}{title && <h2 className="h-sec">{title}</h2>}</div>{children}</div>;
}
