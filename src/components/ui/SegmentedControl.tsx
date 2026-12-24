interface Option<T extends string> {
  value: T;
  label: string;
}

interface Props<T extends string> {
  options: ReadonlyArray<Option<T>>;
  value: T;
  onChange: (next: T) => void;
  disabled?: boolean;
  ariaLabel?: string;
  /** 幅いっぱいに等分し、押せる高さを 44px にする。 */
  block?: boolean;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  disabled,
  ariaLabel,
  block,
}: Props<T>) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={[
        'rounded-lg p-1 gap-1 dark:bg-slate-800',
        // 幅いっぱいの版はページの地色（slate-50）の上に直接置くので、一段濃くする。
        block ? 'grid auto-cols-fr grid-flow-col bg-slate-200' : 'inline-flex bg-slate-100',
      ].join(' ')}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(opt.value)}
            className={[
              'px-3 py-1.5 text-[0.9375rem] rounded-md transition-colors',
              block ? 'min-h-[44px]' : '',
              active
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white'
                : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200',
              disabled ? 'opacity-50 cursor-not-allowed' : '',
            ].join(' ')}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
