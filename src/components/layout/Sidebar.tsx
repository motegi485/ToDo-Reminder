import { NavLink } from 'react-router-dom';
import { NAV_ITEMS, navIconProps } from './navItems';

export function Sidebar() {
  return (
    // 画面に固定する。本文と一緒に流れると、下へスクロールしたときに「完了済み」が画面の外へ出る。
    <aside className="hidden lg:flex lg:sticky lg:top-0 lg:h-lvh lg:self-start overflow-y-auto flex-col w-56 shrink-0 border-r border-slate-200 dark:border-slate-800 p-4 gap-1">
      <div className="px-3 py-4 text-lg font-semibold">ToDo リマインダー</div>
      <nav className="flex flex-col gap-1">
        {NAV_ITEMS.map(({ to, icon: Icon, label }) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/'}
            className={({ isActive }) =>
              [
                'flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors',
                isActive
                  ? 'bg-brand-600 text-white dark:bg-brand-400 dark:text-slate-900'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
              ].join(' ')
            }
          >
            <span className="flex" {...navIconProps(to)}>
              <Icon size={18} />
            </span>
            {label}
          </NavLink>
        ))}
      </nav>
    </aside>
  );
}
