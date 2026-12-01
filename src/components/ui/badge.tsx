import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center rounded border px-2 py-0.5 text-xs font-semibold transition-colors',
  {
    variants: {
      variant: {
        default:
          'border-slate-200 bg-slate-100 text-slate-800 dark:border-zinc-700 dark:bg-zinc-800/90 dark:text-zinc-200',
        support:
          'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/45 dark:bg-emerald-500/15 dark:text-emerald-300 dark:shadow-[0_0_10px_rgba(16,185,129,0.12)]',
        resistance:
          'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/45 dark:bg-rose-500/15 dark:text-rose-300 dark:shadow-[0_0_10px_rgba(244,63,94,0.12)]',
        amber:
          'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/50 dark:bg-amber-500/15 dark:text-amber-300 dark:shadow-[0_0_10px_rgba(245,158,11,0.14)]',
        sky: 'border-sky-300 bg-sky-50 text-sky-800 dark:border-cyan-500/45 dark:bg-cyan-500/15 dark:text-cyan-300',
        outline:
          'border-slate-300 bg-white text-slate-700 dark:border-zinc-700 dark:text-zinc-300 dark:bg-[#10141f]',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { Badge, badgeVariants };
