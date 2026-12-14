import { presentation } from '../format';
import { useTag } from '../hooks';
import { t } from '../i18n';
import type { WidgetProps } from './types';

/** ISA-101 style status lamp: neutral grey, no colour for normal states. */
export function Indicator({ props }: WidgetProps) {
  const tag = props.tag as string | undefined;
  const snap = useTag(tag);
  const state = presentation(snap);
  const on = state !== 'bad' && Boolean(snap?.value);
  const text =
    state === 'bad'
      ? '???'
      : on
        ? ((props.onText as string) ?? t('on'))
        : ((props.offText as string) ?? t('off'));
  return (
    <div className={`w-indicator q-${state}`} data-on={on} data-testid={`indicator-${tag}`}>
      <span className={`lamp ${on ? 'lamp-on' : 'lamp-off'}`} aria-hidden="true" />
      <span className="w-label">{(props.label as string | undefined) ?? tag}</span>
      <span className="state">{text}</span>
    </div>
  );
}
