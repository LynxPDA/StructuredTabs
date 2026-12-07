import { Icon } from './Icon';
import { t } from '@/lib/i18n';

export function TaskBadge({ done = 0, total = 0 }: { done?: number; total?: number }) {
  if (!total) return null;
  const complete = done === total;
  return (
    <span
      title={t('badge.tasks', { done, total })}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        fontSize: 10.5,
        fontVariantNumeric: 'tabular-nums',
        color: complete ? 'var(--ok)' : 'var(--fg-dim)',
        flex: '0 0 auto',
      }}
    >
      <Icon name="check" size={10} strokeWidth={2.2} />
      {done}/{total}
    </span>
  );
}
