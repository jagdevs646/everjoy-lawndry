/** Extract the receiver from a standard UPI payment QR without following the URL. */
export function upiIdFromText(text: string) {
  try {
    const link = new URL(text.trim());
    if (link.protocol !== 'upi:' || link.hostname !== 'pay') return '';
    const id = link.searchParams.get('pa')?.trim() || '';
    return id.length <= 120 && /^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$/.test(id) ? id : '';
  } catch {
    return '';
  }
}
