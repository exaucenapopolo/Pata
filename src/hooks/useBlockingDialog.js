'use client';

import { useEffect, useState } from 'react';
import { hasBlockingDialog } from '@/lib/ui/dialogVisibility.mjs';

export function useBlockingDialog() {
  const [blockingDialogOpen, setBlockingDialogOpen] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined' || !document.body) return undefined;

    const syncVisibility = () => {
      const next = hasBlockingDialog(document);
      setBlockingDialogOpen((current) => current === next ? current : next);
    };
    const containsBlockingDialog = (node) => {
      if (!node || node.nodeType !== 1) return false;
      return node.matches?.('[role="dialog"][aria-modal="true"]')
        || Boolean(node.querySelector?.('[role="dialog"][aria-modal="true"]'));
    };

    syncVisibility();
    const observer = new MutationObserver((records) => {
      const relevantChange = records.some((record) => {
        if (record.type === 'attributes') {
          return record.target?.getAttribute?.('role') === 'dialog'
            || record.target?.hasAttribute?.('aria-modal');
        }
        return [...record.addedNodes, ...record.removedNodes].some(containsBlockingDialog);
      });
      if (relevantChange) syncVisibility();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['role', 'aria-modal'],
    });
    return () => observer.disconnect();
  }, []);

  return blockingDialogOpen;
}
