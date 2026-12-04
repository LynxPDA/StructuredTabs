import { Icon } from './Icon';

export const STATUS_COLORS: Record<string, string> = {
  todo: '#8b949e',
  in_progress: '#2f6feb',
  blocked: '#d1242f',
  done: '#1a7f37',
};

interface Props {
  value?: string;
  onChange: (status: string | undefined) => void;
}

const ORDER = ['todo', 'in_progress', 'blocked', 'done'] as const;

export function StatusDot({ value, onChange }: Props) {
  const cycle = () => {
    const index = value ? ORDER.indexOf(value as (typeof ORDER)[number]) : -1;
    const next = ORDER[(index + 1) % (ORDER.length + 1)];
    onChange(next);
  };
  const color = value ? STATUS_COLORS[value] : 'transparent';
  return (
    <button
      type="button"
      title={value ?? 'Без статуса'}
      onClick={(event) => {
        event.stopPropagation();
        cycle();
      }}
      style={{
        width: 12,
        height: 12,
        padding: 0,
        borderRadius: '50%',
        border: value ? 'none' : '1.5px dashed var(--fg-faint)',
        background: color,
        flex: '0 0 auto',
        cursor: 'pointer',
      }}
    />
  );
}

export function TaskBadge({ done = 0, total = 0 }: { done?: number; total?: number }) {
  if (!total) return null;
  const complete = done === total;
  return (
    <span
      title={`Чеклист: ${done} из ${total}`}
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
