import type { ComponentType } from 'react';
import { AlarmTable } from './AlarmTable';
import { Button } from './Button';
import { Indicator } from './Indicator';
import { Setpoint } from './Setpoint';
import { Trend } from './Trend';
import { Value } from './Value';
import type { WidgetProps } from './types';

/** Widget types known to the runtime. Plugin widgets register here in a later milestone. */
export const widgets: Record<string, ComponentType<WidgetProps>> = {
  value: Value,
  indicator: Indicator,
  trend: Trend,
  alarmTable: AlarmTable,
  button: Button,
  setpoint: Setpoint,
};
