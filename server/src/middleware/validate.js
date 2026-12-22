/**
 * Zod validation middleware. Parses req[source] and replaces it with the parsed value.
 * On failure the ZodError goes to errorHandler, which answers 400 VALIDATION with per-field details.
 * @param {import('zod').ZodTypeAny} schema
 * @param {'body'|'query'|'params'} [source]
 */
export function validate(schema, source = 'body') {
  return (req, res, next) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) return next(result.error);
    // req.query is a getter in Express 5, so store the parsed value separately.
    req.valid = { ...(req.valid || {}), [source]: result.data };
    return next();
  };
}
