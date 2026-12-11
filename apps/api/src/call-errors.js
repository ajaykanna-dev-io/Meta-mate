export function callError(status, message, code = "invalid_request") {
  return Object.assign(new Error(message), { status, code, safe: true });
}
export const requireUuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
export function boundedText(value, max, required = true) {
  if (
    typeof value !== "string" ||
    value.trim().length > max ||
    (required && !value.trim())
  )
    throw callError(400, `Enter valid text under ${max} characters.`);
  return value.trim();
}
