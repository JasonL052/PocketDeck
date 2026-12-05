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
