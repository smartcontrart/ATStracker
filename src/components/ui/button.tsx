import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber-500 disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default:
          'bg-amber-500 text-black font-bold shadow-sm dark:shadow-[0_0_16px_rgba(245,158,11,0.28)] hover:bg-amber-400 active:scale-[0.99]',
        destructive:
          'bg-rose-50 text-rose-700 border border-rose-300 hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/50 dark:hover:bg-rose-500/25 font-semibold',
        outline:
          'border border-slate-300 bg-white text-slate-700 shadow-sm hover:border-amber-500 hover:bg-slate-50 hover:text-slate-950 dark:border-zinc-700/90 dark:bg-[#10141f] dark:text-zinc-200 dark:hover:border-amber-500/60 dark:hover:bg-[#161c2b] dark:hover:text-white',
        secondary:
          'bg-slate-100 text-slate-800 border border-slate-200 hover:bg-slate-200 dark:bg-zinc-800/90 dark:text-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-white',
        ghost:
          'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-zinc-400 dark:hover:bg-zinc-800/80 dark:hover:text-zinc-100',
        link: 'text-amber-600 dark:text-amber-400 underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4 py-2',
        sm: 'h-8 rounded-md px-3 text-xs',
        lg: 'h-10 rounded-md px-6',
        icon: 'h-8 w-8',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => {
    return (
      <button
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = 'Button';

export { Button, buttonVariants };
