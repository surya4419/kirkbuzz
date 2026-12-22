/** Application error carrying an Error_Envelope code and HTTP status. */
export class AppError extends Error {
  constructor(code, status, message, fields) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    if (fields !== undefined) this.fields = fields;
  }
}
