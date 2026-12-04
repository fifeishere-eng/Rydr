import React from 'react';

interface RydrLogoProps {
  compact?: boolean;
}

export const RydrLogo: React.FC<RydrLogoProps> = ({ compact = false }) => (
  <div className="flex items-center gap-2.5 select-none">
    <svg width="32" height="32" viewBox="0 0 64 64" fill="none" aria-hidden="true" className="shrink-0">
      <rect width="64" height="64" rx="14" fill="#0B1815" stroke="#0F9D68" strokeWidth="2.5" />
      <path d="M19 15V49" stroke="#FFFFFF" strokeWidth="5.5" strokeLinecap="round" />
      <path d="M19 17.5H34C40.5 17.5 44.5 21 44.5 26.5C44.5 32 40.5 35.5 34 35.5H19" stroke="#FFFFFF" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M31 35.5L44.5 49" stroke="#0F9D68" strokeWidth="5.5" strokeLinecap="round" />
      <circle cx="19" cy="15.5" r="4" fill="#FFFFFF" />
      <circle cx="19" cy="49" r="4" fill="#FFFFFF" />
      <circle cx="44.5" cy="49" r="4.5" fill="#F59E0B" />
    </svg>
    {!compact && (
      <div className="leading-tight">
        <div className="text-base font-bold text-white tracking-tight">Rydr CMS</div>
        <div className="text-[10px] font-medium text-emerald-400 uppercase tracking-wider">Lagos Operations</div>
      </div>
    )}
  </div>
);
