/**
 * A customer added in Admin with no phone keeps a stand-in in its place
 * ("No phone (12)", the server's NoPhone). It reads as what it is wherever a
 * customer is shown, but it is never a number to text or to call: a box that
 * starts on the customer's number starts empty for them.
 */
export const NO_PHONE_PREFIX = "No phone (";

export function textablePhone(phone: string | null | undefined): string {
  const p = (phone ?? "").trim();
  return p.startsWith(NO_PHONE_PREFIX) ? "" : p;
}
