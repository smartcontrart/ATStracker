'use client';

import React from 'react';
import { BarChart2, Coins, DollarSign } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { AssetCategory } from '@/types/ats';

interface MarketToggleProps {
  value: AssetCategory;
  onChange: (category: AssetCategory) => void;
  size?: 'sm' | 'md';
  fullWidth?: boolean;
  className?: string;
}

const MARKET_OPTIONS: Array<{
  id: AssetCategory;
  label: string;
  shortLabel?: string;
  emoji?: string;
  Icon?: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'stocks', label: 'Stonks', Icon: BarChart2 },
  { id: 'crypto', label: 'Shitcoins', Icon: Coins },
  { id: 'forex', label: 'Fiat', Icon: DollarSign },
  {
    id: 'commodities',
    label: 'Rocks and Barrels',
    shortLabel: 'Rocks & Barrels',
    emoji: '🤘',
  },
];

export const MarketToggle: React.FC<MarketToggleProps> = ({
  value,
  onChange,
  size = 'md',
  fullWidth = false,
  className,
}) => {
  return (
    <div
      role="group"
      aria-label="Switch Asset Class"
      className={cn(
        'rounded-lg border border-slate-200 bg-slate-100 p-1 dark:border-zinc-800 dark:bg-[#080a0f]',
        size === 'sm'
          ? 'grid grid-cols-2 gap-1'
          : 'inline-grid grid-cols-2 gap-1 sm:inline-flex sm:items-center sm:gap-0.5',
        fullWidth && 'w-full',
        className
      )}
    >
      {MARKET_OPTIONS.map(({ id, label, shortLabel, emoji, Icon }) => {
        const isActive = value === id;
        const displayLabel = size === 'sm' && shortLabel ? shortLabel : label;
        return (
          <button
            key={id}
            type="button"
            onClick={() => onChange(id)}
            className={cn(
              'inline-flex items-center justify-center whitespace-nowrap rounded-md font-mono font-bold uppercase tracking-wide transition-all',
              size === 'sm'
                ? 'gap-1 px-1.5 py-1.5 text-[10px]'
                : 'gap-1.5 px-2.5 py-1.5 text-xs',
              isActive
                ? 'bg-amber-500 text-black shadow-sm dark:shadow-[0_0_12px_rgba(245,158,11,0.35)]'
                : 'text-slate-600 hover:text-slate-900 hover:bg-white/70 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800/60'
            )}
          >
            {emoji ? (
              <span
                aria-hidden="true"
                className={cn(
                  'shrink-0 leading-none',
                  size === 'sm' ? 'text-[11px]' : 'text-sm'
                )}
              >
                {emoji}
              </span>
            ) : Icon ? (
              <Icon
                className={cn(
                  'shrink-0',
                  size === 'sm' ? 'h-3 w-3' : 'h-3.5 w-3.5'
                )}
              />
            ) : null}
            <span>{displayLabel}</span>
          </button>
        );
      })}
    </div>
  );
};
