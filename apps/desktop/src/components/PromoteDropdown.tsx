import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

interface PromoteDropdownProps {
  value: string;
  workspaces: string[];
  onChange: (nextVal: string) => void;
}

export const PromoteDropdown: React.FC<PromoteDropdownProps> = ({
  value,
  workspaces,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const options = [
    { val: '', label: '→ INBOX' },
    ...workspaces.map((w) => ({ val: w, label: `→ &${w}` })),
  ];
  const currentLabel = value ? `→ &${value}` : '→ INBOX';

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="snappy inline-flex items-center gap-1 bg-white/90 hover:bg-white dark:bg-white/[0.1] dark:hover:bg-white/[0.16] border border-black/10 dark:border-white/15 rounded-lg px-2 py-0.5 text-[10.5px] font-mono text-slate-800 dark:text-slate-100"
      >
        <span>{currentLabel}</span>
        <ChevronDown className="w-3 h-3 opacity-60" />
      </button>

      {open && (
        <div className="frosted-panel absolute left-0 top-[calc(100%+4px)] z-50 min-w-[126px] rounded-xl p-1 flex flex-col gap-0.5 text-[11px] font-mono text-slate-700 dark:text-slate-200">
          {options.map((opt) => {
            const active = opt.val === value;
            return (
              <button
                key={opt.val || '__inbox'}
                type="button"
                onClick={() => {
                  onChange(opt.val);
                  setOpen(false);
                }}
                className={`snappy w-full text-left px-2 py-1 rounded-lg flex items-center justify-between gap-2 ${
                  active
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                    : 'hover:bg-slate-100 dark:hover:bg-white/[0.08]'
                }`}
              >
                <span>{opt.label}</span>
                {active && <Check className="w-3 h-3" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
