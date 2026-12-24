import { BarChart2, CircleCheckBig, ListTodo, Settings } from 'lucide-react';

/** 下のナビ（BottomNav）とサイドバー（Sidebar）で共有する項目。 */
export const NAV_ITEMS = [
  { to: '/', icon: ListTodo, label: 'リスト' },
  { to: '/done', icon: CircleCheckBig, label: '完了済み' },
  { to: '/report', icon: BarChart2, label: 'レポート' },
  { to: '/settings', icon: Settings, label: '設定' },
];

/**
 * 項目のアイコンの入れ物に付ける属性。完了済みのアイコンには `data-completed-bin` を付ける
 * （完了したカードが吸い込まれる先として探す）。
 */
export function navIconProps(to: string): { 'data-completed-bin'?: true } {
  return to === '/done' ? { 'data-completed-bin': true } : {};
}
