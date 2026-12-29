import React from 'react';

export default function EscrowQueue() {
  return (
    <div className="flex flex-col items-center justify-center py-20 gap-3 text-center">
      <h3 className="text-[16px] font-black text-paper">Escrow releases are unavailable</h3>
      <p className="text-[12px] text-paper/40 max-w-md">
        Handova property transactions use direct Paystack split settlement. Property payments are not held for manual release by Handova.
      </p>
    </div>
  );
}
