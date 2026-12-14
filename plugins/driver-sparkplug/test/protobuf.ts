// Independent protobuf implementation (protobufjs) loaded from the official Sparkplug B .proto.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import protobuf from 'protobufjs';

const proto = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures/sparkplug_b.proto',
);
const root = protobuf.loadSync(proto);
export const PayloadType = root.lookupType('org.eclipse.tahu.protobuf.Payload');

export interface RefMetric {
  name?: string;
  alias?: number | bigint;
  timestamp?: number;
  datatype?: number;
  isNull?: boolean;
  isHistorical?: boolean;
  intValue?: number;
  longValue?: number | bigint;
  floatValue?: number;
  doubleValue?: number;
  booleanValue?: boolean;
  stringValue?: string;
}

export function refEncode(p: {
  timestamp?: number;
  seq?: number;
  metrics: RefMetric[];
}): Uint8Array {
  const msg = PayloadType.fromObject(p);
  const err = PayloadType.verify(msg);
  if (err) throw new Error(err);
  return PayloadType.encode(msg).finish();
}

export function refDecode(buf: Uint8Array): {
  timestamp?: { toString(): string };
  seq?: { toString(): string };
  metrics: Array<Record<string, unknown>>;
} {
  return PayloadType.toObject(PayloadType.decode(buf), {
    longs: String,
    defaults: false,
  }) as never;
}
