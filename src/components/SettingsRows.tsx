import type { ReactNode } from 'react'

/** Grouped rows used by Settings (iOS-style inset list). */
export function Section({ title, children, footer }: { title: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <section className="mt-7">
      <h2 className="px-4 pb-2 text-xs font-semibold tracking-wide text-ink-3 uppercase md:px-0">{title}</h2>
      <div className="divide-y divide-line overflow-hidden border-y border-line bg-surface md:rounded-xl md:border">{children}</div>
      {footer && <p className="px-4 pt-2 text-xs leading-relaxed text-ink-3 md:px-1">{footer}</p>}
    </section>
  )
}

export function Row({ label, value, tone }: { label: ReactNode; value?: ReactNode; tone?: 'ok' | 'warn' }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2.5 text-[15px]">
      <span className="min-w-0 text-ink">{label}</span>
      {value != null && (
        <span
          className={[
            'shrink-0 text-right tabular-nums',
            tone === 'ok' ? 'text-emerald-600 dark:text-emerald-400' : tone === 'warn' ? 'text-accent' : 'text-ink-2',
          ].join(' ')}
        >
          {value}
        </span>
      )}
    </div>
  )
}

export function ActionRow({ label, onClick, destructive, disabled }: { label: string; onClick: () => void; destructive?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`flex min-h-11 w-full items-center px-4 py-2.5 text-left text-[15px] font-medium hover:bg-surface-2 disabled:opacity-40 ${
        destructive ? 'text-red-500' : 'text-accent'
      }`}
    >
      {label}
    </button>
  )
}

/** Row with a segmented control (e.g. Auto / Light / Dark). */
export function SegmentedRow<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2.5 text-[15px]">
      <span className="text-ink">{label}</span>
      <div role="radiogroup" aria-label={label} className="flex rounded-lg bg-surface-2 p-0.5">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => onChange(o.value)}
            className={`rounded-md px-3 py-1 text-[14px] font-medium ${
              value === o.value ? 'bg-surface text-ink shadow-sm' : 'text-ink-2'
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  )
}
