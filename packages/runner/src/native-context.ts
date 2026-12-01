import type { RemoteWork } from '@synauta/contracts';
export function nativeContext(work: RemoteWork, resumed: boolean) {
  if (!resumed || !work.nativeSession) return work.context;
  // A bounded room snapshot may omit undelivered history. Retain its explicit
  // omission metadata rather than implying that the recent delta is complete.
  return {
    ...work.context,
    messages: work.context.messages.filter(
      (m) => m.seq > work.nativeSession!.deliveredUptoSeq,
    ),
  };
}
