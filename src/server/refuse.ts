/** An error that reaches whoever asked. Any other one is answered without its text. */
export function refuse(statusCode: 400 | 401 | 403 | 404, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}
