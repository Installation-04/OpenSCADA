import { formatValue, presentation } from '../format';
import { PRIORITY_ICON } from '../alarms';
import { useTag, useTagAlarm, useTagInfo } from '../hooks';
import { t } from '../i18n';
import type { WidgetProps } from './types';

export function Value({ props }: WidgetProps) {
  const tag = props.tag as string | undefined;
  const snap = useTag(tag);
  const info = useTagInfo(tag);
  const alarm = useTagAlarm(tag);
  const state = presentation(snap);
  const unit = (props.unit as string | undefined) ?? info?.unit ?? '';
  return (
    <div
      className={`w-value q-${state}${alarm ? ` has-alarm p-${alarm.priority}` : ''}`}
      title={state === 'bad' ? t('badValue') : state === 'stale' ? t('stale') : tag}
    >
      {alarm && (
        <span
          className={`badge p-${alarm.priority} corner`}
          title={`${t(alarm.priority)}: ${alarm.description ?? alarm.name}`}
          data-testid={`alarm-badge-${tag}`}
        >
          {PRIORITY_ICON[alarm.priority]}
        </span>
      )}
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
