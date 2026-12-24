import { NavLink } from 'react-router-dom';
import { NAV_ITEMS, navIconProps } from './navItems';

export function BottomNav() {
  return (
    <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 safe-bottom">
      <ul className="grid grid-cols-4">
        {NAV_ITEMS.map(({ to, icon: Icon, label }) => (
          <li key={to}>
            <NavLink
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                [
                  'flex flex-col items-center justify-center py-2 gap-0.5 text-xs transition-colors',
                  isActive
                    ? 'text-brand-600 dark:text-brand-300'
                    : 'text-slate-500 dark:text-slate-400',
                ].join(' ')
              }
            >
              <span className="flex" {...navIconProps(to)}>
                <Icon className="h-[1.375rem] w-[1.375rem]" />
              </span>
              <span className="whitespace-nowrap">{label}</span>
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
