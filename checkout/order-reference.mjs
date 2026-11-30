export function formatOrderReference(orderId) {
  if (!/^[a-f0-9]{64}$/i.test(orderId)) return orderId;

  // The reference is for display and search. Keep the full ID for storage and updates.
  const prefix = orderId.slice(0, 12).toUpperCase();
  return 'ORKA-' + prefix.slice(0, 6) + '-' + prefix.slice(6);
}
