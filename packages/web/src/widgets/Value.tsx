import { formatValue, presentation } from '../format';
import { useTag, useTagInfo } from '../hooks';
import { t } from '../i18n';
import type { WidgetProps } from './types';

export function Value({ props }: WidgetProps) {
  const tag = props.tag as string | undefined;
  const snap = useTag(tag);
  const info = useTagInfo(tag);
  const state = presentation(snap);
  const unit = (props.unit as string | undefined) ?? info?.unit ?? '';
  return (
    <div
      className={`w-value q-${state}`}
      title={state === 'bad' ? t('badValue') : state === 'stale' ? t('stale') : tag}
    >
      <div className="w-label">{(props.label as string | undefined) ?? tag}</div>
      <div className="w-reading" data-testid={`value-${tag}`}>
        <span className="num">{formatValue(snap, props.decimals as number | undefined)}</span>
        {state !== 'bad' && unit ? <span className="unit"> {unit}</span> : null}
        {state === 'stale' || state === 'uncertain' ? (
          <span className="flag" aria-label={t('stale')}>
            {' '}
            ⚠
          </span>
        ) : null}
      </div>
    </div>
  );
}
