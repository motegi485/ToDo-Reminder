import { BarChart2, CircleCheckBig, ListTodo, Settings } from 'lucide-react';
import type { FlightTarget } from '@/lib/completionFlight';

/** 下のナビ（BottomNav）とサイドバー（Sidebar）で共有する項目。 */
export const NAV_ITEMS = [
  { to: '/', icon: ListTodo, label: 'リスト' },
  { to: '/done', icon: CircleCheckBig, label: '完了済み' },
  { to: '/report', icon: BarChart2, label: 'レポート' },
  { to: '/settings', icon: Settings, label: '設定' },
];

/**
 * 項目のアイコンの入れ物に付ける属性。吸い込みの行き先として探す（completionFlight.ts）。
 * 完了したカードは「完了済み」へ、未完了に戻したカードは「リスト」へ吸い込まれる。
 */
export function navIconProps(to: string): { 'data-flight-target'?: FlightTarget } {
  if (to === '/done') return { 'data-flight-target': 'done' };
  if (to === '/') return { 'data-flight-target': 'list' };
  return {};
}
