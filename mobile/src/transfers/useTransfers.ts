import {useEffect, useReducer} from 'react';
import {transfers, type TransferItem, type TransferQueue} from './queue';

/** `owner`'s transfers in the app's queue, kept current while the component is shown. */
export function useTransfers(owner: string, queue: TransferQueue = transfers): {items: TransferItem[]; active: number} {
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => queue.subscribe(refresh), [queue]);
  return {items: queue.list(owner), active: queue.active(owner)};
}
