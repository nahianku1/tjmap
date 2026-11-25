import * as React from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export type MetricTone = 'primary' | 'sky' | 'amber' | 'violet' | 'emerald' | 'rose';

const METRIC_TONES: Record<MetricTone, { icon: string; glow: string }> = {
  primary: {
    icon: 'border-primary/20 bg-primary/10 text-primary',
    glow: 'bg-teal-400/15',
  },
  sky: {
    icon: 'border-sky-500/20 bg-sky-500/10 text-sky-600 dark:text-sky-300',
    glow: 'bg-sky-400/12',
  },
  amber: {
    icon: 'border-amber-500/20 bg-amber-500/10 text-amber-600 dark:text-amber-300',
    glow: 'bg-amber-400/12',
  },
  violet: {
    icon: 'border-violet-500/20 bg-violet-500/10 text-violet-600 dark:text-violet-300',
    glow: 'bg-violet-500/12',
  },
  emerald: {
    icon: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300',
    glow: 'bg-emerald-400/12',
  },
  rose: {
    icon: 'border-rose-500/20 bg-rose-500/10 text-rose-600 dark:text-rose-300',
    glow: 'bg-rose-500/12',
  },
};

export function MetricCard({
  label,
  value,
  icon: Icon,
  tone = 'primary',
  detail,
  compact = false,
  loading = false,
  className,
}: {
  label: string;
  value: number;
  icon: LucideIcon;
  tone?: MetricTone;
  detail?: string;
  compact?: boolean;
  loading?: boolean;
  className?: string;
}) {
  const styles = METRIC_TONES[tone];
  return (
    <div
      className={cn(
        'group relative overflow-hidden rounded-2xl border border-white/60 bg-white/55 shadow-[0_16px_40px_-34px_rgba(15,23,42,0.7)] backdrop-blur-xl transition-all duration-300 hover:-translate-y-0.5 hover:border-primary/25 dark:border-white/[0.08] dark:bg-white/[0.035]',
        compact ? 'p-2.5' : 'p-3.5',
        className,
      )}
    >
      <div
        className={cn(
          'pointer-events-none absolute -right-8 -top-8 size-20 rounded-full opacity-70 blur-2xl transition-opacity duration-300 group-hover:opacity-100',
          styles.glow,
        )}
      />
      <div className="relative flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[9px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            {label}
          </p>
          {loading ? (
            <div className="mt-2 h-7 w-14 animate-pulse rounded-lg bg-muted" />
          ) : (
            <p
              className={cn(
                'mt-1.5 font-display font-semibold leading-none tracking-tight text-foreground',
                compact ? 'text-xl' : 'text-[27px]',
              )}
            >
              {value.toLocaleString()}
            </p>
          )}
          {detail ? (
            <p className="mt-1.5 truncate text-[9.5px] text-muted-foreground">{detail}</p>
          ) : null}
        </div>
        <span
          className={cn(
            'grid shrink-0 place-items-center rounded-xl border',
            styles.icon,
            compact ? 'size-7' : 'size-9',
          )}
        >
          <Icon className={compact ? 'size-3.5' : 'size-4'} />
        </span>
      </div>
    </div>
  );
}

function Card({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card"
      className={cn(
        'rounded-2xl border border-white/60 bg-white/70 text-card-foreground shadow-[0_20px_50px_-30px_rgba(15,23,42,0.45)] backdrop-blur-xl dark:border-white/[0.08] dark:bg-white/[0.035]',
        className,
      )}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-1.5 p-5', className)} {...props} />;
}

function CardTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('font-display text-base font-semibold tracking-tight', className)} {...props} />;
}

function CardDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('text-sm text-muted-foreground', className)} {...props} />;
}

function CardContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('p-5 pt-0', className)} {...props} />;
}

function CardFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex items-center p-5 pt-0', className)} {...props} />;
}

export { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter };
